// SOLD OUT for Muse — 閉じた店を、閉じる前の写しから営業中に戻す (運営の救済。2.0.2)。
// 2026-12-03、決算の15分前に出した買い取り募集の預かり金が決算に使えず倒産した店があり、店ごと戻すことにした。
// 写しはバックアップ (2.0.1 より前の world 表 / それ以後の分けた表) か、closed_shops 表 (2.0.2 以後に閉じた店) から読む。
// 写しの時刻から今までに過ぎた決算は、その店だけ順に行う (維持費は写しの倉庫・棚のまま置いた額で見積もる。売上は入れない)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GameConfig } from './config.js';
import { BASE_ITEMS, MAX_ITEM } from './data/catalog.js';
import { resetTracking } from './engine/costs.js';
import { Game, GameError, returnOrders } from './engine/game.js';
import { settleJoblv } from './engine/joblv.js';
import { settleMerchant } from './engine/merchant.js';
import { settleShop } from './engine/period.js';
import type { BuyOrder, Shop, World } from './engine/types.js';
import { costPerDay, periodAfter } from './engine/watch.js';
import type { Store } from './store.js';
import type { TownService } from './town/town.js';
import { readLegacyWorldJson, readWorldRows } from './world-split.js';

export interface ShopSnapshot {
  shop: Shop;
  /** 写しの時点の街の時刻 (この時刻まで計算済みの店) */
  at: number;
  /** 写しの時点の店主 (分からなければ undefined) */
  som?: string;
  from: string;
  /** 店が実際に閉じた時刻 (closed_shops の写しなら分かる。バックアップなら街の出来事から探す) */
  closedAt?: number;
  /** 写しの時点でこの店が出していた募集 (バックアップから。預かり金と届いた品を店に戻す) */
  orders?: BuyOrder[];
}

/** バックアップの DB から、店id の店を読む (読み取り専用で開く) */
export function readShopFromBackup(file: string, shopId: number): ShopSnapshot {
  if (extname(file).toLowerCase() === '.json') throw new Error('バックアップの .sqlite を指定してください');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('BEGIN');
    const legacy = readLegacyWorldJson(db);
    const world: World | undefined = legacy !== undefined
      ? (JSON.parse(legacy) as World)
      : db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'world_parts'").get()
        ? readWorldRows(db, new Map())
        : undefined;
    if (!world) throw new Error(`${file} に街の保存データがありません`);
    const shop = world.shops.find((s) => s.id === shopId);
    if (!shop) throw new Error(`${file} に店id ${shopId} はありません`);
    const hasOwners = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'owners'").get();
    const som = hasOwners ? (db.prepare('SELECT som FROM owners WHERE shop_id = ?').get(shopId) as { som: string } | undefined)?.som : undefined;
    db.exec('COMMIT');
    return { shop, at: world.lasttime, som, from: file, orders: (world.orders ?? []).filter((o) => o.shop === shopId) };
  } finally {
    db.close();
  }
}

/** closed_shops 表 (2.0.2 以後に閉じた店) から読む。閉じた時刻の写し */
export function readShopFromArchive(store: Store, shopId: number): ShopSnapshot {
  const row = store.closedShop(shopId);
  if (!row) throw new Error(`閉じた店の記録に店id ${shopId} はありません`);
  return { shop: row.shop, at: row.shop.closed?.at ?? 0, som: row.som ?? undefined, from: 'closed_shops', closedAt: row.shop.closed?.at };
}

export interface ReviveResult {
  id: number;
  shopname: string;
  som: string;
  /** 戻す前に行った決算の回数と、その支払いの合計 */
  periods: number;
  paid: number;
  money: number;
  moneystock: number;
  lines: string[];
}

/**
 * 写しの店を営業中に戻す。サーバーを止めて実行する。dry なら保存せずに結果だけ返す。
 * 戻せないとき (同じ店id・店名が営業中、店主がもう別の店を開いている、過ぎた決算を払えない) は投げる
 */
export function reviveShop(store: Store, town: TownService, config: GameConfig, snap: ShopSnapshot, now: number, opts: { som?: string; dry?: boolean } = {}): ReviveResult {
  const som = opts.som ?? snap.som;
  if (!som) throw new GameError('店主 (som) が分かりません。som を指定してください');
  const owner = store.ownerBySom(som);
  if (!owner) throw new GameError(`店主 ${som} がいません`);
  if (owner.shop_id !== null) throw new GameError(`店主 ${som} はもう店id ${owner.shop_id} を開いています (店ごとは戻せません)`);
  const world = store.loadWorld(now);
  const dt = structuredClone(snap.shop);
  // 改装中 (休業) の写しは、休みの区間の決算を飛ばす計算 (rest.ts) をここでなぞれないので戻さない (まれ。必要になったら足す)
  if (dt.rest) throw new GameError('改装中 (休業) の写しは戻せません');
  if (world.shops.some((s) => s.id === dt.id)) throw new GameError(`店id ${dt.id} は営業中です`);
  if (world.shops.some((s) => s.shopname === dt.shopname || s.name === dt.name)) throw new GameError(`店名「${dt.shopname}」か名前「${dt.name}」が、ほかの店で使われています`);
  // 決算で倒産した写しは、決算の途中 (維持費を引いたあと、今期の維持費を空にする前) のもの。引いた分を空にして決算のあとの形にそろえる
  if (dt.closed?.reason === '資金不足倒産') {
    dt.costyesterday = Math.trunc(dt.costtoday) + (dt.costreports?.[0]?.showcase ?? 0);
    dt.costtoday = 0;
    resetTracking(dt);
    // 倒れた決算では妖精さん・職レベルの集計から外れたので、その期の分をここで締める
    settleJoblv(dt, dt.closed.at);
    settleMerchant(dt, dt.closed.at);
  }
  delete dt.closed;
  dt.status = 1;
  while (dt.item.length < MAX_ITEM) dt.item.push(0);
  const lines: string[] = [];
  // 写しの時点で出していた募集は戻さず、預かり金と届いていた品を店に戻す
  if (snap.orders?.length) {
    const back = returnOrders(dt, snap.orders, BASE_ITEMS);
    lines.push(`写しの募集${snap.orders.length}件の預かり金 ${back.yen}円と届いていた品 ${back.items}個を店に戻します`);
  }
  // 街に残っている、この店の募集は消す (閉じたあとまだ片付いていないもの。預かり金と品は写しに戻してあるので、二重に戻さない)
  if (world.orders?.some((o) => o.shop === dt.id)) world.orders = world.orders.filter((o) => o.shop !== dt.id);
  // 部屋の固定家具の効き目 (棚代・入金庫の税など) も、決算の前に店主から読んでおく
  dt.housingRanks = store.homeRanks(som);
  // closed_shops の倒産の写しは、払えなかった決算のあと (資金がマイナス)。足りなかった分は免除して 0 から
  if (dt.money < 0) {
    lines.push(`写しの資金 ${dt.money}円 (払えなかった分) は免除して 0円にします`);
    dt.money = 0;
  }

  // 写しの時刻から今までの決算を、この店だけ行う。維持費は写しの倉庫・棚のまま置いた額で伸ばす (売上は入れない = 悪いほうに見る)
  const g = new Game(world, config, { next: () => 0.5 }, world.lasttime);
  // 実際に閉じたときまでの決算の税は、そのとき店主の累計にもう足してある (倒れた決算も入金庫の税は記録する)。
  // やり直しで足すのは閉じたあとの決算の分だけ。閉じた時刻が分からなければ、二重に足さないよう1回も足さない
  const closedAt = snap.closedAt ?? store.closureLogTime(dt.shopname, snap.at) ?? Infinity;
  let t = snap.at;
  let periods = 0;
  let paid = 0;
  for (let next = periodAfter(g, t); next <= world.lasttime; next = periodAfter(g, t)) {
    dt.costtoday += (costPerDay(g, dt) * (next - t)) / 86400;
    const before = dt.money + dt.moneystock;
    const treetax = world.treetax;
    settleShop(g, dt, next, g.shops.length + 1);
    if (dt.money < 0) throw new GameError(`${new Date(next * 1000).toISOString()} の決算を払えません (戻しても倒産します)`);
    if (next <= closedAt) {
      g.newTaxes.delete(dt.id);
      // ミューズの樹にも、もう育てた分は足さない (店主の累計と同じ期だけ外す。2.6.2、Codex 総点検)
      if (treetax === undefined) delete world.treetax;
      else world.treetax = treetax;
    }
    settleJoblv(dt, next);
    settleMerchant(dt, next);
    paid += before - (dt.money + dt.moneystock);
    periods++;
    lines.push(`決算 ${new Date(next * 1000).toISOString()}: 支払い ${dt.costyesterday} + 税 ${dt.costreports?.[0]?.tax ?? 0} → 資金 ${dt.money} 入金庫 ${dt.moneystock}`);
    t = next;
  }
  dt.costtoday += (costPerDay(g, dt) * Math.max(0, world.lasttime - t)) / 86400;
  // 戻した日を最後に来た日にする (すぐ経営者不在で閉じないように)
  dt.lastlogin = Math.max(dt.lastlogin, now);
  const when = new Date((snap.at + config.tzOffset) * 1000).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');
  g.writeLog(0, dt.id, 0, `運営の救済で、閉じる前 (${when}) の店に戻しました。${periods ? `抜けた決算${periods}回分の支払い￥${paid}を差し引いています` : ''}`);
  g.writeLog(1, 0, 0, dt.shopname + 'が営業を再開しました');
  world.shops.push(dt);
  g.sortShops();
  const result: ReviveResult = { id: dt.id, shopname: dt.shopname, som, periods, paid, money: dt.money, moneystock: dt.moneystock, lines };
  if (opts.dry) return result;
  store.saveWorld(world, g.newLogs, now, config.logExpireTime * 2, () => {
    store.updateOwner(som, { shop_id: dt.id }, now);
    if (owner.party_owner_id) {
      const held = store.shopIdByPartyOwner(owner.party_owner_id);
      if (held !== undefined) store.unlinkPartyShop(held);
      store.linkPartyOwner(owner.party_owner_id, dt.id, now);
    }
    town.onOpen(som, now);
    // やり直した決算の入金庫の税も、店主の累計に足す (店主とのつながりを戻したあとで)
    if (g.newTaxes.size) store.addTaxTotals(g.newTaxes);
  });
  return result;
}
