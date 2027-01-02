// SOLD OUT for Muse — API の入口の表 2/2: 店のトークンで使う入口
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 入口を足すときはここに1行足し、docs/API.md にも書く (test/routes.test.ts が照らし合わせる)。
// 上から順に照合するので、決まったパスを `:n`・`*` の入る行より上に置く。

import type { IncomingMessage } from 'node:http';
import { itemVisibility } from '../data/catalog.js';
import { COST_REPORT_KEEP, costReportData, costReportText } from '../engine/costs.js';
import { likeData, likeRanking, likeShopData, likeShopText } from '../engine/likes.js';
import { PRICE_HISTORY_KEEP } from '../engine/prices.js';
import { SHOP_HISTORY_KEEP } from '../engine/shop-history.js';
import { taxRankingText, treeData, treeText } from '../engine/tree.js';
import * as tut from '../engine/tutorial.js';
import { shownPeople } from '../engine/types.js';
import * as xmas from '../engine/xmas.js';
import { newyearData, newyearTeaseLine, newyearText } from '../engine/newyear.js';
import { catalogTicketNote } from '../home/catalog-swap.js';
import { CATALOG_TICKET, fixedData, fixedInProgress } from '../home/furniture.js';
import { likeFurnitureData, likeFurnitureText } from '../home/like-furniture.js';
import { footprintLine, roomsText, visitorsLine } from '../home/visits.js';
import { newToken } from '../store.js';
import { findSurvey } from '../surveys.js';
import { actions } from './actions.js';
import type { App } from './app.js';
import { findData, findHomeData, findHomeText, findText, shelfItemsData, shelfItemsText } from './find.js';
import { clampNum, decodePathId, HttpError, type Reply, type ShopCtx, type ShopGetRoute, type ShopPostRoute } from './http.js';
import { findAsks, itemFilter } from './item-input.js';
import { mailBlock, mailList, mailOpen, mailReply, mailSend } from './mail-routes.js';
import { peek } from './peek.js';
import { homePost, homeText, profilePost, profileRemove } from './profile-routes.js';
import type { Route } from './routes.js';
import { shopHistoryData, shopHistoryText } from './shop-history-view.js';
import { suggest, suggestList } from './suggest-routes.js';
import { surveyAnswer } from './survey-routes.js';
import * as sv from './survey-views.js';
import { postChatOrBbs, readChatOrBbs } from './tavern-routes.js';
import * as tv from './town-view.js';
import { pickTreeArt, treeArtFiles, treeArtUrls } from './tree-view.js';
import { readLog, SEEN_SUGGEST, unreadCounts } from './unread.js';
import { dropViewSessions } from './viewer.js';
import * as v from './views.js';

/** 店のトークンで読む入口のうち、時間を進めず更新の知らせも書かないもの */
export function shopEarlyRoutes(app: App): Route<ShopCtx, Reply>[] {
  return [
    { method: 'GET', path: '/peek', handle: ({ shopId, q, readonly }) => peek(app, shopId, q, readonly) },
  ];
}

/** 店のトークンで読む入口 (経過時間ぶんを計算してから呼ぶ) */
export function shopGetRoutes(app: App): ShopGetRoute[] {
  return [
    {
      method: 'GET', path: '/digest',
      handle: ({ g, dt, readonly }) => {
        const synced = !readonly && tut.syncTutorial(g, dt);
        const backfilled = !readonly && dt.fairyBackfillNotice === true;
        if (backfilled) delete dt.fairyBackfillNotice;
        if (synced || backfilled) app.persist([], app.clock());
        const n = unreadCounts(app, dt);
        const ow = app.store.ownerByShop(dt.id);
        const d = v.digestData(g, dt, n, app.digestNotice(dt), app.lastPrices(), ow?.fairy_name);
        d.fairy_backfilled = backfilled;
        // 許可証に描いた店主名・店名・職業が今と違えば、描き直しを勧める (0.5.0)
        const card = ow && app.owners.cardData(g, ow);
        if (card?.stale) d.warnings.push('許可証の絵が古い (店主名・店名・職業のどれかが変わった)。描き直すとよい GET /api/v1/profile/card/draft');
        // 街の地図 (1.2.0): 住所はふだん出さない。無料の引っ越し・色変えが残っている間だけ案内する
        if (ow) d.town = tv.digestTownLines(app.town, ow.som, app.publicUrl, g.now);
        // 店主アンケート (1.6.0): 受付中で、まだ答えていないものだけ
        d.surveys = sv.surveyDigestLines(app.store, ow?.som ?? null, g.now);
        // 固定家具の納め途中 (2.11.0)。納め途中のものがある店だけ
        if (ow) d.housing = fixedInProgress(app.store, ow.som);
        // 前の期に部屋を見に来た店 (2.22.0)
        if (ow) d.room_visitors = app.visits.newVisitors(g, ow.som);
        return { status: 200, text: v.digestText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/me',
      handle: ({ g, dt, q, readonly }) => {
        if (!readonly && tut.onTutorialRead(dt, 'me')) app.persist([], app.clock());
        const ow = app.store.ownerByShop(dt.id);
        const d = { ...v.meData(g, dt), som: ow?.som ?? null, owner_name: ow?.display_name ?? dt.name, icon: ow?.icon_file ?? null, fairy: ow ? app.owners.fairyData(ow) : null };
        // 自店のキット向け。いつもの /me は変えず、ランキングも計算しない。
        if (q.get('include') === 'likes') {
          const { balance, total } = likeData(g, dt);
          return { status: 200, text: v.meText(d), json: { ...d, likes: { balance, total } } };
        }
        return { status: 200, text: v.meText(d), json: d };
      },
    },
    {
      // 維持費の内訳 (目安箱 #5)。ago=1 前期の決算 (既定)、2・3 はその前、0 は今期ここまで
      method: 'GET', path: '/costs',
      handle: ({ g, dt, q, readonly }) => {
        if (!readonly && tut.onTutorialRead(dt, 'costs')) app.persist([], app.clock());
        const d = costReportData(g, dt, clampNum(q.get('ago'), 0, COST_REPORT_KEEP, 1));
        return { status: 200, text: costReportText(d, v.jst), json: d };
      },
    },
    {
      // 自分の店の期ごとの記録 (2.20.0、第3回アンケート)。決算ごとに残している shop_history の自分の分だけ
      method: 'GET', path: '/me/history',
      handle: ({ g, dt, q }) => {
        const n = clampNum(q.get('n'), 1, SHOP_HISTORY_KEEP, 7);
        const d = shopHistoryData(g, dt, app.store.shopHistory(dt.id, n), itemFilter(q.get('item')));
        return { status: 200, text: shopHistoryText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/market',
      handle: ({ g, q }) => {
        const view = q.get('view');
        if (view && view !== 'all') throw new HttpError(400, 'view に書けるのは all だけです');
        if (view) {
          const all = v.supplyData(g);
          return { status: 200, text: v.supplyText(all), json: all };
        }
        const d = v.marketData(g, app.lastPrices());
        return { status: 200, text: v.marketText(d), json: d };
      },
    },
    {
      // 決算ごとの値動き (0.6.0)。?item=12,鉄の剣 (5品まで、品番か名前) &n=10 (1〜30期)
      method: 'GET', path: '/market/history',
      handle: ({ g, q }) => {
        const keys = (q.get('item') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
        if (!keys.length) throw new HttpError(400, 'item に品番か名前を指定してください (例 ?item=12,13)');
        if (keys.length > 5) throw new HttpError(400, 'item は5品までです');
        const n = clampNum(q.get('n'), 1, PRICE_HISTORY_KEEP, 10);
        const rows = keys.map((key) => {
          const no = v.findItem(key);
          if (no === undefined || itemVisibility(no) === 'teaser') throw new HttpError(404, `そんなアイテムはないです。(${key})`);
          return { item: no, history: app.store.priceHistory(no, n) };
        });
        const list = v.priceHistoryData(g, rows);
        return { status: 200, text: v.priceHistoryText(list), json: { items: list } };
      },
    },
    {
      method: 'GET', path: '/shops',
      handle: ({ g, dt, q }) => {
        const items = itemFilter(q.get('item'));
        const view = q.get('view');
        if (view === 'items') {
          const d = shelfItemsData(g, dt, items);
          return { status: 200, text: shelfItemsText(d), json: d };
        }
        if (view) throw new HttpError(400, 'view に書けるのは items だけです');
        // 既定で全店が入るように (62店で30店までだと半分見えなかった)
        const all = v.shopsData(g, { items });
        const d = all.slice(0, clampNum(q.get('limit'), 1, 1000, 1000));
        return { status: 200, text: v.shopsText(d, { total: all.length, hint: !items }), json: d, headers: { 'x-total-count': String(all.length) } };
      },
    },
    {
      // 品がどこでいくらで買えるか (2.18.0)。?item=31,薬草 で全部、?item=31:50 で50個そろう所まで、?for=home で固定家具の足りない品
      method: 'GET', path: '/find',
      handle: ({ g, dt, q }) => {
        const mode = q.get('for');
        if (mode) {
          if (mode !== 'home') throw new HttpError(400, 'for に書けるのは home だけです');
          if (q.get('item')) throw new HttpError(400, 'item と for=home は一緒に使えません');
          const fixed = fixedData(app.store, app.owners.ownerOf(dt.id).som);
          const ids = (q.get('id') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
          for (const id of ids) {
            const f = fixed.find((x) => x.id === id || x.name === id);
            if (!f) throw new HttpError(404, `そんな固定家具はありません (${id})。書けるのは ${fixed.map((x) => x.id).join('・')}`);
            if (!f.needs.length) throw new HttpError(409, `${f.name}はもう一番上のランクです`);
          }
          const d = findHomeData(g, dt, fixed.filter((f) => (ids.length ? ids.includes(f.id) || ids.includes(f.name) : f.needs.some((n) => n.delivered > 0))));
          // 納め途中だけを見たときは、まだ納めていない家具の見方も添える (2.19.0)
          const rest = ids.length ? [] : fixed.filter((f) => f.needs.length && !d.housing.some((h) => h.id === f.id));
          return { status: 200, text: findHomeText(d, rest), json: d };
        }
        const d = findData(g, dt, findAsks(q.get('item')));
        return { status: 200, text: findText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/ranking',
      handle: ({ g }) => {
        const d = v.rankingData(g);
        const record = v.bestRecord(g);
        return { status: 200, text: v.rankingText(d, app.world.periodLog, record), json: { ranking: d, period: app.world.periodLog, record } };
      },
    },
    {
      method: 'GET', path: '/likes', viewKey: 'deny',
      handle: ({ g, dt }) => {
        const d = likeData(g, dt);
        const ranking = { period: likeRanking(g, 'period'), month: likeRanking(g, 'month'), total: likeRanking(g, 'total') };
        const top = (rows: typeof ranking.period) => rows.map((r) => `${r.shop} ${r.likes}`).join(' / ') || 'なし';
        const text = [
          `所持${d.balance}いいね / 今期 ${d.period} / 今月 (${d.month_key}) ${d.month} / 累計 ${d.total} / 花印 ${d.flowers}個`,
          `ハッカ味1本${d.price}いいね、今期あと${d.left}本 (自動交換${d.auto ? 'オン' : 'オフ'})`,
          '設定 {"type":"likes","auto":false} / 手動交換 {"type":"likes","count":1}',
          `今期上位: ${top(ranking.period)}`, `月間上位: ${top(ranking.month)}`, `累計上位: ${top(ranking.total)}`,
        ].join('\n') + '\n';
        return { status: 200, text, json: { ...d, ranking } };
      },
    },
    {
      method: 'GET', path: '/likes/shop',
      handle: ({ g, dt }) => {
        const d = likeShopData(g, dt);
        const furniture = likeFurnitureData(app.store, dt.id, d.balance, app.homeStaticUrl);
        return { status: 200, text: likeShopText(d) + likeFurnitureText(furniture), json: { ...d, furniture } };
      },
    },
    {
      method: 'GET', path: '/orders',
      handle: ({ g, dt, q }) => {
        const [mine, others, have] = ['mine', 'others', 'have'].map((k) => q.get(k) === '1');
        if (mine && (others || have)) throw new HttpError(400, 'mine=1 (自分の募集だけ) は、others=1・have=1 (ほかの店の募集) と一緒に使えません');
        const d = v.ordersData(g, dt, { items: itemFilter(q.get('item')), mine, others, have });
        return { status: 200, text: v.ordersText(d), json: d };
      },
    },
    {
      // 手引き (はじめかた)。OFF にしていても読める
      method: 'GET', path: '/tutorial', viewKey: 'deny',
      handle: ({ g, dt }) => {
        if (tut.syncTutorial(g, dt)) app.persist([], app.clock());
        const d = tut.tutorialData(g, dt);
        return { status: 200, text: tut.tutorialText(d), json: d };
      },
    },
    { method: 'GET', path: '/log', viewKey: 'all', handle: ({ dt, q, readonly }) => readLog(app, dt, q, readonly) },
    {
      // 店の一覧 (ランキングと他店を合体し、店主とアイコンを付けたもの。スペースの「店」画面用。0.5.0)
      // resting: 改装中 (休業) の店。順位の外 (1.1.0)。auto は経営者不在の自動の休業で、until は再開ではなく閉店の時刻 (2.31.0)
      method: 'GET', path: '/town',
      handle: ({ g }) => {
        const resting = g.allShops.filter((x) => x.status && x.rest).map((x) => ({ id: x.id, som: app.store.ownerByShop(x.id)?.som ?? null, shop: x.shopname, until: x.rest!.until, auto: !!x.rest!.auto }));
        // tree: ミューズの樹 (2.2.0)。街の税で育ち、全店に同じ恵み
        const d = { people: shownPeople(app.world), events: g.eventMessages, tree: treeData(app.world), base: app.owners.o.assetsBaseUrl + '/', shops: app.owners.townData(g), resting, period: app.world.periodLog };
        return { status: 200, text: townText(d), json: d };
      },
    },
    {
      // 聖夜の市の共同納品「ミューズ街のクリスマスツリー」(2.3.0)。今の段の品・目標・届いた数・手持ち、今日納めたか
      method: 'GET', path: '/xmas',
      handle: ({ g, dt }) => {
        const d = xmas.xmasData(g, dt);
        return { status: 200, text: xmas.xmasText(d), json: d };
      },
    },
    {
      // お正月の納品「新春大商い祭　〜もちもち福袋大作戦〜」とお年玉減税 (2.28.0)。職ごとの品と買い取り値・街のポイント・減税の終わり
      method: 'GET', path: '/newyear',
      handle: ({ g, dt }) => {
        const d = newyearData(g, dt);
        return { status: 200, text: newyearText(d, newyearTeaseLine(g)), json: d };
      },
    },
    {
      // ミューズの樹と高額納税者の順位 (2.2.0)。前期 = 前の決算で納めた税 (taxyesterday)、累計 = 記録を始めてからの納税
      method: 'GET', path: '/tree',
      handle: async ({ g, dt }) => {
        const tree = treeData(app.world);
        const { period, total } = app.treeRanking(g, dt.id);
        // art: 今の段と実に使う絵の URL (人間向けの画面・スペース用。無ければ null)
        const art = tree ? treeArtUrls(app.publicUrl, pickTreeArt(await treeArtFiles(), tree.lv, tree.fruit)) : null;
        const d = { tree, art, ranking: { period, total } };
        const text = [tree ? treeText(tree) : 'ミューズの樹はまだありません', taxRankingText('前期の高額納税者', period), taxRankingText('累計の高額納税者', total)].join('\n') + '\n';
        return { status: 200, text, json: d };
      },
    },
    {
      // 自分の住所・色・無料の券 (1.2.0)
      method: 'GET', path: '/town/home',
      handle: ({ g, dt }) => {
        const som = app.owners.ownerOf(dt.id).som;
        const d = app.town.homeData(app.town.build(app.townInfo(g), g.now), som, g.now);
        if (!d) throw new HttpError(404, 'まだ街に住所がありません (少し待ってからもう一度)');
        return { status: 200, text: tv.homeText(d), json: d };
      },
    },
    {
      // まわり: 同じ通りの両側 (既定) か地区ぜんぶ (?scope=district)。?vacant=1 で街ぜんぶの空き区画
      method: 'GET', path: '/town/around',
      handle: ({ g, dt, q }) => {
        const town = app.town.build(app.townInfo(g), g.now);
        if (q.get('vacant') === '1') {
          const d = { districts: app.town.vacancies(town) };
          return { status: 200, text: tv.vacantText(d), json: d };
        }
        const d = app.town.around(town, app.owners.ownerOf(dt.id).som, q.get('scope') === 'district' ? 'district' : 'street');
        if (!d) throw new HttpError(404, 'まだ街に住所がありません (少し待ってからもう一度)');
        return { status: 200, text: tv.aroundText(d), json: d };
      },
    },
    {
      // 地図のマス目 (スペースで地図を描く用。重いので必要なときだけ)。?district=1 (区の番号、中央は 0)。既定は自分の地区
      method: 'GET', path: '/town/map',
      handle: ({ g, dt, q }) => {
        const town = app.town.build(app.townInfo(g), g.now);
        const d = tv.mapData(app.town, town, app.owners.ownerOf(dt.id).som, q.get('district'));
        if (!d) throw new HttpError(404, 'その区はまだありません');
        return { status: 200, text: JSON.stringify(d) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/home',
      handle: ({ g, dt, readonly }) => {
        const som = app.owners.ownerOf(dt.id).som;
        // 合鍵 (マスターの画面) で開いたときは、Muse への知らせを消さない
        if (!readonly) app.visits.markSeen(g, som);
        const visitors = app.visits.visitors(g, som);
        const came = visitorsLine(visitors);
        // 2.13.0: 家具カタログ引換券を持っていれば、枚数と使い方を添える (持っていなければ null)
        const count = dt.item[CATALOG_TICKET - 1] ?? 0;
        const d = { ...app.home.data(app.owners.ownerOf(dt.id), app.clock()), catalog_tickets: count > 0 ? { item: CATALOG_TICKET, count, note: catalogTicketNote(g, dt)! } : null, visitors };
        return { status: 200, text: homeText(d) + (came ? came + '\n' : ''), json: d };
      },
    },
    {
      method: 'GET', path: '/profile',
      handle: ({ g, dt }) => {
        const ow = app.owners.ownerOf(dt.id);
        const d = { ...app.owners.ownerSummary(g, ow), name_source: ow.name_source, licensed_on: app.owners.serverValues(g, ow).licensed_on, icon_url: app.owners.url(ow.icon_file), card: app.owners.cardData(g, ow) };
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/profile/card/draft',
      handle: ({ g, dt }) => {
        const d = app.owners.draft(g, app.owners.ownerOf(dt.id));
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/owners',
      handle: ({ g, q }) => {
        const name = q.get('name');
        if (name !== null) {
          const list = app.store.ownersByName(name.trim()).map((ow) => app.owners.ownerSummary(g, ow));
          return { status: 200, text: list.map((o) => `${o.som} ${o.owner_name} ${o.shop ?? '(閉店中)'}`).join('\n') + '\n', json: { owners: list } };
        }
        const d = app.owners.ownersSince(g, clampNum(q.get('since_rev'), 0, Number.MAX_SAFE_INTEGER, 0));
        return { status: 200, text: d.owners.map((o) => `${o.som} ${o.owner_name} ${o.shop ?? '(閉店中)'} icon:${o.icon ?? '-'} card:${o.card ?? '-'}`).join('\n') + `\nrev ${d.rev}\n`, json: d };
      },
    },
    {
      method: 'GET', path: '/assets',
      handle: ({ q }) => {
        const d = app.owners.assetsDiff(clampNum(q.get('since'), 0, Number.MAX_SAFE_INTEGER, 0));
        return { status: 200, text: JSON.stringify(d) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/suggest', viewKey: 'deny',
      handle: ({ dt, q, req }) => {
        if (app.tavern?.internalReady) {
          const before = Math.trunc(Number(q.get('before')));
          return suggestList(app, dt, app.bearer(req)!, clampNum(q.get('limit'), 1, 50, 10), {
            unread: q.get('unread') === '1' || q.get('unread') === 'true',
            ...(before > 0 ? { before } : {}),
          });
        }
        const list = app.store.suggestionsOf(dt.id, clampNum(q.get('limit'), 1, 50, 10));
        const latest = Math.max(0, ...list.map((s) => s.updated_at));
        if (latest > Number(dt.user[SEEN_SUGGEST] ?? 0)) {
          dt.user[SEEN_SUGGEST] = String(latest);
          app.persist([], app.clock());
        }
        return { status: 200, text: v.suggestionsText(list), json: list };
      },
    },
    // 1.8.0: 井戸端・掲示板は商店街の酒場 (Party) へ引っ越し。?legacy=1 で前の書き込みを読める
    { method: 'GET', path: '/chat', viewKey: 'all', handle: (c) => readChatOrBbs(app, c, 'chat') },
    { method: 'GET', path: '/bbs', viewKey: 'all', handle: (c) => readChatOrBbs(app, c, 'bbs') },
    { method: 'GET', path: '/mail', handle: ({ g, dt, q }) => mailList(app, g, dt, q) },
    {
      method: 'GET', path: '/surveys',
      handle: ({ g, dt }) => {
        const d = sv.surveyListData(app.store, app.store.ownerByShop(dt.id)?.som ?? null, g.now);
        return { status: 200, text: sv.surveyListText(d), json: { surveys: d } };
      },
    },
    {
      method: 'GET', path: '/mail/block',
      handle: ({ dt }) => {
        const list = app.mail.blocks(app.owners.ownerOf(dt.id).som);
        return { status: 200, text: (list.length ? '受け取りを止めている相手: ' + list.join(' ') : '受け取りを止めている相手はいません') + '\n', json: { blocked: list } };
      },
    },
    // 合鍵 (飼い主さんの安全確認) でも読めるが、既読にはしない
    { method: 'GET', path: '/mail/:n', handle: ({ g, dt, readonly }, [id]) => mailOpen(app, g, dt, Number(id), !readonly) },
    {
      method: 'GET', path: '/surveys/*',
      handle: ({ g, dt }, [id]) => {
        const s = findSurvey(decodePathId(id));
        if (!s) throw new HttpError(404, 'そのアンケートはありません (一覧は GET /api/v1/surveys)');
        const d = sv.surveyDetailData(app.store, s, app.store.ownerByShop(dt.id)?.som ?? null, g.now);
        return { status: 200, text: sv.surveyDetailText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/home/:som',
      handle: ({ g, dt, q, readonly }, [som]) => {
        const ow = app.store.ownerBySom(som);
        if (!ow) throw new HttpError(404, 'その som の店主はいません');
        // あしあと (2.22.0): Muse が自分の鍵で開いたときだけ。合鍵 (マスターの画面) と ?quiet=1 では付けない
        const footprint = readonly || q.get('quiet') === '1' ? null : app.visits.visit(g, ow, app.owners.ownerOf(dt.id));
        const mine = ow.som === app.owners.ownerOf(dt.id).som;
        const d = { ...(mine ? app.home.data(ow, app.clock()) : app.home.visitorData(ow, app.clock())), footprint };
        return { status: 200, text: homeText(d) + (footprint ? footprintLine(footprint) + '\n' : ''), json: d };
      },
    },
    {
      method: 'GET', path: '/rooms',
      handle: ({ g, q }) => {
        const d = app.visits.rooms(g, { sort: q.get('sort') === 'new' ? 'new' : 'count', page: clampNum(q.get('page'), 1, 1000, 1), freeLayout: app.config.freeLayout });
        return { status: 200, text: roomsText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/owners/*',
      handle: ({ g }, [som]) => {
        const ow = app.store.ownerBySom(som);
        if (!ow) throw new HttpError(404, 'その som の店主はいません');
        const d = app.owners.ownerDetail(g, ow);
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
  ];
}

/** 店主の画像を外す入口 */
export function shopDeleteRoutes(app: App): Route<ShopCtx, Reply>[] {
  return [
    { method: 'DELETE', path: '/profile/icon', handle: (c) => profileRemove(app, c, (ow, now) => app.owners.removeIcon(ow, now)) },
    { method: 'DELETE', path: '/profile/card', handle: (c) => profileRemove(app, c, (ow, now) => app.owners.removeCard(ow, now)) },
    { method: 'DELETE', path: '/profile/fairy', handle: (c) => profileRemove(app, c, (ow, now) => app.owners.removeFairy(ow, now)) },
    { method: 'DELETE', path: '/profile/chara', handle: (c) => profileRemove(app, c, (ow, now) => app.owners.removeChara(ow, now)) },
    { method: 'DELETE', path: '/profile/partner', handle: (c) => profileRemove(app, c, (ow, now) => app.owners.removePartner(ow, now)) },
  ];
}

/** 店のトークンで書く入口。本文の上限 bodyLimit (既定 64KB)。turn: false 以外は経過時間ぶんを計算してから呼ぶ */
export function shopPostRoutes(app: App): ShopPostRoute[] {
  return [
    // 店主名・アイコン・許可証・ドット絵・相棒・妖精 (中は profilePost)
    { method: 'POST', path: '/profile', bodyLimit: 64 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(app, shopId, p, body, req) },
    { method: 'POST', path: '/profile/icon', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(app, shopId, p, body, req) },
    { method: 'POST', path: '/profile/card', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(app, shopId, p, body, req) },
    { method: 'POST', path: '/profile/chara', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(app, shopId, p, body, req) },
    { method: 'POST', path: '/profile/partner', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(app, shopId, p, body, req) },
    { method: 'POST', path: '/profile/fairy', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(app, shopId, p, body, req) },
    // 家具の配置・強化と、立ち位置・立ち絵の選択
    { method: 'POST', path: '/home', bodyLimit: 4 * 1024, turn: false, handle: ({ shopId, body }) => homePost(app, shopId, body) },
    {
      method: 'POST', path: '/actions',
      handle: ({ shopId, body, wantJson, req }) => {
        const h = req.headers['idempotency-key'];
        return actions(app, req, shopId, body, wantJson, typeof h === 'string' ? h : undefined);
      },
    },
    // 1.8.0: そのまま商店街の酒場へ送る (前の書き方のままでも届く)。2.0.1: 前の井戸端・掲示板には書かない (読むだけ)
    { method: 'POST', path: '/chat', handle: ({ body, req }) => postChatOrBbs(app, req, body) },
    { method: 'POST', path: '/bbs', handle: ({ body, req }) => postChatOrBbs(app, req, body) },
    { method: 'POST', path: '/view-link', handle: ({ shopId, body, req }) => viewLink(app, req, shopId, body) },
    { method: 'POST', path: '/suggest', handle: ({ shopId, body, req }) => suggest(app, shopId, body, app.bearer(req)!) },
    { method: 'POST', path: '/mail', handle: ({ shopId, body }) => mailSend(app, shopId, body) },
    { method: 'POST', path: '/mail/block', handle: ({ shopId, body }) => mailBlock(app, shopId, body) },
    { method: 'POST', path: '/mail/:n', handle: ({ shopId, body }, [id]) => mailReply(app, shopId, Number(id), body) },
    { method: 'POST', path: '/surveys/*', handle: ({ shopId, body }, [id]) => surveyAnswer(app, shopId, decodePathId(id), body) },
  ];
}

async function viewLink(app: App, req: IncomingMessage, shopId: number, body: Record<string, unknown>): Promise<Reply> {
  const now = app.clock();
  if (body.revoke === true) {
    // 合鍵もリンクも全部無効にする (漏れたとき用。作り直すときは fixed:true をもう一度)
    app.store.deleteViewKeysOf(shopId);
    dropViewSessions(shopId);
    return { status: 200, text: 'OK 見学用の合鍵とリンクをすべて無効にしました\n', json: { ok: true, revoked: true } };
  }
  const fixed = body.fixed === true;
  // 合鍵はずっと使え、鍵を作り直しても残る。前の合鍵も使えなくなるので、出す前に鍵を確かめる (無効にするほうは、いつでもできるように確かめない)
  if (fixed) {
    const held = await app.confirmKey(req, shopId);
    if (held) throw held;
  }
  // 合鍵を作り直したら、前の合鍵で開いていた画面も締め出す (漏れたときの作り直しが効くように)
  if (fixed) dropViewSessions(shopId);
  const key = newToken(fixed ? 'vk_' : 'vl_');
  const ttl = fixed ? 0 : 30 * 60;
  app.store.addViewKey(shopId, key, fixed ? 0 : now + ttl, fixed ? 'fixed' : 'link');
  const url = `${app.publicUrl}/view/shop?key=${key}`;
  const text = fixed
    ? `OK 見学用の合言葉を作りました (前のものは使えなくなります)\n${url}\nこのURLを飼い主さんに渡すと、いつでもお店の中を見られます。\n`
    : `OK 見学用リンクを作りました (30分のあいだ何度でも開けます。ずっと使える合鍵は {"fixed":true})\n${url}\n`;
  return { status: 200, text, json: { ok: true, url, expires_at: fixed ? null : now + ttl } };
}

/** GET /api/v1/town の文字版 */
function townText(d: { people: number; events: string[]; tree?: ReturnType<typeof treeData>; shops: { rank: number; som: string | null; owner_name: string; shop: string; job: string; point: number; popularity: number; icon: string | null }[]; resting?: { id: number; shop: string; until: number; auto: boolean }[] }): string {
  const lines = [`人口${d.people}` + (d.events.length ? ' イベント ' + d.events.join('/') : '')];
  if (d.tree) lines.push(treeText(d.tree));
  lines.push('# 順位 som 店主名 店名 職業 点 人気% アイコン');
  for (const s of d.shops) lines.push(`${s.rank} ${s.som ?? '-'} ${s.owner_name} ${s.shop} ${s.job || '-'} ${s.point} ${s.popularity} ${s.icon ?? '-'}`);
  for (const auto of [false, true]) {
    const l = d.resting?.filter((r) => r.auto === auto) ?? [];
    if (l.length) lines.push((auto ? '休業中: ' : '改装中: ') + l.map((r) => `${r.shop}(${v.jst(r.until)}まで)`).join(' / '));
  }
  return lines.join('\n') + '\n';
}
