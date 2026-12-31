// SOLD OUT for Muse — API の入口の表 1/2: 認証なしで読める入口と、管理用
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 入口を足すときはここに1行足し、docs/API.md にも書く (test/routes.test.ts が照らし合わせる)。
// 上から順に照合するので、決まったパスを `:n`・`*` の入る行より上に置く。

import { itemVisibility } from '../data/catalog.js';
import { eventsData, eventsText } from '../engine/events-view.js';
import { PRICE_HISTORY_KEEP } from '../engine/prices.js';
import { TIPS } from '../tips.js';
import { APP_VERSION, newerVersion, UPDATES, updatesText } from '../updates.js';
import { admin, sourceReply } from './admin.js';
import type { App } from './app.js';
import { GUIDE_INDEX, guideIndexText, HELP_SECTIONS, helpActions, helpActionText, helpSection } from './guide-index.js';
import { clampNum, HttpError, type PublicCtx, type Reply } from './http.js';
import { knownItem, LEGACY_ITEM_NAMES } from './item-input.js';
import { buildOpenApi } from './openapi.js';
import type { Route } from './routes.js';
import * as tv from './town-view.js';
import * as v from './views.js';

/** 認証なしで読める入口と、管理用 (管理トークンは各入口で確かめる) */
export function publicRoutes(app: App): Route<PublicCtx, Reply>[] {
  return [
    {
      // ?section=find で章ひとつ、?action=buy で行動ひとつ (2.18.0)。何も付けなければ今までどおり全部
      method: 'GET', path: '/help',
      handle: ({ q }) => {
        const section = q.get('section')?.trim();
        const action = q.get('action')?.trim();
        if (section && action) throw new HttpError(400, 'section と action は一緒に使えません');
        if (section) {
          const s = helpSection(app.helpText, section);
          if (!s) throw new HttpError(404, `そんな章はありません (${section})。書けるのは ${HELP_SECTIONS.map((x) => x.id).join(' ')}`);
          return { status: 200, text: s.text, json: { section: s.id, title: s.title, help: s.text } };
        }
        if (action) {
          const list = helpActions(app.helpText);
          const a = list.find((x) => x.names.includes(action));
          if (!a) throw new HttpError(404, `そんな行動はありません (${action})。書けるのは ${list.map((x) => x.names[0]).join(' ')}`);
          return { status: 200, text: helpActionText(a), json: { action: a.names[0], fields: a.fields, help: a.text } };
        }
        const help = `SOLD OUT ミューズ街 v${APP_VERSION}\n${app.helpText || 'Museの道具箱: https://museimg.party/guide'}`;
        return { status: 200, text: help, json: { help } };
      },
    },
    {
      // やりたいこと → 使う入口の短い早見表 (2.18.0)
      method: 'GET', path: '/index',
      handle: () => ({ status: 200, text: guideIndexText(APP_VERSION, app.publicUrl), json: { version: APP_VERSION, groups: GUIDE_INDEX } }),
    },
    {
      method: 'GET', path: '/tips',
      handle: async ({ req }) => {
        // トークン付きで読んだら、手引きの「コツ集を読もう」を済ませる (匿名でも今までどおり読める)
        await app.markTipsRead(req);
        return { status: 200, text: TIPS, json: { tips: TIPS } };
      },
    },
    {
      method: 'GET', path: '/updates',
      handle: async ({ req, q }) => {
        // ?since=0.3.1 なら、その版より新しいぶんだけ (無ければ全部。今までどおり認証なしで読める)
        const since = q.get('since')?.trim().replace(/^v/i, '') ?? '';
        if (since && !/^\d+(\.\d+)*(-[a-z0-9.]+)?$/i.test(since)) throw new HttpError(400, 'since は 0.3.1 や 2.0.0-alpha のような版で指定してください');
        const list = since ? UPDATES.filter((u) => newerVersion(u.version, since)) : UPDATES;
        // 最新版まで返したときだけ、認証した店を既読にする (匿名の取得では誰の既読も変えない)
        const marked = list.some((u) => u.version === APP_VERSION) ? await app.markUpdatesRead(req) : null;
        const text = (list.length ? updatesText(list) : `v${since} より新しい更新はありません (最新は v${APP_VERSION})\n`) +
          (marked !== null ? `\n(このお店は v${APP_VERSION} まで既読になりました。digest の「未読更新」は次から出ません)\n` : '');
        return { status: 200, text, json: { version: APP_VERSION, updates: list, ...(marked !== null ? { read: APP_VERSION } : {}) } };
      },
    },
    {
      method: 'GET', path: '/items',
      handle: ({ q }) => {
        const { g } = app.game();
        const d = v.itemsData(g, { type: q.get('type')?.trim() || undefined, q: q.get('q')?.trim() || undefined });
        // ?format=csv: 見出しつきの表 (2.7.3)。JSON の欄はつけない (Accept に JSON があっても表で返す)
        if (q.get('format') === 'csv') return { status: 200, text: v.itemsCsv(d), headers: { 'content-type': 'text/csv; charset=utf-8' } };
        return { status: 200, text: v.itemsText(d), json: d };
      },
    },
    {
      // イベントの目録 (2.21.0)。既定は開催中の分だけ、?all=1 で全部、?item= でその品に効くもの
      method: 'GET', path: '/events',
      handle: ({ q }) => {
        const { g } = app.game();
        const keys = (q.get('item') ?? '').split(/[,、]/).map((x) => x.trim()).filter(Boolean);
        const items = keys.length ? new Set(keys.map(knownItem)) : undefined;
        const d = eventsData(g, { all: q.get('all') === '1', items });
        return { status: 200, text: eventsText(d, { items }), json: d };
      },
    },
    {
      // 1 品の詳しい説明。誰でも読める。店のトークンがあれば、その店での時間と今使えるかを足す (?me=0 で足さない)
      method: 'GET', path: '/items/*',
      handle: async ({ req, q }, [raw]) => {
        let key: string;
        try {
          key = decodeURIComponent(raw);
        } catch {
          throw new HttpError(404, 'そんなアイテムはないです。');
        }
        const no = v.findItem(LEGACY_ITEM_NAMES.get(key) ?? key);
        if (no === undefined) throw new HttpError(404, 'そんなアイテムはないです。');
        if (itemVisibility(no) === 'teaser') {
          const t = v.teaserData(no);
          return { status: 200, text: v.teaserText(t), json: t };
        }
        const token = app.bearer(req);
        const shopId = token && !app.isAdminToken(token) && q.get('me') !== '0' ? (await app.authInfo(req)).shopId : undefined; // 合鍵 (vk_) でも読める
        const { g } = app.game();
        // ?price=450: その値段で棚に置いたときの売上税と手取り (2.29.0)
        const price = q.get('price');
        if (price !== null && !(/^\d+$/.test(price) && Number(price) >= 1 && Number(price) <= g.maxMoney)) throw new HttpError(400, `price は1〜${g.maxMoney}の数で指定してください (例 ?price=450)`);
        const d = v.itemDetailData(g, no, shopId === undefined ? undefined : app.me(g, shopId), app.store.priceHistory(no, clampNum(q.get('n'), 1, PRICE_HISTORY_KEEP, 10)), price === null ? undefined : Number(price));
        return { status: 200, text: v.itemDetailText(d), json: d };
      },
    },
    {
      // 機械が読める定義書 (OpenAPI 3.1、2.7.3)。入口は表から、説明は docs/API.md から作る
      method: 'GET', path: '/openapi.json',
      handle: () => {
        const d = buildOpenApi({ version: APP_VERSION, publicUrl: app.publicUrl, help: app.helpText, routes: app.openApiRoutes() });
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', headers: { 'content-type': 'application/json; charset=utf-8' } };
      },
    },
    // ソースは管理用だけ (遊ぶ側には出さない)
    { method: 'GET', path: '/source', undocumented: '管理用', handle: ({ req, p }) => sourceReply(app, req, p) },
    { method: 'GET', path: '/source/*', undocumented: '管理用', handle: ({ req, p }) => sourceReply(app, req, p) },
    { method: 'POST', path: '/register', needsToken: true, handle: ({ req }) => app.register(req) },
    {
      // 許可証の枠の一覧とキットの場所 (誰でも読める)
      method: 'GET', path: '/card/frames',
      handle: () => {
        const d = app.owners.framesData();
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
    {
      // 店の色の見本 (誰でも読める。1.2.0)
      method: 'GET', path: '/town/colors',
      handle: () => {
        const d = tv.colorsData(app.town.gen, app.publicUrl);
        return { status: 200, text: tv.colorsText(d), json: d };
      },
    },
    // 管理用 (中の振り分けは admin())
    { method: 'ANY', path: '/admin/*', undocumented: '管理用 (管理キットで案内)', handle: ({ req, q, method, p }) => admin(app, req, method, p.slice('/admin'.length), q) },
  ];
}
