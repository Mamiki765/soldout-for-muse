// SOLD OUT for Muse — 移行のお礼を受け取る画面 (/view/gift。3.0.0 アカウント統一)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage } from 'node:http';
import { checkMigrationGift, MIGRATION_GIFT_COUNT, MIGRATION_GIFT_ITEM } from '../engine/migration-gift.js';
import type { App } from './app.js';
import type { Reply } from './http.js';
import { esc as viewerEsc, page as viewerPage } from './viewer.js';

export async function migrationGiftPage(app: App, req: IncomingMessage, url: URL, method: string): Promise<Reply> {
  const back = app.partyPublicUrl ? `<p><a href="${viewerEsc(app.partyPublicUrl + '/board/me')}">マイページへ戻る</a></p>` : '';
  const say = (status: number, msg: string): Reply => ({ status, headers: { 'cache-control': 'no-store' }, html: viewerPage('移行のお礼', '', `<h2>移行のお礼</h2><p>${msg}</p>${back}`) });
  if (method !== 'POST') return say(405, 'マイページの「受け取る」ボタンから来てください。');
  const form = new URLSearchParams(await app.bodyText(req, 1024));
  const pt = url.searchParams.get('pt') ?? form.get('pt') ?? '';
  let owner: string | undefined;
  try {
    owner = pt && pt.length <= 80 ? await app.tavern?.consumeDashTicket(pt, 'gift', (id, gen) => app.holdKey(id, gen)) : undefined;
  } catch {
    return say(503, 'いま Muse Party に確かめられません。少し待ってから、マイページでもう一度どうぞ。');
  }
  if (!owner) return say(403, 'この入り方は使えません (2分の期限切れか、もう使われました)。マイページで、もう一度「受け取る」を押してください。');
  const c = app.migrationGift;
  const shopId = app.store.shopIdByPartyOwner(owner);
  const { g } = app.game();
  const dt = shopId === undefined ? undefined : g.shopById(shopId);
  if (!dt) return say(404, 'お店が見つかりませんでした。移行のお礼は、施策を始める前からあるお店が対象です。');
  const name = g.items[MIGRATION_GIFT_ITEM].name;
  if (c && app.store.migrationGiftAt(c.campaign, owner) !== undefined) return say(200, `${viewerEsc(dt.shopname)} はもう受け取っています (${viewerEsc(name)}${MIGRATION_GIFT_COUNT}本、1回だけです)。`);
  const ck = checkMigrationGift(g, dt, c);
  if (!ck.ok) {
    const why = {
      off: 'いまは配っていません。',
      ended: '受け付けは終わりました。',
      new_shop: 'このお礼は、施策を始める前からあるお店が対象です。',
      full: `${viewerEsc(name)}を${MIGRATION_GIFT_COUNT}本持てる空きがありません。使うなどして空けてから、マイページでもう一度受け取ってください (まだ配布済みにはしていません)。`,
    }[ck.reason];
    return say(ck.reason === 'full' ? 409 : 403, why);
  }
  const cfg = c!;
  dt.item[MIGRATION_GIFT_ITEM - 1] += MIGRATION_GIFT_COUNT;
  g.writeLog(0, dt.id, 0, `移行のお礼に${name}${MIGRATION_GIFT_COUNT}本をお届けしました (Party のログイン設定ありがとうございます)`);
  const som = app.owners.ownerOf(dt.id)?.som ?? null;
  g.pendingWrites.push(() => app.store.addMigrationGift({ campaign: cfg.campaign, owner_id: owner, som, shop_id: dt.id, item: MIGRATION_GIFT_ITEM, count: MIGRATION_GIFT_COUNT, at: g.now }));
  try {
    app.save(g);
  } catch {
    // 同時に押したなどで記録が重なったら、保存全体 (持ち物に入れた分も) が取り消される
    if (app.store.migrationGiftAt(cfg.campaign, owner) !== undefined) return say(200, `${viewerEsc(dt.shopname)} はもう受け取っています。`);
    return say(500, 'うまく保存できませんでした。まだ配布済みにはしていないので、少し待ってからもう一度どうぞ。');
  }
  return say(200, `${viewerEsc(dt.shopname)} に ${viewerEsc(name)}${MIGRATION_GIFT_COUNT}本をお届けしました。ありがとうございます。`);
}
