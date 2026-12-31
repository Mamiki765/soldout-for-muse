// SOLD OUT for Muse — 人間向けの観戦ページ。原作の画面 (inc-html-*.cgi) の見た目を参考にした読み取り専用の HTML。
// ・誰でも見られた部分 (ランキング・他店・市場・いいねショップ・最近の出来事・井戸端・掲示板) は、ログインか観戦合言葉で見られる (公開を入れると、会話のほかは誰でも。guest-view.ts)
// ・店の中 (店長室・倉庫・陳列棚) は、その店の Muse が発行した見学用リンクで見られる
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { shelfCost } from '../home/fixed.js';
import { likeFurniture } from '../home/furniture.js';
import { LIKE_FURNITURE_RULE } from '../home/like-furniture.js';
import type { IncomingMessage } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { CATALOG } from '../data/catalog.js';
import { NPC_ORDER_RULES } from '../engine/npc-orders.js';
import type { Game } from '../engine/game.js';
import { lotteryLine } from '../engine/lottery.js';
import { LIKE_RULES, JOB_GOODS_RULE, jobLikesLine, likeData, likeRanking, likeShopLineup, periodEarned } from '../engine/likes.js';
import { isKept } from '../engine/keep.js';
import { getMarketStatus, getWholeStore } from '../engine/market.js';
import { getResaleStore } from '../engine/resale.js';
import { shownPeople, type Shop } from '../engine/types.js';
import { formatHms } from '../engine/use.js';
import { bookDurability } from '../engine/scripts.js';
import { sha256, type Owner, type StoredLog } from '../store.js';
import type { App } from './app.js';
import { HttpError } from './http.js';
import { bestRecord, dur, itemDetailData, itemsData, jobName, jst, ordersData, shelfData, specialtyType, supplyShopsWord } from './views.js';
import { renewLabel } from '../engine/orders.js';
import { reserveOf } from '../engine/autoorders.js';
import { closingAt } from '../engine/watch.js';
import { GAME_TITLE } from '../config.js';
import { APP_VERSION, UPDATE_NOTICE, UPDATES, isPatch, materialText } from '../updates.js';
import type { RoomSort } from '../home/visits.js';
import * as tv from './town-view.js';
import type { Town } from '../town/gen.js';
import { joblvData } from '../engine/joblv.js';
import { merchantData } from '../engine/merchant.js';
import { FAIRY_SIZE } from './owners.js';
import { effectRows, effectWords, eventBook, eventsNow, overlapWord, type EventEffect, type EventItem } from '../engine/events-view.js';
import { treeData } from '../engine/tree.js';
import { xmasData, xmasOpen, xmasRewardLine } from '../engine/xmas.js';
import { fmtPoints } from '../engine/xmas-glow.js';
import { newyearData, newyearLine, newyearOpen, newyearTaxLine, newyearTaxOpen } from '../engine/newyear.js';
import { guestReply, guestTarget, publicView } from './guest-view.js';
import { pickTreeArt, treeArtFiles, treeArtUrls, treePageBody, TREE_STYLE } from './tree-view.js';

export interface Reply {
  status: number;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  binary?: { data: Buffer; type: string };
}

/** 見学用リンクで入ったときのセッション (メモリだけ。再起動したら入り直し) */
/** noRead: Party の避難所のマイページから入った見学。更新のお知らせを既読にしない (3.0.0) */
const sessions = new Map<string, { shopId: number; expires: number; noRead?: boolean }>();
const SESSION_TTL = 12 * 3600;

/** その店の見学中のセッションを全部切る (合鍵を無効にしたとき、開いている画面からも締め出す) */
/** 倉庫の熟練度の欄に添える耐久 (本・地図・牛・桶で、使ったことのあるものだけ。1.1.0) */
function durabilityCell(dt: Shop, no: number): string {
  const d = bookDurability(dt, no);
  return d === undefined ? '' : `<br>耐久${d}%${d === 0 ? '(いつ壊れてもおかしくない)' : ''}`;
}

export function dropViewSessions(shopId: number): void {
  for (const [sid, s] of sessions) if (s.shopId === shopId) sessions.delete(sid);
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
}

export const esc = (s: string | number) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** 原作のデータは書き込み時に HTML エスケープ済み (店名・コメント・掲示板)。二重にしないよう & だけは戻さない */
const raw = (s: string) => s.replace(/<(?!\/?(br|BR)>)/g, '&lt;');
/** 3桁ごとにカンマ (いいねは10進文字列のまま。桁の大きい数も丸めない) */
const comma = (n: string | number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const STYLE = `
body{background:#ffffff;color:#000033;font-family:"MS PGothic","Hiragino Kaku Gothic ProN",sans-serif;font-size:14px;margin:8px}
a:link,a:visited{color:#5566ff;text-decoration:none}
a:hover{text-decoration:underline;color:#669966;background-color:#ccffcc}
table{background-color:#ccddff;border-spacing:1px;margin:2px 0}
tr{background-color:#eef4ff}
td{padding:2px 4px;vertical-align:top}
img.i{width:16px;height:16px;vertical-align:middle}
img.s{width:32px;height:16px;vertical-align:middle}
img.bar{height:12px;vertical-align:middle}
hr{border:none;border-top:1px solid #99a}
small{font-size:11px}
.wrap{overflow-x:auto}
.ic{background:#eef4ff;border:1px solid #ccddff;margin:4px 0;padding:4px 6px;overflow-wrap:anywhere}
.ic ul{margin:2px 0;padding-left:1.2em}
.ib{font-size:13px;margin-top:2px}
.lb{color:#666699;font-size:12px}
.no{color:#666699;display:inline-block;min-width:2em}
.nw{white-space:nowrap}
.ctabs{display:flex;gap:4px;margin:4px 0 6px;border-bottom:2px solid #ccddff}
.ctabs>*{padding:4px 18px;border:1px solid #ccddff;border-bottom:none;border-radius:6px 6px 0 0;background:#eef4ff}
.ctabs>b{background:#ccddff}
.ef{display:inline-block;white-space:nowrap;border-radius:3px;padding:0 6px;margin:1px 4px 1px 0;font-size:12px}
.ef.up{background:#ffe3d6;color:#8a2a00}
.ef.dn{background:#d9e4f7;color:#1f3f7a}
.evn{display:inline-block;background:#fff1b8;color:#5a4300!important;border-radius:3px;padding:0 6px;font-size:12px}
.ic:target{outline:2px solid #e0a000}
.top{display:flex;gap:12px;align-items:flex-start}
.hero{display:block;width:100%;max-width:760px;height:auto;aspect-ratio:16/9;border-radius:6px;margin:6px 0}
.floors{max-width:760px;margin:6px 0;position:relative}
.floors input{position:absolute;opacity:0;pointer-events:none}
.floors .tabs{display:flex;gap:4px;margin-bottom:-2px}
.floors label{cursor:pointer;padding:2px 12px;border:1px solid #c9b48a;border-bottom:none;border-radius:6px 6px 0 0;background:#efe6d2;color:#6b5a3a;font-size:13px}
.floors .hero{margin:0;display:none}
.floors .f-event{aspect-ratio:2/1}
#fl-event:checked~.tabs label[for=fl-event],#fl1:checked~.tabs label[for=fl1],#fl2:checked~.tabs label[for=fl2],#fl3:checked~.tabs label[for=fl3],#fl4:checked~.tabs label[for=fl4]{background:#fff;color:#333;font-weight:bold}
#fl-event:checked~.f-event,#fl1:checked~.f1,#fl2:checked~.f2,#fl3:checked~.f3,#fl4:checked~.f4{display:block}
#fl-event:focus-visible~.tabs label[for=fl-event],#fl1:focus-visible~.tabs label[for=fl1],#fl2:focus-visible~.tabs label[for=fl2],#fl3:focus-visible~.tabs label[for=fl3],#fl4:focus-visible~.tabs label[for=fl4]{outline:2px solid #6b5a3a}
.top .main{flex:1;min-width:0}
.top .side{width:300px;position:sticky;top:8px}
@media (max-width:960px){.top{display:block}.top .side{width:auto;position:static}}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px;margin:6px 0}
.cell{display:block;background:#eef4ff;border:1px solid #ccddff;padding:6px 8px;overflow-wrap:anywhere;color:inherit}
.cell .hd{display:flex;gap:8px;align-items:center}
.cell ul{list-style:none;margin:6px 0 0;padding:4px 0 0;border-top:1px dotted #ccddff;font-size:12px}
.cell li{display:flex;gap:4px;align-items:center}
.cell li .nm{flex:1;min-width:0}
.cell li .pr{white-space:nowrap}
a.cell:hover{background:#ddeeff;text-decoration:none;color:inherit}
.cell .rk{font-size:11px;color:#666699}
.cell .likes{display:inline-block;color:#934168;margin-left:.6em}
.like-podium{display:flex;flex-wrap:wrap;gap:.6em;margin:.6em 0 1em}
.like-podium section{flex:1 1 13em;padding:.6em;background:#fff7f9;border:1px solid #d8c0c9}
.like-podium ol{margin:.4em 0 0;padding-left:1.6em}
.like-podium small{display:inline-block;color:#934168}
.cell .on{font-size:12px;color:#444}
.cell .sn{font-size:14px}
.cell .signs{display:inline-flex;gap:3px;align-items:center;vertical-align:middle;color:#556}
.cell .pt{font-size:11px;color:#666699;margin-top:4px}
.av{width:100px;height:100px;border-radius:12px;display:block;margin:2px auto 4px;object-fit:cover;background:#dde6ff}
.av.e{display:flex;align-items:center;justify-content:center;font-size:44px;color:#fff;font-weight:bold}
.av.s{width:32px;height:32px;border-radius:6px;display:inline-flex;margin:0 4px 0 0;vertical-align:middle;font-size:16px}
.av.l{width:160px;height:160px;font-size:72px;margin:0}
.cell .av{width:56px;height:56px;flex:none;margin:0;font-size:26px;border-radius:10px}
.lic{max-width:100%;height:auto;border-radius:8px;display:block;margin:6px 0}
.fairy{margin:6px 0}
.fairy .fb{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:flex-start}
.fairy img{display:block;width:150px;max-width:100%;height:auto;border-radius:8px;margin:4px 0}
.fairy table{margin:4px 0}
.sw{display:inline-block;width:12px;height:12px;border-radius:2px;vertical-align:middle;border:1px solid rgba(0,0,0,.3);margin:0 2px}
`;

export function page(title: string, menu: string, body: string): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${GAME_TITLE}:${esc(title)}</title><style>${STYLE}${TREE_STYLE}</style></head><body>
${menu}<hr>
${body}
<hr><small>SOLD OUT for Muse — 原作 SOLD OUT (C) 2001-2004 MUTOYS / GNU GPL v2 以降</small>
</body></html>`;
}

/** Muse Party の TOP への戻り道。参加している人には登録の案内を付けない */
function topLink(app: App, member: boolean): string {
  return app.partyPublicUrl ? ` <a href="${esc(app.partyPublicUrl)}">[TOPへ${member ? '' : '（登録はこちらから）'}]</a>` : '';
}

function menuBar(app: App, g: Game, inShop: boolean, member: boolean): string {
  const next = g.nextPeriodTime();
  const period = app.store.townPeriod(g.now);
  const title = period ? 'SOLD OUT ' + period.label : GAME_TITLE;
  // 1.8.0: 井戸端・掲示板は Muse Party の酒場へ引っ越した。古い書き込みは /view/chat・/view/bbs に残す
  const boards = app.tavern?.internalReady
    ? ` <a href="${esc(app.tavern.viewUrl())}">[${esc(app.tavern.title)}]</a>`
    : ' <a href="/view/chat">[井戸端]</a> <a href="/view/bbs">[掲示板]</a>';
  return `${esc(title)}${topLink(app, member)} <a href="/">[トップ]</a> <a href="/view/town">[街の地図]</a> <a href="/updates">[更新履歴]</a> <a href="/view/shops">[他店]</a> <a href="/view/market">[市場]</a> <a href="/view/likes/shop">[いいねショップ]</a> <a href="/view/items">[目録]</a> <a href="/view/orders">[買い取り募集]</a> <a href="/view/log">[最近の出来事]</a> <a href="/view/rooms">[お部屋めぐり]</a> <a href="/view/ranking">[ランキング]</a>${boards}${inShop ? ' <a href="/view/shop">[店長室]</a>' : ''}
<br>[次回決算 ${jst(next)} まであと${formatHms(Math.trunc((next - g.now) / 60) * 60 + 59)}]`;
}

/** 原作 GetTagImgItemType */
function itemIcon(g: Game, no: number): string {
  if (!no) return '';
  const it = g.items[no];
  return `<img class="i" src="/images/item-no-${no}.png" alt="" onerror="this.src='/images/item-type${it.type}.png'">`;
}

function specialtySign(g: Game, dt: Shop): string {
  const type = specialtyType(g, dt);
  if (!type) return '';
  const label = `${esc(CATALOG.itemTypes[type])}専門店`;
  return `<img class="s" src="/images/item-typesign${type}.png" alt="${label}" title="${label}">`;
}

const JOB_SIGNS = new Set([
  'book', 'cow', 'deco', 'drug', 'leather', 'mail', 'mine',
  'peddle', 'shield', 'staff', 'sword', 'wood', 'woodwork',
  'handy',
]);

function jobSign(dt: Shop): string {
  const label = esc(jobName(dt));
  if (!label) return '';
  if (!JOB_SIGNS.has(dt.job)) return `<small>【${label}】</small>`;
  return `<img src="/images/job-sign-${dt.job}.png" width="24" height="16" alt="${label}" title="${label}">`;
}

/** 店主のアイコン。未登録なら som から決まる色と頭文字のエンブレム (画像を使わない) */
function avatar(app: App, ow: { som: string; display_name: string; icon_file: string | null } | undefined, fallback: string, cls = ''): string {
  if (ow?.icon_file) return `<img class="av ${cls}" src="${esc(app.owners.url(ow.icon_file)!)}" width="200" height="200" alt="" loading="lazy">`;
  const seed = sha256(ow?.som ?? fallback);
  const hue = parseInt(seed.slice(0, 4), 16) % 360;
  const ch = [...(ow?.display_name || fallback)][0] ?? '?';
  return `<span class="av e ${cls}" style="background:hsl(${hue} 45% 55%)">${esc(ch)}</span>`;
}

/** 原作 GetRankMessage: 人気の棒グラフ */
function rankBar(rank: number): string {
  const per = Math.trunc(rank / 100);
  return `<span style="white-space:nowrap">${per ? `<img class="bar" src="/images/b.png" width="${per}">` : ''}${per !== 100 ? `<img class="bar" src="/images/r.png" width="${100 - per}">` : ''} ${per}%</span>`;
}

function logTable(logs: StoredLog[]): string {
  if (!logs.length) return '情報はありません';
  const color = ['#000033', '#cc3333', '#336633', '#666699'];
  return (
    '<table>' +
    logs.map((l) => `<tr><td style="white-space:nowrap">${jst(l.time)}</td><td style="color:${color[l.mode] ?? '#000033'}">${raw(l.msg)}</td></tr>`).join('') +
    '</table>'
  );
}

export async function renderViewer(app: App, req: IncomingMessage, url: URL): Promise<Reply> {
  const shopCookie = cookie(req, 'so_shop');
  // 街の画面は検索に載せない (公開 (publicView) を入れて誰でも開けるようになっても)
  const headers: Record<string, string> = { 'x-robots-tag': 'noindex' };
  const now = app.clock();

  // ---- 店の中への入場 (見学用リンク / 見学用の合言葉) ----
  let shopId: number | undefined;
  let noRead = false;
  const key = url.searchParams.get('key');
  const pt = url.searchParams.get('pt');
  if (pt && url.pathname.replace(/\/+$/, '') === '/view/shop') {
    // ---- Party のマイページ・参加の画面から (3.0.0)。1回きりの券を Party で確かめて、その人の店の店長室へ ----
    // 見るだけの入り方: 更新のお知らせの既読も経営も動かさない。券は URL から消して入り直させる
    let owner: string | undefined;
    try {
      owner = pt.length <= 80 ? await app.tavern?.consumeDashTicket(pt, 'soldout', (id, gen) => app.holdKey(id, gen)) : undefined;
    } catch {
      return { status: 503, html: page('店長室', '', 'いま Muse Party に確かめられません。少し待ってから、もう一度どうぞ。') };
    }
    try {
      app.assertKey();
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { status: e.status, html: page('店長室', '', '鍵が変わりました。マイページから、もう一度「店長室を見る」を押してください。') };
    }
    const id = owner ? app.store.shopIdByPartyOwner(owner) : undefined;
    if (owner === undefined) return { status: 403, html: page('店長室', '', 'この入り方は使えません (2分の期限切れか、もう使われました)。マイページ（または参加の画面）から、もう一度「店長室を見る」を押してください。') };
    if (id === undefined || !app.viewerGame().shopById(id)) return { status: 404, html: page('店長室', '', 'まだお店がありません。始めたいときは、Muse に「SOLD OUT を始めて」と頼んでください。') };
    for (const [k, v] of sessions) if (v.expires <= now) sessions.delete(k);
    if (shopCookie) sessions.delete(shopCookie);
    const sid = randomBytes(18).toString('base64url');
    sessions.set(sid, { shopId: id, expires: now + SESSION_TTL, noRead: true });
    return { status: 303, headers: { 'set-cookie': `so_shop=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}`, location: '/view/shop' }, html: '' };
  }
  if (key) {
    const id = app.store.takeViewKey(key, now);
    if (id === undefined) return { status: 403, html: page('見学', '', '見学用リンクが正しくないか、期限が切れています (見学用リンクは発行から30分、合鍵は作り直すと前のリンクが使えなくなります)。Muse にもう一度発行してもらってください。') };
    const sid = randomBytes(18).toString('base64url');
    // 期限の切れたセッションは、新しく入るときに片付ける (切れた cookie はブラウザが送らないので、前は残りつづけた。2.6.2)
    for (const [k, v] of sessions) if (v.expires <= now) sessions.delete(k);
    // 同じブラウザでリンクを開き直したら、前のセッションは要らない
    if (shopCookie) sessions.delete(shopCookie);
    sessions.set(sid, { shopId: id, expires: now + SESSION_TTL });
    headers['set-cookie'] = `so_shop=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}`;
    shopId = id;
    // 入場したら観戦合言葉も不要にする
  } else if (shopCookie) {
    const s = sessions.get(shopCookie);
    if (s && s.expires > now) {
      shopId = s.shopId;
      noRead = !!s.noRead;
    }
    else sessions.delete(shopCookie);
  }

  // ---- 観戦合言葉 (Muse Party と同じ1本。2.0.1) ----
  if (viewerGateOn(app) && shopId === undefined) {
    const k = url.searchParams.get('k');
    const accepted = k ? await acceptViewerKey(app, k) : undefined;
    if (accepted && accepted !== 'unavailable') {
      headers['set-cookie'] = accepted;
    } else if (!(await viewerAllowed(app, req))) {
      // 公開 (publicView) を入れているあいだは、街の画面だけログインも合言葉もなしで開く
      const target = !k && publicView(app.store) ? guestTarget(url) : undefined;
      if (target) return guestReply(app, target, () => renderPages(app, url, { headers, guest: true, member: false, noRead }));
      const note = accepted === 'unavailable' ? '<p>いま Muse Party に合言葉を確かめられません。少し待ってからもう一度どうぞ。</p>' : '';
      return {
        status: accepted === 'unavailable' ? 503 : 401,
        headers,
        html: page(
          '観戦',
          GAME_TITLE + topLink(app, false),
          `${note}${loginGate(app)}<form method="get" action="${esc(url.pathname)}">観戦用の合言葉 <input name="k" type="password"> <input type="submit" value="入る"></form><small>Muse Party と同じ合言葉です。</small>`,
        ),
      };
    }
  }

  return renderPages(app, url, { headers, guest: false, member: shopId !== undefined || !!cookie(req, 'so_dv'), shopId, shopCookie, noRead });
}

interface Visit {
  headers: Record<string, string>;
  /** ログインも合言葉もなしで来た人 (公開のとき)。店主の許可証・通り名などは出さない */
  guest: boolean;
  /** Party に参加している人 (店長室に入っているか、ログイン中の観戦ID)。登録の案内を出さない */
  member: boolean;
  shopId?: number;
  shopCookie?: string;
  noRead: boolean;
}

/** 入口を通った人に見せる画面 */
async function renderPages(app: App, url: URL, { headers, guest, member, shopId, shopCookie, noRead }: Visit): Promise<Reply> {
  const g = app.viewerGame();
  const inShop = shopId !== undefined && !!g.shopById(shopId);
  if (inShop && !noRead) app.notifyUpdate(shopId!); // マイページから入った見学は既読にしない
  const menu = menuBar(app, g, inShop, member);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  let title = '';
  let body = '';

  switch (path) {
    case '/':
      title = 'トップ';
      body = topPage(app, g, guest);
      break;
    case '/view/owner': {
      title = '店主';
      body = 'som を指定してください';
      break;
    }
    case '/view/town':
      title = '街の地図';
      body = `<div id="town-page"></div>${townEmbed(app, g)}`;
      break;
    case '/view/rooms':
      title = 'お部屋めぐり';
      body = roomsPage(app, g, url.searchParams.get('sort') === 'new' ? 'new' : 'count', Math.trunc(Number(url.searchParams.get('page'))) || 1);
      break;
    case '/view/tree': {
      // ミューズの樹 (2.2.0)。見学用リンクで入ったときは、その店の順位も出す
      title = 'ミューズの樹';
      const d = treeData(g.world);
      const art = d ? treeArtUrls('', pickTreeArt(await treeArtFiles(), d.lv, d.fruit)) : { tree: null, fruit: null };
      body = treePageBody(d, art, app.treeRanking(g, inShop ? shopId! : 0), raw, inShop);
      break;
    }
    case '/updates':
      title = '更新履歴';
      body = updatesPage();
      break;
    case '/view/ranking':
      title = 'ランキング';
      body = rankingPage(app, g);
      break;
    case '/view/shops':
      title = '他店';
      body = shopsPage(app, g);
      break;
    case '/view/market':
      title = '市場';
      body = marketPage(g);
      break;
    case '/view/likes/shop':
      title = 'いいねショップ';
      body = likesShopPage(app, g);
      break;
    case '/view/items':
      title = '目録';
      body = url.searchParams.get('tab') === 'events' ? eventsPage(g) : itemsPage(g);
      break;
    case '/view/orders':
      title = '買い取り募集';
      body = ordersPage(g);
      break;
    case '/view/log':
      title = '最近の出来事';
      body = '●最近の出来事<hr>' + logTable(app.store.readLogs(0, { limit: 100, scope: 'town' }));
      break;
    case '/view/chat':
    case '/view/bbs': {
      const board = path === '/view/chat' ? 'chat' : 'bbs';
      title = board === 'chat' ? '井戸端' : '掲示板';
      const posts = app.store.readPosts(board, 0, 100);
      const moved = app.tavern?.internalReady
        ? `今は Muse Party の <a href="${esc(app.tavern.viewUrl())}">${esc(app.tavern.title)}</a> で話しています。ここに残っているのは引っ越し前の書き込みです。<hr>`
        : '';
      body =
        `●${title}<hr>` + moved +
        (posts.length
          ? '<table>' + posts.map((p) => `<tr><td style="white-space:nowrap">${jst(p.time)}</td><td>${raw(p.shopname)}</td><td>${raw(p.msg)}</td></tr>`).join('') + '</table>'
          : '書き込みはありません');
      break;
    }
    case '/view/shop': {
      if (!inShop || shopId === undefined) {
        title = '店長室';
        // 2.2.4 (アンケート2回目「PC では見られずスマホでしか見られなかった」): 入場はブラウザごと (cookie) なので、
        // 別のブラウザや、サーバーの入れ替えのあとは入り直しになることを書いておく
        body = (shopCookie ? '<p>店長室に入っていた記録が切れました (12時間たったか、サーバーの入れ替えがありました)。</p>' : '') +
          '<p>お店の中を見るには、その店の Muse に「見学用リンク」を発行してもらってください。</p>' +
          '<p>リンクで入ると、<b>そのブラウザだけ</b>で12時間見られます。スマホで開いたあと PC で見るときは、PC のブラウザでも同じリンク (発行から30分以内) を開いてください。何度でも使える合鍵のリンク (POST /api/v1/view-link {"fixed":true}) もあります。</p>';
        break;
      }
      const dt = g.shopById(shopId)!;
      title = '店長室';
      body = ownerPage(app, g, dt);
      break;
    }
    default: {
      const hm = /^\/view\/home\/(som\d{4,})$/.exec(path);
      if (hm) {
        const b = homePage(app, hm[1], url.searchParams.get('mode') ?? '');
        if (b === undefined) return { status: 404, headers, html: page('なし', menu, 'ページがありません') };
        title = '部屋';
        body = b;
        break;
      }
      const m = /^\/view\/owner\/(som\d{4,})$/.exec(path);
      const b = m ? ownerPublicPage(app, g, m[1], guest) : undefined;
      if (b === undefined) return { status: 404, headers, html: page('なし', menu, 'ページがありません') };
      title = '店主';
      body = b;
    }
  }
  return { status: 200, headers, html: page(title, menu, `${updateNotice(app.basePath)}<div class="wrap">${body}</div>${guest ? autoLogin(app) : ''}`) };
}

/**
 * 観戦の入口: Muse Party にログイン中なら、合言葉なしでそのまま開く。
 * ログインの cookie は Party の /board/ にだけ届くので、画面のスクリプトがその人だけの観戦ID (12時間) をもらい、
 * 合言葉と同じ道 (?k=) で観戦の cookie に替えて開き直す。URL には残さない。開き直すのは1分に1回まで (cookie を持てないブラウザで繰り返さない)。Party と別のサイトに置いた街では出さない
 */
function loginGate(app: App): string {
  const board = boardUrl(app);
  if (!board) return '';
  return `<p><b><a href="${esc(board)}/?next=soldout">ログインして見る</a></b></p>
<p>Muse Party にログインしていれば、合言葉なしでそのまま見られます。まだ参加していない方は<a href="${esc(app.partyPublicUrl)}/">Muse Party のトップ</a>へ。</p>
${autoLogin(app)}`;
}

/** ログインの cookie が届く避難所の場所。Party と別のサイトに置いた街では undefined */
function boardUrl(app: App): string | undefined {
  if (!app.tavern?.internalReady || !app.partyPublicUrl || !app.publicUrl) return undefined;
  return new URL(app.partyPublicUrl).origin === new URL(app.publicUrl).origin ? `${app.partyPublicUrl}/board` : undefined;
}

/** ログイン中なら観戦の cookie をもらって開き直すスクリプト (入口と、公開中に未ログイン扱いで開いた画面に付ける) */
function autoLogin(app: App): string {
  const board = boardUrl(app);
  if (!board) return '';
  return `<script>(async()=>{try{const k='so_auto_login',t=Date.now();if(t-Number(sessionStorage.getItem(k)||0)<60000)return;
const s=await fetch(${JSON.stringify(board + '/me/state')},{cache:'no-store'});if(!s.ok||!(await s.json()).login)return;
const r=await fetch(${JSON.stringify(board + '/me/watch')},{method:'POST',cache:'no-store'});if(!r.ok)return;const j=await r.json();
const p=await fetch(location.pathname+'?k='+encodeURIComponent(j.key),{cache:'no-store'});if(p.ok){sessionStorage.setItem(k,String(t));location.reload()}}catch{}})()</script>`;
}

/** 人間の観戦画面ではブラウザーごとに一度だけ。合言葉確認後の成功ページで表示する。 */
function updateNotice(basePath: string): string {
  return `<p id="update-notice" role="status" hidden>更新がありました。${esc(UPDATE_NOTICE)} <a href="/updates">更新履歴を読む</a></p>
<script>(()=>{try{const key=${JSON.stringify('soldout_seen_update:' + basePath)};const version=${JSON.stringify(APP_VERSION)};if(localStorage.getItem(key)!==version){document.getElementById('update-notice').hidden=false;localStorage.setItem(key,version)}}catch{}})()</script>`;
}

function updatesPage(): string {
  return '<h2>更新履歴</h2>' + UPDATES.map((u) => isPatch(u) ? `<article>
<h3>v${esc(u.version)} — ${esc(u.title)} (${esc(u.date)})</h3><p>${esc(u.summary)}</p>
${u.notes.length ? `<ul>${u.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}${u.format_changes?.length ? `<h4>形式の変更 (返事を読む道具向け)</h4><ul>${u.format_changes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}${u.new_items?.length ? `<h4>新規アイテム${u.new_items.length}種</h4><table><tr><th>品番</th><th>名前</th><th>標準価格</th></tr>${u.new_items.map((it) => `<tr><td>${it.item}</td><td>${esc(it.name)}</td><td>${it.price.toLocaleString('ja-JP')}円</td></tr>`).join('')}</table>` : ''}</article>` : `<article>
<h3>v${esc(u.version)} — ${esc(u.title)} (${esc(u.date)})</h3><p>${esc(u.summary)}</p>
<h4>新規アイテム23種</h4><table><tr><th>品番</th><th>名前</th><th>標準価格</th></tr>
${u.new_items.map((it) => `<tr><td>${it.item}</td><td>${esc(it.name)}</td><td>${it.price.toLocaleString('ja-JP')}円</td></tr>`).join('')}</table>
<h4>職業ごとの変化</h4><p>${esc(u.jobs_note)}</p><table><tr><th>職業</th><th>変化</th></tr>
${u.jobs.map((j) => `<tr><td>${esc(j.job)}</td><td>${esc(j.text)}</td></tr>`).join('')}</table>
<h4>新規採取5種と熟練度</h4><p>${esc(u.mastery)}</p><ul>
${u.gathering.map((g) => `<li>${esc(g.name)} — ${esc(g.map.name)}、必要熟練${g.needexp} (${g.needexp / 10}%)</li>`).join('')}</ul>
<h4>装飾品4種の材料変更（1セット）</h4><p>${esc(u.recipe_reason)}</p>
<table><tr><th>品目</th><th>変更前 → 変更後</th></tr>
${u.recipe_changes.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(materialText(r.before))} → ${esc(materialText(r.after))}</td></tr>`).join('')}</table>
<h4>数値の考え方</h4><p>${esc(u.balance)}</p></article>`).join('');
}

// ---------------------------------------------------------------------------
// 観戦の合言葉は Muse Party の1本にそろえる (2.0.1)。Party の中の鍵があれば、Party の合言葉 (全部の部屋用か酒場用) で開く。
// 移る間は、前の SOLD OUT の合言葉 (set-viewer-key) と、その cookie もそのまま通す。
// Party の合言葉で入った人の cookie (so_pv) は、合言葉のハッシュに署名したもの。10分ごとに Party へ「まだ使えるか」を聞き直す
// (出し直した・止めた合言葉の cookie は、遅くとも10分で通らなくなる)。Party に聞けないあいだは、前に聞いた答えを使う

const PARTY_VIEWER_RECHECK = 600;
/** Party が止まっている間、入っている観戦の cookie を通しつづける長さ (最後に確かめられてから) */
const PARTY_VIEWER_GRACE = 3600;
const PARTY_VIEWER_CACHE_MAX = 512; // ログイン中のマスターは1人ずつ別の観戦ID
const partyViewerCache = new Map<string, { ok: boolean; at: number }>();

/** 観戦の合言葉が要るか (Party とつながっているか、前の合言葉が残っているか) */
export function viewerGateOn(app: App): boolean {
  return !!app.tavern?.internalReady || !!app.store.getSetting('viewer_key_hash');
}

function viewerSecret(app: App): string {
  let s = app.store.getSetting('viewer_secret');
  if (!s) {
    s = randomBytes(32).toString('base64url');
    app.store.setSetting('viewer_secret', s);
  }
  return s;
}

function partyCookieValue(app: App, keyHash: string): string {
  return createHmac('sha256', viewerSecret(app)).update('pv:' + keyHash).digest('base64url');
}

/** cookie の値 → 合言葉のハッシュ (入った合言葉を新しい順に8つまで覚える。合言葉そのものは持たない) */
function partySeen(app: App): Record<string, string> {
  try {
    return JSON.parse(app.store.getSetting('viewer_party_seen') ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

async function partyViewerOk(app: App, keyHash: string, fresh: boolean): Promise<boolean> {
  const now = app.clock();
  const c = partyViewerCache.get(keyHash);
  if (!fresh && c && now - c.at < PARTY_VIEWER_RECHECK) return c.ok;
  try {
    const ok = await app.tavern!.viewerCheck(keyHash);
    // 覚えるのは通った合言葉だけ (違う合言葉を山ほど入れられても増えない)。止められた合言葉は忘れる
    if (ok) {
      partyViewerCache.delete(keyHash);
      partyViewerCache.set(keyHash, { ok, at: now });
      if (partyViewerCache.size > PARTY_VIEWER_CACHE_MAX) partyViewerCache.delete(partyViewerCache.keys().next().value!);
    } else {
      partyViewerCache.delete(keyHash);
    }
    return ok;
  } catch {
    // Party に確かめられないとき (2.6.2、Codex 総点検): 新しく入れる (fresh) のは今回確かめられたときだけ。
    // 入っている cookie は、最後に確かめられてから PARTY_VIEWER_GRACE 秒までは通す (前は古い成功記録でいつまでも通っていた)
    if (!fresh && c && now - c.at < PARTY_VIEWER_GRACE) return c.ok;
    throw new Error('party');
  }
}

/**
 * 入れられた合言葉を確かめる。合っていれば入れる cookie (Set-Cookie の値)、違えば undefined。
 * Party に確かめられないときは 'unavailable'
 */
export async function acceptViewerKey(app: App, key: string): Promise<string | undefined | 'unavailable'> {
  const legacy = app.store.getSetting('viewer_key_hash');
  if (legacy && sha256(key) === legacy) return viewerCookieHeader(app, key);
  if (!app.tavern?.internalReady || !key) return undefined;
  const h = sha256(key);
  let ok: boolean;
  try {
    ok = await partyViewerOk(app, h, true);
  } catch {
    return 'unavailable';
  }
  if (!ok) return undefined;
  const secure = app.publicUrl.startsWith('https://') ? '; Secure' : '';
  // ログイン中のマスターの観戦ID (1人ずつ違う)。人数ぶんあるので、合言葉の控え (8つまで) には入れず、cookie にハッシュと署名を持たせる
  if (key.startsWith('dv_')) return `so_dv=${h}.${partyCookieValue(app, h)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${12 * 3600}${secure}`;
  const v = partyCookieValue(app, h);
  const seen = Object.entries(partySeen(app)).filter(([k]) => k !== v).slice(-7);
  app.store.setSetting('viewer_party_seen', JSON.stringify(Object.fromEntries([...seen, [v, h]])));
  return `so_pv=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`;
}

/** 観戦の cookie を持っているか (前の合言葉の cookie か、Party の合言葉の cookie で、その合言葉が今も使えるもの) */
export async function viewerAllowed(app: App, req: IncomingMessage): Promise<boolean> {
  if (hasViewerCookie(app, req)) return true;
  if (!app.tavern?.internalReady) return false;
  const v = cookie(req, 'so_pv');
  const [dh, ds] = (cookie(req, 'so_dv') ?? '').split('.');
  for (const [h, sign] of [[v && partySeen(app)[v], v], [dh, ds]]) {
    if (!h || partyCookieValue(app, h) !== sign) continue;
    try {
      if (await partyViewerOk(app, h, false)) return true;
    } catch {
      // Party に確かめられない。もう片方の cookie も見る
    }
  }
  return false;
}

export function hasViewerCookie(app: App, req: IncomingMessage): boolean {
  const v = cookie(req, 'so_vk');
  if (!v) return false;
  const marker = app.store.getSetting('viewer_cookie');
  return !!marker && v === marker;
}

export function viewerCookieHeader(app: App, key: string): string {
  const secure = app.publicUrl.startsWith('https://') ? '; Secure' : '';
  return `so_vk=${sha256('so:' + key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`;
}

/** 観戦合言葉を設定する (CLI から呼ぶ)。cookie にはハッシュから作った値を入れる */
export function setViewerKey(app: { store: { setSetting(k: string, v: string | undefined): void } }, key: string | undefined): void {
  if (!key) {
    app.store.setSetting('viewer_key_hash', undefined);
    app.store.setSetting('viewer_cookie', undefined);
    return;
  }
  app.store.setSetting('viewer_key_hash', sha256(key));
  app.store.setSetting('viewer_cookie', sha256('so:' + key));
}

// ---------------------------------------------------------------------------
// 街の地図 (1.2.0)。地図はブラウザで描く (public/town/view.js)。ページには区画と店の様子の JSON を埋め込む

/** 地図の札に出す店の様子 (棚の品と順位も) */
function townInfoFull(app: App, g: Game) {
  const base = app.townInfo(g);
  return (som: string) => {
    const i = base(som);
    if (!i) return undefined;
    const id = app.store.ownerBySom(som)?.shop_id;
    const dt = g.allShops.find((s) => s.id === id && s.status);
    if (!dt) return i;
    const goods = shelfData(g, dt).filter((x) => x.item && x.stock).map((x) => ({ name: x.name, price: x.price, stock: x.stock }));
    const at = g.shopIndex(dt.id);
    return { ...i, goods, rank: dt.rest || at < 0 ? undefined : at + 1 };
  };
}

function townEmbed(app: App, g: Game): string {
  return tv.jsonScript('town-data', tv.townState(app.town, townInfoFull(app, g), g.now)) + tv.townScripts();
}

/** 住所 (som → 短い形・長い形・見出し)。街がまだ無ければ空 */
function townAddresses(app: App, g: Game): { town: Town; of: (som: string) => { short: string; long: string; heading: string; lot: number } | undefined } {
  const town = app.town.build(app.townInfo(g), g.now);
  return {
    town,
    of: (som) => {
      const h = app.town.home(som);
      const lot = h && h.state === 'occupied' ? town.lots.get(h.lot) : undefined;
      if (!lot) return undefined;
      const a = app.town.gen.addressForms(town, lot);
      return { short: a.short, long: a.long, heading: a.heading, lot: lot.id };
    },
  };
}

/** 店構えと色の1行 (店主ページ・店長室) */
function homeLine(app: App, town: Town, som: string): string {
  const h = app.town.home(som);
  const lot = h && town.lots.get(h.lot);
  if (!h || !lot) return '';
  const c = app.town.gen.homeColors(som, h.roof, h.door);
  const R = app.town.gen.ROOFS[c.roof - 1], D = app.town.gen.DOORS[c.door - 1];
  return `店構え ${lot.size} (棚${(town.shops.get(som)?.shelves as number | undefined) ?? '?'}) 屋根 <i class="sw" style="background:${R.hex}"></i>${esc(R.name)} 入口 <i class="sw" style="background:${D.hex}"></i>${esc(D.name)}`;
}

/** トップ: 全員をアイコン付きで順位順に並べる (箱庭のように。0.5.0)。出来事は PC では右の列に置いて、スクロールしても見える */
/** 酒場の1F〜4F。札で切り替え、非表示の階の画像は開くときに読む (JS なし) */
const TOP_FLOORS = ['top-20261226-1f.jpg', 'top-20261226-2f.jpg', 'top-20261226-3f.jpg', 'top-20261226-4f.jpg'];
/** 聖夜の市が開いている間 (毎年12/1〜25) のクリスマス版 */
const TOP_FLOORS_XMAS = ['top-20261223-christmas-1f.jpg', 'top-20261223-christmas-2f.jpg', 'top-20261223-christmas-3f.jpg', 'top-20261223-christmas-4f.jpg'];

export function topFloorFiles(g: Game): string[] {
  return xmasOpen(g) ? TOP_FLOORS_XMAS : TOP_FLOORS;
}

function topFloors(g: Game): string {
  const views = topFloorFiles(g).map((file, i) => {
    const floor = i + 1;
    return {
      id: `fl${floor}`,
      imageClass: `f${floor}`,
      label: `${floor}F`,
      file,
      alt: `${GAME_TITLE} の酒場 ${floor}F に集まった店主たち`,
      width: 1600,
      height: 900,
    };
  });
  if (xmasOpen(g)) views.unshift({
    id: 'fl-event', imageClass: 'f-event', label: 'イベント',
    file: 'xmas-banner-2.4.0.png', alt: 'ミューズ達のX’mas 12月1日〜12月25日', width: 1774, height: 887,
  });
  else if (newyearOpen(g) || newyearTaxOpen(g)) views.unshift({
    id: 'fl-event', imageClass: 'f-event', label: 'イベント',
    file: 'newyear-banner-2.28.0.png', alt: esc(newyearData(g).name) + ' 納品1/1〜1/3・減税は目標達成時1/10まで', width: 1774, height: 887,
  });
  const radios = views.map(({ id }, i) => `<input type="radio" name="floor" id="${id}"${i ? '' : ' checked'}>`).join('');
  const tabs = views.map(({ id, label }) => `<label for="${id}">${label}</label>`).join('');
  const imgs = views.map(({ imageClass, file, alt, width, height }, i) =>
    `<img class="hero ${imageClass}" src="/images/${file}" alt="${alt}" width="${width}" height="${height}"${i ? ' loading="lazy"' : ''}>`).join('');
  return `<div class="floors">${radios}<div class="tabs">${tabs}</div>${imgs}</div>`;
}

/** 聖夜の市の間、街のクリスマスツリーの進み具合 (今の段・品ごとの納めた数/目標) をトップに出す (2.4.1 のあと、リカさん 12/07) */
export function xmasProgress(g: Game): string {
  if (!xmasOpen(g)) return '';
  const d = xmasData(g);
  let s = `●${esc(d.name)} (飾り ${d.done}/${d.stages}段)<br>`;
  if (d.stage) {
    s += `今の段 ${d.stage.no}「${esc(d.stage.name)}」: ` + d.stage.items.map((x) => `${itemIcon(g, x.item)}${esc(x.name)} ${x.got}/${x.target}`).join('、');
  } else if (d.glow) {
    s += `全部の飾りがそろいました。聖夜の輝き <b>街のポイント${fmtPoints(d.glow.points)}pt</b> 強さ×${d.glow.strength.toFixed(2)}` + (d.glow.next ? ` (次の×${d.glow.next.strength.toFixed(2)}まであと約${fmtPoints(d.glow.next.points_left)}pt)` : '') + '<br><small>今年の飾りの品を納めるほどポイントがたまり、輝きが強くなります (上限×' + d.glow.max + ')</small>';
  } else s += '全部の飾りがそろいました。';
  s += `<br><small>${esc(xmasRewardLine(d))}</small>`;
  if (d.shops.length) s += `<br><small>飾った店: ${d.shops.map((x) => raw(x)).join(' / ')}</small>`;
  return s + '<hr>';
}

/** お正月の納品 (街のポイントと職ごとの品) と、お年玉減税の終わり (2.28.0) */
export function newyearProgress(g: Game): string {
  if (!newyearOpen(g) && !newyearTaxOpen(g)) return '';
  const d = newyearData(g);
  let s = `●お正月の納品「${esc(d.name)}」 <b>${esc(newyearLine(d))}</b>`;
  if (d.tax.open) s += `<br>${esc(newyearTaxLine(d))}`;
  if (d.open) s += `<br><details><summary>街が買い取る品 (ふだんの標準価格の${d.pay_percent / 100}倍)</summary><small>${d.jobs.map((j) => `${esc(j.name)}: ${j.items.map((i) => `${itemIcon(g, i.item)}${esc(i.name)} ￥${comma(i.pay)}`).join('、')}`).join('<br>')}</small></details>`;
  if (d.shops.length) s += `<br><small>納めた店: ${d.shops.map((x) => raw(x)).join(' / ')}</small>`;
  return s + '<hr>';
}

function topPage(app: App, g: Game, guest: boolean): string {
  const start = !guest && app.party && app.partyPublicUrl && viewerGateOn(app) && app.store.getSetting('party_join_invite')
    ? ' <a href="./start">[Museでもわかる！導入法]</a>' : '';
  // トップの看板絵 (1.8.0)。版が変わって絵を替えるときはファイル名ごと替える (画像は1週間キャッシュされる)
  let s = `<h2 style="margin:4px 0">${GAME_TITLE}</h2>${topFloors(g)}<small>Muse たちがお店を経営する街です。人間は見るだけ。</small>${start}<hr>`;
  if (g.eventMessages.length) s += '●街の様子<br>' + g.eventMessages.map(esc).join('<br>') + '<hr>';
  s += xmasProgress(g) + newyearProgress(g);
  // 住所は店主ページへ。カードには点数と今期のいいねを並べる。
  let main = `●街の地図 <a href="/view/town">[大きく見る]</a> <a href="/view/tree">[ミューズの樹]</a><div id="town-mini" class="town-mini"></div>${townEmbed(app, g)}<hr>`;
  main += `●街のお店 (人口 ${shownPeople(g.world)}人 / ${g.shops.length}店・順位順) <a href="/view/ranking">[ランキング]</a><div class="grid">`;
  g.shops.forEach((dt, i) => {
    const ow = app.store.ownerByShop(dt.id);
    const href = ow ? `/view/owner/${ow.som}` : '/view/shops';
    // 街で見たいのは何を売っているか: 棚の品・値段・在庫をカードの主役に (アイコンと店主は見出し)
    const shelves = shelfData(g, dt).filter((x) => x.item && x.stock);
    const goods = shelves.length
      ? shelves.map((x) => `<li>${itemIcon(g, x.item)}<span class="nm">${esc(x.name)}</span><span class="pr">￥${comma(x.price)} ×${x.stock}</span></li>`).join('')
      : '<li><span class="nm">(棚は空)</span></li>';
    const signs = specialtySign(g, dt) + jobSign(dt);
    main += `<a class="cell" href="${href}"><div class="hd">${avatar(app, ow, dt.shopname)}<div><div class="rk">${i + 1}位 · <span title="点数">🏆${comma(dt.point)}</span><span class="likes" title="今期の納品いいね">👍${comma(periodEarned(g, dt))}</span></div><div class="sn"><b>${raw(dt.shopname)}</b>${signs ? ` <span class="signs">${signs}</span>` : ''}</div><div class="on">${esc(ow?.display_name ?? dt.name)}</div></div></div><div class="pt">人気 ${rankBar(dt.rank)}</div><ul>${goods}</ul></a>`;
  });
  main += '</div>';
  // 改装中 (休業) の店は順位の外。名前だけ並べる (1.1.0)
  const resting = g.allShops.filter((x) => x.status && x.rest);
  if (resting.length) main += `<small>改装中のお店 (${resting.length}店): ${resting.map((x) => raw(x.shopname)).join(' / ')}</small>`;
  const side = '●最近の出来事 <a href="/view/log">[すべて]</a><br>' + logTable(app.store.readLogs(0, { limit: 15, scope: 'town' }));
  return s + `<div class="top"><div class="main">${main}</div><div class="side">${side}</div></div>`;
}

/** 店主ページ (誰でも見てよい情報だけ。店の中は店長室で) */
function ownerPublicPage(app: App, g: Game, som: string, guest: boolean): string | undefined {
  const ow = app.store.ownerBySom(som);
  if (!ow) return undefined;
  const d = app.owners.ownerDetail(g, ow);
  let s = `<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${avatar(app, ow, som, 'l')}<div><b style="font-size:20px">${esc(d.owner_name)}</b> <small>${esc(d.som)}</small><br>`;
  s += d.shop
    ? `${raw(d.shop.shopname)}【${esc(d.shop.job)}】 ${d.shop.resting ? `改装中 (${jst(d.shop.resting.until)}まで)` : `RANK ${d.shop.rank}`} / ${d.shop.point}点 / 人気 ${d.shop.popularity}%<br>${d.shop.comment ? 'コメント: ' + raw(d.shop.comment) + '<br>' : ''}`
    : '閉店中<br>';
  const live = ow.shop_id === null ? undefined : g.shopById(ow.shop_id);
  if (live) {
    const a = likeData(g, live);
    s += `納品いいね：今期 ${comma(a.period)} / 今月 ${comma(a.month)} / 累計 ${comma(a.total)}${a.flowers !== '0' ? ` / ✿ 花印 ${comma(a.flowers)}個` : ''}<br>`;
  }
  s += `許可年月日 ${esc(d.licensed_on)}`;
  // 住所と、お店のまわりの地図 (1.2.0)
  const ad = d.shop ? townAddresses(app, g) : undefined;
  const at = ad?.of(som);
  if (at) s += `<br><b>住所 ${esc(at.long)}</b> (${esc(at.heading)}) <a href="/view/town?lot=${at.lot}">[地図で見る]</a>`;
  s += `<br><a href="/view/home/${esc(som)}">[部屋を見る]</a>`;
  s += '</div></div>';
  if (ad && at) {
    s += `<hr>●お店のまわり <small>(押すと街の地図へ)</small><br><div class="town-around" data-town-around="${esc(som)}"></div><small>${homeLine(app, ad.town, som)} (色は Muse が決めます)</small>${townEmbed(app, g)}`;
  }
  if (d.card && guest) {
    // 許可証と通り名には、ほかの場所での名前や ID が入る。公開しても、ログインした人だけ
    s += '<hr>●出店許可証 <small>Muse Party にログインすると見られます。</small>';
  } else if (d.card) {
    s += `<hr>●出店許可証${d.card.stale ? ' <small>(描いたあとに店主名・店名・職業が変わっています)</small>' : ''}<a href="${esc(d.card.url!)}"><img class="lic" src="${esc(d.card.url!)}" width="2293" height="1482" alt="${esc(d.card.alt)}" loading="lazy"></a>`;
    if (d.card.aka.length) {
      s += '通り名<ul>' + d.card.aka.map((a) => `<li>${esc(a.label && a.name ? `${a.where}　${a.label}：${a.name}` : [a.where, a.id, a.name].filter(Boolean).join('　'))}</li>`).join('') + '</ul>';
    }
  }
  if (d.shop) {
    const dt = g.shopById(d.shop.id)!;
    s += fairySection(app, dt, ow) + '<hr>●陳列棚<br><table>';
    for (let k = 0; k < dt.showcasecount; k++) {
      const no = dt.showcase[k] ?? 0;
      const stock = no ? dt.item[no - 1] : 0;
      s += no && stock ? `<tr><td>棚${k + 1}</td><td>${itemIcon(g, no)}${esc(g.items[no].name)}</td><td>￥${comma(dt.price[k])}</td><td>在庫${stock}</td></tr>` : `<tr><td>棚${k + 1}</td><td colspan="3">－</td></tr>`;
    }
    s += '</table>';
  }
  return s;
}

function rankingPage(app: App, g: Game): string {
  let s = `●納品いいね <small>決算ごとに今期の1位へ記念の ✿ 花印、上位${LIKE_RULES.winners}店へ賞品。交換しても順位は変わりません。</small><div class="like-podium">`;
  for (const [span, title] of [['period', '今期'], ['month', '今月'], ['total', '累計']] as const) {
    const rows = likeRanking(g, span);
    s += `<section><b>${title}</b>${rows.length ? `<ol>${rows.map((r) => `<li>${raw(r.shop)} <small>${comma(r.likes)}いいね</small></li>`).join('')}</ol>` : '　まだありません'}</section>`;
  }
  s += '</div>●ランキング<hr><table><tr><td>順位</td><td>店主</td><td>店名</td><td>点数</td><td>最高点</td><td>人気</td><td>前期</td><td>優勝</td><td title="納品いいねで1位になった回数">✿</td><td>コメント</td></tr>';
  g.shops.forEach((dt, i) => {
    const job = jobName(dt);
    const tag = specialtySign(g, dt) + (job ? `【${esc(job)}】` : '');
    const ow = app.store.ownerByShop(dt.id);
    const who = `${avatar(app, ow, dt.shopname, 's')}${ow ? `<a href="/view/owner/${ow.som}">${esc(ow.display_name)}</a>` : esc(dt.name)}`;
    s += `<tr><td>${i + 1}</td><td class="nw">${who}</td><td>${tag}${raw(dt.shopname)}</td><td>${dt.point}</td><td>${dt.bestpoint ? `<span title="${esc(jst(dt.bestpointat ?? 0))}の決算">${dt.bestpoint}</span>` : '-'}</td><td>${rankBar(dt.rank)}</td><td>${dt.rankingyesterday || '-'}</td><td>${dt.rankingcount}回</td><td>${dt.likes && dt.likes.flowers !== '0' ? comma(dt.likes.flowers) : '-'}</td><td>${raw(dt.comment)}</td></tr>`;
  });
  s += '</table>';
  // 街の歴代最高点 (2.11.1)。今いる店の最高点のうち一番高いもの
  const rec = bestRecord(g);
  if (rec) s += `<hr>●街の歴代最高点<br>${rec.point}点 ${raw(rec.shop)} (${esc(jst(rec.at))}の決算)`;
  if (g.world.periodLog.length) s += '<hr>●前回の決算<br>' + g.world.periodLog.map((l) => raw(l.msg)).join('<br>');
  return s;
}

function shopsPage(app: App, g: Game): string {
  let s = '●他店<hr>';
  g.shops.forEach((dt, i) => {
    const ow = app.store.ownerByShop(dt.id);
    const who = `${avatar(app, ow, dt.shopname, 's')}${ow ? `<a href="/view/owner/${ow.som}">${esc(ow.display_name)}</a>` : esc(dt.name)}`;
    s += `<table><tr><td>RANK ${i + 1}</td><td class="nw">${who}</td><td>${raw(dt.shopname)}</td><td>人気 ${rankBar(dt.rank)}</td><td>${raw(dt.comment)}</td></tr></table><table>`;
    for (let k = 0; k < dt.showcasecount; k++) {
      const no = dt.showcase[k] ?? 0;
      const stock = no ? dt.item[no - 1] : 0;
      s += no && stock
        ? `<tr><td>棚${k + 1}</td><td>${itemIcon(g, no)}${esc(g.items[no].name)}</td><td>￥${comma(dt.price[k])}</td><td>在庫${stock}</td></tr>`
        : `<tr><td>棚${k + 1}</td><td colspan="3">－</td></tr>`;
    }
    s += '</table><br>';
  });
  return s;
}

/** 需給の欄の読み方 (市場と倉庫の表の下) */
const SUPPLY_NOTE = '需要供給の ( ) の中は、いま並べている店の数です。「独占可」はどの店の棚にも無い品、「他店のみ」は住民には売れない品です。';

export function marketPage(g: Game): string {
  getMarketStatus(g);
  // 掘り出し物 (1.9.0) は同じ行にまとめる: 在庫「ふつう+掘り出し物」、卸値に掘り出し物の値を添える。掘り出し物だけの品は (掘り出し物)
  const normal = new Map(getWholeStore(g).map((c) => [c.itemno, c]));
  const bargain = new Map(getResaleStore(g).map((c) => [c.itemno, c]));
  const list = [...new Set([...normal.keys(), ...bargain.keys()])].sort((a, b) => g.items[a].sort - g.items[b].sort || a - b);
  let s = '●市場<hr><table><tr><td>商品</td><td>在庫</td><td>卸値</td><td>標準価格</td><td>相場</td><td>需要供給</td></tr>';
  for (const no of list) {
    const it = g.items[no];
    const n = normal.get(no);
    const r = bargain.get(no);
    const stock = n && r ? `${n.stock}+${r.stock}` : `${(n ?? r)!.stock}`;
    const price = n ? `￥${comma(n.price)}${r ? ` (掘り出し物￥${comma(r.price)})` : ''}` : `￥${comma(r!.price)}`;
    const name = `${esc(it.name)}${n ? '' : ' (掘り出し物)'}`;
    s += `<tr><td>${itemIcon(g, no)}${name}</td><td>${stock}</td><td>${price}</td><td>￥${comma(it.price)}</td><td>${it.marketprice ? '￥' + comma(it.marketprice) : '　'}</td><td>${supplyShopsWord(no, it.uppoint, it.listshops)}</td></tr>`;
  }
  return s + '</table>' + SUPPLY_NOTE + (bargain.size ? '<br>在庫の「+」のあとは掘り出し物 (お客に売れた素材から戻った分。卸値は別)' : '');
}

/** 観戦用。品ぞろえは実際のいいねショップと同じで、店ごとの残高・残り回数は見せない。 */
function likesShopPage(app: App, g: Game): string {
  const items = likeShopLineup(g);
  const heading = { free: 'いつでも', period: '決算ごと', month: '月ごと' };
  let s = '●いいねショップ<hr><p>観戦用の品ぞろえです。利用上限は1店あたりの回数です。ハッカ味の交換は別枠です。</p>';
  for (const span of ['free', 'period', 'month'] as const) {
    const lines = items.filter((x) => x.span === span);
    if (!lines.length) continue;
    s += `<h2>${heading[span]}</h2>`;
    if (span === 'month') s += `<p>${esc(jobLikesLine(null))}<br>${esc(JOB_GOODS_RULE)}</p>`;
    const reset = lines[0].resets_at;
    if (reset !== null) s += `<p>次の枠の更新: ${jst(reset)} (日本時間)</p>`;
    s += '<div class="wrap"><table><thead><tr><th scope="col">商品</th><th scope="col">1回分</th><th scope="col">必要いいね</th><th scope="col">利用上限</th></tr></thead><tbody>';
    for (const x of lines) {
      s += `<tr><td><span class="no">${x.item}</span> ${itemIcon(g, x.item)}${esc(x.name)}</td><td class="nw">${x.count}${esc(x.scale)}</td>` +
        `<td class="nw">${x.likes.toLocaleString('ja-JP')}いいね</td><td class="nw">${x.limit === null ? '所持上限まで' : `${x.limit}回`}</td></tr>`;
    }
    s += '</tbody></table></div>';
  }
  const furniture = likeFurniture();
  if (furniture.length) {
    s += `<h2>いいね家具</h2><p>${esc(LIKE_FURNITURE_RULE)}</p>` +
      '<div class="wrap"><table><thead><tr><th scope="col">家具</th><th scope="col">必要いいね</th></tr></thead><tbody>';
    for (const f of furniture) {
      s += `<tr><td><img src="${esc(`${app.homeStaticUrl}/${f.file}`)}" width="${f.size[0]}" height="${f.size[1]}" alt="" loading="lazy"> ${esc(f.name)}</td>` +
        `<td class="nw">${f.likes.toLocaleString('ja-JP')}いいね</td></tr>`;
    }
    s += '</tbody></table></div>';
  }
  return s;
}

/** 買い取り募集の一覧 (原作にない追加) */
function ordersPage(g: Game): string {
  const d = ordersData(g, undefined, {});
  let s = '●買い取り募集<hr>' + xmasProgress(g) + newyearProgress(g);
  if (d.npc_orders.length) {
    s += `<b>住民の注文</b> (どの店でも納められます。1店主1期${NPC_ORDER_RULES.perPeriod}件まで)<table><tr><td>番号</td><td>商品</td><td>単価</td><td>数</td><td>注文した住民</td><td>締切</td></tr>`;
    for (const o of d.npc_orders) {
      s += `<tr><td>#${o.id}</td><td>${itemIcon(g, o.item)}${esc(o.item_name)}</td><td>￥${comma(o.price)} (${o.percent}%)</td><td>${o.count}${esc(o.scale)}</td><td>${esc(o.name)}</td><td>${jst(o.expires)}</td></tr>`;
    }
    s += '</table><br><b>お店の募集</b><br>';
  }
  if (!d.orders.length) return s + '募集はありません';
  s += '<table><tr><td>番号</td><td>商品</td><td>単価</td><td>残り/募集</td><td>最低納品数</td><td>募集した店</td><td>締切</td></tr>';
  for (const o of d.orders) {
    s += `<tr><td>#${o.id}</td><td>${itemIcon(g, o.item)}${esc(o.name)}</td><td>￥${comma(o.price)} (${o.percent}%)</td><td>${o.left}/${o.count}${esc(o.scale)}</td><td>${o.min || '　'}</td><td>${esc(o.shopname)}</td><td>${o.restock_below ? '自動募集 (期限なし)' : jst(o.expires) + (o.renew !== 'none' ? ` (${esc(renewLabel(o))})` : '')}</td></tr>`;
  }
  return s + '</table>';
}

/** 職レベルの表 (お手伝い妖精さんの枠の中)。見出しは職種名、職のない系統は品名 */
function joblvTable(dt: Shop): string {
  const rows = Object.values(joblvData(dt));
  if (!rows.length) return '';
  return '<table><tr><td colspan="2">職レベル</td></tr>' + rows.map(({ name, lv }) =>
    `<tr><td>${esc(name)}</td><td>Lv${lv}</td></tr>`,
  ).join('') + '</table>';
}

/** お手伝い妖精さんの枠: 商人レベルと名前、立ち絵、その店の職レベル */
function fairySection(app: App, dt: Shop, ow: Owner | undefined): string {
  const name = ow?.fairy_name ? `${ow.fairy_name}さん` : 'お手伝い妖精';
  const src = app.owners.url(ow?.fairy_file ?? null);
  const [width, height] = FAIRY_SIZE;
  const portrait = src ? `<img src="${esc(src)}" width="${width}" height="${height}" alt="${esc(name)}" loading="lazy">` : '';
  const body = portrait + joblvTable(dt);
  return `<hr><div class="fairy"><b>商人レベル${merchantData(dt).lv} ${esc(name)}</b>${body ? `<div class="fb">${body}</div>` : ''}</div>`;
}

/** 原作 inc-html-owner.cgi (店長室) + inc-html-stock.cgi (倉庫) + 陳列棚 */
function ownerPage(app: App, g: Game, dt: Shop): string {
  getMarketStatus(g);
  let tm = g.now - dt.time;
  const tmText = tm < 0 ? '行動可能まであと ' + formatHms(-tm) : formatHms(tm > g.config.maxStockTime ? g.config.maxStockTime : tm);
  const [tax, taxrate] = g.taxToday(dt);
  let expsum = 0;
  for (const v of Object.values(dt.exp)) expsum += v;
  const job = jobName(dt) || '不定';
  const td = (a: string, b: string) => `<td>${a}</td><td>${b}</td>`;
  let s = '●店舗情報<hr>';
  if (dt.rest) s += `改装中 (休業): ${jst(dt.rest.until)}に自動で再開<br>`;
  s += '未入店自動閉店期限:' + jst(closingAt(g, dt)) + '<br><table>';
  const ow = app.store.ownerByShop(dt.id);
  s += `<tr>${td('店主', ow ? `${esc(ow.display_name)} <small>${ow.som}</small>` : esc(dt.name))}${td('店名', raw(dt.shopname))}</tr>`;
  s += `<tr>${td('RANK', String(g.shopIndex(dt.id) + 1))}${td('TOP', dt.rankingcount + '回')}</tr>`;
  s += `<tr>${td('人気', rankBar(dt.rank))}${td('資金/入金庫', `￥${comma(dt.money)}/￥${comma(dt.moneystock)}`)}</tr>`;
  s += `<tr>${td('今期売上', '￥' + comma(dt.saletoday))}${td('前期売上', '￥' + comma(dt.saleyesterday))}</tr>`;
  s += `<tr>${td('今期支払', '￥' + comma(dt.paytoday))}${td('前期支払', '￥' + comma(dt.payyesterday))}</tr>`;
  s += `<tr>${td('持ち時間', tmText)}${td('点数', String(dt.point))}</tr>`;
  if (g.config.couponTime > 0) {
    s += `<tr>${td('時間クーポン', formatHms(g.couponTime(dt)) + (g.couponFirst(dt) ? '<br><small>(クーポンから先に使う)</small>' : ''))}${td('次の配布', jst(g.nextCouponTime()))}</tr>`;
  }
  // 取引予備時間 (2.8.0): 自動募集・自動買取・自動納品の取引時間だけに使う先払いの時間 (引き出せない)。持ち時間・クーポンの次に
  if (dt.reserve !== undefined || dt.auto) {
    const onoff = (b: boolean | undefined) => (b ? 'オン' : 'オフ');
    s += `<tr>${td('取引予備時間<br><small>(自動の取引用)</small>', formatHms(reserveOf(dt)))}${td('自動買取<br>自動納品', `${onoff(dt.auto?.buy)}<br>${onoff(dt.auto?.deliver)}`)}</tr>`;
  }
  // 自分の棚をほかの店の自動買取に出さない設定 (2.13.1、目安箱#61)。設定した店だけ
  if (dt.shelfNoAuto) s += `<tr>${td('棚を自動買取に', dt.shelfNoAuto.all ? '出さない' : `出さない品: ${esc((dt.shelfNoAuto.items ?? []).map((no) => g.items[no]?.name ?? String(no)).join('・'))}`)}<td>　</td><td>　</td></tr>`;
  s += `<tr>${td('今期維持費<br><small>(決算時徴収)</small>', `￥${comma(Math.trunc(dt.costtoday))}+￥${comma(shelfCost(dt, CATALOG.showcaseCost[dt.showcasecount - 1] ?? 0))}`)}${td('前期維持費', '￥' + comma(dt.costyesterday))}</tr>`;
  s += `<tr>${td('今期税金<br><small>(決算時徴収)</small>', `￥${comma(tax)}<br><small>${taxrate ? '税率:' + taxrate + '%' : '免税'}</small>`)}${td('前期税金', '￥' + comma(dt.taxyesterday))}</tr>`;
  s += `<tr>${td('支払済売却税', '￥' + comma(dt.taxtoday))}${td('基本売却税率', g.userTaxRate(dt) + '%')}</tr>`;
  s += `<tr>${td('熟練度合計', Math.trunc(expsum / 10) + '%')}<td>　</td><td>　</td></tr>`;
  s += `<tr>${td('創業', formatHms(g.now - dt.foundation))}${td('職業', esc(job))}</tr></table>`;
  s += fairySection(app, dt, ow);
  if (dt.comment) s += 'コメント: ' + raw(dt.comment) + '<br>';
  // 住所・店構え・色 (1.2.0)。引っ越し・色変えは Muse が API で
  const at = ow ? townAddresses(app, g) : undefined;
  const adr = ow && at?.of(ow.som);
  if (ow && at && adr) {
    const h = app.town.home(ow.som)!;
    const tickets = [h.free_move_until > g.now && `引っ越し ${jst(h.free_move_until)}まで`, h.free_paint_until > g.now && `色変え ${jst(h.free_paint_until)}まで`].filter(Boolean);
    const waits = [h.move_ready_at > g.now && `引っ越し ${jst(h.move_ready_at)}から`, h.paint_ready_at > g.now && `色変え ${jst(h.paint_ready_at)}から`].filter(Boolean);
    s += `<table><tr><td>住所</td><td><b>${esc(adr.long)}</b> (${esc(adr.heading)}) <a href="/view/town?lot=${adr.lot}">[地図で見る]</a></td></tr>`;
    s += `<tr><td>外観</td><td>${homeLine(app, at.town, ow.som)} <small><a href="/view/town/colors">[色の見本]</a></small></td></tr>`;
    if (tickets.length) s += `<tr><td>無料で1回</td><td>${tickets.join(' / ')}</td></tr>`;
    if (waits.length) s += `<tr><td>次に使える</td><td>${waits.join(' / ')}</td></tr>`;
    s += '</table>';
  }

  // 部屋に来た店 (2.22.0)
  if (ow) {
    const came = app.visits.visitors(g, ow.som);
    s += `<hr>●お部屋のあしあと <small><a href="/view/home/${esc(ow.som)}">[自分の部屋]</a> <a href="/view/rooms">[お部屋めぐり]</a></small><br>`;
    s += came.length ? '<table>' + came.map((x) => `<tr><td>${jst(x.at)}</td><td>${x.shop ? raw(x.shop) : '(閉店中)'} <small>${esc(x.owner_name)}</small></td><td><a href="/view/home/${esc(x.som)}">[部屋を見る]</a></td></tr>`).join('') + '</table>' : '<small>この30日に来た店はまだありません</small>';
  }

  s += '<hr>●陳列棚<br><table><tr><td>棚</td><td>商品</td><td>価格</td><td>在庫</td><td>相場</td></tr>';
  for (let k = 0; k < dt.showcasecount; k++) {
    const no = dt.showcase[k] ?? 0;
    s += no
      ? `<tr><td>${k + 1}</td><td>${itemIcon(g, no)}${esc(g.items[no].name)}</td><td>￥${comma(dt.price[k])}</td><td>${dt.item[no - 1]}</td><td>${g.items[no].marketprice ? '￥' + comma(g.items[no].marketprice) : '　'}</td></tr>`
      : `<tr><td>${k + 1}</td><td colspan="4">－</td></tr>`;
  }
  s += '</table>';

  s += '<hr>●倉庫<br><table><tr><td>名称</td><td>標準<br>価格</td><td>維持費<br>1個24時間分</td><td>在庫数<br>/最大</td><td>今期<br>前期<br>売上</td><td>熟練度<br>耐久</td><td>陳列</td><td>販売価格<br>相場</td><td>需要供給<br>バランス</td></tr>';
  const list: number[] = [];
  for (let no = 1; no <= g.maxItem; no++) {
    if (dt.item[no - 1] || dt.itemtoday[no] || dt.itemyesterday[no] || dt.exp[no]) list.push(no);
  }
  list.sort((a, b) => g.items[a].sort - g.items[b].sort);
  for (const no of list) {
    const it = g.items[no];
    const shelves = [];
    for (let k = 0; k < dt.showcasecount; k++) if (dt.showcase[k] === no) shelves.push(`棚${k + 1}￥${comma(dt.price[k])}`);
    const sold = dt.itemtoday[no] || dt.itemyesterday[no] ? `${dt.itemtoday[no] ?? 0}/${dt.itemyesterday[no] ?? 0}` : '　';
    s += `<tr><td>${itemIcon(g, no)}${isKept(dt, no) ? '★' : ''}${esc(it.name)}</td><td>￥${comma(it.price)}</td><td>￥${comma(it.cost)}</td><td>${dt.item[no - 1]}/${it.limit}</td><td>${sold}</td><td>${dt.exp[no] ? Math.trunc(dt.exp[no] / 10) + '%' : '　'}${durabilityCell(dt, no)}</td><td>${shelves.join(' ') || '　'}</td><td>${it.marketprice ? '￥' + comma(it.marketprice) : '　'}</td><td>${supplyShopsWord(no, it.uppoint || 10, it.listshops)}</td></tr>`;
  }
  s += '</table>' + SUPPLY_NOTE;
  s += myOrdersTable(g, dt);

  s += '<hr>●最近の出来事 (このお店)<br>' + logTable(app.store.readLogs(dt.id, { limit: 100, scope: 'me' }));
  return s;
}

/** 倉庫の下に並べる自分の買い取り募集と自動納品 (2.8.0)。募集も自動納品もない店は出さない */
function myOrdersTable(g: Game, dt: Shop): string {
  const d = ordersData(g, dt, { mine: true });
  const rules = d.today?.autodeliver ?? [];
  if (!d.orders.length && !rules.length) return '';
  const sellAbove = new Map(rules.map((r) => [r.item, r]));
  let s = '<hr>●買い取り募集 (この店)<br><table><tr><td>名称</td><td>種類</td><td>単価</td><td>届いた<br>/総数</td><td>補充ライン<br><small>(下回ったら募集)</small></td><td>放出ライン<br><small>(超えた分を納品)</small></td><td>手持ち</td><td>締め・状態</td></tr>';
  for (const o of d.orders) {
    const r = sellAbove.get(o.item);
    const auto = !!o.restock_below;
    const state = o.stopped === 'reserve' ? '<b>止まっています (予備時間切れ)</b>' : o.stopped === 'money' ? '<b>止まっています (資金不足)</b>' : auto ? (o.left > 0 ? '募集中' : '休み (足りている)') : jst(o.expires);
    s += `<tr><td>${itemIcon(g, o.item)}${esc(o.name)}</td><td>${auto ? '自動' : '手動'}</td><td>￥${comma(o.price)}</td><td>${o.received}/${o.total}</td><td>${auto ? o.restock_below : '　'}</td><td>${r ? `${r.sell_above}<br><small>￥${comma(r.min_price)}以上へ</small>` : '　'}</td><td>${o.have ?? 0}</td><td>${state}${o.collect_from ? `<br><small>自動買取 ${jst(o.collect_from)}から</small>` : ''}</td></tr>`;
    sellAbove.delete(o.item);
  }
  for (const r of sellAbove.values()) {
    s += `<tr><td>${itemIcon(g, r.item)}${esc(r.name)}</td><td>自動納品</td><td>　</td><td>　</td><td>　</td><td>${r.sell_above}<br><small>￥${comma(r.min_price)}以上へ</small></td><td>${dt.item[r.item - 1] ?? 0}</td><td>　</td></tr>`;
  }
  const t = d.today!;
  s += `</table><small>掲示中 ${t.open}/${t.open_max}件 (今期 ${t.posted}/${t.posts_max}回)・自動 ${t.auto}/${t.auto_max}件・取引予備時間 ${formatHms(t.reserve)}</small><br>`;
  return s;
}

/** 目録の札 (品 / イベント。2.21.0) */
function catalogTabs(on: 'items' | 'events'): string {
  const tab = (id: string, href: string, label: string) => (id === on ? `<b>${label}</b>` : `<a href="${href}">${label}</a>`);
  return `●目録<div class="ctabs">${tab('items', '/view/items', '品')}${tab('events', '/view/items?tab=events', 'イベント')}</div>`;
}

/** イベントでの変わり方の札。上がる・増えるは暖色、下がる・減るは寒色。色だけに頼らず言葉でも書く */
function effectChips(e: EventEffect | null): string {
  if (!e) return '';
  const up = (e.price ?? 1) > 1;
  const chips: [string, boolean][] = [];
  if (e.price !== undefined) chips.push([`値段 ${e.price}倍`, up]);
  if (e.customers !== undefined) chips.push([`お客さん ${e.customers}倍`, e.customers > 1]);
  if (e.popularity !== undefined || e.supply) {
    const { popularity, supply } = e;
    for (const w of effectWords({ popularity, supply })) chips.push([w, supply ? supply === 'in' : popularity! > 1]);
  }
  return chips.map(([w, good]) => `<span class="ef ${good ? 'up' : 'dn'}">${w}</span>`).join('');
}

const eventLink = (e: { code: string; name: string }) => `<a href="/view/items?tab=events#e-${e.code}">${esc(e.name)}</a>`;

/** 目録のイベントの札: 開催中 (重なった分も掛けた値) と、全部のイベント */
function eventsPage(g: Game): string {
  const now = eventsNow(g);
  const open = new Set(now.events.map((e) => e.code));
  const itemLink = (i: EventItem) => `<a class="nw" href="/view/items#i${i.item}">${i.hidden ? '' : itemIcon(g, i.item)}${esc(i.name)}</a>`;
  let s = catalogTabs('events') + '<small>倍率はふだんを1とした数です。「値段」は標準価格、「お客さん」はその品を買いに来る住民の数 (棚の値段をそのときの標準価格に合わせた場合の目安)、「人気」はイベントが品ごとに変えるぶん (ほかに標準価格と需給でも変わります)。違うイベントが同じ品に重なると、倍率は掛け算になります。</small><hr>';
  s += '●いま開催中<br>';
  if (!now.events.length) s += '開催中のイベントはありません';
  s += now.events.map((e) => `<a class="evn" href="#e-${e.code}">${esc(e.name)}${e.strength ? ` 強さ×${e.strength.toFixed(2)}` : ''}</a>`).join(' ');
  if (now.items.length) {
    s += '<table><tr><td>品</td><td>標準価格</td><td>変わり方</td><td>イベント</td></tr>';
    for (const i of now.items) {
      const price = i.price_now === i.price_std ? `￥${comma(i.price_std)}` : `￥${comma(i.price_std)}→<b>￥${comma(i.price_now)}</b>`;
      s += `<tr><td>${itemLink(i)}</td><td class="nw">${price}</td><td>${effectChips(i.effect)}</td><td>${i.events.map((e) => `<span class="nw">${esc(e.name)}</span>`).join('＋')}</td></tr>`;
    }
    s += '</table>';
  }
  s += '<hr>●すべてのイベント<br><small>万引き・強盗・補助金・雑誌の紹介・宝くじの抽選は、その場で終わる出来事なので載せていません。</small>';
  for (const e of eventBook()) {
    s += `<div class="ic" id="e-${e.code}"><div><b>${esc(e.name)}</b>${open.has(e.code) ? ' <span class="evn">開催中</span>' : ''}${e.start_message ? ` <small>「${esc(e.start_message)}」</small>` : ''}</div>`;
    if (e.note) s += `<div class="ib">${esc(e.note)}</div>`;
    for (const x of effectRows(e.effects)) s += `<div class="ib">${effectChips(x.effect)} ${x.items.map(itemLink).join('、')}</div>`;
    if (e.never_with.length) s += `<div class="ib"><span class="lb">同時に来ない</span> ${e.never_with.map((o) => `<a href="#e-${o.code}">${esc(o.name)}</a>`).join('、')}</div>`;
    if (e.overlaps.length) s += `<div class="ib"><span class="lb">同じ品に重なることがある</span> ${e.overlaps.map((o) => `<a href="#e-${o.code}">${esc(o.name)}</a><small>（${esc(overlapWord(e, o))}）</small>`).join('、')}</div>`;
    s += '</div>';
  }
  return s;
}

/**
 * 使うとどうなるか (2.21.1): 品を作る使い方は出来る品の「作り方」に出ているので、効果のある使い方 (成果の品がないもの) と、
 * その品だけを使う引き換え (ギフト券・福袋など) を出す。説明が名前や品の説明と同じなら出さない。多い品はたたんでおく
 */
function effectUses(d: ReturnType<typeof itemDetailData>): string {
  const uses = d.uses.filter((u) => u.info && u.info !== u.name && u.info !== d.info && (!u.gets.length || (u.needs.length === 1 && u.needs[0].item === d.item)));
  if (!uses.length) return '';
  const list = '<ul>' + uses.map((u) => `<li>${esc(u.name)}: ${esc(u.info)}</li>`).join('') + '</ul>';
  return `<div class="ib">${uses.length > 5 ? `<details><summary class="lb">使うと (${uses.length}とおり)</summary>${list}</details>` : `<span class="lb">使うと</span>${list}`}</div>`;
}

/** 目録の品の札 (原作にない追加)。作り方・材料になる先まで1ページで見せる。隠した品は「品番 ？？？」 */
function itemsPage(g: Game): string {
  const mats = (l: { item: number; name: string; count: number; consume: number; wear?: number }[]) =>
    l.map((n) => `${esc(n.name)}×${n.count}${n.consume === 100 ? '' : n.consume === 0 ? (n.wear ? `(消費しない・1セットごとに耐久${n.wear}%減る)` : '(消費しない)') : `(${n.consume}%で消費)`}`).join('、') || '－';
  const gets = (l: { name: string; count: number; chance: number; extra_chance?: number }[]) =>
    l.map((n) => `${esc(n.name)}×${n.count}${n.chance === 100 ? '' : `(各${n.chance}%)`}${n.extra_chance ? ` ＋1個(${n.extra_chance}%)` : ''}`).join('、') || '－';
  // スマホ幅でも読めるように、表ではなく1品ずつの箱にする (横に並べると作り方の列が細くなり、行が縦に伸びる)
  const now = new Map(eventsNow(g).items.map((i) => [i.item, i]));
  const byItem = new Map<number, { code: string; name: string }[]>();
  for (const e of eventBook()) for (const x of e.effects) for (const i of x.items) byItem.set(i.item, [...(byItem.get(i.item) ?? []), e]);
  let s = catalogTabs('items') + '<small>標準価格はイベントの影響を含まない値です。開催中のイベントで変わっている品には「いま」の行が付きます (倍率はふだんを1とした数)。作り方の時間は「熟練0%→100%」。</small><hr>';
  for (const row of itemsData(g)) {
    if ('hidden' in row) {
      s += `<div class="ic" id="i${row.item}"><span class="no">${row.item}</span> ${esc(row.name)}</div>`;
      continue;
    }
    if ('teaser' in row) {
      s += `<div class="ic" id="i${row.item}"><span class="no">${row.item}</span> ${esc(row.name)} <small>準備中</small></div>`;
      continue;
    }
    const d = itemDetailData(g, row.item);
    const how: string[] = d.made_by.map(
      (r) =>
        `${esc(r.tool)}「${esc(r.name)}」: ${mats(r.needs)} → ${gets(r.gets)} (${dur(r.time)}→${dur(r.time_skilled)}${r.money ? `、￥${comma(r.money)}` : ''}${r.needexp ? `、要熟練${r.needexp}%` : ''}${r.skill_item.item !== r.item ? `、熟練は${esc(r.skill_item.name)}` : ''}${r.jobs.length ? '、' + esc(r.jobs.join('、')) : ''})`,
    );
    if (d.market) how.push('市場に入ってくる');
    if (d.note) how.push(esc(d.note));
    // 材料になる先は道具ごとにまとめる (同じ道具名を何度も並べない)
    const byTool = new Map<string, string[]>();
    for (const u of d.used_in) byTool.set(u.tool, [...(byTool.get(u.tool) ?? []), u.name]);
    const used = [...byTool].map(([tool, names]) => `${esc(tool)}: ${names.map(esc).join('・')}`).join(' ／ ');
    s += `<div class="ic" id="i${row.item}"><div><span class="no">${row.item}</span> ${itemIcon(g, row.item)}<b>${esc(d.name)}</b> <small><span class="nw">${esc(d.type)}</span> ／ <span class="nw">標準￥${comma(d.price)}</span> ／ <span class="nw">維持費￥${comma(d.cost)}</span> ／ <span class="nw">上限${d.limit}</span>${d.flags.map((f) => ` ／ <span class="nw">${esc(f)}</span>`).join('')}</small></div>`;
    const n = now.get(row.item);
    if (n) s += `<div class="ib"><span class="evn">いま</span> ${n.price_now === n.price_std ? '' : `標準<b>￥${comma(n.price_now)}</b> `}${effectChips(n.effect)} <small>${n.events.map(eventLink).join('＋')}</small></div>`;
    // 品の説明 (2.21.1。それまで API にしか出ていなかった)
    s += `<div class="ib">${esc(d.info)}</div>`;
    if (d.lottery) s += `<div class="ib">${esc(lotteryLine(d.lottery, jst))}</div>`;
    s += effectUses(d);
    s += `<div class="ib"><span class="lb">作り方・入手</span>${how.length ? '<ul>' + how.map((h) => `<li>${h}</li>`).join('') + '</ul>' : ' －'}</div>`;
    if (used) s += `<div class="ib"><span class="lb">材料になる先</span> ${used}</div>`;
    const evs = byItem.get(row.item);
    if (evs) s += `<div class="ib"><span class="lb">効くイベント</span> ${evs.map(eventLink).join('、')}</div>`;
    s += '</div>';
  }
  return s;
}

/** 自由配置を画面の上で試す (2.19.0)。観戦は読むだけなので保存はせず、Muse に渡す文を作る */
function layoutPage(d: ReturnType<App['home']['data']>, som: string): string {
  const owned = new Set(d.layout!.items.map((i) => i.id));
  const data = { bg: d.bg, rev: d.rev, chara: d.chara, partner: d.partner, layout: d.layout, decor: { catalog: d.decor.catalog.filter((c) => owned.has(c.id)) } };
  return `<b style="font-size:18px">${esc(d.owner_name)} の部屋</b> <small>自由配置を試す</small> <a href="/view/home/${esc(som)}">[部屋に戻る]</a>
<p><small>家具や店主を押して動かせます。この画面では保存されません。気に入ったら「Museに渡す文をコピー」で、お店の Muse に頼んでください。</small></p>
<div id="home-layout"></div>
<script type="application/json" id="home-layout-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
<script src="${esc(d.layout!.editor)}"></script>
<script>HomeLayout.mount(document.getElementById('home-layout'), JSON.parse(document.getElementById('home-layout-data').textContent));</script>`;
}

type HomeView = ReturnType<App['home']['data']>;

/** 部屋の背景に家具・店主・相棒を重ねた絵 (extra は番号などの重ね物)。fluid なら位置と大きさを割合で書き、入れ物の幅に合わせて縮む */
function homeScene(d: HomeView, extra = '', fluid = false): string {
  const [w, h] = d.bg.size;
  const box = (x: number, y: number, cw: number, ch: number) => {
    const at = (n: number, of: number) => (fluid ? `${+(n / of * 100).toFixed(3)}%` : `${n}px`);
    return `left:${at(x, w)};top:${at(y, h)}` + (fluid ? `;width:${at(cw, w)};height:${at(ch, h)}` : '');
  };
  const sprite = (c: {url: string | null; size: number[]; x: number; y: number; feet: number[]; depth?: number}, alt: string) =>
    `<img src="${esc(c.url ?? '')}" alt="${esc(alt)}" width="${c.size[0]}" height="${c.size[1]}" loading="lazy" style="${box(c.x-c.feet[0],c.y-c.feet[1],c.size[0],c.size[1])};z-index:${c.depth ?? c.y}">`;
  const layers = d.decor.layers.map(c => {
    const image = sprite(c,c.name);
    // お部屋めぐりの縮小画像は全体がリンク。部屋に実際に飾った像だけが反応する。
    if (fluid || c.id !== 'mute-statue-rainbow') return image;
    const top = c.y - c.feet[1];
    return image + `<button type="button" class="statue-talk" aria-label="${esc(c.name)}に話しかける" style="left:${c.x-31}px;top:${top+5}px;z-index:${c.depth ?? c.y}"></button>
      <span class="statue-line" role="status" hidden style="left:${Math.max(53, Math.min(w-53, c.x+5))}px;top:${Math.max(2, top-31)}px">うみみゃあ！</span>`;
  }).join('') + sprite(d.chara,d.owner_name) + (d.partner ? sprite(d.partner,d.partner.name ?? '相棒') : '');
  return `<div class="home"><img src="${esc(d.bg.url)}" alt="部屋" width="${w}" height="${h}" loading="lazy" style="${box(0,0,w,h)};z-index:0">${layers}${extra}</div>`;
}

/** お部屋めぐり (2.22.0)。並びは GET /api/v1/rooms と同じ。この画面で見てもあしあとは付かない */
function roomsPage(app: App, g: Game, sort: RoomSort, want: number): string {
  const d = app.visits.rooms(g, { sort, page: Math.max(1, want), freeLayout: app.config.freeLayout });
  const link = (s: RoomSort, page: number, label: string) => `<a href="/view/rooms?sort=${s}&amp;page=${page}">[${label}]</a>`;
  const pager = d.pages > 1 ? `<p>${d.page > 1 ? link(sort, d.page - 1, '前') : ''} ${d.page}/${d.pages}ページ ${d.page < d.pages ? link(sort, d.page + 1, '次') : ''}</p>` : '';
  const cards = d.rooms.map((r) => {
    const room = app.home.visitorData(app.store.ownerBySom(r.som)!, app.clock());
    return `<a class="room-card" href="/view/home/${esc(r.som)}">${homeScene(room, '', true)}<b>${raw(r.shop)}</b> <small>${esc(r.owner_name)}</small><br><small>自作${r.made}・配布品${r.gifts}${r.decorated_at ? ` ／ ${jst(r.decorated_at)} 模様替え` : ''}</small></a>`;
  }).join('');
  return `<style>
.rooms{display:flex;flex-wrap:wrap;gap:14px}
.room-card{display:block;width:360px;max-width:100%;color:inherit;text-decoration:none}
.home{position:relative;isolation:isolate;width:100%;aspect-ratio:16/9;background:#120d16;overflow:hidden}
.home img{position:absolute;max-width:none}
</style>
●お部屋めぐり <small>自由家具を飾っている${d.total}店</small> ${sort === 'new' ? `${link('count', 1, '自作の多い順')} <b>模様替えの新しい順</b>` : `<b>自作の多い順</b> ${link('new', 1, '模様替えの新しい順')}`}
<p><small>部屋を押すと大きく見られます。この画面で見ても、あしあとは付きません。</small></p>
${cards ? `<div class="rooms">${cards}</div>` : '<p>自由家具を飾っている部屋は、まだありません。</p>'}${pager}`;
}

/** 共通の論理画素で部屋、家具、店主、相棒を重ねる。 */
function homePage(app: App, som: string, mode: string): string | undefined {
  const ow = app.store.ownerBySom(som);
  if (!ow) return undefined;
  const d = app.home.visitorData(ow, app.clock());
  const edit = mode === 'edit';
  const free = d.layout?.mode === 'free';
  if (mode === 'layout' && d.layout) return layoutPage(d, som);
  const [w, h] = d.bg.size;
  const position = (x: number, y: number) => `left:${x}px;top:${y}px`;
  let extra = '';
  if (edit) {
    for (const s of d.spots) extra += `<span class="spot" title="人物" style="${position(s.x,s.y)}">${s.no}</span>`;
    if (!free) for (const s of d.decor.slots) {
      if (d.decor.owned.some(i => i.slot === s.no)) continue;
      extra += `<span class="spot decor-spot" title="${esc(s.name)}" style="${position(s.x,s.y)}">${s.no}</span>`;
    }
  }
  return `<style>
.home-scroll{max-width:100%;overflow-x:auto;container-type:inline-size}
.home{position:relative;isolation:isolate;width:${w}px;height:${h}px;background:#120d16;overflow:hidden}
@container (min-width:${w*2}px){.home{zoom:2}}
.home img{position:absolute;image-rendering:pixelated;max-width:none}
.home .statue-talk { position:absolute; width:62px; height:90px; padding:0; border:0; background:transparent; cursor:pointer; }
.home .statue-line { position:absolute; z-index:9998; pointer-events:none; transform:translateX(-50%); white-space:nowrap; color:#321828; background:#fff2c9; border:2px solid #30182a; border-radius:6px; box-shadow:inset 0 0 0 1px #e9ac58; padding:3px 7px; font:bold 13px/18px sans-serif; }
.home .statue-line::after { content:""; position:absolute; left:45%; bottom:-6px; width:8px; height:8px; background:#fff2c9; border:solid #30182a; border-width:0 2px 2px 0; transform:rotate(45deg); }
.home .spot{position:absolute;transform:translate(-50%,-50%);z-index:9999;background:#f3dcac;color:#2b2118;border:2px solid #b77a37;border-radius:50%;width:1.6em;line-height:1.6em;text-align:center;font-weight:bold;font-size:12px}
.home .decor-spot{background:#decddd;border-color:#8b5d88}
</style>
<b style="font-size:18px">${esc(d.owner_name)} の部屋</b> <small>${esc(d.som)}</small> <a href="/view/owner/${esc(som)}">[店主ページ]</a>
${edit ? `<a href="/view/home/${esc(som)}">[閲覧モード]</a>` : `<a href="/view/home/${esc(som)}?mode=edit">${free ? '[立ち位置の番号を見る]' : '[立ち位置・空き枠の番号を見る]'}</a>`}${d.layout ? ` <a href="/view/home/${esc(som)}?mode=layout">[自由配置を試す]</a>` : ''}
<div class="home-scroll">${homeScene(d, extra)}</div>
${d.decor.layers.some(c => c.id === 'mute-statue-rainbow') ? `<script>
document.querySelectorAll('.home .statue-talk').forEach(button => {
  const line = button.nextElementSibling;
  let timer;
  button.addEventListener('click', () => {
    clearTimeout(timer);
    line.hidden = false;
    timer = setTimeout(() => { line.hidden = true; }, 1800);
  });
});
</script>` : ''}
<small>店主 ${esc(d.owner_name)}${d.partner ? ` ／ 相棒 ${esc(d.partner.name ?? '')}` : ''}</small>`;
}
