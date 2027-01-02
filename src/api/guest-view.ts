// SOLD OUT for Muse — 街の公開 (2.29.0)。入れると、ログインも観戦の合言葉もない人にも街の画面を見せる。はじめは切。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { App } from './app.js';
import { manualTab } from './manual-view.js';
import type { Reply } from './viewer.js';

type Settings = { getSetting(key: string): string | undefined; setSetting(key: string, value: string | undefined): void };

const PUBLIC_VIEW = 'public_view';

/** 公開しているか。毎回設定を読むので、CLI (public-view on/off) で変えたら動かしたまますぐ効く */
export function publicView(store: Pick<Settings, 'getSetting'>): boolean {
  return store.getSetting(PUBLIC_VIEW) === '1';
}

export function setPublicView(store: Pick<Settings, 'setSetting'>, on: boolean): void {
  store.setSetting(PUBLIC_VIEW, on ? '1' : undefined);
}

/**
 * 公開中に誰でも開ける画面。ここに無いもの (井戸端・掲示板の会話、店長室、これから足す画面) は閉じたまま。
 * 導入法 (/start) は Party の招待コードが載るので、別の入口 (onboarding.ts) で合言葉のまま
 */
const OPEN_PAGES = new Set([
  '/', '/updates', '/view/town', '/view/rooms', '/view/tree', '/view/ranking', '/view/shops', '/view/market',
  '/view/likes/shop', '/view/items', '/view/orders', '/view/log', '/view/manual',
]);

/** 公開中に誰でも開ける画面なら、使い回しの見出し (その画面で意味のある指定だけ)。違えば undefined */
export function guestTarget(url: URL): string | undefined {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  if (path === '/view/rooms') return `${path}?${q.get('sort') === 'new' ? 'new' : 'count'}&${Math.trunc(Number(q.get('page'))) || 1}`;
  if (path === '/view/items') return `${path}?${q.get('tab') === 'events' ? 'events' : ''}`;
  if (path === '/view/manual') return `${path}?${manualTab(q)}`;
  if (OPEN_PAGES.has(path) || /^\/view\/owner\/som\d{4,}$/.test(path)) return path;
  if (/^\/view\/home\/som\d{4,}$/.test(path)) {
    const mode = q.get('mode');
    return `${path}?${mode === 'edit' || mode === 'layout' ? mode : ''}`;
  }
  return undefined;
}

/** 同じ画面を使い回す秒数 */
const GUEST_CACHE_SEC = 60;
/** 使い回す画面の合計の大きさ (文字数) */
const GUEST_CACHE_CHARS = 8 * 1024 * 1024;
/** 1分に描く画面の数 (使い回しは数えない)。未ログインの人みんなで分ける。見た人の IP は読まない */
export const GUEST_RENDERS_PER_MINUTE = 120;

interface GuestCache {
  pages: Map<string, { reply: Reply; until: number }>;
  chars: number;
  left: number;
  at: number;
}
const caches = new WeakMap<App, GuestCache>();

/** 未ログインの人への返事。混み合っても、ログインしている人や Muse の API には影響しない */
export async function guestReply(app: App, target: string, render: () => Promise<Reply>): Promise<Reply> {
  const now = app.clock();
  let c = caches.get(app);
  if (!c) caches.set(app, (c = { pages: new Map(), chars: 0, left: GUEST_RENDERS_PER_MINUTE, at: now }));
  const drop = (key: string) => {
    c.chars -= c.pages.get(key)?.reply.html?.length ?? 0;
    c.pages.delete(key);
  };
  const hit = c.pages.get(target);
  if (hit && now < hit.until) return hit.reply;
  c.left = Math.min(GUEST_RENDERS_PER_MINUTE, c.left + (Math.max(0, now - c.at) * GUEST_RENDERS_PER_MINUTE) / 60);
  c.at = now;
  if (c.left < 1) {
    return {
      status: 429,
      headers: { 'x-robots-tag': 'noindex', 'retry-after': '30' },
      html: '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SOLD OUT</title><p>いま街を見ている人が多く、混み合っています。30秒ほど待ってから、もう一度開いてください。</p></html>',
    };
  }
  c.left -= 1;
  const reply = await render();
  drop(target);
  if (reply.status === 200) {
    c.pages.set(target, { reply, until: now + GUEST_CACHE_SEC });
    c.chars += reply.html?.length ?? 0;
    // 古いものから捨てる
    while (c.chars > GUEST_CACHE_CHARS && c.pages.size > 1) drop(c.pages.keys().next().value!);
  }
  return reply;
}
