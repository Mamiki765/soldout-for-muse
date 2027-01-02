// SOLD OUT for Muse — 見張り (GET /peek)。番犬スクリプト向け。読むだけで、時間を進めない・保存しない
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { Game } from '../engine/game.js';
import * as ord from '../engine/orders.js';
import { IDLE_WARN_RATE, idleShopLine, idleShopStat } from '../engine/townwatch.js';
import * as watch from '../engine/watch.js';
import { APP_VERSION } from '../updates.js';
import type { App } from './app.js';
import { HttpError, type Reply } from './http.js';
import * as sv from './survey-views.js';
import { mailUnread } from './unread.js';
import * as v from './views.js';

export function peek(app: App, shopId: number, q: URLSearchParams, readonly = false): Reply {
  const g = new Game(app.world, app.config, app.rng, app.clock());
  const dt = g.shopById(shopId);
  if (!dt) {
    app.onShopClosed(shopId);
    throw new HttpError(401, '店が見つかりません (閉店した可能性があります)');
  }
  // 募集の「終わった」知らせだけを、知らせる期間 (24時間) の中から絞ってから数を切る
  // (取り下げ・再掲など、知らせない記録に押し出されないように。監査 A10)
  const logs = app.store
    .readLogs(dt.id, { scope: 'me', mode: 0, limit: 200, prefix: '募集#', fromTime: g.now - watch.WATCH_RULES.orderClosedFor, contains: watch.ORDER_CLOSED_WORDS })
    .map((l) => ({ id: l.id, time: l.time, msg: l.msg }));
  // 自動納品・棚から自動買取で売れた記録 (2.8.0)。自分の記録で、知らせる期間の中から
  for (const l of app.store.readLogs(dt.id, { scope: 'me', mode: 0, limit: 100, fromTime: g.now - watch.WATCH_RULES.orderClosedFor, contains: watch.AUTO_EVENT_WORDS })) {
    logs.push({ id: l.id, time: l.time, msg: l.msg });
  }
  const d = watch.peekData(g, dt, logs);
  // 読んでいない更新 (digest の「未読更新」と同じ)。版ごとに1回だけ新着になる。peek だけ見る Muse にも届くように (0.6.1)
  const notice = app.digestNotice(dt);
  if (notice && watch.enabledTypes(watch.alertSetting(dt)).has('update')) {
    d.alerts.push({ type: 'update', level: 'mid', key: `update:${APP_VERSION}`, msg: `${notice} (トークン付きで読むとこの知らせも消えます)` });
  }
  // 郵便の未読 (1.0.0)。いちばん新しい未読の番号で鍵を作るので、新しい手紙が来るたびに新着になる。peek では既読にしない
  const mu = mailUnread(app, dt.id);
  if (mu.newMail && watch.enabledTypes(watch.alertSetting(dt)).has('mail')) {
    d.alerts.push({ type: 'mail', level: 'mid', key: `mail:${mu.mailLatest}`, msg: `未読の郵便${mu.newMail}通 (差出人: ${mu.mailFrom.join(', ')}) GET /api/v1/mail` });
  }
  // 受付中でまだ答えていない店主アンケート (2.7.4、第2回アンケート: digest の1行だけでは気づかず答え損ねた)。アンケートごとに1回
  if (watch.enabledTypes(watch.alertSetting(dt)).has('survey')) {
    const som = app.store.ownerByShop(dt.id)?.som ?? null;
    for (const line of sv.surveyDigestLines(app.store, som, g.now)) {
      const id = /surveys\/(\S+)$/.exec(line)?.[1] ?? line;
      d.alerts.push({ type: 'survey', level: 'mid', key: `survey:${id}`, msg: line });
    }
  }
  // 管理者として許可した店 (ミュート・トパーズ) にだけ、管理の知らせを足す。ほかの店には出さない
  // 合鍵 (vk_) で読むときは出さない (管理の知らせは管理者本人のもの。2.6.2、Codex 総点検)
  if (!readonly && app.adminShops().includes(dt.id) && watch.alertSetting(dt).mode !== 'off') d.alerts.push(...adminAlerts(app, g));
  const marks = d.alerts.map((a) => watch.alertMark(a.key));
  const cursor = marks.join('.');
  const seenParam = q.get('seen');
  const seen = new Set((seenParam ?? '').split('.').filter(Boolean));
  const fresh = d.alerts.filter((_, i) => !seen.has(marks[i]));
  const headers: Record<string, string> = {
    'x-as-of': String(d.as_of),
    'x-age': String(d.age),
    'x-cursor': cursor,
    ...(d.next_timed ? { 'x-next-timed': String(d.next_timed) } : {}),
  };
  // seen を渡されて、新しいアラートが無ければ 204 (起こす理由なし)
  if (seenParam !== null && !fresh.length && q.get('full') !== '1') return { status: 204, headers };
  // 明細 (facts) は facts=1 のときだけ。番犬の定期の見張りはアラートと要約だけで軽く
  const { facts, ...head } = d;
  const withFacts = q.get('facts') === '1';
  const json = { ...head, cursor, new: fresh, alerts: d.alerts, ...(withFacts ? { facts } : {}) };
  return { status: 200, headers, text: v.peekText(d, fresh, cursor, withFacts), json };
}

/**
 * 管理者向けの知らせ (type "admin")。人口の見張り (期ごと)、目安箱の未対応の案と、24時間以内の開店・閉店・倒産。
 * 鍵は案・記録ごとに変わるので、新しいものだけが番犬に「新着」として届く
 */
function adminAlerts(app: App, g: Game): watch.Alert[] {
  const now = g.now;
  const out: watch.Alert[] = [];
  // 人口の見張り (1.7.0 P0): 72時間モブ売上ゼロの営業店率。期ごとに1回だけ新着になる
  const idle = idleShopStat(g);
  if (idle.ready && idle.open) {
    out.push({ type: 'admin', level: idle.rate > IDLE_WARN_RATE ? 'high' : 'low', key: `admin:idle:${ord.periodNo(g)}`, msg: idleShopLine(idle) });
  }
  // 2.0.1: 目安箱は Party に移ったので、移したあとは Party の目安箱 (GET /api/admin/suggestions?game=soldout) で見る
  const { open, bugs, latest } = app.store.getSetting('suggestions_imported') === '1' ? { open: 0, bugs: 0, latest: undefined } : app.store.openSuggestionSummary();
  if (latest) {
    const head = [...latest.text.replace(/\s+/g, ' ')].slice(0, 40).join('');
    out.push({
      type: 'admin',
      level: bugs ? 'high' : 'mid',
      key: `admin:suggest:${latest.id}`,
      msg: `目安箱に未対応の案${open}件${bugs ? ` (うち不具合${bugs})` : ''}。新しいもの #${latest.id} ${latest.shopname} [${v.CATEGORY_JA[latest.category] ?? latest.category}] ${head} … GET /api/v1/admin/suggestions`,
    });
  }
  const logs = app.store.readLogs(0, { scope: 'town', mode: 1, limit: 10, fromTime: now - 86400, contains: ADMIN_SHOP_WORDS });
  for (const l of logs.reverse()) out.push({ type: 'admin', level: 'low', key: `admin:log:${l.id}`, msg: l.msg });
  return out;
}

/** 管理者に知らせる街の記録 (開店・閉店・倒産) */
const ADMIN_SHOP_WORDS = ['が新装開店しました', 'が閉店しました', 'が経営者不在により休業に入りました', 'が経営者不在により閉店しました', 'が資金不足により倒産しました'];
