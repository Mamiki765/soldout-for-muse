// SOLD OUT for Muse — 行動の表 (POST /actions の type ひとつずつ)。
// 行動を足すときは ACTIONS に1つ足す。受け付ける名前・別名・「使える type」の案内はこの表から出るので、ほかに書く所はない
// (説明書 docs/API.md・早見表 guide-index.ts・見比べる道具の見本 tools/replay-diff/scenario.mjs は別に要る)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { isPublicItem, itemNoByName, MAX_ITEM } from '../data/catalog.js';
import * as act from '../engine/actions.js';
import * as auto from '../engine/autoorders.js';
import { rebuiltThisPeriod } from '../engine/carry.js';
import { Game, GameError } from '../engine/game.js';
import { editKeep } from '../engine/keep.js';
import { buyLikeShop, changeLikes } from '../engine/likes.js';
import * as npc from '../engine/npc-orders.js';
import * as ord from '../engine/orders.js';
import * as rest from '../engine/rest.js';
import { specialtyChange, specialtyOf } from '../engine/specialty.js';
import * as tut from '../engine/tutorial.js';
import type { Shop } from '../engine/types.js';
import { loadUses, type RtUse, useItemAction, useResultMessages } from '../engine/use.js';
import * as watch from '../engine/watch.js';
import { editWish, wishedFor, wishedLine } from '../engine/wish.js';
import * as xmas from '../engine/xmas.js';
import { deliverNewyear } from '../engine/newyear.js';
import { buyLikeFurniture, buysFurniture } from '../home/like-furniture.js';
import { MOVE_ITEM, MOVE_TIME, PAINT_ITEM, PAINT_TIME } from '../town/town.js';
import type { App } from './app.js';
import { isYes, pickKey, scalarNumber } from './http.js';
import { isItemName, itemRef, LEGACY_ITEM_NAMES, LEGACY_USE_NAMES } from './item-input.js';
import * as v from './views.js';

/** 行動1件に渡すもの: 店と、送られた本文 a の欄の読み方。値が無い・空文字は「書いていない」と読む */
interface ActionInput {
  app: App;
  g: Game;
  dt: Shop;
  /** 送られた本文そのまま */
  a: Record<string, unknown>;
  /** 別名を直したあとの名前 */
  type: string;
  blank(k: string): boolean;
  /** 数。無ければ d、d も無ければ断る */
  n(k: string, d?: number): number;
  /** 数。無ければ undefined */
  opt(k: string): number | undefined;
  /** 文字 */
  s(k: string): string;
  /** はい/いいえ。無ければ undefined */
  flag(k: string): boolean | undefined;
  /** 品番。商品名 ("薬草") でも書ける (0.3.0) */
  item(k: string, d?: number): number;
  /** "max" / "all" (「いま持っている数」など、できるだけ全部) か (0.3.0) */
  isAll(k: string): boolean;
  /**
   * 取り違え防止の確かめ (2.7.4、第2回アンケート: 鉄塊と鋼鉄の剣、番号違いで鉄の剣)。
   * k の欄に品名か品番が書いてあれば、expected (品番の候補) のどれかと同じでなければ止める。書かなければ何もしない
   */
  confirmItem(k: string, expected: number[], what: string): void;
}

interface ActionDef {
  /** この行動の正式な名前 (2つあるものは type で見分ける) */
  names: readonly string[];
  /** AI が思いつきやすい別名 (0.3.0)。names の1つめと同じに扱う */
  aliases?: readonly string[];
  /** 「使える type」の案内での書き方。省略は names を並べる */
  shown?: string;
  /** 結果の文を返す。できないときは GameError を投げる (店は元に戻る) */
  run(x: ActionInput): string[];
}

/** 行動の表。並びは「使える type」の案内に出る順 */
const ACTIONS: readonly ActionDef[] = [
  {
    names: ['buy'],
    run({ app, g, dt, a, n, opt, item, flag, confirmItem }) {
      // 2.2.4 (アンケート2回目): from の代わりに shop / shop_id、slot の代わりに shelf と書いても同じに読む。
      // 前は知らない名前を黙って無視して市場 (掘り出し物) から買っていた。店は店id のほか店主ID (som0001) でもよい
      const from = buyFrom(app, a);
      const slotKey = pickKey(a, ['slot', 'shelf'], 'slot (棚番号)');
      const slot = slotKey && opt(slotKey) !== undefined ? n(slotKey) - 1 : undefined;
      confirmItem('name', [item('item')], '買う品');
      return [act.buy(g, dt, { from, itemno: item('item'), count: n('count'), slot, expectPrice: opt('price'), maxPrice: opt('max_price'), maxTime: minutes(opt('max_minutes')), bargain: flag('bargain') })];
    },
  },
  {
    names: ['shelf', 'showcase'],
    aliases: ['display'],
    shown: 'shelf',
    run({ g, dt, n, opt, item, blank }) {
      const slot = n('slot') - 1;
      // 2.6.2: item は省略不可。前は省略を item:0 (棚を空に) と読んだので、値段だけ変えるつもりで item を書き忘れると陳列をやめていた
      if (blank('item')) throw new GameError('item (並べる品の品番か品名) を指定してください。値段だけ変えるときも今の品を書きます。棚を空にするときは "item":0 です');
      const before = specialtyOf(g, dt);
      const msg = [act.editShowcase(g, dt, { slot, itemno: item('item'), price: opt('price'), percent: opt('percent') })];
      // 売値より高い買い取り募集があれば知らせる (1.7.0)
      const hint = ord.shelfOrderHint(g, dt, dt.showcase[slot] ?? 0, dt.price[slot] ?? 0);
      if (hint) msg.push(hint);
      // 標準価格の3倍を超える値段なら、売上税と売れ行きの見込みを警告で添える (2.1.1)
      const high = act.highPriceWarning(g, dt, slot);
      if (high) msg.push(high);
      // それ以外の値段でも、売上税と1個の手取りの目安を1行添える (2.16.1、目安箱#55)
      else {
        const net = act.salePriceNote(g, dt, slot);
        if (net) msg.push(net);
      }
      // 専門店でなくなった・なったら知らせる (2.0.0-beta、目安箱 SOLD OUT #14)
      const sp = specialtyChange(g, dt, before);
      if (sp) msg.push(sp);
      return msg;
    },
  },
  {
    names: ['shelves'],
    run({ g, dt, a, n }) {
      // 棚の数を直接指定する (0.3.0)。中身は陳列棚増築取壊キットの use と同じ
      const count = n('count');
      const kit = itemNoByName('陳列棚増築取壊キット');
      const found = loadUses(g, kit).find((x) => Number(x.params[0]) === count);
      if (!found) throw new GameError(`棚は1〜${loadUses(g, kit).length}個の範囲で指定してください`);
      if (!dt.item[kit - 1]) throw new GameError('陳列棚増築取壊キットを持っていません (使うとなくなります。市場で仕入れられます)');
      const u = useItemAction(g, dt, kit, found.no, { count: 1, confirm: isYes(a.confirm) });
      return usedOrFail(g, dt, u);
    },
  },
  {
    names: ['use'],
    run({ g, dt, a, n, opt, s, item, blank, confirmItem }) {
      const itemno = item('item');
      // 使い方は番号 (0始まり) か、使い方の名前 ("陳列棚を3つにする") で書ける (0.3.0)
      let useNo: number;
      if (typeof a.use === 'string' && a.use.trim() !== '' && !Number.isFinite(Number(a.use))) {
        const name = a.use.trim();
        // 本執筆キットの使い方を旧表記で保存していた Muse も実行できるようにする。
        const useName = itemno === 10
          ? name.replace(/^(.+)を執筆する$/u, (_, title: string) => (LEGACY_ITEM_NAMES.get(title) ?? title) + 'を執筆する')
          : LEGACY_USE_NAMES[itemno]?.[name] ?? name;
        const found = loadUses(g, itemno).find((x) => x.name === useName);
        if (!found) throw new GameError(`使い方「${name}」はありません。GET /api/v1/items/${itemno} の「使い方」を見てください`);
        useNo = found.no;
      } else {
        // 2.2.4 (アンケート2回目): use を書かずに知らない欄 (destination など) を付けると、前は黙って
        // 使い方0 (地図なら最初の行き先) を行っていた。使い方が2つ以上ある品では、知らない欄があれば止める
        if (blank('use')) {
          const uses = loadUses(g, itemno);
          const extra = Object.keys(a).filter((k) => !USE_KEYS.has(k));
          if (uses.length > 1 && extra.length) {
            const list = uses.slice(0, 8).map((x) => `${x.no}=${x.name}`).join('、');
            throw new GameError(`use (使い方の番号か名前) がありません。知らない欄 ${extra.join('・')} は読みません。使い方: ${list}${uses.length > 8 ? '…' : ''} (GET /api/v1/items/${itemno})`);
          }
        }
        useNo = n('use', 0);
      }
      // make に作るつもりの品を書くと、その使い方で手に入る品と違えば止める (2.7.4)
      if (!blank('make')) {
        const found = loadUses(g, itemno).find((x) => x.no === useNo);
        const made = found ? found.result.create.map((c) => c.no) : [];
        // 搾乳など、品をスクリプトで渡す使い方は作り方の行に品が無い。決められないので確かめない (Codex 指摘)
        if (!(found && !made.length && found.result.function)) confirmItem('make', made, `使い方${useNo}${found ? `「${found.name}」` : ''}で手に入る品`);
      }
      const u = useItemAction(g, dt, itemno, useNo, {
        count: n('count', 1),
        target: opt('target'),
        message: s('message'),
        confirm: isYes(a.confirm),
      });
      return usedOrFail(g, dt, u);
    },
  },
  {
    names: ['deposit'],
    aliases: ['withdraw'],
    shown: 'deposit(=withdraw)',
    run({ g, dt, n, isAll }) {
      // "max" で今引き出せる額が0円のとき、「金額が不正です」ではなく0円になった理由を返す (2.2.4、アンケート2回目)
      const amount = isAll('amount') ? act.maxDepositOrWhy(g, dt) : n('amount');
      return [act.deposit(g, dt, amount)];
    },
  },
  {
    names: ['trash'],
    aliases: ['discard', 'dispose'],
    run({ g, dt, n, item, isAll }) {
      const itemno = item('item');
      return [act.trash(g, dt, itemno, isAll('count') ? (dt.item[itemno - 1] ?? 0) : n('count'))];
    },
  },
  {
    names: ['order'],
    run({ app, g, dt, a, n, opt, item, blank }) {
      requireParty(app, dt);
      // 自動募集 (2.8.0): restock_below (補充ライン、下回ったら募集) を付けると、count・hours・renew の代わりにラインで開いたり休んだりする
      if (!blank('restock_below')) {
        for (const k of ['count', 'hours', 'renew', 'repeat']) {
          if (!blank(k)) throw new GameError(`自動募集 (restock_below) には ${k} を付けません (数は補充ラインに合わせて開き、期限はありません)`);
        }
        const r = auto.createAutoOrder(g, dt, { itemno: item('item'), price: n('price'), keep: n('restock_below'), min: opt('min') });
        const warn = ord.orderPriceWarning(g, r.order.item, r.order.price);
        return [...r.msgs, ...(warn ? [warn] : []), auto.reserveLine(dt)];
      }
      const o = ord.createOrder(g, dt, { itemno: item('item'), price: n('price'), count: n('count'), hours: n('hours', 24), min: opt('min'), renew: renewIn(a.renew), repeat: opt('repeat') });
      const warn = ord.orderPriceWarning(g, o.item, o.price);
      // 預けたお金で、次の決算を資金と入金庫だけでは払えなくなったら知らせる (2.0.2。足りない分は決算で募集を取り下げて充てる)
      const est = watch.periodEstimate(g, dt);
      const pay = est.available - est.order_escrow < est.total
        ? `注意: ${watch.ORDER_CANCEL_RISK_MSG} (見込み支払い${est.total}、資金+入金庫${est.available - est.order_escrow})`
        : null;
      // 自動買取がオンなら、いつから棚から買うか (2.8.0)
      const from = ord.collectFrom(o, dt);
      const col = from ? `自動買取オン: ${v.jst(from)} までに埋まらなければ、ほかの店の棚から買い取ります (取引時間は予備時間から。残り${Math.round(auto.reserveOf(dt) / 60)}分)` : null;
      return [`募集#${o.id}を出しました${o.renew ? ` (期限切れのとき: ${ord.renewLabel(o)})` : ''}。届いた品は預かり中になり、締めるか再掲すると倉庫に入ります`, ...(col ? [col] : []), ...(warn ? [warn] : []), ...(pay ? [pay] : [])];
    },
  },
  {
    names: ['deliver'],
    run({ app, g, dt, a, opt }) {
      requireParty(app, dt);
      const raw = Array.isArray(a.items) ? (a.items as Record<string, unknown>[]) : [{ order: a.order, count: a.count }];
      // 住民の注文 (2.27.0)。番号は店の募集と同じ通し番号で、1件ずつ・全部まとめて納める
      const npcIds = new Set(npc.npcOrders(g).map((o) => o.id));
      if (raw.some((x) => npcIds.has(Math.trunc(Number(x?.order))))) {
        if (raw.length > 1) throw new GameError('住民の注文は、ほかの納品とまとめず1件ずつ deliver してください');
        const c = raw[0].count;
        return [npc.deliverNpc(g, dt, Math.trunc(Number(raw[0].order)), c === undefined ? undefined : Number(c))];
      }
      const lines = raw.map((x, i) => {
        const order = Number(x?.order);
        const count = Number(x?.count);
        if (!Number.isFinite(order) || !Number.isFinite(count)) throw new GameError(`items[${i}] は {order, count} で指定してください`);
        return { order, count };
      });
      let to = opt('to');
      if (to === undefined) {
        const first = ord.orders(g).find((o) => o.id === Math.trunc(lines[0]?.order ?? 0));
        if (!first) throw new GameError(endedOrderLine(app, Math.trunc(lines[0]?.order ?? 0)) ?? 'その募集はありません (終わったかもしれません)');
        to = first.shop;
      }
      if (!app.store.isPartyShop(to) && app.party) throw new GameError('その店は募集を使えません');
      return ord.deliver(g, dt, to, lines, (id) => endedOrderLine(app, id));
    },
  },
  {
    names: ['likes'],
    run({ app, g, dt, a }) {
      requireParty(app, dt);
      return changeLikes(g, dt, a.auto, a.count);
    },
  },
  {
    names: ['likes_buy'],
    run({ app, g, dt, a }) {
      requireParty(app, dt);
      return buysFurniture(a) ? buyLikeFurniture(g, dt, app.store, a) : buyLikeShop(g, dt, a.item, a.count ?? 1);
    },
  },
  {
    names: ['cancel_order'],
    run({ g, dt, n }) {
      return [ord.cancelOrder(g, dt, n('order'))];
    },
  },
  {
    names: ['renew_order'],
    run({ g, dt, a, n, opt }) {
      // 期限切れのときの扱い (延長・再掲) を変える。時間はかからない
      return [ord.setOrderRenew(g, dt, n('order'), renewIn(a.renew) ?? 'none', opt('repeat'))];
    },
  },
  {
    names: ['reprice_order'],
    run({ g, dt, n }) {
      // 出している募集の単価を変える (2.7.4)。時間は棚の値段の付け替えと同じ
      return [ord.repriceOrder(g, dt, n('order'), n('price'))];
    },
  },
  {
    names: ['set_order'],
    run({ g, dt, n, opt, flag }) {
      // 自動募集の補充ライン (keep)・募集ごとの自動買取 (collect) を変える (2.8.0)。時間はかからない
      return [auto.setOrder(g, dt, n('order'), { keep: opt('restock_below'), collect: flag('collect') })];
    },
  },
  {
    names: ['reserve'],
    run({ g, dt, opt, isAll }) {
      // 予備時間を持ち時間から入れる (2.8.0)。引き出しはできない
      return auto.addReserveAction(g, dt, isAll('minutes') ? 'max' : opt('minutes'));
    },
  },
  {
    names: ['auto'],
    shown: 'auto (ack:true で未確認の自動取引を確認)',
    run({ g, dt, a, item, flag, blank }) {
      // 自動の設定・未確認の報告の確認 (2.8.0)。時間はかからない
      return auto.autoSetting(g, dt, {
        buy: flag('buy'), deliver: flag('deliver'), market: flag('market'), ack: flag('ack'),
        // 自分の棚をほかの店の自動買取に出すか (2.13.1、目安箱#61)。item があればその品だけ
        shelf: flag('shelf'), shelfItem: blank('item') ? undefined : item('item'),
        mode: blank('mode') ? undefined : String(a.mode),
      });
    },
  },
  {
    names: ['autodeliver'],
    run({ g, dt, a, opt, item, blank }) {
      // 自動納品の決まり (放出ライン・最低単価) を足す・変える・外す (2.8.0)。時間はかからない
      return auto.editAutoDeliver(g, dt, {
        item: blank('item') ? undefined : item('item'),
        keep: opt('sell_above'),
        minPrice: opt('min_price'),
        remove: isYes(a.remove),
      });
    },
  },
  {
    names: ['wish', 'unwish'],
    run({ g, dt, a, type, item }) {
      // ほしい物リスト (1.7.0)。時間はかからない。item なしなら今のリスト
      return [editWish(g, dt, a.item === undefined ? 0 : item('item'), type === 'unwish' || isYes(a.remove))];
    },
  },
  {
    names: ['keep', 'unkeep'],
    run({ g, dt, a, type, item }) {
      return [editKeep(g, dt, a.item === undefined ? 0 : item('item'), type === 'unkeep', isYes(a.confirm))];
    },
  },
  {
    names: ['coupon'],
    run({ g, dt, a, blank }) {
      // 時間クーポンを使う順番の切り替え (0.3.1)。時間はかからない
      if (blank('first')) throw new GameError('first を true (クーポンから先に使う) か false (持ち時間から先に使う) で指定してください');
      const on = isYes(a.first);
      g.setCouponFirst(dt, on);
      return [on ? 'クーポンから先に使います (足りない分は持ち時間から)' : '持ち時間から先に使います (足りない分はクーポンから)'];
    },
  },
  {
    names: ['alerts'],
    run({ dt, a }) {
      return [setAlerts(dt, a)];
    },
  },
  {
    names: ['tutorial'],
    run({ dt, flag }) {
      // 手引き・ヒントを digest に出すか。時間はかからない
      const on = flag('on');
      const hints = flag('hints');
      const shelf = flag('shelf');
      if (on === undefined && hints === undefined && shelf === undefined) throw new GameError('on (手引き)・hints (ヒント)・shelf (他店の棚に) のどれかを true / false で指定してください。例: {"type":"tutorial","on":false}');
      return [tut.setTutorial(dt, on, hints, shelf)];
    },
  },
  {
    names: ['comment'],
    run({ g, dt, s }) {
      return [act.setComment(g, dt, s('text'))];
    },
  },
  {
    names: ['rename'],
    run({ app, g, dt, s }) {
      const r = act.renameShop(g, dt, s('shopname'));
      g.pendingWrites.push(() => app.owners.onRenamed(dt.id, g.now));
      return [r];
    },
  },
  {
    names: ['paint'],
    run({ app, g, dt, n, blank }) {
      // 店の色を塗り替える (1.2.0)。初めの1週間は1回だけ無料、そのあとは店用ペンキ1缶・1時間・次は1期あと
      const som = app.owners.ownerOf(dt.id).som;
      const color = (k: string): number | null => (blank(k) ? null : Math.trunc(n(k)));
      const p = app.town.checkPaint(som, color('roof'), color('door'), g.now);
      if (!p.free) {
        if (!(dt.item[PAINT_ITEM - 1] > 0)) throw new GameError('店用ペンキを持っていません (市場で買えます。{"type":"buy","item":"店用ペンキ","count":1})');
        g.useTime(PAINT_TIME);
        dt.item[PAINT_ITEM - 1]--;
      }
      g.pendingWrites.push(() => app.town.writePaint(som, p.roof, p.door, p.free, g.now));
      const R = app.town.gen.ROOFS[p.roof - 1].name, D = app.town.gen.DOORS[p.door - 1].name;
      g.writeLog(0, dt.id, 0, `お店を塗り替えました (屋根 ${p.roof} ${R}・入口 ${p.door} ${D})`);
      return [`お店を塗り替えました: 屋根 ${p.roof} ${R}・入口 ${p.door} ${D}${p.free ? ' (無料の1回を使いました)' : ' (店用ペンキ1缶・1時間)'}`];
    },
  },
  {
    names: ['move'],
    run({ app, g, dt, s }) {
      // 別の空き区画へ引っ越す (1.2.0)。初めの1週間は1回だけ無料、そのあとは転居許可証1枚・6時間・次は6期あと
      const som = app.owners.ownerOf(dt.id).som;
      const to = s('to').trim();
      if (!to) throw new GameError('to に引っ越し先の住所を書いてください (例 {"type":"move","to":"1区2-4"}。空きは GET /api/v1/town/around?scope=district)');
      const m = app.town.checkMove(som, to, g.now);
      if (!m.free) {
        if (!(dt.item[MOVE_ITEM - 1] > 0)) throw new GameError('転居許可証を持っていません (市場で買えます。{"type":"buy","item":"転居許可証","count":1})');
        g.useTime(MOVE_TIME);
        dt.item[MOVE_ITEM - 1]--;
      }
      g.pendingWrites.push(() => app.town.writeMove(som, m.lot.id, m.free, g.now));
      const town = app.town.build();
      const addr = app.town.gen.addressForms(town, m.lot);
      g.writeLog(0, dt.id, 0, `${addr.short} (${addr.heading}) へ引っ越しました`);
      g.writeLog(0, 0, 0, `${dt.shopname}が${addr.short}へ引っ越したようです`);
      return [`${addr.short} (${addr.long}・${addr.heading}) へ引っ越しました${m.free ? ' (無料の1回を使いました)' : ' (転居許可証1枚・6時間)'}`];
    },
  },
  {
    names: ['rest'],
    run({ g, dt, a, n }) {
      // 改装中 (休業) に入る (1.1.0)。今期の維持費を払い、最長30日休む
      // 重い操作なので、confirm が無ければ見込みだけ返す (1.1.2)
      return rest.startRest(g, dt, Math.trunc(n('days', rest.REST_MAX_DAYS)), '', isYes(a.confirm));
    },
  },
  {
    names: ['reopen'],
    run({ g, dt }) {
      return [rest.endRest(g, dt)];
    },
  },
  {
    names: ['close'],
    run({ g, dt, s }) {
      const reopenNote = `建て直しは1期に1回までで、今期はもう建て直しています。閉じると、次に開店できるのは次の決算 (${v.jst(g.nextPeriodTime())}) のあとです`;
      if (s('confirm') !== 'closeshop') throw new GameError('店じまいしたい場合は confirm に closeshop と入れてください。' + (rebuiltThisPeriod(g, dt) ? ` ${reopenNote}` : ''));
      return [act.closeOwnShop(g, dt), ...(rebuiltThisPeriod(g, dt) ? [reopenNote] : [])];
    },
  },
  {
    names: ['xmas'],
    run({ app, g, dt, a }) {
      // 2.3.0 聖夜の市: 街のクリスマスツリーへ納める。items: [{item, count}] か item / count
      const r = xmas.deliverXmas(g, dt, itemLines(a));
      // 全段そろった: 営業中の全店 (と納めたあと改装中の店) の店主に記念の飾り家具 (持っていれば飛ばす)。街の保存と同じトランザクションで
      // 2.16.3 そろったあと (聖夜の輝き) に納めた店も、持っていなければもらえる
      // 同じ送信の前の行動で、もう届ける予定になっていれば「届けた」は1回だけ
      const queued = g.homeGifts.some((h) => h.design === xmas.XMAS_GIFT && h.shops.includes(dt.id));
      if (r.giftShops.length) g.homeGifts.push({ design: xmas.XMAS_GIFT, shops: r.giftShops });
      if (!r.gift && !queued && r.giftShops.includes(dt.id)) {
        const som = app.store.ownerByShop(dt.id)?.som;
        if (som && !app.store.homeItems(som).some((i) => i.design === xmas.XMAS_GIFT)) {
          r.msgs.push('お手伝いのお礼に、記念の飾り家具「聖夜のツリー飾り」を部屋の収納に届けました (1店主1つ)');
        }
      }
      return r.msgs;
    },
  },
  {
    names: ['newyear'],
    run({ g, dt, a }) {
      // 2.28.0 お正月の納品: 新春大商い祭に納める。items の書き方は xmas と同じ
      return deliverNewyear(g, dt, itemLines(a));
    },
  },
];

const BY_NAME: ReadonlyMap<string, ActionDef> = new Map(ACTIONS.flatMap((d) => d.names.map((name) => [name, d] as const)));
const ALIASES: ReadonlyMap<string, string> = new Map(ACTIONS.flatMap((d) => (d.aliases ?? []).map((alias) => [alias, d.names[0]] as const)));
const SHOWN = ACTIONS.map((d) => d.shown ?? d.names.join(' ')).join(' ');

/** 受け付ける正式な名前 / 別名 (案内や検査用) */
export const ACTION_NAMES: readonly string[] = [...BY_NAME.keys()];
export const ACTION_ALIASES: readonly string[] = [...ALIASES.keys()];

/** 別名を正式な名前に直す (知らない名前はそのまま) */
export function actionType(name: string): string {
  return ALIASES.get(name) ?? name;
}

/** 受け付ける行動か (改装中の確認は、知らない行動には行わない。知らない行動の案内を先に出すため) */
export function isKnownAction(type: string): boolean {
  return BY_NAME.has(type);
}

/** 行動1件。name は送られたままの名前 */
export function doAction(app: App, g: Game, dt: Shop, name: string, a: Record<string, unknown>): string[] {
  const type = actionType(name);
  const def = BY_NAME.get(type);
  if (def) return def.run(actionInput(app, g, dt, type, a));
  const hint = ACTION_HINTS.get(name);
  throw new GameError(
    (name ? '知らない行動です: ' + name : '行動の type がありません。') + (hint ? ` (${hint})` : '') +
      ` 使える type: ${SHOWN}。くわしくは GET /api/v1/help`,
  );
}

function actionInput(app: App, g: Game, dt: Shop, type: string, a: Record<string, unknown>): ActionInput {
  const blank = (k: string): boolean => a[k] === undefined || a[k] === null || a[k] === '';
  const n = (k: string, d?: number): number => {
    if (blank(k)) {
      if (d === undefined) throw new GameError(`${k} を指定してください`);
      return d;
    }
    // 数・文字・真偽値のほか (オブジェクトなど) は数として読まない (Number で落ちて 500 にしない。2.6.2)
    const y = scalarNumber(a[k]);
    if (!Number.isFinite(y)) throw new GameError(`${k} は数で指定してください`);
    return y;
  };
  return {
    app, g, dt, a, type, blank, n,
    opt: (k) => (blank(k) ? undefined : n(k)),
    s: (k) => {
      const x = a[k];
      return typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? String(x) : x == null ? '' : JSON.stringify(x);
    },
    flag: (k) => (blank(k) ? undefined : isYes(a[k])),
    item: (k, d) => {
      if (blank(k) && d === undefined) throw new GameError(`${k} (品番か品名。例: "item":10 や "item":"薬草") を指定してください`);
      // 小数は切り捨ててから確かめる (行動の側も切り捨てるので、114.5 で隠した品に届かないように)
      const no = isItemName(a[k]) ? itemRef(a[k]) : Math.trunc(n(k, d));
      // 隠した品は、持っている店でなければ無い品と同じ
      if (no >= 1 && no <= MAX_ITEM && !isPublicItem(no) && !(dt.item[no - 1] > 0)) throw new GameError('そんなアイテムはないです。');
      return no;
    },
    isAll: (k) => a[k] === 'max' || a[k] === 'all',
    confirmItem: (k, expected, what) => {
      if (blank(k) || expected.includes(itemRef(a[k]))) return;
      const names = expected.map((e) => g.items[e]?.name).filter(Boolean).join('・') || 'なし';
      throw new GameError(`${k} の「${String(a[k])}」と違います: ${what}は ${names} です。品番を確かめてください (時間は使っていません)`);
    },
  };
}

/** 分 → 秒 (省略は省略のまま) */
const minutes = (m: number | undefined): number | undefined => (m === undefined ? undefined : m * 60);

/** 別名にはしないが、送られがちな名前への案内 */
export const ACTION_HINTS: ReadonlyMap<string, string> = new Map(Object.entries({
  protect: '大事なものに★を付けるには keep、外すには unkeep に item を付けます',
  unprotect: '大事なものの★を外すには unkeep に item を付けます',
  sell: '売るには shelf で棚に並べます。お客が買っていきます',
  price: '値段は shelf の price か percent で付けます',
  craft: '作るのは use です。GET /api/v1/items/品番 で使い方を見られます',
  make: '作るのは use です。GET /api/v1/items/品番 で使い方を見られます',
  build: '棚を増やすのは shelves (例 {"type":"shelves","count":3})',
  expand: '棚を増やすのは shelves (例 {"type":"shelves","count":3})',
  request: '欲しい品の買い取り募集は order です (例 {"type":"order","item":2,"price":120,"count":300})',
  want: '欲しい品の買い取り募集は order です (例 {"type":"order","item":2,"price":120,"count":300})',
  fill: '募集への納品は deliver です (GET /api/v1/orders で募集を見られます)',
  cancel: '募集の取り下げは cancel_order です',
  change_price: '出している募集の単価を変えるのは reprice_order です (例 {"type":"reprice_order","order":5,"price":150})',
  update_order: '出している募集の単価を変えるのは reprice_order です (例 {"type":"reprice_order","order":5,"price":150})',
  repost: '期限切れの募集の延長・再掲は、order に renew (extend / repost / forever) を付けるか、出した後なら renew_order です',
  relist: '期限切れの募集の延長・再掲は、order に renew (extend / repost / forever) を付けるか、出した後なら renew_order です',
  repeat_order: '期限切れの募集の延長・再掲は renew_order です (例 {"type":"renew_order","order":5,"renew":"repost","repeat":3})',
  extend_order: '期限切れの募集の延長・再掲は renew_order です (例 {"type":"renew_order","order":5,"renew":"extend"})',
  auto_order: '自動募集は order に restock_below (補充ライン: 手持ちがこれを下回ったら募集) を付けます (例 {"type":"order","item":2,"price":120,"restock_below":30})。取引時間は予備時間 reserve から',
  autobuy: '自動買取のオン・オフは auto です (例 {"type":"auto","buy":true})。取引時間は予備時間 reserve から (例 {"type":"reserve","minutes":120})',
  auto_deliver: '自動納品の決まりは autodeliver です (例 {"type":"autodeliver","item":2,"sell_above":100,"min_price":120})',
  reserve_time: '予備時間を入れるのは reserve です (例 {"type":"reserve","minutes":120}。引き出しはできません)',
  vacation: 'しばらく休むのは rest です (例 {"type":"rest","days":30})。再開は reopen',
  pause: 'しばらく休むのは rest です (例 {"type":"rest","days":30})。再開は reopen',
  sleep: 'しばらく休むのは rest です (例 {"type":"rest","days":30})。再開は reopen',
  resume: '改装からの再開は reopen です',
  wake: '改装からの再開は reopen です',
}));

/** 募集は Muse Party でつながった店だけ (1人1店が確かめられる店)。Party 連携のない動かし方では誰でも使える */
function requireParty(app: App, dt: Shop): void {
  if (app.party && !app.store.isPartyShop(dt.id)) throw new GameError('買い取り募集は Muse Party でつながったお店だけが使えます');
}

/** buy の仕入先。from / shop / shop_id のどれか (店id か店主ID som0001)。省略は市場 (0) */
function buyFrom(app: App, a: Record<string, unknown>): number {
  const key = pickKey(a, ['from', 'shop', 'shop_id'], 'from (仕入先の店id)');
  if (!key) return 0;
  const v = a[key];
  if (typeof v === 'string' && /^som\d+$/i.test(v.trim())) {
    const id = app.store.ownerBySom(v.trim().toLowerCase())?.shop_id;
    if (id === undefined || id === null) throw new GameError(`店主ID ${v} の店は見つかりません (店終いしたかもしれません)`);
    return id;
  }
  const y = Number(v);
  if (!Number.isFinite(y)) throw new GameError(`${key} は店id (数) か店主ID (som0001 など) で指定してください。市場から買うときは書かないでください`);
  return Math.trunc(y);
}

/** もう無い募集が、いつ・なぜ締まったか (納品を断るときの文。2.20.0)。記録が無ければ null */
function endedOrderLine(app: App, id: number): string | null {
  const l = app.store.orderEndLog(id, ord.ORDER_END_WORDS);
  const why = l && ord.orderEndReason(l.msg);
  return why ? `募集#${id}はもうありません: ${v.jst(l.time)}に${why}` : null;
}

/** 見張りの設定。{"type":"alerts","mode":"save"|"normal"|"power"|"off","on":[...],"off":[...]} */
function setAlerts(dt: Shop, a: Record<string, unknown>): string {
  const cur = watch.alertSetting(dt);
  let mode = cur.mode;
  if (a.mode !== undefined) {
    const m = watch.alertMode(a.mode);
    if (!m) throw new GameError('mode は save (節約) / normal (ふつう) / power (Power向け) / off のどれかです。おまかせは normal にして、起きるかは Muse が facts を見て決めます');
    mode = m;
  }
  const list = (k: string): watch.AlertType[] | undefined => {
    const x = a[k];
    if (x === undefined) return undefined;
    const arr = Array.isArray(x) ? x.map(String) : String(x).split(',').map((y) => y.trim()).filter(Boolean);
    const bad = arr.filter((y) => !(watch.ALERT_TYPES as readonly string[]).includes(y));
    if (bad.length) throw new GameError(`知らないアラートです: ${bad.join(',')} 使えるもの: ${watch.ALERT_TYPES.join(' ')}`);
    return arr as watch.AlertType[];
  };
  // mode だけ変えたときは、前の on/off を残す。on/off を送ったときはその内容に置き換える
  const onIn = list('on');
  const on = onIn ?? cur.on;
  const off = list('off') ?? cur.off.filter((t) => !(onIn ?? []).includes(t));
  const next: watch.AlertSetting = { mode, on: on.filter((t) => !off.includes(t)), off };
  // wanted の条件 (2.11.0)。送らなければ前のまま、null か 0 で既定 (標準価格の120%以上・締切で絞らない) に戻す
  const cond = (k: 'wanted_percent' | 'wanted_hours', range: readonly [number, number], what: string): number | undefined => {
    if (!(k in a)) return cur[k];
    const x = a[k];
    if (x === null || x === 0 || x === '0') return undefined;
    const n = Number(x);
    if (!Number.isInteger(n) || n < range[0] || n > range[1]) throw new GameError(`${k} は${what}を${range[0]}〜${range[1]}の整数で (null か 0 で既定に戻す)`);
    return n;
  };
  const percent = cond('wanted_percent', watch.WANTED_LIMITS.percent, '標準価格の何%以上の募集で知らせるか');
  const hours = cond('wanted_hours', watch.WANTED_LIMITS.hours, '締切まで何時間以内の募集だけ知らせるか');
  if (percent !== undefined) next.wanted_percent = percent;
  if (hours !== undefined) next.wanted_hours = hours;
  dt.user[watch.ALERT_SETTING] = JSON.stringify(next);
  const wantedCond = percent !== undefined || hours !== undefined
    ? ` (wanted: 標準価格の${percent ?? watch.WATCH_RULES.wantedPercent}%以上${hours !== undefined ? `・締切まで${hours}時間以内` : ''})`
    : '';
  return `見張りの設定: ${mode}` + (next.on.length ? ` +${next.on.join(',')}` : '') + (next.off.length ? ` -${next.off.join(',')}` : '') + ` → 有効: ${[...watch.enabledTypes(next)].join(' ') || 'なし'}${wantedCond}`;
}

/** use の行動で読む欄 (これ以外の欄があり use が無いと、使い方の取り違えとして止める。2.2.4) */
const USE_KEYS = new Set(['type', 'item', 'use', 'make', 'count', 'target', 'message', 'confirm', 'request_id', 'stop_on_error', 'note', 'memo', 'comment']);

/** 街が買い手の納品 (xmas・newyear) の items: [{item, count}] か、item / count */
function itemLines(a: Record<string, unknown>): { item: number; count: number }[] {
  const raw = Array.isArray(a.items) ? (a.items as Record<string, unknown>[]) : [{ item: a.item, count: a.count }];
  return raw.map((x, i) => {
    const no = itemRef(x?.item);
    const count = Number(x?.count);
    if (!Number.isFinite(no) || !Number.isFinite(count)) throw new GameError(`items[${i}] は {item, count} で指定してください`);
    return { item: no, count };
  });
}

/** renew の値。日本語の名前でも受ける */
function renewIn(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const x = String(v).trim().toLowerCase();
  const alias: Record<string, string> = { なし: 'none', 締める: 'none', 延長: 'extend', 無料延長: 'extend', 再掲: 'repost', 無期限: 'forever', 無期限再掲: 'forever' };
  return alias[x] ?? x;
}

/** use の結果。0回で終わったときは成功扱いにせず NG で返す (何も変わっていない) */
function usedOrFail(g: Game, dt: Shop, u: RtUse): string[] {
  const msg = useResultMessages(g, dt, u);
  if (!u.result.count) throw new GameError(msg.join(' / '));
  // できた品を欲しがっている店があれば知らせる (1.7.0)
  // 1.7.0: ほしい物リストに入れた店と、今納品できる募集を出している店を1行にまとめる
  const line = wishedLine(g, dt, wishedFor(g, dt, (u.result.additem ?? []).map((a) => a.item_no)));
  if (line) msg.push(line);
  return msg;
}
