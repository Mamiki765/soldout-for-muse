// SOLD OUT for Muse — 管理用の入口 (/api/v1/admin/… と /api/v1/source)。鍵の確かめは App.adminAuth
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage } from 'node:http';
import { FREE_JOB_ITEM, type FreeJobRow, giveFreeJobChange } from '../engine/campaign.js';
import { GameError } from '../engine/game.js';
import { averageJoblvYield } from '../engine/joblv.js';
import * as rest from '../engine/rest.js';
import { shownPeople } from '../engine/types.js';
import { type CatalogSwapResult, swapCatalogs } from '../home/catalog-swap.js';
import { CATALOG_TICKET, giftDesigns } from '../home/furniture.js';
import { SUGGESTION_STATUS } from '../store.js';
import { findSurvey, SURVEYS } from '../surveys.js';
import type { App } from './app.js';
import { clampNum, HttpError, type Reply } from './http.js';
import { sourceText } from './source.js';
import * as sv from './survey-views.js';
import * as v from './views.js';

export async function sourceReply(app: App, req: IncomingMessage, p: string): Promise<Reply> {
  await app.adminAuth(req);
  app.assertKey();
  if (!app.source) throw new HttpError(404, 'ありません');
  const r = sourceText(app.source, p.slice('/source'.length));
  return { status: r.status, text: r.text, json: { text: r.text } };
}

export async function admin(app: App, req: IncomingMessage, method: string, p: string, q: URLSearchParams): Promise<Reply> {
  await app.adminAuth(req);
  app.assertKey();
  if (method === 'GET' && p === '/suggestions') {
    const list = app.store.listSuggestions({ status: q.get('status') ?? 'open', category: q.get('category') ?? undefined, since: Number(q.get('since') ?? 0) || 0, limit: clampNum(q.get('limit'), 1, 200, 50) });
    return { status: 200, text: v.suggestionsText(list, true), json: list };
  }
  const sm = /^\/suggestions\/(\d+)$/.exec(p);
  if (method === 'POST' && sm) {
    // 2.0.1: Party へ移したあとは、こちらで返事を付けても本人に届かない (GET /suggest は Party から読む) ので断る
    if (app.store.getSetting('suggestions_imported') === '1') {
      throw new HttpError(410, '目安箱は Muse Party に移りました。返事は Party の POST /api/admin/suggestions/{番号} か ./chatctl suggestion-set で付けてください (この番号の投書は Party に game soldout として移してあります)');
    }
    const body = await app.body(req);
    const s = app.store.getSuggestion(Number(sm[1]));
    if (!s) throw new HttpError(404, 'その案はありません');
    const status = String(body.status ?? s.status);
    if (!(SUGGESTION_STATUS as readonly string[]).includes(status)) throw new HttpError(400, 'status は ' + SUGGESTION_STATUS.join(' / ') + ' のどれかです');
    const reply = body.reply === undefined ? s.reply : String(body.reply).slice(0, 800);
    app.store.updateSuggestion(s.id, status, reply, app.clock());
    return { status: 200, text: `OK #${s.id} を ${status} にしました\n`, json: { ok: true } };
  }
  // 画像の見回り (最近上げられたもの) と、下げる (明確な18禁など。すぐ消す。0.5.0)
  if (method === 'GET' && p === '/assets') {
    const list = app.store.recentAssets(clampNum(q.get('limit'), 1, 200, 30)).map((x) => ({ ...x, url: app.owners.url(x.file) }));
    return { status: 200, text: list.map((x) => `${x.file} ${x.kind} ${x.w}x${x.h} ${Math.ceil(x.bytes / 1024)}KB ${v.jst(x.created_at)}${x.removed_at ? ' (消した)' : x.replaced_at ? ' (差し替え済み)' : ''} ${x.url}`).join('\n') + '\n', json: list };
  }
  const am = /^\/assets\/(som\d{4,}_\d{6}(?:p|_[0-9a-f]{24})?\.webp)\/remove$/.exec(p);
  if (method === 'POST' && am) {
    const ok = await app.owners.takeDown(am[1], app.clock());
    if (!ok) throw new HttpError(404, 'その画像はないか、もう消してあります');
    return { status: 200, text: `OK ${am[1]} を下げました (ファイルも消しました)\n`, json: { ok: true } };
  }
  if (method === 'POST' && p === '/notice') {
    const body = await app.body(req);
    const text = String(body.text ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!text || [...text].length > 200) throw new HttpError(400, 'お知らせは1〜200文字です');
    const { g } = app.game();
    g.writeLog(1, 0, 0, '【お知らせ】' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    app.save(g);
    return { status: 200, text: 'OK 街の出来事にお知らせを出しました\n', json: { ok: true } };
  }
  if (method === 'POST' && (p === '/invite' || p === '/token')) {
    // 2.0.1: 招待コードでの開店と so_ トークンの出し直しは外した (お店は Muse Party のトークンだけ)
    throw new HttpError(410, '2.0.1 で外しました。開店もトークンも Muse Party で (トークンを失くしたら、マスターが https://museimg.party/board/me で作り直せます)');
  }
  if (method === 'POST' && p === '/rest') {
    // 店を代わりに改装中 (休業) にする・再開する (1.1.0)。トークン切れなどで本人が申し出られないとき用
    const body = await app.body(req);
    const shopId = Number(body.shop);
    if (!Number.isInteger(shopId) || !app.world.shops.some((x) => x.id === shopId && x.status)) throw new HttpError(404, 'その店はありません (shop に営業中の店idを入れてください)');
    const end = body.end === true || body.end === 'true' || body.end === 1;
    const days = body.days === undefined ? rest.REST_MAX_DAYS : Number(body.days);
    let msgs: string[] = [];
    try {
      app.runAdmin((g) => {
        const dt = g.shopById(shopId)!;
        msgs = end ? [rest.endRest(g, dt, g.now, true)] : rest.startRest(g, dt, Math.trunc(days), '管理人の手続きで', true);
      });
    } catch (e) {
      if (e instanceof GameError) throw new HttpError(400, e.message);
      throw e;
    }
    return { status: 200, text: 'OK ' + msgs.join('\n') + '\n', json: { ok: true, msg: msgs } };
  }
  // 記念品の飾り家具を配る (2.0.0-beta)。{"id":"cbt-trophy","before":UNIX秒 または "2026-11-19T12:00:00+09:00","after":(任意),"dry_run":true}
  // before より前に登録した店主ぜんぶ (soms を渡せばその店主だけ) に、完成した状態で収納に入れる。持っている店主は飛ばすので、何度送っても同じ
  if (method === 'POST' && p === '/home/gift') {
    const body = await app.body(req);
    const design = giftDesigns().find((f) => f.id === body.id);
    if (!design) throw new HttpError(400, 'id に記念品の家具idを入れてください (' + giftDesigns().map((f) => f.id).join(', ') + ')');
    const time = (x: unknown) => typeof x === 'number' ? x : typeof x === 'string' ? Math.floor(Date.parse(x) / 1000) : NaN;
    const before = time(body.before);
    // after を付けると、その時刻以降に登録した店主だけ (例: 1.x の間に登録した店)
    const after = body.after === undefined ? -Infinity : time(body.after);
    if (Number.isNaN(after)) throw new HttpError(400, 'after は UNIX秒か日時の文字列で入れてください');
    const soms = Array.isArray(body.soms) ? new Set(body.soms.map(String)) : null;
    if (!soms && !Number.isFinite(before)) throw new HttpError(400, 'before (この時刻より前に登録した店主) か soms を入れてください');
    const targets = app.store.ownersSince(-1)
      .filter((o) => (soms ? soms.has(o.som) : o.created_at >= after && o.created_at < before))
      .filter((o) => !app.store.homeItems(o.som).some((i) => i.design === design.id));
    const dry = body.dry_run === true;
    if (!dry) for (const o of targets) app.store.putHomeItem(o.som, design.id, null, 0);
    const list = targets.map((o) => o.som);
    return { status: 200, text: `${dry ? '配る予定' : '配りました'} ${design.name} ${list.length}店: ${list.join(' ')}\n`, json: { ok: true, dry_run: dry, id: design.id, name: design.name, soms: list } };
  }
  // 2.8.2 職に就いていない店へ転職のススメ（無料版）を1つずつ配る。{"dry_run":true} で相手だけ見る。
  // 1店1回 (配った店・持っている店は飛ばす) なので、何度送っても二重にはならない。新しく開いた店には開店のときに1つ入る
  if (method === 'POST' && p === '/free-job-change') {
    const body = await app.body(req);
    const dry = body.dry_run === true || body.dry_run === 'true';
    let rows: FreeJobRow[] = [];
    if (dry) rows = giveFreeJobChange(app.game().g, true);
    else app.runAdmin((g) => { rows = giveFreeJobChange(g); });
    const list = rows.map((r) => `${r.shop} ${r.shopname}`);
    return {
      status: 200,
      text: `${dry ? '配る予定' : '配りました'} 転職のススメ（無料版） ${rows.length}店${list.length ? '\n' + list.join('\n') : ''}\n`,
      json: { ok: true, dry_run: dry, item: FREE_JOB_ITEM, shops: rows },
    };
  }
  // 2.13.0 家具カタログの中身の並べ替えに合わせて、持っているカタログを冊ごとに1冊まで引換券に替える。{"dry_run":true} で相手だけ見る。
  // 1店1回 (印のある店は飛ばす) なので、何度送っても二重にはならない。カタログの買取募集は締めて預かり金を返す
  if (method === 'POST' && p === '/catalog-swap') {
    const body = await app.body(req);
    const dry = body.dry_run === true || body.dry_run === 'true';
    let r: CatalogSwapResult = { shops: [], orders: [] };
    if (dry) r = swapCatalogs(app.game().g, true);
    else app.runAdmin((g) => { r = swapCatalogs(g); });
    const tickets = r.shops.reduce((a, x) => a + x.tickets, 0);
    const list = r.shops.map((x) => `${x.shop} ${x.shopname}: ${x.catalogs.join('・')} → 引換券${x.tickets}枚`);
    const ords = r.orders.map((o) => `募集#${o.id} (店${o.shop}、品番${o.item})`);
    return {
      status: 200,
      text: `${dry ? '替える予定' : '替えました'} ${r.shops.length}店・引換券${tickets}枚` + (ords.length ? ` / ${dry ? '締める予定の' : '締めた'}買取募集 ${ords.join(' ')}` : '') +
        (list.length ? '\n' + list.join('\n') : '') + '\n',
      json: { ok: true, dry_run: dry, item: CATALOG_TICKET, tickets, ...r },
    };
  }
  // 店主アンケートの集計 (1.6.0)。?csv=1 で1店1行の CSV
  if (method === 'GET' && p === '/surveys') {
    const now = app.clock();
    const list = SURVEYS.map((s) => ({ id: s.id, title: s.title, ...sv.surveyWindow(app.store, s, now), respondents: app.store.surveyAnswers(s.id).length }));
    return { status: 200, text: list.map((x) => `${x.id} 「${x.title}」 ${x.open ? '受付中' : '締切'} ${v.jst(x.opened_at)}〜${x.until_next ? `(最低${v.jst(x.guaranteed_until)}、次のアンケートまで)` : v.jst(x.closes_at)} 回答${x.respondents}店`).join('\n') + '\n', json: { surveys: list } };
  }
  const svm = /^\/surveys\/([\w-]+)$/.exec(p);
  if (svm) {
    const s = findSurvey(svm[1]);
    if (!s) throw new HttpError(404, 'そのアンケートはありません');
    if (method === 'GET') {
      if (q.get('csv') === '1') return { status: 200, binary: { data: Buffer.from('\ufeff' + sv.surveyCsv(app.store, s)), type: 'text/csv; charset=utf-8' }, headers: { 'cache-control': 'private, no-store' } };
      const d = sv.surveyTallyData(app.store, s, app.clock());
      return { status: 200, text: sv.surveyTallyText(d), json: d };
    }
    if (method === 'POST') {
      // 締切を変える: {"days":3} で今から3日後、{"close":true} で今すぐ締める
      const body = await app.body(req);
      const now = app.clock();
      const close = body.close === true || body.close === 'true';
      const days = Number(body.days);
      if (!close && !(Number.isFinite(days) && days > 0 && days <= 60)) throw new HttpError(400, 'days に1〜60の日数を入れるか、{"close":true} で締めてください');
      const at = close ? now : now + Math.round(days * 86400);
      sv.setSurveyClose(app.store, s, at);
      return { status: 200, text: `OK ${s.id} の締切を ${v.jst(at)} にしました\n`, json: { ok: true, closes_at: at } };
    }
  }
  if (method === 'GET' && p === '/stats') {
    const { g } = app.game();
    const counts = app.store.countSuggestionsByStatus();
    const top = g.shops.slice(0, 5).map((s, i) => `${i + 1}位 ${s.shopname} 点${s.point}`);
    const d = {
      shops: g.shops.length,
      max_shops: app.config.maxUser || null,
      joblv_yield_avg: averageJoblvYield(g.shops),
      people: shownPeople(app.world),
      events: g.eventMessages,
      next_period: g.nextPeriodTime(),
      last_turn: app.world.lasttime,
      suggestions: counts,
      party: !!app.party,
    };
    const text =
      `店${d.shops}${d.max_shops ? '/' + d.max_shops : ''} 人口${d.people} 次の決算${v.jst(d.next_period)} 最後の計算${v.jst(d.last_turn)}\n` +
      `職レベルの平均出来高倍率 ${d.joblv_yield_avg.toFixed(3)}倍\n` +
      `目安箱 ${Object.entries(counts).map(([k, n]) => `${k}${n}`).join(' ') || 'なし'} | Party連携${d.party ? 'あり' : 'なし'}\n` +
      (d.events.length ? 'イベント ' + d.events.join('/') + '\n' : '') +
      (top.length ? top.join(' / ') + '\n' : '');
    return { status: 200, text, json: { ...d, top: g.shops.slice(0, 5).map((s) => ({ id: s.id, shop: s.shopname, point: s.point })) } };
  }
  throw new HttpError(404, 'ありません');
}
