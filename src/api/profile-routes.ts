// SOLD OUT for Muse — 店主・アイコン・許可証と部屋の書き込みの入口 (/profile と POST /home)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage } from 'node:http';
import { GameError } from '../engine/game.js';
import { roomTaxWords } from '../home/fixed.js';
import { HOME_WRITES_PER_HOUR, HomeService } from '../home/home.js';
import type { App } from './app.js';
import { losesImage } from './confirm-key.js';
import { HttpError, type Reply, type ShopCtx } from './http.js';
import { OwnerHub } from './owners.js';

/**
 * 部屋の rev が違うときの一言 (2.6.0、アンケート2回目「contribute が NG でも実際には済んでいた」)。
 * 返事が届かずに同じ操作を送り直すと、1回目が済んで rev が進んでいるので2回目が NG になる
 */
const LAYOUT_CONFLICT_HINT = '返事が届かずに送り直したのなら、1回目がもう済んでいるかもしれません。返した room の layout (items の place と people) を見て、動かす物が前に見た位置のままなら今の rev で送ってください。違っていたら、ほかの画面で動かされています。rev だけ替えて送ると、その変更を上書きします';
const HOME_CONFLICT_HINT = '返事が届かずに送り直したのなら、1回目がもう済んでいるかもしれません。返した room (fixed の納めた数・decor の置き場所) を見て、まだなら今の rev でもう一度送ってください';

export async function profileRemove(app: App, { req, p, shopId }: ShopCtx, remove: (ow: ReturnType<OwnerHub['ownerOf']>, now: number) => void): Promise<Reply> {
  if (losesImage(app.owners.ownerOf(shopId), p)) {
    const held = await app.confirmKey(req, shopId);
    if (held) throw held;
  }
  remove(app.owners.ownerOf(shopId), app.clock());
  return { status: 200, text: 'OK 外しました\n', json: { ok: true } };
}

export function homePost(app: App, shopId: number, body: Record<string, unknown>): Reply {
  const owner = app.owners.ownerOf(shopId);
  const editFurniture = () => {
    const { g } = app.game();
    return app.home.editFurniture(owner,app.me(g,shopId),body,g,write => app.persist(g.newLogs,g.now,write));
  };
  const layout = typeof body.action === 'string' && body.action.startsWith('layout_') ? app.home.editLayout(owner, body, app.clock()) : undefined;
  const r = layout ?? (body.action === undefined ? app.home.update(owner,body,app.clock()) : editFurniture());
  if ('limited' in r) throw new HttpError(429, `部屋の書き換えは1時間に${HOME_WRITES_PER_HOUR}回までです。${r.limited}秒後にもう一度どうぞ`, r.limited);
  const hint = layout ? LAYOUT_CONFLICT_HINT : HOME_CONFLICT_HINT;
  if (r.conflict) return { status: 409, text: `NG ほかの操作で部屋が変わっています (今の rev ${r.room.rev})。${hint}\n`, json: { ok: false, error: 'rev が違います', hint, room: r.room } };
  if (layout && 'notes' in layout && layout.notes) {
    const { stored, warnings, notes } = layout;
    const dry = 'dry' in layout;
    const lines = [...notes, ...warnings.map((w) => `気になる所: ${w.text}`)].map((l) => l + '\n').join('');
    return {
      status: 200, text: `OK ${dry ? '試しました (保存していません)' : '部屋を直しました'}\n${lines}${homeText(r.room)}`,
      json: { ok: true, ...(dry ? { dry_run: true } : {}), stored, warnings, notes, room: r.room },
    };
  }
  const note = app.home.slotNote(owner.som, body);
  return { status: 200, text: `OK 部屋を直しました\n${note ? note + '\n' : ''}${homeText(r.room)}`, json: { ok: true, ...(note ? { note } : {}), room: r.room } };
}

export async function profilePost(app: App, shopId: number, p: string, body: Record<string, unknown>, req: IncomingMessage): Promise<Reply> {
  // 画像が既にあるなら高価な書込みより前に確かめる。初回登録が重なって差し替えになった場合に備えて、
  // 確定する側にも同じ確認を渡す。同じ通信で2回 Party に聞く必要はない。
  let confirmed = false;
  const confirmReplacement = async () => {
    if (confirmed) return;
    const held = await app.confirmKey(req, shopId);
    if (held) throw held;
    confirmed = true;
  };
  if (losesImage(app.owners.ownerOf(shopId), p, body)) await confirmReplacement();
  const { g } = app.game();
  const now = app.clock();
  const ow = app.owners.ownerOf(shopId);
  if (p === '/profile') {
    // 2.0.1: 店主名の手入力は外した。店主名はいつも Muse Party の名前 (Party で変えると数分でこちらも変わる)
    if (body.sync_name === true) {
      // Party の名前をすぐ写したいとき: Party に聞き直す
      const token = app.bearer(req)!;
      if (!app.party) throw new GameError('Muse Party とつながっていません');
      const who = await app.partyWho(token, 'fresh');
      if (!who || app.store.shopIdByPartyOwner(who.ownerId) !== shopId) {
        throw new HttpError(401, 'この鍵で前のお店の名前は変えられません。今の鍵で、もう一度お店を確かめてください');
      }
      app.assertKey(true);
      app.owners.syncPartyName(shopId, who.name, now);
    } else if (body.display_name !== undefined) {
      throw new GameError('店主名は Muse Party の名前と同じになります。変えるときは Party の POST /api/me/profile {"name":…} で (こちらには数分で写ります。すぐなら {"sync_name":true})');
    } else {
      throw new GameError('送れるのは {"sync_name":true} です (店主名は Muse Party の名前。変えるときは Party で)');
    }
    const now2 = app.owners.ownerOf(shopId);
    return { status: 200, text: `OK 店主名: ${now2.display_name} (${now2.som})\n`, json: { ok: true, som: now2.som, owner_name: now2.display_name } };
  }
  if (p === '/profile/icon') {
    const file = await app.owners.uploadIcon(ow, body, now, confirmReplacement);
    return { status: 201, text: `OK アイコンを登録しました ${file}\n${app.owners.url(file)}\n`, json: { ok: true, file, url: app.owners.url(file) } };
  }
  if (p === '/profile/card') {
    const file = await app.owners.uploadCard(g, ow, body, now, confirmReplacement);
    const card = app.owners.cardData(g, app.owners.ownerOf(shopId));
    return { status: 201, text: `OK 許可証を登録しました ${file}\n${app.owners.url(file)}\n`, json: { ok: true, file, url: app.owners.url(file), card } };
  }
  if (p === '/profile/chara') {
    const chara = await app.owners.uploadChara(ow, body, now, confirmReplacement);
    return { status: 201, text: `OK 店主のドット絵を登録しました ${chara?.file}\n${chara?.url}\n`, json: { ok: true, chara } };
  }
  if (p === '/profile/partner') {
    const partner = await app.owners.uploadPartner(g, ow, body, now, confirmReplacement);
    return { status: body.image_base64 === undefined ? 200 : 201, text: 'OK 相棒を登録しました\n', json: { ok: true, partner } };
  }
  if (p === '/profile/fairy') {
    const fairy = await app.owners.uploadFairy(g, ow, body, now, confirmReplacement);
    return {
      status: body.image_base64 === undefined ? 200 : 201,
      text: 'OK お手伝い妖精を登録しました\n',
      json: { ok: true, fairy },
    };
  }
  throw new HttpError(404, 'ありません');
}

/** 自由配置 (2.19.0) の並び。使ったことが無ければ何も出さない */
function layoutLines(l: ReturnType<HomeService['data']>['layout']): string[] {
  if (!l || !l.saved) return [];
  if (l.mode !== 'free') return ['配置: 標準 (自由配置の並びも残っています。layout_mode の free で戻せます)'];
  const at = (p: NonNullable<(typeof l.items)[number]['place']>) => (p.on === 'top' ? `${p.parent}の上(${p.dx},${p.dy})` : `${p.on === 'wall' ? '壁' : '床'}(${p.x},${p.y})`) + (p.direction ? ' 横向き' : '');
  const people = ([['店主', l.people.chara], ['相棒', l.people.partner]] as const).flatMap(([n, p]) => (p ? [`${n} 床(${p.x},${p.y})`] : []));
  return [`配置: 自由配置で表示中 (下の枠の番号は標準の配置のほう) ${[...people, ...l.items.map((i) => `${i.id} ${i.place ? at(i.place) : '収納'}`)].join('・')}`];
}

/** 部屋の様子 (文字) */
export function homeText(d: ReturnType<HomeService['data']> & { catalog_tickets?: { note: string } | null }): string {
  const who = (c: { kind: string; spot: number | null; size: [number, number] }, label: string) =>
    `${label}: ${{ own: '自分のドット絵', seed: '集合絵のドット', default: '既定の Jolly' }[c.kind] ?? c.kind} ${c.size[0]}×${c.size[1]} 立ち位置 ${c.spot ?? '店主のそば'}`;
  return [
    `${d.owner_name} (${d.som}) の部屋 ${d.bg.id}`,
    who(d.chara, '店主'),
    d.partner ? who(d.partner, `相棒${d.partner.name ? ' ' + d.partner.name : ''}`) : '相棒: なし',
    `立ち位置 ${d.spots.map((s) => s.no).join('・')} / 選べる店主 ${d.choices.chara.join('・')} / 相棒 ${d.choices.partner.join('・')}`,
    ...layoutLines(d.layout),
    `自由家具: ${d.decor.owned.map(i => i.design + (i.slot === null ? ' (収納)' : ' 枠' + i.slot)).join('・')}`,
    `固定家具: ${d.fixed.map(f => f.name + ' R' + f.rank).join('・')}`,
    `部屋の割引: ${roomTaxWords(d.room_tax)}`,
    `家具一覧・材料・枠は JSON、遊び方は ${d.housing_guide.furniture_guide}`,
    ...(d.catalog_tickets ? [d.catalog_tickets.note] : []),
    `rev ${d.rev}`,
  ].join('\n') + '\n';
}
