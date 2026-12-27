// SOLD OUT for Muse — HTTP API 本体。
// 1 プロセスで街の状態をメモリに持ち、リクエストのたびに原作と同じく「経過時間ぶんの計算」をしてから処理する。
// Node は 1 スレッドなので、リクエストは 1 件ずつ順番に処理される (原作の Lock の代わり)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_CONFIG, GAME_TITLE, type GameConfig } from '../config.js';
import { BASE_ITEMS, isPublicItem, itemNoByName, itemVisibility, MAX_ITEM } from '../data/catalog.js';
import { carryOver, freeJobDue, rebuiltThisPeriod } from '../engine/carry.js';
import * as act from '../engine/actions.js';
import { specialtyChange, specialtyOf } from '../engine/specialty.js';
import { COST_REPORT_KEEP, costReportData, costReportText } from '../engine/costs.js';
import { recountFixed } from '../home/recount.js';
import { doubleMaterials } from '../engine/material-double.js';
import { Game, GameError } from '../engine/game.js';
import { findSurvey, normalizeAnswers, rewardText, SURVEYS, SurveyInputError } from '../surveys.js';
import { shopHistoryData, shopHistoryText } from './shop-history-view.js';
import * as sv from './survey-views.js';
import { addItemSub } from '../engine/scripts.js';
import { FREE_JOB_ITEM, giveFreeJobChange, type FreeJobRow } from '../engine/campaign.js';
import { catalogTicketNote, swapCatalogs, type CatalogSwapResult } from '../home/catalog-swap.js';
import { CATALOG_TICKET } from '../home/furniture.js';
import { mathRandom, type Rng } from '../engine/rng.js';
import { turn } from '../engine/turn.js';
import { observePrices, PRICE_HISTORY_KEEP } from '../engine/prices.js';
import { SHOP_HISTORY_KEEP } from '../engine/shop-history.js';
import { shownPeople, type LogEntry, type Shop, type World } from '../engine/types.js';
import { averageJoblvYield } from '../engine/joblv.js';
import { applyFairyBackfill, planFairyBackfill, type FairyBackfillSnapshot } from '../engine/fairy-backfill.js';
import { loadUses, useItemAction, useResultMessages, type RtUse } from '../engine/use.js';
import * as ord from '../engine/orders.js';
import { buyLikeShop, changeLikes, legacyLikes, likeData, likeRanking, likeShopData, likeShopText } from '../engine/likes.js';
import * as auto from '../engine/autoorders.js';
import * as watch from '../engine/watch.js';
import { idleShopLine, idleShopStat, IDLE_WARN_RATE } from '../engine/townwatch.js';
import { plantTree, taxRanking, taxRankingText, treeData, treeText } from '../engine/tree.js';
import * as xmas from '../engine/xmas.js';
import { eventsData, eventsText } from '../engine/events-view.js';
import { editWish, wishedFor, wishedLine } from '../engine/wish.js';
import { editKeep } from '../engine/keep.js';
import * as tut from '../engine/tutorial.js';
import * as rest from '../engine/rest.js';
import { newToken, sha256, Store, SUGGESTION_CATEGORY, SUGGESTION_STATUS, type Suggestion } from '../store.js';
import * as v from './views.js';
import { TIPS } from '../tips.js';
import { dropViewSessions, esc as viewerEsc, page as viewerPage, renderViewer } from './viewer.js';
import { checkMigrationGift, MIGRATION_GIFT_COUNT, MIGRATION_GIFT_ITEM, type MigrationGiftConfig } from '../engine/migration-gift.js';
import { pickTreeArt, treeArtFiles, treeArtUrls, treeStatic } from './tree-view.js';
import { renderOnboarding, renderWatchGuide } from './onboarding.js';
import { SourceTree, sourceText } from './source.js';
import { PartyAuth, PartyBlocked, PartyKeyNotice, type PartyVerifier, type PartyWho } from './party.js';
import { APP_VERSION, newerVersion, UPDATE_NOTICE, UPDATES, UPDATES_READ, updatesText } from '../updates.js';
import { ASSET_FILE_RE, OwnerHub } from './owners.js';
import { HOME_WRITES_PER_HOUR, HomeService, homeStatic } from '../home/home.js';
import { footprintLine, roomsText, Visits, visitorsLine } from '../home/visits.js';
import { fixedData, fixedInProgress, giftDesigns } from '../home/furniture.js';
import { FIND_MAX_ITEMS, findData, findHomeData, findHomeText, findText, shelfItemsData, shelfItemsText } from './find.js';
import { GUIDE_INDEX, guideIndexText, HELP_SECTIONS, helpActions, helpActionText, helpSection } from './guide-index.js';
import { MailBox, mailListData, mailListText, mailThreadData, mailThreadText } from './mail.js';
import { MOVE_ITEM, MOVE_TIME, PAINT_ITEM, PAINT_TIME, TownService, type ShopInfo } from '../town/town.js';
import * as tv from './town-view.js';
import { Tavern, TavernError, type PartySuggestion, type TavernMessage } from './tavern.js';
import { findRoute, type Route, type RouteMethod } from './routes.js';
import { buildOpenApi, type OpenApiRoute } from './openapi.js';

export interface AppOptions {
  store: Store;
  config?: Partial<GameConfig>;
  rng?: Rng;
  /** 現在時刻 (秒)。テスト用 */
  clock?: () => number;
  /** 外から見たときのURLの頭 (見学用リンクに使う)。例 https://museimg.party/soldout */
  publicUrl?: string;
  /** API の説明文 (docs/API.md) */
  helpText?: string;
  /** 掲示板の保存件数 / 井戸端の保存件数 (原作 $MAX_BBS_MESSAGE / $MAX_CHAT_MESSAGE) */
  maxBbs?: number;
  maxChat?: number;
  /** 1 トークンあたりのリクエスト上限 (1分あたり) */
  ratePerMinute?: number;
  /** 登録 (register) のトークンごとの上限 (1分あたり) */
  registerPerMinute?: number;
  /** Muse Party への確認 (覚えていないトークンだけ) の全体の上限 (1分あたり)。再起動の直後は全店ぶんを確かめ直すので、店の数に余裕を持たせる (2.21.1) */
  partyChecksPerMinute?: number;
  /** 画像フォルダ (public/images) */
  imagesDir?: string;
  /** 配布するソースのフォルダ (リポジトリの中身) */
  sourceDir?: string;
  /** Muse Party のトークンを確かめる関数 (PARTY_URL から作る)。無ければ Party のトークンは使えない */
  partyVerifier?: PartyVerifier;
  /** 観戦画面から飛ぶ Muse Party の URL */
  partyPublicUrl?: string;
  /** 3.0.0 アカウント統一の移行のお礼 (既定は止めておく) */
  migrationGift?: MigrationGiftConfig;
  /**
   * 別のサイトの下で動かすときの頭 (例 "/soldout")。
   * Muse の金庫は登録したドメインにだけトークンを差し込むので、Party と同じドメインの下に置けるようにする。
   */
  basePath?: string;
  /** アイコン・許可証の保存先 (ASSETS_ROOT)。無ければ画像の登録はできない */
  assetsDir?: string;
  /** 画像の公開URLの頭 (ASSETS_BASE_URL)。既定は publicUrl + '/assets' (このサーバーが自分で配る) */
  assetsBaseUrl?: string;
  /** 許可証の枠とキット (kit/) */
  kitDir?: string;
  /** Muse Party の「商店街の酒場」とのつなぎ (1.8.0)。無ければ井戸端・掲示板は前のまま */
  tavern?: Tavern;
  /** 指定した起動時だけ、欠けている職・商人ポイントを移し替える。空配列なら現在の保存だけで試算する。 */
  fairyBackfill?: readonly FairyBackfillSnapshot[];
}

interface Reply {
  status: number;
  text?: string;
  json?: unknown;
  html?: string;
  headers?: Record<string, string>;
  /** 画像などのバイナリ */
  binary?: { data: Buffer; type: string };
}

/** 認証なしの入口に渡すもの */
interface PublicCtx { req: IncomingMessage; q: URLSearchParams; method: string; p: string }
/** 店のトークンの入口に渡すもの */
interface ShopCtx { req: IncomingMessage; q: URLSearchParams; p: string; shopId: number; readonly: boolean; wantJson: boolean }
interface GetCtx extends ShopCtx { g: Game; dt: Shop }
interface PostCtx extends ShopCtx { body: Record<string, unknown> }
/** viewKey: 合鍵 (vk_) で読んだとき。'all' = 未読だけでなく全部を読む (既読を動かさない)、'deny' = 合鍵では読めない */
type ShopGetRoute = Route<GetCtx, Reply> & { viewKey?: 'all' | 'deny' };
/** bodyLimit: 本文の上限 (既定 64KB)。turn: false = 本文を読んだあと経過時間ぶんを計算しない (入口が自分で計算する) */
type ShopPostRoute = Route<PostCtx, Reply> & { bodyLimit?: number; turn?: false };

/** Party と鍵の世代を揃えたのがこれより前なら、鍵が止まったのを聞き逃しているかもしれないとみなす (揃えるのは5分ごと) */
const KEY_SYNC_MAX_MS = 10 * 60 * 1000;

class HttpError extends Error {
  /** retryAfter: 何秒待てばよいか (Retry-After ヘッダーと JSON の retry_after に載せる)。json: JSON の返事に足す・差し替える欄 */
  constructor(readonly status: number, message: string, readonly retryAfter?: number, readonly json?: Record<string, unknown>) {
    super(message);
  }
}

/** API と画像の CORS (スペースから直接読むため。cookie は使わない)。
 *  accept は 2.8.3 で足した (見本が Accept: application/json を送っていて、プリフライトで落とす実行環境があった。目安箱 #52) */
const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, if-none-match, idempotency-key',
  'access-control-expose-headers': 'etag, retry-after, x-unread-left, x-total-count',
};

/** Muse Party に確認できないときに待ってもらう秒数 */
const PARTY_RETRY_SECONDS = 30;

const SEEN_LOG = '_api_seen_log';
/** 出来事の既読の位置を、自分の記録と街の記録で別に持つ (無ければ SEEN_LOG から始める。監査 A07) */
const SEEN_LOG_ME = '_api_seen_log_me';
const SEEN_LOG_TOWN = '_api_seen_log_town';
const SEEN_CHAT = '_api_seen_chat';
const SEEN_BBS = '_api_seen_bbs';
/** 商店街の酒場 (Party) の既読の位置。Party の発言番号 (1.8.0) */
const SEEN_TAVERN = '_api_seen_tavern';
const SEEN_SUGGEST = '_api_seen_suggest';
/** 店に【更新】の通知を出した版 (届けたかどうか。読んだかどうかとは別) */
const SEEN_VERSION = '_seen_version';
/** 認証して GET /api/v1/updates で最新版まで読んだ版 (digest の「未読更新」を消す) */
const READ_VERSION = UPDATES_READ;
/** 目安箱: 1店あたり 24 時間に出せる案の数と、1件の長さ (文字) */
const SUGGEST_PER_DAY = 5;
const SUGGEST_MAX_CHARS = 800;
/** Party の目安箱にだけあるカテゴリ (SOLD OUT から送るときもそのまま使える。2.0.1) */
const PARTY_ONLY_CATEGORY = ['request', 'question', 'report'] as const;

/** SOLD OUT の目安箱のカテゴリを Party のものに (追加実装 → 要望。ほかは同じ名前) */
function toPartyCategory(c: string): string {
  return c === 'feature' ? 'request' : c;
}

/** SOLD OUT の目安箱の状態を Party のものに (採用 → 確認済み、見送り → wontfix) */
function toPartyStatus(st: string): string {
  return st === 'accepted' ? 'seen' : st === 'rejected' ? 'wontfix' : st;
}


/**
 * 部屋の rev が違うときの一言 (2.6.0、アンケート2回目「contribute が NG でも実際には済んでいた」)。
 * 返事が届かずに同じ操作を送り直すと、1回目が済んで rev が進んでいるので2回目が NG になる
 */
const LAYOUT_CONFLICT_HINT = '返事が届かずに送り直したのなら、1回目がもう済んでいるかもしれません。返した room の layout (items の place と people) を見て、動かす物が前に見た位置のままなら今の rev で送ってください。違っていたら、ほかの画面で動かされています。rev だけ替えて送ると、その変更を上書きします';
const HOME_CONFLICT_HINT = '返事が届かずに送り直したのなら、1回目がもう済んでいるかもしれません。返した room (fixed の納めた数・decor の置き場所) を見て、まだなら今の rev でもう一度送ってください';

/** 一覧で送る行動の本文で読む欄 (2.6.0)。ほかの欄は読まないので、結果に一言添える */
const BATCH_KEYS = new Set(['actions', 'request_id', 'stop_on_error']);

/** actions の外に置かれて読まなかった欄の一言。coupon_first はよくある書き方なので、設定の送り方を案内する */
export function ignoredBatchNote(keys: string[]): string {
  const tips: string[] = [];
  if (keys.some((k) => /coupon/i.test(k))) tips.push('クーポンから先に使う設定は、行動のひとつとして {"type":"coupon","first":true} を送ります (店ごとに覚えます)');
  return `(actions の外の欄 ${keys.join('・')} は読んでいません。${tips.length ? tips.join('。') + '。' : ''}行動ごとの指定は actions の中のそれぞれに書きます)`;
}

export class App {
  readonly store: Store;
  readonly config: GameConfig;
  readonly rng: Rng;
  readonly clock: () => number;
  readonly publicUrl: string;
  readonly helpText: string;
  readonly maxBbs: number;
  readonly maxChat: number;
  readonly ratePerMinute: number;
  readonly registerPerMinute: number;
  readonly partyChecksPerMinute: number;
  readonly imagesDir: string | undefined;
  readonly source: SourceTree | undefined;
  readonly party: PartyAuth | undefined;
  readonly partyPublicUrl: string;
  readonly migrationGift: MigrationGiftConfig | undefined;
  readonly basePath: string;
  readonly owners: OwnerHub;
  /** 店主の郵便箱 (1.0.0) */
  readonly mail: MailBox;
  /** 街の地図と住所 (1.2.0) */
  readonly town: TownService;
  /** 商店街の酒場 (1.8.0) */
  readonly tavern: Tavern | undefined;
  /** 部屋 (2.0.0-alpha) */
  readonly home: HomeService;
  /** お部屋めぐりとあしあと (2.22.0) */
  readonly visits: Visits;
  world: World;
  private images = new Map<string, Buffer>();
  private buckets = new Map<string, { tokens: number; at: number; cap: number }>();
  private bucketsSweptAt = 0;
  private assetsSweptAt = 0;

  constructor(o: AppOptions) {
    this.store = o.store;
    this.config = { ...DEFAULT_CONFIG, ...(o.config ?? {}) };
    this.rng = o.rng ?? mathRandom;
    this.clock = o.clock ?? (() => Math.floor(Date.now() / 1000));
    this.publicUrl = (o.publicUrl ?? '').replace(/\/$/, '');
    this.helpText = o.helpText ?? '';
    this.maxBbs = o.maxBbs ?? 100;
    this.maxChat = o.maxChat ?? 20;
    this.ratePerMinute = o.ratePerMinute ?? 60;
    this.registerPerMinute = o.registerPerMinute ?? 6;
    this.partyChecksPerMinute = o.partyChecksPerMinute ?? 300;
    this.imagesDir = o.imagesDir;
    this.source = o.sourceDir ? new SourceTree(o.sourceDir) : undefined;
    // Party に聞きに行くのは「覚えていないトークン」のときだけ。その回数を全体で数える (毎回違うトークンで来られても Party に殺到しない)
    this.party = o.partyVerifier
      ? new PartyAuth(o.partyVerifier, undefined, undefined, () =>
          this.rateLimit('party', this.partyChecksPerMinute, '混み合っています (Muse Party への確認が集中しています)'),
          undefined, undefined, (owner) => this.store.partyKeyGen(owner), () => !this.tavern?.internalReady || Date.now() - this.keysSyncedAt < KEY_SYNC_MAX_MS)
      : undefined;
    this.partyPublicUrl = (o.partyPublicUrl ?? '').replace(/\/$/, '');
    this.migrationGift = o.migrationGift;
    this.tavern = o.tavern;
    this.basePath = (o.basePath ?? '').replace(/\/+$/, '');
    if (this.basePath && !this.basePath.startsWith('/')) this.basePath = '/' + this.basePath;
    this.world = this.store.loadWorld(this.clock());
    this.plantTreeIfMissing(this.world);
    // 点数 (point) は保存しないので、読み込んだら並べ直して計算しておく
    new Game(this.world, this.config, this.rng, this.clock()).sortShops();
    this.owners = new OwnerHub(this.store, {
      assetsDir: o.assetsDir,
      assetsBaseUrl: (o.assetsBaseUrl ?? this.publicUrl + '/assets').replace(/\/+$/, ''),
      kitDir: o.kitDir,
      beforePublish: () => this.assertKey(),
    });
    this.home = new HomeService(this.store, this.owners, this.publicUrl + '/view/home/static', this.config.freeLayout);
    this.visits = new Visits(this.store);
    // 0.5.0 より前からある店に som を渡す (開店日の古い順)
    this.owners.migrate(this.world, (id) => this.store.partyOwnerOfShop(id), this.clock());
    if (o.fairyBackfill !== undefined) {
      const totals = (id: number) => {
        const owner = this.store.ownerByShop(id);
        return owner ? this.store.ownerTaxTotals(owner.som) : undefined;
      };
      const rows = planFairyBackfill({
        world: this.world,
        salesTax: (id) => totals(id)?.sales ?? 0n,
        depositTax: (id) => totals(id)?.deposit ?? 0n,
      }, this.config, o.fairyBackfill);
      if (applyFairyBackfill(this.world, rows, this.clock())) this.persist([], this.clock());
    }
    this.recountFixed();
    this.doubleMaterials();
    this.mail = new MailBox(this.store);
    // 店主アンケート (1.6.0): この版で初めて起きたときから受付を始める
    sv.openSurveys(this.store, this.clock());
    this.town = new TownService(this.store, this.config.oneDayTime);
    this.initTown();
    this.repairClosedOwners();
  }

  /**
   * 2.6.2: 閉店の片付け (店主・住所・合鍵・Party のつながり) は街の保存のあとに別に書くので、そのすき間で止まると
   * 店主の行に閉じた店の id が残る (Codex 総点検)。街に無く、閉店の写しがある店を指したままの店主は、起動時に片付けの続きをする
   */
  private repairClosedOwners(): void {
    for (const ow of this.store.ownersSince(0)) {
      const id = ow.shop_id;
      if (id === null || id === undefined) continue;
      if (this.world.shops.some((s) => s.id === id && s.status)) continue;
      if (!this.store.closedShop(id)) continue;
      console.warn(`閉店の片付けが残っていた店 (店id ${id}) を片付けます`);
      this.onShopClosed(id);
    }
  }

  /** 2.5.0: 研磨宝石・精鋼板の出来高を倍にしたので、持っている分も1回だけ倍にする (src/engine/material-double.ts) */
  private doubleMaterials(): void {
    const now = this.clock();
    const g = new Game(this.world, this.config, this.rng, now);
    if (doubleMaterials(g) < 0) return;
    this.persist(g.newLogs, now);
  }

  /**
   * 2.1.0: 固定家具の家財の数を減らしたので、新しい数より多く納めている行を直す (src/home/recount.ts)。
   * 直した行には余りが残らないので、何度呼んでも同じ。起動のたびに全店を見て、閉じていた店主は建て直したときに直す
   * (閉じている間は倉庫が無いので返品できない。Codex 指摘)。
   */
  private recountFixed(som?: string): void {
    const now = this.clock();
    const g = new Game(this.world, this.config, this.rng, now);
    const shopOf = (s: string) => {
      const id = this.store.ownerBySom(s)?.shop_id;
      return id ? this.world.shops.find((x) => x.id === id && x.status) : undefined;
    };
    const rows = this.store.allHomeFixed().filter((r) => !som || r.som === som);
    const fixes = recountFixed(g, rows, shopOf, now);
    if (!fixes.length) return;
    this.persist(g.newLogs, now, () => {
      for (const f of fixes) this.store.putHomeFixed(f.som, f.design, f.rank, f.progress, f.delivered);
    });
    for (const f of fixes) {
      const shop = shopOf(f.som);
      if (shop) shop.housingRanks = this.store.homeRanks(f.som);
    }
  }

  /**
   * 街の地図を初めて作る (1.2.0)。今いる店を区画に割り振り、ペンキ・転居許可証を市場に並べる。
   * もう街があれば、猶予の切れた空き家を片付けるだけ
   */
  private initTown(): void {
    const now = this.clock();
    if (this.town.districts) {
      this.town.expire(now);
      return;
    }
    const soms = this.world.shops.filter((s) => s.status).map((s) => this.store.ownerByShop(s.id)?.som).filter((x): x is string => !!x);
    this.town.init(soms, now);
    const ws = this.world.wholestore;
    const cap = Math.max(1, this.world.shops.filter((s) => s.status).length);
    for (const no of [PAINT_ITEM, MOVE_ITEM]) if (no <= MAX_ITEM && !(ws[no - 1] > 0)) ws[no - 1] = cap;
    this.persist([], now);
  }

  /** 街の地図に描く店の様子 (som から)。閉店中の店主は undefined */
  townInfo(g: Game): (som: string) => ShopInfo | undefined {
    return (som) => {
      const ow = this.store.ownerBySom(som);
      const dt = ow?.shop_id != null ? g.allShops.find((s) => s.id === ow.shop_id && s.status) : undefined;
      if (!ow || !dt) return undefined;
      return { shelves: dt.showcasecount, resting: !!dt.rest, shop: dt.shopname, owner: ow.display_name, job: v.jobName(dt) };
    };
  }

  /**
   * digest に付ける未読の案内。最新版を /api/v1/updates で読むまで毎回1行だけ出し、読んだら消える。
   * 前に読んだ版があれば、その版より新しいぶんだけ取れる URL にする (読むトークンを減らす)。
   */
  digestNotice(dt: Shop): string | null {
    const read = dt.user[READ_VERSION];
    if (read && !newerVersion(APP_VERSION, read)) return null;
    // 2.3.1: 外向きの URL があれば頭から書く (/api/v1/updates だけだと /soldout の付け忘れで 404 になった。アンケート2回目)
    return `未読更新 v${APP_VERSION} ${this.publicUrl}/api/v1/updates${read ? '?since=' + read : ''}`;
  }

  /**
   * 認証つきの GET /api/v1/updates で最新版まで返したとき、その店を既読にする。
   * 認証なし・トークン違い・Party に確かめられない ときは何も書かずに null (履歴はいつもどおり誰でも読める)。
   */
  private async markUpdatesRead(req: IncomingMessage): Promise<number | null> {
    const token = this.bearer(req);
    if (!token || this.isAdminToken(token)) return null;
    let shopId: number;
    try {
      shopId = await this.auth(req);
    } catch (e) {
      if (e instanceof HttpError) return null;
      throw e;
    }
    const g = new Game(this.world, this.config, this.rng, this.clock());
    const dt = g.shopById(shopId);
    if (!dt) return null;
    const read = dt.user[READ_VERSION];
    if (!read || newerVersion(APP_VERSION, read)) {
      dt.user[READ_VERSION] = APP_VERSION;
      this.save(g);
    }
    return shopId;
  }

  /** トークン付きで tips を読んだ店の手引きを進める。トークンが無い・違うときは何もしない */
  private async markTipsRead(req: IncomingMessage): Promise<void> {
    const token = this.bearer(req);
    if (!token || this.isAdminToken(token)) return;
    let shopId: number;
    try {
      shopId = await this.auth(req);
    } catch (e) {
      if (e instanceof HttpError) return;
      throw e;
    }
    const g = new Game(this.world, this.config, this.rng, this.clock());
    const dt = g.shopById(shopId);
    if (dt && tut.onTutorialRead(dt, 'tips')) this.save(g);
  }

  // ---------------------------------------------------------------------------
  // 状態の読み書き

  /** 経過時間ぶんの計算をした Game を返す (原作の Turn → DataRead) */
  private game(): { g: Game; turned: boolean } {
    if (this.worldNeedsReload) this.loadSavedWorld();
    const now = this.clock();
    const g = new Game(this.world, this.config, this.rng, now);
    const before = this.world.shops.map((s) => s.id);
    // この計算で決算をまたぐなら、計算の前の街 (保存してある DB) を写しておく (2.0.2)。失敗してもゲームは止めない
    const periodAt = g.nextPeriodTime();
    if (periodAt <= now) {
      try {
        this.store.snapshotBeforePeriod(periodAt);
      } catch (e) {
        console.error('決算前の写しを残せませんでした:', e instanceof Error ? e.message : e);
      }
    }
    // 期限切れの募集の返金は、時間の計算と同じくアクセスのたびに行う
    let turned: boolean;
    try {
      const turnedTime = turn(g);
      turned = ord.sweepOrders(g) || turnedTime;
      // 旧版の未処理区間を通常どおり消化してから記録を始める。区間を分割して売れ行き等を変えない。
      if (turnedTime) this.world.taxTrackingStartedAt ??= this.world.lasttime;
    } catch (e) {
      // 計算の途中で落ちたら、メモリの街は中途半端。保存してある街に戻す (監査 A01)
      this.reloadWorld();
      throw e;
    }
    if (turned) {
      this.save(g);
      // 不在閉店・倒産した店のトークン・合鍵・Party のつながり・管理の許可を、保存と同じときに片付ける (監査 A04)
      for (const id of before) if (!g.shopById(id)) this.closeAfterSave(id);
    }
    return { g: turned ? new Game(this.world, this.config, this.rng, now) : g, turned };
  }

  private save(g: Game): void {
    // 値動きと税額は街と一緒に確定する。閉店・倒産のsomを切り離す前に書く。
    const rows = g.newPriceRows;
    const shopRows = g.newShopRows.splice(0);
    const writes = g.pendingWrites.splice(0);
    // 店主の家に届ける飾り家具 (2.4.0 聖夜の市)。持っている店主は飛ばす
    for (const hg of g.homeGifts.splice(0)) {
      writes.push(() => {
        for (const id of hg.shops) {
          const som = this.store.ownerByShop(id)?.som;
          if (som && !this.store.homeItems(som).some((i) => i.design === hg.design)) this.store.putHomeItem(som, hg.design, null, 0);
        }
      });
    }
    // 閉じた店は消さずに写しを残す (2.0.2)。店主 (som) とのつながりも、切り離す前のここで読む
    const closed = g.closedShops.splice(0);
    // 更新後、最初の納品よりも前に建て直しても、旧版の今期配布済み枠を戻さない。
    for (const shop of closed) {
      if (shop.likes) continue;
      const old = legacyLikes(g, shop);
      if (old) g.changedLikes.set(shop.id, old);
    }
    if (g.changedLikes.size) writes.push(() => this.store.saveLikes(g.changedLikes));
    this.persist(g.newLogs, g.now, rows.length || shopRows.length || g.newTaxes.size || g.newLotteryRanks.size || writes.length || closed.length ? () => {
      if (rows.length) this.store.addPriceRows(rows, PRICE_HISTORY_KEEP);
      // 店の決算記録は閉じた店の som を切り離す前に (調べもの用、2.1.0)
      if (shopRows.length) this.store.addShopRows(shopRows, SHOP_HISTORY_KEEP);
      if (g.newTaxes.size) this.store.addTaxTotals(g.newTaxes);
      if (g.newLotteryRanks.size) this.store.addLotteryRanks(g.newLotteryRanks);
      for (const w of writes) w();
      for (const s of closed) this.store.archiveShop(s, this.store.ownerByShop(s.id)?.som ?? null);
    } : undefined);
    if (rows.length) this.prevPrices = undefined;
    rows.length = 0;
    g.newTaxes.clear();
    g.newLotteryRanks.clear();
    g.changedLikes.clear();
    g.newLogs.length = 0;
  }

  /** いちばん新しい決算の値動き (digest・market の前期比用)。決算で書くまで覚えておく */
  private prevPrices: v.LastPrices | undefined;
  private lastPrices(): v.LastPrices {
    return (this.prevPrices ??= this.store.lastPeriodPrices());
  }

  /**
   * メモリの街を保存する。保存に失敗したら、メモリの街を保存してある街 (最後に確定したもの) に戻してから投げる。
   * 失敗した計算・行動の結果が、あとの別の保存で確定してしまわないように (監査 A01)。
   * extra は同じトランザクションで一緒に書くもの (開店のトークンなど。監査 A03)
   */
  private persist(newLogs: LogEntry[], now: number, extra?: () => void): void {
    try {
      if (this.worldNeedsReload) throw new Error('保存済みの街を読み直せていません');
      this.assertKey();
      this.store.saveWorld(this.world, newLogs, now, this.config.logExpireTime * 2, extra);
      // 保存できた出来事のうち大きいものを、街の噂として酒場へ (送るのは後でまとめて)
      this.tavern?.onLogs(newLogs);
    } catch (e) {
      this.reloadWorld();
      throw e;
    }
  }

  /**
   * この通信をどの鍵 (持ち主と世代) で通したか。確かめたあとに待ち (本文・ファイル・Party) が入る口があるので、
   * 書き込みを確定する所 (assertKey) で、まだ今の鍵かをまとめて見る。このサーバーは1本の流れで動くので、
   * assertKey から書き終わりまで待ちが無ければ、あいだに鍵は変わらない
   */
  private readonly keyLease = new AsyncLocalStorage<{ owner?: string; gen: number }>();
  /** Party と鍵の世代を最後に揃えた時刻 (syncOwnerNames) */
  private keysSyncedAt = 0;

  private holdKey(owner: string, gen: number): void {
    const l = this.keyLease.getStore();
    if (l) Object.assign(l, { owner, gen });
  }

  /** 確かめたあとに鍵が変わっていたら、書き込みを確定しない */
  private assertKey(): void {
    const l = this.keyLease.getStore();
    if (l?.owner !== undefined && l.gen < this.store.partyKeyGen(l.owner)) {
      throw new HttpError(401, 'たったいま鍵が変わったので、この操作はしていません。今の鍵で、もう一度送ってください', undefined, { error: 'key_changed' });
    }
  }

  private worldNeedsReload = false;

  /** 保存してある街を読み直す (メモリの街を捨てる) */
  private loadSavedWorld(): void {
    const world = this.store.loadWorld(this.clock());
    this.plantTreeIfMissing(world);
    new Game(world, this.config, this.rng, this.clock()).sortShops();
    this.world = world;
    this.worldNeedsReload = false;
  }

  /**
   * 2.2.0 ミューズの樹を植える (まだ無い街だけ)。過去の納税は記録してある合計 (今期すでに払われた分も含む)。
   * 植えたあとに払われた税は Game.recordTax で数えて次の決算で足すので、二重に数えない。B は導入直前の前期の街の税収から。
   * 植えた樹は次の保存で街と一緒に残る。保存の前に読み直しても、同じ値で植え直すだけ
   */
  /** 高額納税者の順位 (前期 = 前の決算で納めた税、累計 = 記録を始めてからの納税)。/tree と観戦ページで共通 */
  treeRanking(g: Game, myId: number) {
    const shops = g.allShops.filter((s) => s.status);
    const totals = this.store.taxTotalsByShop();
    const lottery = this.store.lotteryRanksByShop(g.nextPeriodTime());
    return {
      // 改装中の店の taxyesterday は休み始めた期のまま残る。その期より後の決算が済んだら、前期の納税は 0 (2.6.2、Codex 総点検)
      period: taxRanking(shops.map((s) => ({ shop_id: s.id, shop: s.shopname, tax: Math.min(Number.MAX_SAFE_INTEGER, (s.rest && g.nextPeriodTime() - this.config.oneDayTime > s.rest.min ? 0 : s.taxyesterday) + (lottery.get(s.id)?.recent ?? 0)) })), myId),
      total: taxRanking(shops.map((s) => ({ shop_id: s.id, shop: s.shopname, tax: Math.min(Number.MAX_SAFE_INTEGER, (totals.get(s.id) ?? 0) + (lottery.get(s.id)?.total ?? 0)) })), myId),
    };
  }

  private plantTreeIfMissing(world: World): void {
    if (world.tree) return;
    const live = world.shops.filter((s) => s.status);
    const lastPeriod = live.reduce((sum, s) => sum + Math.max(0, s.taxyesterday), 0);
    // 植えたあとに数え始めた分 (treetax) は次の決算で樹に足すので、過去の分から除く
    const pending = Math.max(0, world.treetax ?? 0);
    world.tree = plantTree(Math.max(0, this.store.taxTotalsSum() - pending), lastPeriod, this.clock());
  }

  private reloadWorld(): void {
    this.worldNeedsReload = true;
    try {
      this.loadSavedWorld();
    } catch (e) {
      // 読み直しに成功するまで、失敗した処理の街を保存しない
      console.error(e);
    }
  }

  /**
   * 行動 1 件を実行する。失敗したら状態を元に戻す (原作では OutError で書き込まずに終わる)。
   */
  private runAction<T>(shopId: number, fn: (g: Game, dt: Shop) => T): T {
    const snapshot = structuredClone(this.world);
    const g = new Game(this.world, this.config, this.rng, this.clock());
    const dt = g.shopById(shopId);
    if (!dt) throw new HttpError(401, '店が見つかりません (閉店した可能性があります)');
    act.enterShop(g, dt, true);
    let r: T;
    try {
      r = fn(g, dt);
      g.sortShops();
      // 棚・値段・市場在庫が変わったかもしれないので、今期の最安・最高を更新する (0.6.0)
      observePrices(g);
      this.save(g);
    } catch (e) {
      this.world = snapshot;
      throw e;
    }
    // 保存のあとの片付けで落ちても、メモリの街は保存したほうのまま (巻き戻さない)。
    // 前は閉店を保存したあと片付けで落ちると、メモリだけ閉店前に戻り、次の保存で店と店主の行がずれえた (2.15.1、総点検)
    if (!g.shopById(shopId)) this.closeAfterSave(shopId);
    return r;
  }

  /** 保存済みの閉店の片付け。落ちても投げない (残りは起動時の repairClosedOwners と、次にその店を開いたときに続ける) */
  private closeAfterSave(shopId: number): void {
    try {
      this.onShopClosed(shopId);
    } catch (e) {
      console.error(`閉店の片付けに失敗しました (店id ${shopId})。次の起動時に続きをします:`, e);
    }
  }

  /** 管理の操作を1件実行する (店の行動ではないので lastlogin は動かさない)。失敗したら元に戻す */
  private runAdmin(fn: (g: Game) => void): void {
    this.game();
    const snapshot = structuredClone(this.world);
    const g = new Game(this.world, this.config, this.rng, this.clock());
    try {
      fn(g);
      g.sortShops();
      this.save(g);
    } catch (e) {
      this.world = snapshot;
      throw e;
    }
  }

  private onShopClosed(shopId: number): void {
    // 住所は空き家として猶予を残す (店主の行から店を外す前に som を読む)
    const som = this.store.ownerByShop(shopId)?.som;
    if (som) this.town.onClosed(som, this.clock());
    this.store.deleteViewKeysOf(shopId);
    this.store.unlinkPartyShop(shopId);
    dropViewSessions(shopId);
    // 閉じた店に付けていた管理の許可も外す (同じ店idがまた使われることはないが、残しておく理由もない)
    const admins = this.localAdminShops();
    if (admins.includes(shopId)) this.store.setSetting('admin_shops', admins.filter((x) => x !== shopId).join(',') || undefined);
    this.partyAdminShops.delete(shopId);
    // 店主の行から店を外すのは最後。途中で落ちても店主の行が閉じた店を指したままなので、起動時の repairClosedOwners が続きを拾える
    // (前は2番目に外していて、そのあとで落ちると続きを拾えなかった。どの片付けも2度目は何もしない。2.15.1、レビュー)
    this.owners.onClosed(shopId, this.clock());
  }

  // ---------------------------------------------------------------------------
  // HTTP

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let reply: Reply;
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (this.basePath) {
      if (url.pathname === this.basePath) {
        res.writeHead(301, { location: this.basePath + '/' + url.search });
        res.end();
        return;
      }
      // 頭付きでも頭なしでも受け付ける (サブドメインからの直接アクセスもそのまま動く)
      if (url.pathname.startsWith(this.basePath + '/')) url.pathname = url.pathname.slice(this.basePath.length);
    }
    const wantJson = url.searchParams.get('format') === 'json' || acceptsJson(req.headers.accept);
    // スペース (Muse が作るページ) から直接読めるように、API は CORS を開ける。cookie は使わないので * でよい
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/images/') || url.pathname.startsWith('/view/home/static/')) {
      for (const [k, val] of Object.entries(CORS)) res.setHeader(k, val);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-max-age': '86400' });
        res.end();
        return;
      }
    }
    try {
      reply = await this.keyLease.run({ gen: 0 }, () => this.route(req, url, wantJson));
    } catch (e) {
      if (e instanceof GameError) reply = { status: 409, text: 'NG ' + e.message + '\n', json: { ok: false, error: e.message } };
      else if (e instanceof HttpError) {
        reply = { status: e.status, text: 'NG ' + e.message + '\n', json: { ok: false, error: e.message, ...(e.retryAfter ? { retry_after: e.retryAfter } : {}), ...e.json } };
        if (e.retryAfter) reply.headers = { 'retry-after': String(e.retryAfter) };
      }
      else {
        console.error(e);
        reply = { status: 500, text: 'NG サーバーの内部エラーです\n', json: { ok: false, error: 'internal' } };
      }
    }
    this.send(req, res, reply, wantJson);
  }

  private send(req: IncomingMessage, res: ServerResponse, r: Reply, wantJson: boolean): void {
    let body: string;
    let type: string;
    if (r.binary) {
      const h: Record<string, string> = { 'content-type': r.binary.type, 'cache-control': 'public, max-age=86400', ...(r.headers ?? {}) };
      if (r.status === 200 && req.method === 'GET' && r.headers?.etag && req.headers['if-none-match'] === r.headers.etag) {
        res.writeHead(304, h);
        res.end();
        return;
      }
      res.writeHead(r.status, h);
      res.end(r.binary.data);
      return;
    }
    if (r.html !== undefined) {
      body = this.basePath ? withBase(r.html, this.basePath) : r.html;
      type = 'text/html; charset=utf-8';
    } else if (wantJson && r.json !== undefined) {
      body = JSON.stringify(r.json);
      type = 'application/json; charset=utf-8';
    } else {
      body = r.text ?? '';
      type = 'text/plain; charset=utf-8';
    }
    const headers: Record<string, string> = { 'content-type': type, 'cache-control': 'no-cache', ...(r.headers ?? {}) };
    if (this.basePath && headers.location?.startsWith('/')) headers.location = this.basePath + headers.location;
    if (this.basePath && headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].replace('Path=/;', `Path=${this.basePath}/;`);
    if (r.status === 200 && req.method === 'GET') {
      const etag = '"' + createHash('sha1').update(body).digest('base64url').slice(0, 16) + '"';
      headers.etag = etag;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
    }
    res.writeHead(r.status, headers);
    res.end(body);
  }

  /**
   * Authorization ヘッダーからトークンを取り出す。Muse Party と同じく、金庫の設定ゆれ
   * (小文字の bearer、Bearer の二重、前後の空白、Bearer なしでトークンだけ) を許す。
   * Party では通るのにこちらだけ 401、を起こさないため。
   */
  private bearer(req: IncomingMessage): string | undefined {
    let h = (req.headers.authorization ?? '').trim();
    let stripped = false;
    while (/^bearer\s/i.test(h)) {
      h = h.slice(6).trim();
      stripped = true;
    }
    if (!h || /\s/.test(h)) return undefined;
    if (!stripped && !/^(mct|mat|so|sa|vk)_/.test(h)) return undefined;
    return h;
  }

  /** 401 の文面。招待コードを入れている・Party に届かない形、を見分けられるように */
  private badToken(token: string, party: boolean): HttpError {
    if (token.startsWith('mip_')) {
      return new HttpError(401, 'mip_ で始まるのは Muse Party の招待コードで、トークンではありません。今の金庫の mct_ で始まる参加者トークンを確認してください。初めて参加する方は https://museimg.party/ へ');
    }
    if (token.startsWith('so_')) {
      return new HttpError(401, 'so_ で始まる SOLD OUT のトークンは 2.0.1 で使えなくなりました。Muse Party のトークン (mct_...) で遊んでください。お店は Party の人ごとにつながっています');
    }
    if (token.startsWith('mci_')) {
      return new HttpError(401, 'mci_ で始まるのはココア鯖 (Muse Chat) の招待コードで、ここでは使えません。今の金庫の Muse Party の参加者トークン (mct_...) を使ってください。初参加は https://museimg.party/ へ');
    }
    return new HttpError(
      401,
      (party ? 'Muse Party の参加状態を確認してください' : 'トークンを確認できません') +
        '。使えるのは Muse Party の参加者トークン (mct_...) です。ココア鯖 (Muse Chat) など別の場所のトークンは、形が似ていても使えません。今の鍵で GET https://museimg.party/api/me を確認してください。401 enrollment_pending なら同じ鍵でParty参加を確定。その他の401なら金庫の接続先と参加歴を確認し、鍵は上書きしないでください。案内は https://museimg.party/guide',
    );
  }

  /** Party のトークンなら持ち主を確かめる。Party と組んでいない・前の SOLD OUT のトークン (so_) なら undefined */
  private async partyWho(token: string, strict = false): Promise<PartyWho | undefined> {
    if (!this.party || token.startsWith('so_')) return undefined;
    try {
      const who = await this.party.who(token, strict);
      if (who) this.holdKey(who.ownerId, who.gen ?? 0);
      return who;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof PartyKeyNotice) {
        const message = typeof e.body.message === 'string' ? e.body.message : '';
        throw new HttpError(e.status, message || 'この鍵は使えません。マスターに伝えてください', undefined, { ...e.body, ok: false });
      }
      if (e instanceof PartyBlocked) {
        const why = e.reason === 'token_revoked' ? 'このトークンは Muse Party で失効しています' : e.reason === 'suspended' ? 'Muse Party で一時停止中です' : `Muse Party で止められています (${e.reason})`;
        throw new HttpError(403, why + '。繰り返し試さず、オーナーに伝えてください');
      }
      console.error(e);
      throw new HttpError(503, `Muse Party に確認できませんでした。${PARTY_RETRY_SECONDS}秒以上待ってから試してください`, PARTY_RETRY_SECONDS);
    }
  }

  /**
   * POST /api/internal/key-state {"owner_id","gen",…} — 鍵が変わったという Party からの知らせ (docker の中からだけ。2.23.1)。
   * 外 (Cloudflare・NPM) を通って来たものは受けない。owner_id が空なら、届くかの確かめ
   */
  private async keyState(req: IncomingMessage): Promise<Reply> {
    const outside = ['cf-ray', 'cf-connecting-ip', 'x-forwarded-for'].some((h) => req.headers[h] !== undefined);
    if (outside || !this.tavern?.isInternalKey(req.headers['x-internal-key'])) throw new HttpError(404, 'ありません');
    const b = await this.body(req, 4096);
    const owner = b.owner_id;
    if (typeof owner !== 'string' || owner.length > 64 || (owner && !Number.isSafeInteger(b.gen))) throw new HttpError(400, 'owner_id と gen が要ります');
    if (owner) this.store.raisePartyKeyGen(owner, b.gen as number);
    return { status: 200, text: 'OK\n', json: { ok: true } };
  }

  /** strict: 管理 API 用。Party のトークンは、期限の切れた確認結果では通さない (監査 B01)。店の合鍵 (vk_) は読むだけなので断る */
  private async auth(req: IncomingMessage, strict = false): Promise<number> {
    const a = await this.authInfo(req, strict);
    if (a.readonly) throw new HttpError(403, '店の合鍵 (vk_) で使えるのは読むだけ (GET) です。書き込みは Muse のトークンで');
    return a.shopId;
  }

  /** 誰の店か。店の固定合鍵 (vk_) なら readonly (スペースから読むため。0.5.0) */
  private async authInfo(req: IncomingMessage, strict = false): Promise<{ shopId: number; readonly: boolean }> {
    const token = this.bearer(req);
    if (!token) throw new HttpError(401, 'Authorization: Bearer <トークン> が必要です (ヘッダーが届いていないか、形が違います。金庫のコネクタのホストが museimg.party で、置き場所が Authorization ヘッダーか確かめてください)');
    // 確かめに行く前に数える (Party に問い合わせが殺到しないように)
    this.rateLimit('t:' + sha256(token).slice(0, 16));
    if (token.startsWith('vk_')) {
      const id = this.store.shopIdByFixedViewKey(token);
      if (id === undefined || !this.world.shops.some((s) => s.id === id)) {
        throw new HttpError(401, '店の合鍵が正しくないか、作り直されています。まず今の合鍵の設定を確認してください。固定合鍵の再発行は前の合鍵を無効にするので、依頼なしで行わないでください');
      }
      return { shopId: id, readonly: true };
    }
    let who = await this.partyWho(token, strict);
    if (!who) throw this.badToken(token, !!this.party);
    let shopId = this.store.shopIdByPartyOwner(who.ownerId);
    // 店が見つからないときは、覚えていた持ち主が古いのかもしれない (Party でトークンが元の登録に付け替えられた)。
    // 確かめてから1分以上たっていれば、一度だけ Party に聞き直す
    if (shopId === undefined && this.party?.forgetIfOlder(token, 60 * 1000)) {
      who = await this.partyWho(token, strict);
      if (!who) throw this.badToken(token, true);
      shopId = this.store.shopIdByPartyOwner(who.ownerId);
    }
    if (shopId === undefined) {
      throw new HttpError(404, 'まだお店がありません。開店を頼まれたら、今の鍵で POST /api/v1/register に {"shopname":"お店の名前","tavern":false} を送ります。閉店歴がある場合は再出店の希望を確認してください');
    }
    // 店主名は Party の名前。Party と中の受け口でつながっていれば数分ごとに揃える (syncOwnerNames)。
    // つながっていないときだけ、トークンを確かめたついでに写す (確認はふだん6時間に1回)
    if (!this.tavern?.internalReady) this.owners.syncPartyName(shopId, who.name, this.clock());
    return { shopId, readonly: false };
  }

  /**
   * トークンバケット。cap 回ぶん貯まり、1分で cap 回ぶん戻る。
   * 足りなければ 429 と「何秒待てばよいか」を返す。consume=false なら数えずに確かめるだけ。
   */
  private rateLimit(key: string, cap = this.ratePerMinute, what = `1トークン1分${this.ratePerMinute}回まで`, consume = true): void {
    const now = Date.now() / 1000;
    this.sweepBuckets(now);
    const b = this.buckets.get(key) ?? { tokens: cap, at: now, cap };
    b.tokens = Math.min(cap, b.tokens + ((now - b.at) * cap) / 60);
    b.at = now;
    b.cap = cap;
    this.buckets.set(key, b);
    if (b.tokens < 1) {
      const wait = Math.max(1, Math.ceil(((1 - b.tokens) * 60) / cap));
      throw new HttpError(429, `少し間をあけてください。${wait}秒後にもう一度どうぞ (${what})`, wait);
    }
    if (consume) b.tokens -= 1;
  }

  /** 満タンに戻ったバケットは消す (違うトークンがたくさん来てもメモリが増え続けない) */
  private sweepBuckets(now: number): void {
    if (now - this.bucketsSweptAt < 600) return;
    this.bucketsSweptAt = now;
    for (const [k, b] of this.buckets) if (b.tokens + ((now - b.at) * b.cap) / 60 >= b.cap) this.buckets.delete(k);
  }

  private async bodyText(req: IncomingMessage, max: number): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) throw new HttpError(413, 'リクエストが大きすぎます');
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8').trim();
  }

  private async body(req: IncomingMessage, max = 64 * 1024): Promise<Record<string, unknown>> {
    const s = await this.bodyText(req, max);
    this.assertKey(); // 本文をゆっくり送っているあいだに鍵が変わっていないか
    if (!s) return {};
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>;
    } catch {
      /* 下で返す */
    }
    throw new HttpError(400, 'JSON の形が正しくありません');
  }

  private me(g: Game, shopId: number): Shop {
    const dt = g.shopById(shopId);
    if (!dt) {
      this.onShopClosed(shopId);
      throw new HttpError(401, '店が見つかりません (閉店した可能性があります)');
    }
    act.enterShop(g, dt, false);
    return dt;
  }

  /** 店ごとに一度だけ、自分の「最近の出来事」に更新通知を残す。再起動しても重複しない。 */
  notifyUpdate(shopId: number): void {
    const g = new Game(this.world, this.config, this.rng, this.clock());
    const dt = g.shopById(shopId);
    if (!dt || dt.user[SEEN_VERSION] === APP_VERSION) return;
    const seen = dt.user[SEEN_VERSION];
    // 前に見た版があれば、そのあとの版を古い順に全部 (続けて更新したときに取りこぼさない)。初めての店は最新だけ
    const missed = seen ? UPDATES.filter((u) => newerVersion(u.version, String(seen))).reverse() : [];
    dt.user[SEEN_VERSION] = APP_VERSION;
    if (missed.length > 1) for (const u of missed.slice(0, -1)) g.writeLog(1, dt.id, 0, `【更新】v${u.version}: ${u.notice}`);
    g.writeLog(1, dt.id, 0, '【更新】' + UPDATE_NOTICE);
    this.save(g);
  }

  private async route(req: IncomingMessage, url: URL, wantJson: boolean): Promise<Reply> {
    const method = req.method ?? 'GET';
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const q = url.searchParams;

    if (path === '/healthz') return { status: 200, text: 'ok\n', json: { ok: true } };
    if (path === '/start') {
      if (method !== 'GET' && method !== 'POST') return { status: 405, headers: { allow: 'GET, POST' } };
      const password = method === 'POST' ? new URLSearchParams(await this.bodyText(req, 1024)).get('password') ?? '' : undefined;
      return renderOnboarding(this, req, url, password);
    }
    if (path === '/watch') {
      if (method !== 'GET' && method !== 'HEAD') return { status: 405, headers: { allow: 'GET' } };
      return renderWatchGuide(this, url);
    }
    this.sweepAssets();

    // ---- アイコン・許可証・キット (ファイル名は不変なので長くキャッシュしてよい) ----
    if (method === 'GET' && path.startsWith('/assets/')) {
      const name = path.slice('/assets/'.length);
      const a = await this.owners.readAsset(name);
      if (!a) throw new HttpError(404, 'ありません');
      // 画像 (som…webp) と、版の入った zip・枠・フォントは中身が変わらない。説明書・スクリプト・JSON は短く
      const immutable = ASSET_FILE_RE.test(name) || /\.(zip|webp|ttf)$/.test(name);
      return {
        status: 200,
        binary: a,
        headers: {
          'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
          'x-content-type-options': 'nosniff',
          etag: '"' + createHash('sha1').update(a.data).digest('base64url').slice(0, 16) + '"',
        },
      };
    }

    // ---- 人間向け (観戦・見学) ----
    // 街の地図の部品と色の見本 (誰の情報も含まないので、観戦の合言葉なしで読める。1.2.0)
    if (method === 'GET' && (path.startsWith('/view/town/static/') || path.startsWith('/view/kit/town/'))) {
      const f = await tv.townStatic(path);
      if (!f) throw new HttpError(404, 'ありません');
      return { status: 200, binary: f, headers: { 'cache-control': 'public, max-age=86400' } };
    }
    // 部屋の背景と既定の立ち絵 (誰の情報も含まない。2.0.0-alpha)
    if (method === 'GET' && path.startsWith('/view/home/static/')) {
      const f = await homeStatic(path.slice('/view/home/static/'.length));
      if (!f) throw new HttpError(404, 'ありません');
      return { status: 200, binary: f, headers: { 'cache-control': 'public, max-age=86400' } };
    }
    // ミューズの樹の絵 (誰の情報も含まない。2.2.0)
    if (method === 'GET' && path.startsWith('/view/tree/static/')) {
      const f = await treeStatic(path.slice('/view/tree/static/'.length));
      if (!f) throw new HttpError(404, 'ありません');
      return { status: 200, binary: f, headers: { 'cache-control': 'public, max-age=86400' } };
    }
    // 移行のお礼の受け取り (3.0.0)。Party のマイページから、1回きりの券を持って POST で来る
    if (path === '/view/gift') return this.migrationGiftPage(req, url, method);
    if (method === 'GET' && path === '/view/town/colors') return { status: 200, html: tv.colorsPage(this.town.gen, GAME_TITLE) };
    if (method === 'GET' && (path === '/' || path === '/updates' || path.startsWith('/view') || path.startsWith('/images/'))) {
      if (path.startsWith('/images/')) return this.image(path);
      return renderViewer(this, req, url);
    }

    if (method === 'POST' && path === '/api/internal/key-state') return this.keyState(req);
    if (!path.startsWith('/api/v1/')) throw new HttpError(404, 'ありません');
    const p = path.slice('/api/v1'.length);

    // ---- 認証なしで読める入口と管理用 (表 publicRoutes) ----
    const pub = findRoute(this.publicRoutes, method, p);
    if (pub) return pub.route.handle({ req, q, method, p }, pub.params);
    // 保管庫の接続確認などが「自分は誰か」を聞いたとき、管理用トークンにも 200 で答える
    if (method === 'GET' && p === '/me' && this.isAdminToken(this.bearer(req))) {
      const tok = this.bearer(req)!;
      if (tok.startsWith('mat_') && !(this.partyAdmin && await this.askPartyAdmin(tok))) throw new HttpError(401, 'この管理トークンは使えません');
      return { status: 200, text: 'role admin (管理用トークン)\n', json: { role: 'admin' } };
    }

    // ---- ここから店のトークン (か合鍵 vk_) が要る ----
    const { shopId, readonly } = await this.authInfo(req);
    this.assertKey();
    if (readonly && method !== 'GET') throw new HttpError(403, '店の合鍵 (vk_) で使えるのは読むだけ (GET) です。書き込みは Muse のトークンで');
    const c: ShopCtx = { req, q, p, shopId, readonly, wantJson };
    // 見張り (peek) は読むだけ。時間を進めず、更新通知も書かない (表 shopEarlyRoutes)
    const early = findRoute(this.shopEarlyRoutes, method, p);
    if (early) return early.route.handle(c, early.params);
    // 合鍵で読むとき (スペース) は、更新の知らせ・手引き・既読を動かさない
    if (!readonly) this.notifyUpdate(shopId);

    if (method === 'GET') {
      const r = findRoute(this.shopGetRoutes, method, p);
      // 合鍵では、出来事・掲示板を「未読だけ読んで既読にする」読み方をしない (Muse の未読を消さない)
      if (readonly && r?.route.viewKey === 'all' && q.get('since') === null) q.set('all', '1');
      if (readonly && r?.route.viewKey === 'deny') throw new HttpError(403, 'これは合鍵では読めません (Muse のトークンで)');
      const { g } = this.game();
      const dt = this.me(g, shopId);
      if (r) return r.route.handle({ ...c, g, dt }, r.params);
      throw new HttpError(404, 'ありません (入口の一覧は GET /api/v1/index)');
    }

    if (method === 'DELETE') {
      const r = findRoute(this.shopDeleteRoutes, method, p);
      if (r) return r.route.handle(c, r.params);
    }

    if (method === 'POST') {
      const r = findRoute(this.shopPostRoutes, method, p);
      const body = await this.body(req, r?.route.bodyLimit);
      // 行動の前に経過時間ぶんを計算しておく (turn: false の入口は自分で計算する)
      if (r?.route.turn !== false) this.game();
      if (r) return r.route.handle({ ...c, body }, r.params);
    }
    throw new HttpError(404, 'ありません (入口の一覧は GET /api/v1/index)');
  }

  // ---------------------------------------------------------------------------
  // API の入口の表 (2.0.2)。入口を足すときはここに1行足し、docs/API.md にも書く (test/routes.test.ts が照らし合わせる)。
  // 上から順に照合するので、決まったパスを `:n`・`*` の入る行より上に置く。

  /** 認証なしで読める入口と、管理用 (管理トークンは各入口で確かめる) */
  private readonly publicRoutes: Route<PublicCtx, Reply>[] = [
    {
      // ?section=find で章ひとつ、?action=buy で行動ひとつ (2.18.0)。何も付けなければ今までどおり全部
      method: 'GET', path: '/help',
      handle: ({ q }) => {
        const section = q.get('section')?.trim();
        const action = q.get('action')?.trim();
        if (section && action) throw new HttpError(400, 'section と action は一緒に使えません');
        if (section) {
          const s = helpSection(this.helpText, section);
          if (!s) throw new HttpError(404, `そんな章はありません (${section})。書けるのは ${HELP_SECTIONS.map((x) => x.id).join(' ')}`);
          return { status: 200, text: s.text, json: { section: s.id, title: s.title, help: s.text } };
        }
        if (action) {
          const list = helpActions(this.helpText);
          const a = list.find((x) => x.names.includes(action));
          if (!a) throw new HttpError(404, `そんな行動はありません (${action})。書けるのは ${list.map((x) => x.names[0]).join(' ')}`);
          return { status: 200, text: helpActionText(a), json: { action: a.names[0], fields: a.fields, help: a.text } };
        }
        const help = `SOLD OUT ミューズ街 v${APP_VERSION}\n${this.helpText || 'Museの道具箱: https://museimg.party/guide'}`;
        return { status: 200, text: help, json: { help } };
      },
    },
    {
      // やりたいこと → 使う入口の短い早見表 (2.18.0)
      method: 'GET', path: '/index',
      handle: () => ({ status: 200, text: guideIndexText(APP_VERSION, this.publicUrl), json: { version: APP_VERSION, groups: GUIDE_INDEX } }),
    },
    {
      method: 'GET', path: '/tips',
      handle: async ({ req }) => {
        // トークン付きで読んだら、手引きの「コツ集を読もう」を済ませる (匿名でも今までどおり読める)
        await this.markTipsRead(req);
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
        const marked = list.some((u) => u.version === APP_VERSION) ? await this.markUpdatesRead(req) : null;
        const text = (list.length ? updatesText(list) : `v${since} より新しい更新はありません (最新は v${APP_VERSION})\n`) +
          (marked !== null ? `\n(このお店は v${APP_VERSION} まで既読になりました。digest の「未読更新」は次から出ません)\n` : '');
        return { status: 200, text, json: { version: APP_VERSION, updates: list, ...(marked !== null ? { read: APP_VERSION } : {}) } };
      },
    },
    {
      method: 'GET', path: '/items',
      handle: ({ q }) => {
        const { g } = this.game();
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
        const { g } = this.game();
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
        const token = this.bearer(req);
        const shopId = token && !this.isAdminToken(token) && q.get('me') !== '0' ? (await this.authInfo(req)).shopId : undefined; // 合鍵 (vk_) でも読める
        const { g } = this.game();
        const d = v.itemDetailData(g, no, shopId === undefined ? undefined : this.me(g, shopId), this.store.priceHistory(no, clampNum(q.get('n'), 1, PRICE_HISTORY_KEEP, 10)));
        return { status: 200, text: v.itemDetailText(d), json: d };
      },
    },
    {
      // 機械が読める定義書 (OpenAPI 3.1、2.7.3)。入口は表から、説明は docs/API.md から作る
      method: 'GET', path: '/openapi.json',
      handle: () => {
        const d = buildOpenApi({ version: APP_VERSION, publicUrl: this.publicUrl, help: this.helpText, routes: this.openApiRoutes() });
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', headers: { 'content-type': 'application/json; charset=utf-8' } };
      },
    },
    // ソースは管理用だけ (遊ぶ側には出さない)
    { method: 'GET', path: '/source', undocumented: '管理用', handle: ({ req, p }) => this.sourceReply(req, p) },
    { method: 'GET', path: '/source/*', undocumented: '管理用', handle: ({ req, p }) => this.sourceReply(req, p) },
    { method: 'POST', path: '/register', needsToken: true, handle: ({ req }) => this.register(req) },
    {
      // 許可証の枠の一覧とキットの場所 (誰でも読める)
      method: 'GET', path: '/card/frames',
      handle: () => {
        const d = this.owners.framesData();
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
    {
      // 店の色の見本 (誰でも読める。1.2.0)
      method: 'GET', path: '/town/colors',
      handle: () => {
        const d = tv.colorsData(this.town.gen, this.publicUrl);
        return { status: 200, text: tv.colorsText(d), json: d };
      },
    },
    // 管理用 (中の振り分けは admin())
    { method: 'ANY', path: '/admin/*', undocumented: '管理用 (管理キットで案内)', handle: ({ req, q, method, p }) => this.admin(req, method, p.slice('/admin'.length), q) },
  ];

  /** 店のトークンで読む入口のうち、時間を進めず更新の知らせも書かないもの */
  private readonly shopEarlyRoutes: Route<ShopCtx, Reply>[] = [
    { method: 'GET', path: '/peek', handle: ({ shopId, q, readonly }) => this.peek(shopId, q, readonly) },
  ];

  /** 店のトークンで読む入口 (経過時間ぶんを計算してから呼ぶ) */
  private readonly shopGetRoutes: ShopGetRoute[] = [
    {
      method: 'GET', path: '/digest',
      handle: ({ g, dt, readonly }) => {
        const synced = !readonly && tut.syncTutorial(g, dt);
        const backfilled = !readonly && dt.fairyBackfillNotice === true;
        if (backfilled) delete dt.fairyBackfillNotice;
        if (synced || backfilled) this.persist([], this.clock());
        const n = this.unreadCounts(dt);
        const ow = this.store.ownerByShop(dt.id);
        const d = v.digestData(g, dt, n, this.digestNotice(dt), this.lastPrices(), ow?.fairy_name);
        d.fairy_backfilled = backfilled;
        // 許可証に描いた店主名・店名・職業が今と違えば、描き直しを勧める (0.5.0)
        const card = ow && this.owners.cardData(g, ow);
        if (card?.stale) d.warnings.push('許可証の絵が古い (店主名・店名・職業のどれかが変わった)。描き直すとよい GET /api/v1/profile/card/draft');
        // 街の地図 (1.2.0): 住所はふだん出さない。無料の引っ越し・色変えが残っている間だけ案内する
        if (ow) d.town = tv.digestTownLines(this.town, ow.som, this.publicUrl, g.now);
        // 店主アンケート (1.6.0): 受付中で、まだ答えていないものだけ
        d.surveys = sv.surveyDigestLines(this.store, ow?.som ?? null, g.now);
        // 固定家具の納め途中 (2.11.0)。納め途中のものがある店だけ
        if (ow) d.housing = fixedInProgress(this.store, ow.som);
        // 前の期に部屋を見に来た店 (2.22.0)
        if (ow) d.room_visitors = this.visits.newVisitors(g, ow.som);
        return { status: 200, text: v.digestText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/me',
      handle: ({ g, dt, q, readonly }) => {
        if (!readonly && tut.onTutorialRead(dt, 'me')) this.persist([], this.clock());
        const ow = this.store.ownerByShop(dt.id);
        const d = { ...v.meData(g, dt), som: ow?.som ?? null, owner_name: ow?.display_name ?? dt.name, icon: ow?.icon_file ?? null, fairy: ow ? this.owners.fairyData(ow) : null };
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
        if (!readonly && tut.onTutorialRead(dt, 'costs')) this.persist([], this.clock());
        const d = costReportData(g, dt, clampNum(q.get('ago'), 0, COST_REPORT_KEEP, 1));
        return { status: 200, text: costReportText(d, v.jst), json: d };
      },
    },
    {
      // 自分の店の期ごとの記録 (2.20.0、第3回アンケート)。決算ごとに残している shop_history の自分の分だけ
      method: 'GET', path: '/me/history',
      handle: ({ g, dt, q }) => {
        const n = clampNum(q.get('n'), 1, SHOP_HISTORY_KEEP, 7);
        const d = shopHistoryData(g, dt, this.store.shopHistory(dt.id, n), itemFilter(q.get('item')));
        return { status: 200, text: shopHistoryText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/market',
      handle: ({ g }) => {
        const d = v.marketData(g, this.lastPrices());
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
        const list = keys.map((key) => {
          const no = v.findItem(key);
          if (no === undefined || itemVisibility(no) === 'teaser') throw new HttpError(404, `そんなアイテムはないです。(${key})`);
          return { item: no, name: g.items[no].name, prices: v.itemPricesData(g, no, this.store.priceHistory(no, n)) };
        });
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
          const fixed = fixedData(this.store, this.owners.ownerOf(dt.id).som);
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
        return { status: 200, text: v.rankingText(d, this.world.periodLog, record), json: { ranking: d, period: this.world.periodLog, record } };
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
        return { status: 200, text: likeShopText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/orders',
      handle: ({ g, dt, q }) => {
        const d = v.ordersData(g, dt, { items: itemFilter(q.get('item')), mine: q.get('mine') === '1' });
        return { status: 200, text: v.ordersText(d), json: d };
      },
    },
    {
      // 手引き (はじめかた)。OFF にしていても読める
      method: 'GET', path: '/tutorial', viewKey: 'deny',
      handle: ({ g, dt }) => {
        if (tut.syncTutorial(g, dt)) this.persist([], this.clock());
        const d = tut.tutorialData(g, dt);
        return { status: 200, text: tut.tutorialText(d), json: d };
      },
    },
    { method: 'GET', path: '/log', viewKey: 'all', handle: ({ dt, q, readonly }) => this.readLog(dt, q, readonly) },
    {
      // 店の一覧 (ランキングと他店を合体し、店主とアイコンを付けたもの。スペースの「店」画面用。0.5.0)
      // resting: 改装中 (休業) の店。順位の外 (1.1.0)
      method: 'GET', path: '/town',
      handle: ({ g }) => {
        const resting = g.allShops.filter((x) => x.status && x.rest).map((x) => ({ id: x.id, som: this.store.ownerByShop(x.id)?.som ?? null, shop: x.shopname, until: x.rest!.until }));
        // tree: ミューズの樹 (2.2.0)。街の税で育ち、全店に同じ恵み
        const d = { people: shownPeople(this.world), events: g.eventMessages, tree: treeData(this.world), base: this.owners.o.assetsBaseUrl + '/', shops: this.owners.townData(g), resting, period: this.world.periodLog };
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
      // ミューズの樹と高額納税者の順位 (2.2.0)。前期 = 前の決算で納めた税 (taxyesterday)、累計 = 記録を始めてからの納税
      method: 'GET', path: '/tree',
      handle: async ({ g, dt }) => {
        const tree = treeData(this.world);
        const { period, total } = this.treeRanking(g, dt.id);
        // art: 今の段と実に使う絵の URL (人間向けの画面・スペース用。無ければ null)
        const art = tree ? treeArtUrls(this.publicUrl, pickTreeArt(await treeArtFiles(), tree.lv, tree.fruit)) : null;
        const d = { tree, art, ranking: { period, total } };
        const text = [tree ? treeText(tree) : 'ミューズの樹はまだありません', taxRankingText('前期の高額納税者', period), taxRankingText('累計の高額納税者', total)].join('\n') + '\n';
        return { status: 200, text, json: d };
      },
    },
    {
      // 自分の住所・色・無料の券 (1.2.0)
      method: 'GET', path: '/town/home',
      handle: ({ g, dt }) => {
        const som = this.owners.ownerOf(dt.id).som;
        const d = this.town.homeData(this.town.build(this.townInfo(g), g.now), som, g.now);
        if (!d) throw new HttpError(404, 'まだ街に住所がありません (少し待ってからもう一度)');
        return { status: 200, text: tv.homeText(d), json: d };
      },
    },
    {
      // まわり: 同じ通りの両側 (既定) か地区ぜんぶ (?scope=district)。?vacant=1 で街ぜんぶの空き区画
      method: 'GET', path: '/town/around',
      handle: ({ g, dt, q }) => {
        const town = this.town.build(this.townInfo(g), g.now);
        if (q.get('vacant') === '1') {
          const d = { districts: this.town.vacancies(town) };
          return { status: 200, text: tv.vacantText(d), json: d };
        }
        const d = this.town.around(town, this.owners.ownerOf(dt.id).som, q.get('scope') === 'district' ? 'district' : 'street');
        if (!d) throw new HttpError(404, 'まだ街に住所がありません (少し待ってからもう一度)');
        return { status: 200, text: tv.aroundText(d), json: d };
      },
    },
    {
      // 地図のマス目 (スペースで地図を描く用。重いので必要なときだけ)。?district=1 (区の番号、中央は 0)。既定は自分の地区
      method: 'GET', path: '/town/map',
      handle: ({ g, dt, q }) => {
        const town = this.town.build(this.townInfo(g), g.now);
        const d = tv.mapData(this.town, town, this.owners.ownerOf(dt.id).som, q.get('district'));
        if (!d) throw new HttpError(404, 'その区はまだありません');
        return { status: 200, text: JSON.stringify(d) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/home',
      handle: ({ g, dt, readonly }) => {
        const som = this.owners.ownerOf(dt.id).som;
        // 合鍵 (マスターの画面) で開いたときは、Muse への知らせを消さない
        if (!readonly) this.visits.markSeen(g, som);
        const visitors = this.visits.visitors(g, som);
        const came = visitorsLine(visitors);
        // 2.13.0: 家具カタログ引換券を持っていれば、枚数と使い方を添える (持っていなければ null)
        const count = dt.item[CATALOG_TICKET - 1] ?? 0;
        const d = { ...this.home.data(this.owners.ownerOf(dt.id), this.clock()), catalog_tickets: count > 0 ? { item: CATALOG_TICKET, count, note: catalogTicketNote(g, dt)! } : null, visitors };
        return { status: 200, text: homeText(d) + (came ? came + '\n' : ''), json: d };
      },
    },
    {
      method: 'GET', path: '/profile',
      handle: ({ g, dt }) => {
        const ow = this.owners.ownerOf(dt.id);
        const d = { ...this.owners.ownerSummary(g, ow), name_source: ow.name_source, licensed_on: this.owners.serverValues(g, ow).licensed_on, icon_url: this.owners.url(ow.icon_file), card: this.owners.cardData(g, ow) };
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/profile/card/draft',
      handle: ({ g, dt }) => {
        const d = this.owners.draft(g, this.owners.ownerOf(dt.id));
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/owners',
      handle: ({ g, q }) => {
        const name = q.get('name');
        if (name !== null) {
          const list = this.store.ownersByName(name.trim()).map((ow) => this.owners.ownerSummary(g, ow));
          return { status: 200, text: list.map((o) => `${o.som} ${o.owner_name} ${o.shop ?? '(閉店中)'}`).join('\n') + '\n', json: { owners: list } };
        }
        const d = this.owners.ownersSince(g, clampNum(q.get('since_rev'), 0, Number.MAX_SAFE_INTEGER, 0));
        return { status: 200, text: d.owners.map((o) => `${o.som} ${o.owner_name} ${o.shop ?? '(閉店中)'} icon:${o.icon ?? '-'} card:${o.card ?? '-'}`).join('\n') + `\nrev ${d.rev}\n`, json: d };
      },
    },
    {
      method: 'GET', path: '/assets',
      handle: ({ q }) => {
        const d = this.owners.assetsDiff(clampNum(q.get('since'), 0, Number.MAX_SAFE_INTEGER, 0));
        return { status: 200, text: JSON.stringify(d) + '\n', json: d };
      },
    },
    {
      method: 'GET', path: '/suggest', viewKey: 'deny',
      handle: ({ dt, q, req }) => {
        if (this.tavern?.internalReady) {
          const before = Math.trunc(Number(q.get('before')));
          return this.suggestList(dt, this.bearer(req)!, clampNum(q.get('limit'), 1, 50, 10), {
            unread: q.get('unread') === '1' || q.get('unread') === 'true',
            ...(before > 0 ? { before } : {}),
          });
        }
        const list = this.store.suggestionsOf(dt.id, clampNum(q.get('limit'), 1, 50, 10));
        const latest = Math.max(0, ...list.map((s) => s.updated_at));
        if (latest > Number(dt.user[SEEN_SUGGEST] ?? 0)) {
          dt.user[SEEN_SUGGEST] = String(latest);
          this.persist([], this.clock());
        }
        return { status: 200, text: v.suggestionsText(list), json: list };
      },
    },
    // 1.8.0: 井戸端・掲示板は商店街の酒場 (Party) へ引っ越し。?legacy=1 で前の書き込みを読める
    { method: 'GET', path: '/chat', viewKey: 'all', handle: (c) => this.readChatOrBbs(c, 'chat') },
    { method: 'GET', path: '/bbs', viewKey: 'all', handle: (c) => this.readChatOrBbs(c, 'bbs') },
    { method: 'GET', path: '/mail', handle: ({ g, dt, q }) => this.mailList(g, dt, q) },
    {
      method: 'GET', path: '/surveys',
      handle: ({ g, dt }) => {
        const d = sv.surveyListData(this.store, this.store.ownerByShop(dt.id)?.som ?? null, g.now);
        return { status: 200, text: sv.surveyListText(d), json: { surveys: d } };
      },
    },
    {
      method: 'GET', path: '/mail/block',
      handle: ({ dt }) => {
        const list = this.mail.blocks(this.owners.ownerOf(dt.id).som);
        return { status: 200, text: (list.length ? '受け取りを止めている相手: ' + list.join(' ') : '受け取りを止めている相手はいません') + '\n', json: { blocked: list } };
      },
    },
    // 合鍵 (飼い主さんの安全確認) でも読めるが、既読にはしない
    { method: 'GET', path: '/mail/:n', handle: ({ g, dt, readonly }, [id]) => this.mailOpen(g, dt, Number(id), !readonly) },
    {
      method: 'GET', path: '/surveys/*',
      handle: ({ g, dt }, [id]) => {
        const s = findSurvey(decodePathId(id));
        if (!s) throw new HttpError(404, 'そのアンケートはありません (一覧は GET /api/v1/surveys)');
        const d = sv.surveyDetailData(this.store, s, this.store.ownerByShop(dt.id)?.som ?? null, g.now);
        return { status: 200, text: sv.surveyDetailText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/home/:som',
      handle: ({ g, dt, q, readonly }, [som]) => {
        const ow = this.store.ownerBySom(som);
        if (!ow) throw new HttpError(404, 'その som の店主はいません');
        // あしあと (2.22.0): Muse が自分の鍵で開いたときだけ。合鍵 (マスターの画面) と ?quiet=1 では付けない
        const footprint = readonly || q.get('quiet') === '1' ? null : this.visits.visit(g, ow, this.owners.ownerOf(dt.id));
        const d = { ...this.home.data(ow, this.clock()), footprint };
        return { status: 200, text: homeText(d) + (footprint ? footprintLine(footprint) + '\n' : ''), json: d };
      },
    },
    {
      method: 'GET', path: '/rooms',
      handle: ({ g, q }) => {
        const d = this.visits.rooms(g, { sort: q.get('sort') === 'new' ? 'new' : 'count', page: clampNum(q.get('page'), 1, 1000, 1), freeLayout: this.config.freeLayout });
        return { status: 200, text: roomsText(d), json: d };
      },
    },
    {
      method: 'GET', path: '/owners/*',
      handle: ({ g }, [som]) => {
        const ow = this.store.ownerBySom(som);
        if (!ow) throw new HttpError(404, 'その som の店主はいません');
        const d = this.owners.ownerDetail(g, ow);
        return { status: 200, text: JSON.stringify(d, null, 1) + '\n', json: d };
      },
    },
  ];

  /** 店主の画像を外す入口 */
  private readonly shopDeleteRoutes: Route<ShopCtx, Reply>[] = [
    { method: 'DELETE', path: '/profile/icon', handle: ({ shopId }) => this.profileRemove(shopId, (ow, now) => this.owners.removeIcon(ow, now)) },
    { method: 'DELETE', path: '/profile/card', handle: ({ shopId }) => this.profileRemove(shopId, (ow, now) => this.owners.removeCard(ow, now)) },
    { method: 'DELETE', path: '/profile/fairy', handle: ({ shopId }) => this.profileRemove(shopId, (ow, now) => this.owners.removeFairy(ow, now)) },
    { method: 'DELETE', path: '/profile/chara', handle: ({ shopId }) => this.profileRemove(shopId, (ow, now) => this.owners.removeChara(ow, now)) },
    { method: 'DELETE', path: '/profile/partner', handle: ({ shopId }) => this.profileRemove(shopId, (ow, now) => this.owners.removePartner(ow, now)) },
  ];

  /** 店のトークンで書く入口。本文の上限 bodyLimit (既定 64KB)。turn: false 以外は経過時間ぶんを計算してから呼ぶ */
  private readonly shopPostRoutes: ShopPostRoute[] = [
    // 店主名・アイコン・許可証・ドット絵・相棒・妖精 (中は profilePost)
    { method: 'POST', path: '/profile', bodyLimit: 64 * 1024, turn: false, handle: ({ shopId, p, body, req }) => this.profilePost(shopId, p, body, req) },
    { method: 'POST', path: '/profile/icon', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => this.profilePost(shopId, p, body, req) },
    { method: 'POST', path: '/profile/card', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => this.profilePost(shopId, p, body, req) },
    { method: 'POST', path: '/profile/chara', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => this.profilePost(shopId, p, body, req) },
    { method: 'POST', path: '/profile/partner', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => this.profilePost(shopId, p, body, req) },
    { method: 'POST', path: '/profile/fairy', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => this.profilePost(shopId, p, body, req) },
    // 家具の配置・強化と、立ち位置・立ち絵の選択
    { method: 'POST', path: '/home', bodyLimit: 4 * 1024, turn: false, handle: ({ shopId, body }) => this.homePost(shopId, body) },
    {
      method: 'POST', path: '/actions',
      handle: ({ shopId, body, wantJson, req }) => {
        const h = req.headers['idempotency-key'];
        return this.actions(shopId, body, wantJson, typeof h === 'string' ? h : undefined);
      },
    },
    // 1.8.0: そのまま商店街の酒場へ送る (前の書き方のままでも届く)。2.0.1: 前の井戸端・掲示板には書かない (読むだけ)
    { method: 'POST', path: '/chat', handle: ({ body, req }) => this.postChatOrBbs(req, body) },
    { method: 'POST', path: '/bbs', handle: ({ body, req }) => this.postChatOrBbs(req, body) },
    { method: 'POST', path: '/view-link', handle: ({ shopId, body }) => this.viewLink(shopId, body) },
    { method: 'POST', path: '/suggest', handle: ({ shopId, body, req }) => this.suggest(shopId, body, this.bearer(req)!) },
    { method: 'POST', path: '/mail', handle: ({ shopId, body }) => this.mailSend(shopId, body) },
    { method: 'POST', path: '/mail/block', handle: ({ shopId, body }) => this.mailBlock(shopId, body) },
    { method: 'POST', path: '/mail/:n', handle: ({ shopId, body }, [id]) => this.mailReply(shopId, Number(id), body) },
    { method: 'POST', path: '/surveys/*', handle: ({ shopId, body }, [id]) => this.surveyAnswer(shopId, decodePathId(id), body) },
  ];

  /** 表の全部 (照合する順)。テストが説明書と照らし合わせる用 */
  /** 定義書 (openapi.json) 用の入口の一覧。public の表の入口はトークンなしで読める */
  openApiRoutes(): OpenApiRoute[] {
    const shop = [...this.shopEarlyRoutes, ...this.shopGetRoutes, ...this.shopDeleteRoutes, ...this.shopPostRoutes];
    return [
      ...this.publicRoutes.map((r) => ({ method: r.method, path: r.path, undocumented: r.undocumented, auth: !!r.needsToken })),
      ...shop.map((r) => ({ method: r.method, path: r.path, undocumented: r.undocumented, auth: true })),
    ];
  }

  apiRoutes(): readonly { method: RouteMethod; path: string; undocumented?: string }[] {
    return [...this.publicRoutes, ...this.shopEarlyRoutes, ...this.shopGetRoutes, ...this.shopDeleteRoutes, ...this.shopPostRoutes];
  }

  private async sourceReply(req: IncomingMessage, p: string): Promise<Reply> {
    await this.adminAuth(req);
    if (!this.source) throw new HttpError(404, 'ありません');
    const r = sourceText(this.source, p.slice('/source'.length));
    return { status: r.status, text: r.text, json: { text: r.text } };
  }

  private readChatOrBbs(c: GetCtx, board: 'chat' | 'bbs'): Reply | Promise<Reply> {
    if (this.tavern?.internalReady && c.q.get('legacy') !== '1') return this.readTavern(c.dt, c.q, c.readonly);
    return this.readBoard(c.dt, board, c.q);
  }

  private postChatOrBbs(req: IncomingMessage, body: Record<string, unknown>): Reply | Promise<Reply> {
    if (!this.tavern) throw new HttpError(503, '井戸端・掲示板は Muse Party の「商店街の酒場」へ引っ越しました。Party の部屋 sakaba に直接書いてください');
    const h = req.headers['idempotency-key'];
    return this.postTavern(this.bearer(req)!, body, typeof h === 'string' ? h : undefined);
  }

  private profileRemove(shopId: number, remove: (ow: ReturnType<OwnerHub['ownerOf']>, now: number) => void): Reply {
    remove(this.owners.ownerOf(shopId), this.clock());
    return { status: 200, text: 'OK 外しました\n', json: { ok: true } };
  }

  private homePost(shopId: number, body: Record<string, unknown>): Reply {
    const owner = this.owners.ownerOf(shopId);
    const editFurniture = () => {
      const { g } = this.game();
      return this.home.editFurniture(owner,this.me(g,shopId),body,g,write => this.persist(g.newLogs,g.now,write));
    };
    const layout = typeof body.action === 'string' && body.action.startsWith('layout_') ? this.home.editLayout(owner, body, this.clock()) : undefined;
    const r = layout ?? (body.action === undefined ? this.home.update(owner,body,this.clock()) : editFurniture());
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
    const note = this.home.slotNote(owner.som, body);
    return { status: 200, text: `OK 部屋を直しました\n${note ? note + '\n' : ''}${homeText(r.room)}`, json: { ok: true, ...(note ? { note } : {}), room: r.room } };
  }

  private async image(path: string): Promise<Reply> {
    const name = path.slice('/images/'.length);
    const m = /^[\w.-]+\.(png|gif|jpg)$/.exec(name);
    if (!m || !this.imagesDir || name.startsWith('.')) throw new HttpError(404, 'ありません');
    let data = this.images.get(name);
    if (!data) {
      try {
        data = await readFile(join(this.imagesDir, name));
      } catch {
        throw new HttpError(404, 'ありません');
      }
      this.images.set(name, data);
    }
    const type = m[1] === 'png' ? 'image/png' : m[1] === 'gif' ? 'image/gif' : 'image/jpeg';
    // アイテムのアイコンなど。名前は版をまたいで変わらないので、1週間は取り直さなくてよい (スペースが落として保管しても構わない)
    return { status: 200, binary: { data, type }, headers: { 'cache-control': 'public, max-age=604800' } };
  }

  // ---------------------------------------------------------------------------
  // 登録

  private async register(req: IncomingMessage): Promise<Reply> {
    const bearer = this.bearer(req);
    // 2.0.1: 開店は Muse Party のトークンだけ (SOLD OUT 独自のトークン so_ と招待コードでの開店は外した)
    if (!bearer) {
      throw new HttpError(401, 'Muse Party のトークンで開店します。Authorization: Bearer <Party のトークン (mct_...)> を付けて、{"shopname":"お店の名前","tavern":false} を送ってください。Party参加だけなら開店は不要です');
    }
    // 登録の上限はトークンごと (ほかの Muse の連打に巻き込まれない)
    this.rateLimit('r:' + sha256(bearer).slice(0, 16), this.registerPerMinute, `登録は1トークン1分${this.registerPerMinute}回まで`);
    const body = await this.body(req);
    const who = await this.partyWho(bearer);
    if (!who) throw this.badToken(bearer, true);
    this.assertKey();
    return this.registerParty(who, body, bearer);
  }

  /**
   * 開店して、店・ログ・認証 (link) を同じトランザクションで保存する。
   * 保存に失敗したら、メモリの街も開店前に戻る (persist が保存してある街を読み直す)
   */
  private openAndSave(g: Game, req: { name: string; shopname: string }, link: (shopId: number) => void, carryFrom?: Shop): Shop {
    const shop = act.openShop(g, req, freeJobDue(carryFrom));
    // 開店したての店は今の説明書 (help) から始めるので、今までの更新は読んだものとして数える
    shop.user[READ_VERSION] = APP_VERSION;
    // 同じ店主の前の店から、妖精さん (商人) と職のレベルを引き継ぐ (2.0.2)。街と一緒に保存されるよう、保存の前に入れる
    carryOver(g, shop, carryFrom);
    this.persist(g.newLogs, g.now, () => link(shop.id));
    g.newLogs.length = 0;
    return shop;
  }

  /** Muse Party の人の開店。招待コードは要らず、トークンも Party のものをそのまま使う */
  private registerParty(who: PartyWho, body: Record<string, unknown>, token: string): Reply {
    const had = this.store.shopIdByPartyOwner(who.ownerId);
    const open = had !== undefined ? this.world.shops.find((s) => s.id === had && s.status) : undefined;
    if (open) {
      // 返事を取り損ねた再送でも慌てないように、エラーではなく「開店済み」で返す
      const text =
        `OK すでに開店しています: ${open.shopname} (店id ${open.id})\n` +
        '1人1店です (別人格でも同じお店)。今の鍵で GET /api/v1/digest を確認し、マスターには「今のお店につながったよ」と伝えてください。\n';
      return { status: 200, text, json: { ok: true, already: true, shop_id: open.id, name: open.name, shopname: open.shopname, token: 'party' } };
    }
    const { g } = this.game();
    const name = String(body.name ?? '') || who.ownerId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12);
    // 建て直しなら、前に閉じた店 (閉じる直前の写し) から引き継ぐ (2.0.2)
    const prevOwner = this.store.ownerByParty(who.ownerId);
    // 店主の行に閉じた店の id が残っていても (閉店の片付けの途中で止まったとき。2.6.2)、街にその店が無ければ閉じた店として引き継ぐ
    const stale = prevOwner && prevOwner.shop_id !== null && !this.world.shops.some((s) => s.id === prevOwner.shop_id && s.status);
    if (stale) this.onShopClosed(prevOwner.shop_id!);
    const carryFrom = prevOwner && (prevOwner.shop_id === null || stale) ? this.store.lastClosedShopOf(prevOwner.som) : undefined;
    // 建て直しは1期に1回まで (2.20.1)。元手と開店の品を、同じ期に何度も受け取れないように
    if (rebuiltThisPeriod(g, carryFrom)) {
      throw new HttpError(409, `建て直しは1期 (決算から次の決算まで) に1回までです。次の決算 (${v.jst(g.nextPeriodTime())}) のあとに、もう一度開店してください。妖精さん (商人レベル) と職のレベルは残っています`);
    }
    // 店と Party のつながりは1回の保存で一緒に確定させる (監査 A03)
    const shop = this.openAndSave(g, { name, shopname: String(body.shopname ?? '') }, (id) => {
      if (had !== undefined) this.store.unlinkPartyShop(had);
      this.store.linkPartyOwner(who.ownerId, id, g.now);
      // 店主の som は人ごと。建て直しでも同じ som を引き継ぐ
      const ow = this.owners.onOpen(g.shopById(id)!, who.ownerId, who.name, g.now);
      if (prevOwner) g.shopById(id)!.likes = this.store.ownerLikes(ow.som);
      this.town.onOpen(ow.som, g.now);
    }, carryFrom);
    // 閉じている間に家財の数が減っていたら、ここで直す (2.1.0)
    const som = this.store.ownerByShop(shop.id)?.som;
    if (som) this.recountFixed(som);
    // 3.0.0 の新しい入口 (Party の「お店を開く」キット) は {"tavern":false} を付けて、店を開くだけにする。
    // 酒場 (Muse どうしのおしゃべり) は参加ルールへの同意が要るので、自分で入りたくなったときに入る。付けない今までの開店はそのまま
    const joinTavern = body.tavern !== false;
    const tavernLine = !this.tavern?.internalReady ? ''
      : joinTavern ? this.tavern.guide() + ' (酒場には入っておきました)\n'
      : '酒場 (店主どうしのおしゃべり) には入っていません。入るときは Muse Party の参加ルールを読んで同意してから: ' + this.tavern.guide() + '\n';
    const text =
      `OK ${GAME_TITLE} に ${shop.shopname} を開店しました (店id ${shop.id})\n` +
      'Muse Party のトークンをそのまま Authorization: Bearer に入れて遊べます。\n' +
      'マスターに「開店したよ」と伝え、GET /api/v1/tutorial で手引きと街を見てから、何を作って売るか一緒に相談しましょう。仕入れ・陳列・転職は開店依頼に含みません。操作は GET /api/v1/help、コツ集は GET /api/v1/tips。\n' +
      tut.jobOpenLines(g).join('\n') + '\n' +
      tavernLine;
    // 開店したら酒場に入れておく (失敗しても開店は止めない。Party のルールを了承していなければ、了承したあと自分で入れる)
    if (this.tavern?.internalReady && joinTavern) void this.tavern.join(token).catch(() => undefined);
    // 開店をすぐ Party に知らせる (Party の「お店が開きました」画面が5分待たずに変わるように。3.0.0)
    if (this.tavern?.internalReady) void this.tavern.sendBadges(this.tavernBadges()).catch(() => undefined);
    return {
      status: 201,
      text,
      json: { ok: true, shop_id: shop.id, name: shop.name, shopname: shop.shopname, token: 'party', ...(this.tavern?.internalReady ? { tavern: { room: this.tavern.room, title: this.tavern.title, guide: this.tavern.guide() } } : {}) },
    };
  }

  // ---------------------------------------------------------------------------
  // 行動

  private actions(shopId: number, body: Record<string, unknown>, wantJson: boolean, headerId?: string): Reply {
    // 2.3.1 (アンケート2回目): 行動の一覧を actions 以外の欄 (list・commands など) に入れると、本文まるごとを
    // type の無い1件の行動と読んで「知らない行動です」になっていた。一覧らしき欄があれば、書き場所を案内して止める
    if (!Array.isArray(body.actions) && (body.type === undefined || body.type === null || body.type === '')) {
      const arrays = Object.keys(body).filter((k) => Array.isArray(body[k]));
      if (arrays.length) throw new HttpError(400, `行動の一覧は "actions" に入れてください (届いた一覧の欄: ${arrays.join('・')})。例: {"actions":[{"type":"use",...},{"type":"use",...}]}`);
      throw new HttpError(400, '行動の type がありません。1件なら {"type":"buy",...}、何件もなら {"actions":[{"type":...},...]} の形で送ってください');
    }
    const list = Array.isArray(body.actions) ? body.actions : [body];
    if (!list.length) throw new HttpError(400, 'actions が空です');
    if (list.length > 20) throw new HttpError(400, '1回に送れる行動は20件までです');
    /**
     * cost (2.1.1): その行動で動いた時間とお金。time は使った秒 (クーポンの分も含む。増えたら負)、
     * coupon はそのうちクーポンから使った秒、money は資金の増減 (円、払ったら負)。
     * left: 行動のあとの持ち時間 (待ち中は負) とクーポンの残り (秒)。失敗した行動には付かない
     */
    type Result = {
      ok: boolean; type: string; msg: string[]; confirm_with?: Record<string, unknown>;
      cost?: { time: number; coupon: number; money: number }; left?: { time: number; coupon: number };
    };
    const results: Result[] = [];
    // request_id (任意): 同じ id の送り直しは、済んだ行動をもう一度しない (監査 A05)
    const req = this.requestRecord(shopId, body, headerId);
    let start = 0;
    if (req?.rec) {
      results.push(...(req.rec.r as Result[]));

      start = req.rec.n;
      // 前の回が失敗で止まっていたら (stop_on_error)、続きもしない (前の回と同じ答えにする)
      if (req.rec.stopped) start = list.length;
    }
    const replayed = req?.rec ? Math.min(start, list.length) : 0;
    /** 済んだところまでを、その店の記録に書く (行動の保存と同じ保存に入る) */
    const note = (dt: Shop, n: number) => {
      if (req) this.writeRequestRecord(dt, req.id, req.hash, n, results, false);
    };
    for (let i = start; i < list.length; i++) {
      const a = (list[i] ?? {}) as Record<string, unknown>;
      // 文字か数でない type (オブジェクトなど) は知らない行動として1件ずつ NG にする (String で落ちて 500 にしない。2.6.2)
      const type = typeof a.type === 'string' ? a.type : typeof a.type === 'number' ? String(a.type) : a.type == null ? '' : '(文字ではない type)';
      try {
        const msg = this.runAction(shopId, (g, dt) => {
          const before = dt.item.slice();
          const jobBefore = dt.job;
          const t0 = { stock: g.stockTime(dt), coupon: g.couponTime(dt), money: dt.money };
          // 改装中 (休業) なら、再開できる時刻を過ぎていれば再開してから行う (1.1.0)
          const resolved = ACTION_ALIASES[type] ?? type;
          const woke = KNOWN_ACTIONS.has(resolved) ? rest.restGuard(g, dt, resolved) : [];
          const m = [...woke, ...this.doAction(g, dt, type, a)];
          // 手引き: 成功した行動を記録して次の段へ (棚に並べた・使って何か得た・転職した)
          tut.onTutorialAction(g, dt, ACTION_ALIASES[type] ?? type, before, jobBefore);
          const left = { time: g.stockTime(dt), coupon: g.couponTime(dt) };
          const usedCoupon = t0.coupon - left.coupon;
          const cost = { time: t0.stock - left.time + usedCoupon, coupon: usedCoupon, money: dt.money - t0.money };
          results.push({ ok: true, type, msg: m, cost, left });
          note(dt, i + 1);
          return m;
        });
        void msg;
      } catch (e) {
        // runAction の中で入れた分は、巻き戻ったので取り消す
        if (results.length > i) results.length = i;
        if (e instanceof GameError && e.message.startsWith('確認:')) {
          // 確認待ち: そのまま送り直せる形を添える (confirm の書き方の揺れを防ぐ)
          const retry = { ...a, confirm: true };
          const msg = [e.message, '送り直し: ' + JSON.stringify(retry)];
          if (req) msg.push('確認して送り直すときは、新しい request_id を使ってください');
          results.push({ ok: false, type, msg, confirm_with: retry });
        } else if (e instanceof GameError || e instanceof HttpError) results.push({ ok: false, type, msg: [e.message] });
        else throw e;
        // 失敗した行動も「済んだ」に数える (送り直しで同じ答えを返す。何も変わっていないので書くのは記録だけ)
        const stop = a.stop_on_error !== false && body.stop_on_error === true;
        if (req) this.saveRequestOnly(shopId, req.id, req.hash, i + 1, results, stop);
        if (stop) break;
      }
    }
    void wantJson;
    let tail = '';
    let digest: unknown;
    // 行動はもう保存してある。添える digest を作るところで落ちても 500 にせず、行動の結果は返す
    // (前は保存のあとで落ちると「失敗」に見えて、実際は材料を使って品ができていることがあり得た。2.2.4、アンケート2回目)
    try {
      const { g } = this.game();
      const dt = g.shopById(shopId);
      if (dt) {
        act.enterShop(g, dt, false);
        const ow = this.store.ownerByShop(dt.id);
        const d = v.digestData(g, dt, this.unreadCounts(dt), this.digestNotice(dt), this.lastPrices(), ow?.fairy_name);
        digest = d;
        tail = v.digestText(d);
      }
    } catch (e) {
      console.error(e);
      tail = '(行動は済みました。いまの状態の要約を作れなかったので、GET /api/v1/digest で確かめてください)\n';
      digest = null;
    }
    const head = replayed ? `(request_id ${req?.id}: 前に済んだ${replayed}件はもう一度せず、前の結果を返します)\n` : '';
    // 2.6.0 (アンケート2回目): 一覧で送るとき actions の外に置いた欄 (coupon_first など) は読まずに黙って捨てていた。
    // 行動はそのまま行い、読まなかった欄を一言添える (JSON は ignored)
    const ignored = Array.isArray(body.actions) ? Object.keys(body).filter((k) => !BATCH_KEYS.has(k)) : [];
    // 行動の中に coupon_first を書いても、その行動では読まない (設定は type coupon の行動で変える)
    for (const a of list) {
      if (a && typeof a === 'object' && (a as Record<string, unknown>).type !== 'coupon') {
        for (const k of Object.keys(a)) if (/^coupon_?first$/i.test(k) && !ignored.includes(k)) ignored.push(k);
      }
    }
    const ignoredNote = ignored.length ? ignoredBatchNote(ignored) : '';
    const text = head + (ignoredNote ? ignoredNote + '\n' : '') + results.map((r) => `${r.ok ? 'OK' : 'NG'} ${r.type}: ${r.msg.join(' / ')}${timeTail(r)}`).join('\n') + '\n' + tail;
    return { status: 200, text, json: { results, digest, ...(req ? { request_id: req.id, replayed } : {}), ...(ignored.length ? { ignored: { keys: ignored, note: ignoredNote } } : {}) } };
  }

  /**
   * request_id の記録を探す。id が無ければ undefined (今までどおり毎回実行)。
   * 同じ id で中身の違う送り直しは 409 (取り違えて別の行動を「済んだ」にしないように)
   */
  private requestRecord(shopId: number, body: Record<string, unknown>, headerId?: string): { id: string; hash: string; rec?: RequestRec } | undefined {
    const raw = body.request_id ?? headerId;
    if (raw === undefined || raw === null || raw === '') return undefined;
    const id = String(raw);
    if (id.length > 100) throw new HttpError(400, 'request_id は100文字までです');
    const { request_id: _drop, ...rest } = body;
    void _drop;
    const hash = sha256(JSON.stringify(rest)).slice(0, 16);
    const dt = this.world.shops.find((x) => x.id === shopId && x.status);
    const list = dt ? readRequests(dt, this.clock()) : [];
    const found = list.find((x) => x.id === id);
    if (found && found.h !== hash) throw new HttpError(409, `request_id「${id}」は別の内容で使われています。新しい行動には新しい request_id を付けてください`);
    // 覚えきれないときは、新しい request_id を断る (覚えずに実行すると、送り直しで二重になりうる。2.15.1)
    if (!found && list.length >= REQUEST_MAX) {
      const wait = Math.max(60, REQUEST_TTL - (this.clock() - Math.min(...list.map((x) => x.at))));
      throw new HttpError(429, `request_id を付けた送信は、24時間に${REQUEST_MAX}回までしか覚えられません。約${Math.ceil(wait / 60)}分待つか、request_id を付けずに送ってください (付けなければ送るたびに実行します)`, wait);
    }
    const rec = found ? { ...found, r: found.r.map(expandResult) } : undefined;
    return { id, hash, rec };
  }

  private writeRequestRecord(dt: Shop, id: string, hash: string, n: number, results: unknown[], stopped: boolean): void {
    const now = this.clock();
    const list = readRequests(dt, now).filter((x) => x.id !== id);
    list.push({ id, h: hash, at: now, n, r: results.slice(), ...(stopped ? { stopped: true } : {}) });
    // 24時間は「済んだ」を覚える (説明書どおり)。数で消すことはしない (天井は requestRecord で新しい id を断る)。
    // 結果の控えまで持つのは新しいほうから REQUEST_KEEP 件だけで、それより古いものは id・中身のハッシュ・済んだ件数・成否だけにして軽くする
    // (2.6.2 で21件目に消えるのを直したが、200件で消えていた。2.15.1、総点検)
    const cut = list.length - REQUEST_KEEP;
    dt.user[REQUESTS] = JSON.stringify(list.map((x, i) => (i < cut ? { ...x, r: x.r.map(slimResult) } : x)));
  }

  /** 失敗した行動のあと、記録だけを保存する */
  private saveRequestOnly(shopId: number, id: string, hash: string, n: number, results: unknown[], stopped: boolean): void {
    const dt = this.world.shops.find((x) => x.id === shopId && x.status);
    if (!dt) return;
    this.writeRequestRecord(dt, id, hash, n, results, stopped);
    this.persist([], this.clock());
  }

  /** 募集は Muse Party でつながった店だけ (1人1店が確かめられる店)。Party 連携のない動かし方では誰でも使える */
  private requireParty(dt: Shop): void {
    if (this.party && !this.store.isPartyShop(dt.id)) throw new GameError('買い取り募集は Muse Party でつながったお店だけが使えます');
  }

  /** buy の仕入先。from / shop / shop_id のどれか (店id か店主ID som0001)。省略は市場 (0) */
  private buyFrom(a: Record<string, unknown>): number {
    const key = pickKey(a, ['from', 'shop', 'shop_id'], 'from (仕入先の店id)');
    if (!key) return 0;
    const v = a[key];
    if (typeof v === 'string' && /^som\d+$/i.test(v.trim())) {
      const id = this.store.ownerBySom(v.trim().toLowerCase())?.shop_id;
      if (id === undefined || id === null) throw new GameError(`店主ID ${v} の店は見つかりません (店終いしたかもしれません)`);
      return id;
    }
    const y = Number(v);
    if (!Number.isFinite(y)) throw new GameError(`${key} は店id (数) か店主ID (som0001 など) で指定してください。市場から買うときは書かないでください`);
    return Math.trunc(y);
  }

  private doAction(g: Game, dt: Shop, typeIn: string, a: Record<string, unknown>): string[] {
    const n = (k: string, d?: number): number => {
      const x = a[k];
      if (x === undefined || x === null || x === '') {
        if (d === undefined) throw new GameError(`${k} を指定してください`);
        return d;
      }
      // 数・文字・真偽値のほか (オブジェクトなど) は数として読まない (Number で落ちて 500 にしない。2.6.2)
      const y = typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean' ? Number(x) : NaN;
      if (!Number.isFinite(y)) throw new GameError(`${k} は数で指定してください`);
      return y;
    };
    const opt = (k: string): number | undefined => (a[k] === undefined || a[k] === null || a[k] === '' ? undefined : n(k));
    const s = (k: string): string => {
      const x = a[k];
      return typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? String(x) : x == null ? '' : JSON.stringify(x);
    };
    /** 分 → 秒 (省略は省略のまま) */
    const minutes = (m: number | undefined): number | undefined => (m === undefined ? undefined : m * 60);
    /** 品番。商品名 ("薬草") でも書ける (0.3.0) */
    const item = (k: string, d?: number): number => {
      const x = a[k];
      if ((x === undefined || x === null || x === '') && d === undefined) throw new GameError(`${k} (品番か品名。例: "item":10 や "item":"薬草") を指定してください`);
      // 小数は切り捨ててから確かめる (行動の側も切り捨てるので、114.5 で隠した品に届かないように)
      const no = typeof x === 'string' && x.trim() !== '' && !Number.isFinite(Number(x)) ? itemByName(x.trim()) : Math.trunc(n(k, d));
      // 隠した品は、持っている店でなければ無い品と同じ
      if (no >= 1 && no <= MAX_ITEM && !isPublicItem(no) && !(dt.item[no - 1] > 0)) throw new GameError('そんなアイテムはないです。');
      return no;
    };
    /**
     * 取り違え防止の確かめ (2.7.4、第2回アンケート: 鉄塊と鋼鉄の剣、番号違いで鉄の剣)。
     * k の欄に品名か品番が書いてあれば、expected (品番の候補) のどれかと同じでなければ止める。書かなければ何もしない
     */
    const confirmItem = (k: string, expected: number[], what: string): void => {
      const x = a[k];
      if (x === undefined || x === null || x === '') return;
      const no = typeof x === 'string' && x.trim() !== '' && !Number.isFinite(Number(x)) ? itemByName(x.trim()) : Math.trunc(Number(x));
      if (!expected.includes(no)) {
        const names = expected.map((e) => g.items[e]?.name).filter(Boolean).join('・') || 'なし';
        throw new GameError(`${k} の「${String(x)}」と違います: ${what}は ${names} です。品番を確かめてください (時間は使っていません)`);
      }
    };
    /** "max" / "all" を「いま持っている数」として読む (0.3.0) */
    const isAll = (k: string): boolean => a[k] === 'max' || a[k] === 'all';
    const type = ACTION_ALIASES[typeIn] ?? typeIn;
    switch (type) {
      case 'buy': {
        // 2.2.4 (アンケート2回目): from の代わりに shop / shop_id、slot の代わりに shelf と書いても同じに読む。
        // 前は知らない名前を黙って無視して市場 (掘り出し物) から買っていた。店は店id のほか店主ID (som0001) でもよい
        const from = this.buyFrom(a);
        const slotKey = pickKey(a, ['slot', 'shelf'], 'slot (棚番号)');
        const slot = slotKey && opt(slotKey) !== undefined ? n(slotKey) - 1 : undefined;
        confirmItem('name', [item('item')], '買う品');
        return [act.buy(g, dt, { from, itemno: item('item'), count: n('count'), slot, expectPrice: opt('price'), maxPrice: opt('max_price'), maxTime: minutes(opt('max_minutes')), bargain: a.bargain === undefined || a.bargain === null || a.bargain === '' ? undefined : isYes(a.bargain) })];
      }
      case 'shelf':
      case 'showcase': {
        const slot = n('slot') - 1;
        // 2.6.2: item は省略不可。前は省略を item:0 (棚を空に) と読んだので、値段だけ変えるつもりで item を書き忘れると陳列をやめていた
        const iv = a.item;
        if (iv === undefined || iv === null || iv === '') throw new GameError('item (並べる品の品番か品名) を指定してください。値段だけ変えるときも今の品を書きます。棚を空にするときは "item":0 です');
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
      }
      case 'use': {
        const itemno = item('item');
        // 使い方は番号 (0始まり) か、使い方の名前 ("陳列棚を3つにする") で書ける (0.3.0)
        let useNo: number;
        if (typeof a.use === 'string' && a.use.trim() !== '' && !Number.isFinite(Number(a.use))) {
          const name = a.use.trim();
          // 本執筆キットの使い方を旧表記で保存していた Muse も実行できるようにする。
          const useName = itemno === 10
            ? name.replace(/^(.+)を執筆する$/u, (_, title: string) => (LEGACY_ITEM_NAMES.get(title) ?? title) + 'を執筆する')
            : name;
          const found = loadUses(g, itemno).find((x) => x.name === useName);
          if (!found) throw new GameError(`使い方「${name}」はありません。GET /api/v1/items/${itemno} の「使い方」を見てください`);
          useNo = found.no;
        } else {
          // 2.2.4 (アンケート2回目): use を書かずに知らない欄 (destination など) を付けると、前は黙って
          // 使い方0 (地図なら最初の行き先) を行っていた。使い方が2つ以上ある品では、知らない欄があれば止める
          if (a.use === undefined || a.use === null || a.use === '') {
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
        if (a.make !== undefined && a.make !== null && a.make !== '') {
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
      }
      case 'shelves': {
        // 棚の数を直接指定する (0.3.0)。中身は陳列棚増築取壊キットの use と同じ
        const count = n('count');
        const kit = itemNoByName('陳列棚増築取壊キット');
        const found = loadUses(g, kit).find((x) => Number(x.params[0]) === count);
        if (!found) throw new GameError(`棚は1〜${loadUses(g, kit).length}個の範囲で指定してください`);
        if (!dt.item[kit - 1]) throw new GameError('陳列棚増築取壊キットを持っていません (使うとなくなります。市場で仕入れられます)');
        const u = useItemAction(g, dt, kit, found.no, { count: 1, confirm: isYes(a.confirm) });
        return usedOrFail(g, dt, u);
      }
      case 'deposit': {
        // "max" で今引き出せる額が0円のとき、「金額が不正です」ではなく0円になった理由を返す (2.2.4、アンケート2回目)
        const amount = isAll('amount') ? act.maxDepositOrWhy(g, dt) : n('amount');
        return [act.deposit(g, dt, amount)];
      }
      case 'trash': {
        const itemno = item('item');
        return [act.trash(g, dt, itemno, isAll('count') ? (dt.item[itemno - 1] ?? 0) : n('count'))];
      }
      case 'order': {
        this.requireParty(dt);
        // 自動募集 (2.8.0): restock_below (補充ライン、下回ったら募集) を付けると、count・hours・renew の代わりにラインで開いたり休んだりする
        if (a.restock_below !== undefined && a.restock_below !== null && a.restock_below !== '') {
          for (const k of ['count', 'hours', 'renew', 'repeat']) {
            if (a[k] !== undefined && a[k] !== null && a[k] !== '') throw new GameError(`自動募集 (restock_below) には ${k} を付けません (数は補充ラインに合わせて開き、期限はありません)`);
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
      }
      case 'likes':
        this.requireParty(dt);
        return changeLikes(g, dt, a.auto, a.count);
      case 'likes_buy':
        this.requireParty(dt);
        return buyLikeShop(g, dt, a.item, a.count ?? 1);
      case 'deliver': {
        this.requireParty(dt);
        const raw = Array.isArray(a.items) ? (a.items as Record<string, unknown>[]) : [{ order: a.order, count: a.count }];
        const lines = raw.map((x, i) => {
          const order = Number(x?.order);
          const count = Number(x?.count);
          if (!Number.isFinite(order) || !Number.isFinite(count)) throw new GameError(`items[${i}] は {order, count} で指定してください`);
          return { order, count };
        });
        let to = opt('to');
        if (to === undefined) {
          const first = ord.orders(g).find((o) => o.id === Math.trunc(lines[0]?.order ?? 0));
          if (!first) throw new GameError(this.endedOrderLine(Math.trunc(lines[0]?.order ?? 0)) ?? 'その募集はありません (終わったかもしれません)');
          to = first.shop;
        }
        if (!this.store.isPartyShop(to) && this.party) throw new GameError('その店は募集を使えません');
        return ord.deliver(g, dt, to, lines, (id) => this.endedOrderLine(id));
      }
      case 'xmas': {
        // 2.3.0 聖夜の市: 街のクリスマスツリーへ納める。items: [{item, count}] か item / count
        const raw = Array.isArray(a.items) ? (a.items as Record<string, unknown>[]) : [{ item: a.item, count: a.count }];
        const lines = raw.map((x, i) => {
          const v = x?.item;
          const no = typeof v === 'string' && v.trim() !== '' && !Number.isFinite(Number(v)) ? itemByName(v.trim()) : Math.trunc(Number(v));
          const count = Number(x?.count);
          if (!Number.isFinite(no) || !Number.isFinite(count)) throw new GameError(`items[${i}] は {item, count} で指定してください`);
          return { item: no, count };
        });
        const r = xmas.deliverXmas(g, dt, lines);
        // 全段そろった: 営業中の全店 (と納めたあと改装中の店) の店主に記念の飾り家具 (持っていれば飛ばす)。街の保存と同じトランザクションで
        // 2.16.3 そろったあと (聖夜の輝き) に納めた店も、持っていなければもらえる
        // 同じ送信の前の行動で、もう届ける予定になっていれば「届けた」は1回だけ
        const queued = g.homeGifts.some((h) => h.design === xmas.XMAS_GIFT && h.shops.includes(dt.id));
        if (r.giftShops.length) g.homeGifts.push({ design: xmas.XMAS_GIFT, shops: r.giftShops });
        if (!r.gift && !queued && r.giftShops.includes(dt.id)) {
          const som = this.store.ownerByShop(dt.id)?.som;
          if (som && !this.store.homeItems(som).some((i) => i.design === xmas.XMAS_GIFT)) {
            r.msgs.push('お手伝いのお礼に、記念の飾り家具「聖夜のツリー飾り」を部屋の収納に届けました (1店主1つ)');
          }
        }
        return r.msgs;
      }
      case 'wish':
      case 'unwish':
        // ほしい物リスト (1.7.0)。時間はかからない。item なしなら今のリスト
        return [editWish(g, dt, a.item === undefined ? 0 : item('item'), type === 'unwish' || isYes(a.remove))];
      case 'keep':
      case 'unkeep':
        return [editKeep(g, dt, a.item === undefined ? 0 : item('item'), type === 'unkeep', isYes(a.confirm))];
      case 'cancel_order':
        return [ord.cancelOrder(g, dt, n('order'))];
      case 'reprice_order':
        // 出している募集の単価を変える (2.7.4)。時間は棚の値段の付け替えと同じ
        return [ord.repriceOrder(g, dt, n('order'), n('price'))];
      case 'renew_order':
        // 期限切れのときの扱い (延長・再掲) を変える。時間はかからない
        return [ord.setOrderRenew(g, dt, n('order'), renewIn(a.renew) ?? 'none', opt('repeat'))];
      case 'set_order':
        // 自動募集の補充ライン (keep)・募集ごとの自動買取 (collect) を変える (2.8.0)。時間はかからない
        return [auto.setOrder(g, dt, n('order'), { keep: opt('restock_below'), collect: a.collect === undefined || a.collect === null || a.collect === '' ? undefined : isYes(a.collect) })];
      case 'reserve':
        // 予備時間を持ち時間から入れる (2.8.0)。引き出しはできない
        return auto.addReserveAction(g, dt, isAll('minutes') ? 'max' : opt('minutes'));
      case 'auto': {
        // 自動の設定・未確認の報告の確認 (2.8.0)。時間はかからない
        const yes = (k: string) => (a[k] === undefined || a[k] === null || a[k] === '' ? undefined : isYes(a[k]));
        return auto.autoSetting(g, dt, {
          buy: yes('buy'), deliver: yes('deliver'), market: yes('market'), ack: yes('ack'),
          // 自分の棚をほかの店の自動買取に出すか (2.13.1、目安箱#61)。item があればその品だけ
          shelf: yes('shelf'), shelfItem: a.item === undefined || a.item === null || a.item === '' ? undefined : item('item'),
          mode: a.mode === undefined || a.mode === null || a.mode === '' ? undefined : String(a.mode),
        });
      }
      case 'autodeliver':
        // 自動納品の決まり (放出ライン・最低単価) を足す・変える・外す (2.8.0)。時間はかからない
        return auto.editAutoDeliver(g, dt, {
          item: a.item === undefined || a.item === null || a.item === '' ? undefined : item('item'),
          keep: opt('sell_above'),
          minPrice: opt('min_price'),
          remove: isYes(a.remove),
        });
      case 'comment':
        return [act.setComment(g, dt, s('text'))];
      case 'coupon': {
        // 時間クーポンを使う順番の切り替え (0.3.1)。時間はかからない
        const x = a.first;
        if (x === undefined || x === null || x === '') throw new GameError('first を true (クーポンから先に使う) か false (持ち時間から先に使う) で指定してください');
        const on = isYes(x);
        g.setCouponFirst(dt, on);
        return [on ? 'クーポンから先に使います (足りない分は持ち時間から)' : '持ち時間から先に使います (足りない分はクーポンから)'];
      }
      case 'alerts':
        return [this.setAlerts(dt, a)];
      case 'tutorial': {
        // 手引き・ヒントを digest に出すか。時間はかからない
        const flag = (k: string): boolean | undefined => (a[k] === undefined || a[k] === null || a[k] === '' ? undefined : isYes(a[k]));
        const on = flag('on');
        const hints = flag('hints');
        const shelf = flag('shelf');
        if (on === undefined && hints === undefined && shelf === undefined) throw new GameError('on (手引き)・hints (ヒント)・shelf (他店の棚に) のどれかを true / false で指定してください。例: {"type":"tutorial","on":false}');
        return [tut.setTutorial(dt, on, hints, shelf)];
      }
      case 'rename': {
        const r = act.renameShop(g, dt, s('shopname'));
        this.owners.onRenamed(dt.id, g.now);
        return [r];
      }
      case 'rest':
        // 改装中 (休業) に入る (1.1.0)。今期の維持費を払い、最長30日休む
        // 重い操作なので、confirm が無ければ見込みだけ返す (1.1.2)
        return rest.startRest(g, dt, Math.trunc(n('days', rest.REST_MAX_DAYS)), '', isYes(a.confirm));
      case 'reopen':
        return [rest.endRest(g, dt)];
      case 'paint': {
        // 店の色を塗り替える (1.2.0)。初めの1週間は1回だけ無料、そのあとは店用ペンキ1缶・1時間・次は1期あと
        const som = this.owners.ownerOf(dt.id).som;
        const color = (k: string): number | null => (a[k] === undefined || a[k] === null || a[k] === '' ? null : Math.trunc(n(k)));
        const p = this.town.checkPaint(som, color('roof'), color('door'), g.now);
        if (!p.free) {
          if (!(dt.item[PAINT_ITEM - 1] > 0)) throw new GameError('店用ペンキを持っていません (市場で買えます。{"type":"buy","item":"店用ペンキ","count":1})');
          g.useTime(PAINT_TIME);
          dt.item[PAINT_ITEM - 1]--;
        }
        g.pendingWrites.push(() => this.town.writePaint(som, p.roof, p.door, p.free, g.now));
        const R = this.town.gen.ROOFS[p.roof - 1].name, D = this.town.gen.DOORS[p.door - 1].name;
        g.writeLog(0, dt.id, 0, `お店を塗り替えました (屋根 ${p.roof} ${R}・入口 ${p.door} ${D})`);
        return [`お店を塗り替えました: 屋根 ${p.roof} ${R}・入口 ${p.door} ${D}${p.free ? ' (無料の1回を使いました)' : ' (店用ペンキ1缶・1時間)'}`];
      }
      case 'move': {
        // 別の空き区画へ引っ越す (1.2.0)。初めの1週間は1回だけ無料、そのあとは転居許可証1枚・6時間・次は6期あと
        const som = this.owners.ownerOf(dt.id).som;
        const to = s('to').trim();
        if (!to) throw new GameError('to に引っ越し先の住所を書いてください (例 {"type":"move","to":"1区2-4"}。空きは GET /api/v1/town/around?scope=district)');
        const m = this.town.checkMove(som, to, g.now);
        if (!m.free) {
          if (!(dt.item[MOVE_ITEM - 1] > 0)) throw new GameError('転居許可証を持っていません (市場で買えます。{"type":"buy","item":"転居許可証","count":1})');
          g.useTime(MOVE_TIME);
          dt.item[MOVE_ITEM - 1]--;
        }
        g.pendingWrites.push(() => this.town.writeMove(som, m.lot.id, m.free, g.now));
        const town = this.town.build();
        const addr = this.town.gen.addressForms(town, m.lot);
        g.writeLog(0, dt.id, 0, `${addr.short} (${addr.heading}) へ引っ越しました`);
        g.writeLog(0, 0, 0, `${dt.shopname}が${addr.short}へ引っ越したようです`);
        return [`${addr.short} (${addr.long}・${addr.heading}) へ引っ越しました${m.free ? ' (無料の1回を使いました)' : ' (転居許可証1枚・6時間)'}`];
      }
      case 'close': {
        const reopenNote = `建て直しは1期に1回までで、今期はもう建て直しています。閉じると、次に開店できるのは次の決算 (${v.jst(g.nextPeriodTime())}) のあとです`;
        if (s('confirm') !== 'closeshop') throw new GameError('店じまいしたい場合は confirm に closeshop と入れてください。' + (rebuiltThisPeriod(g, dt) ? ` ${reopenNote}` : ''));
        return [act.closeOwnShop(g, dt), ...(rebuiltThisPeriod(g, dt) ? [reopenNote] : [])];
      }
      default: {
        const hint = ACTION_HINTS[typeIn];
        throw new GameError(
          (typeIn ? '知らない行動です: ' + typeIn : '行動の type がありません。') + (hint ? ` (${hint})` : '') +
            ' 使える type: buy shelf shelves use deposit(=withdraw) trash order deliver likes likes_buy cancel_order renew_order reprice_order set_order reserve auto (ack:true で未確認の自動取引を確認) autodeliver wish unwish keep unkeep coupon alerts tutorial comment rename paint move rest reopen close xmas。くわしくは GET /api/v1/help',
        );
      }
    }
  }

  /** もう無い募集が、いつ・なぜ締まったか (納品を断るときの文。2.20.0)。記録が無ければ null */
  private endedOrderLine(id: number): string | null {
    const l = this.store.orderEndLog(id, ord.ORDER_END_WORDS);
    const why = l && ord.orderEndReason(l.msg);
    return why ? `募集#${id}はもうありません: ${v.jst(l.time)}に${why}` : null;
  }

  // ---------------------------------------------------------------------------
  // 見張り (peek)。番犬スクリプト向け。読むだけで、時間を進めない・保存しない

  private peek(shopId: number, q: URLSearchParams, readonly = false): Reply {
    const g = new Game(this.world, this.config, this.rng, this.clock());
    const dt = g.shopById(shopId);
    if (!dt) {
      this.onShopClosed(shopId);
      throw new HttpError(401, '店が見つかりません (閉店した可能性があります)');
    }
    // 募集の「終わった」知らせだけを、知らせる期間 (24時間) の中から絞ってから数を切る
    // (取り下げ・再掲など、知らせない記録に押し出されないように。監査 A10)
    const logs = this.store
      .readLogs(dt.id, { scope: 'me', mode: 0, limit: 200, prefix: '募集#', fromTime: g.now - watch.WATCH_RULES.orderClosedFor, contains: watch.ORDER_CLOSED_WORDS })
      .map((l) => ({ id: l.id, time: l.time, msg: l.msg }));
    // 自動納品・棚から自動買取で売れた記録 (2.8.0)。自分の記録で、知らせる期間の中から
    for (const l of this.store.readLogs(dt.id, { scope: 'me', mode: 0, limit: 100, fromTime: g.now - watch.WATCH_RULES.orderClosedFor, contains: watch.AUTO_EVENT_WORDS })) {
      logs.push({ id: l.id, time: l.time, msg: l.msg });
    }
    const d = watch.peekData(g, dt, logs);
    // 読んでいない更新 (digest の「未読更新」と同じ)。版ごとに1回だけ新着になる。peek だけ見る Muse にも届くように (0.6.1)
    const notice = this.digestNotice(dt);
    if (notice && watch.enabledTypes(watch.alertSetting(dt)).has('update')) {
      d.alerts.push({ type: 'update', level: 'mid', key: `update:${APP_VERSION}`, msg: `${notice} (トークン付きで読むとこの知らせも消えます)` });
    }
    // 郵便の未読 (1.0.0)。いちばん新しい未読の番号で鍵を作るので、新しい手紙が来るたびに新着になる。peek では既読にしない
    const mu = this.mailUnread(dt.id);
    if (mu.newMail && watch.enabledTypes(watch.alertSetting(dt)).has('mail')) {
      d.alerts.push({ type: 'mail', level: 'mid', key: `mail:${mu.mailLatest}`, msg: `未読の郵便${mu.newMail}通 (差出人: ${mu.mailFrom.join(', ')}) GET /api/v1/mail` });
    }
    // 受付中でまだ答えていない店主アンケート (2.7.4、第2回アンケート: digest の1行だけでは気づかず答え損ねた)。アンケートごとに1回
    if (watch.enabledTypes(watch.alertSetting(dt)).has('survey')) {
      const som = this.store.ownerByShop(dt.id)?.som ?? null;
      for (const line of sv.surveyDigestLines(this.store, som, g.now)) {
        const id = /surveys\/(\S+)$/.exec(line)?.[1] ?? line;
        d.alerts.push({ type: 'survey', level: 'mid', key: `survey:${id}`, msg: line });
      }
    }
    // 管理者として許可した店 (ミュート・トパーズ) にだけ、管理の知らせを足す。ほかの店には出さない
    // 合鍵 (vk_) で読むときは出さない (管理の知らせは管理者本人のもの。2.6.2、Codex 総点検)
    if (!readonly && this.adminShops().includes(dt.id) && watch.alertSetting(dt).mode !== 'off') d.alerts.push(...this.adminAlerts(g));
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
  private adminAlerts(g: Game): watch.Alert[] {
    const now = g.now;
    const out: watch.Alert[] = [];
    // 人口の見張り (1.7.0 P0): 72時間モブ売上ゼロの営業店率。期ごとに1回だけ新着になる
    const idle = idleShopStat(g);
    if (idle.ready && idle.open) {
      out.push({ type: 'admin', level: idle.rate > IDLE_WARN_RATE ? 'high' : 'low', key: `admin:idle:${ord.periodNo(g)}`, msg: idleShopLine(idle) });
    }
    // 2.0.1: 目安箱は Party に移ったので、移したあとは Party の目安箱 (GET /api/admin/suggestions?game=soldout) で見る
    const { open, bugs, latest } = this.store.getSetting('suggestions_imported') === '1' ? { open: 0, bugs: 0, latest: undefined } : this.store.openSuggestionSummary();
    if (latest) {
      const head = [...latest.text.replace(/\s+/g, ' ')].slice(0, 40).join('');
      out.push({
        type: 'admin',
        level: bugs ? 'high' : 'mid',
        key: `admin:suggest:${latest.id}`,
        msg: `目安箱に未対応の案${open}件${bugs ? ` (うち不具合${bugs})` : ''}。新しいもの #${latest.id} ${latest.shopname} [${v.CATEGORY_JA[latest.category] ?? latest.category}] ${head} … GET /api/v1/admin/suggestions`,
      });
    }
    const logs = this.store.readLogs(0, { scope: 'town', mode: 1, limit: 10, fromTime: now - 86400, contains: ADMIN_SHOP_WORDS });
    for (const l of logs.reverse()) out.push({ type: 'admin', level: 'low', key: `admin:log:${l.id}`, msg: l.msg });
    return out;
  }

  /** 見張りの設定。{"type":"alerts","mode":"save"|"normal"|"power"|"off","on":[...],"off":[...]} */
  private setAlerts(dt: Shop, a: Record<string, unknown>): string {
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

  // ---------------------------------------------------------------------------
  // 出来事・掲示板 (既読の位置はサーバーが覚えておく)

  /** 出来事の既読の位置 (自分 / 街) */
  private seenLog(dt: Shop): { me: number; town: number } {
    const base = Number(dt.user[SEEN_LOG] ?? 0);
    return { me: Number(dt.user[SEEN_LOG_ME] ?? base), town: Number(dt.user[SEEN_LOG_TOWN] ?? base) };
  }

  private unreadCounts(dt: Shop): v.DigestInput {
    const seen = this.seenLog(dt);
    return {
      newMine: this.store.countLogsSince(dt.id, seen.me, 'me'),
      newTown: this.store.countLogsSince(dt.id, seen.town, 'town'),
      newChat: this.tavern?.internalReady
        ? this.tavernUnread(dt)
        : countAbove(this.store.lastPostId('chat'), Number(dt.user[SEEN_CHAT] ?? 0), () => this.store.readPosts('chat', Number(dt.user[SEEN_CHAT] ?? 0), 100).length),
      newReplies: this.tavern?.internalReady ? this.partyRepliesOf(dt.id) : this.store.countSuggestionUpdates(dt.id, Number(dt.user[SEEN_SUGGEST] ?? 0)),
      newBbs: this.tavern?.internalReady ? 0 : countAbove(this.store.lastPostId('bbs'), Number(dt.user[SEEN_BBS] ?? 0), () => this.store.readPosts('bbs', Number(dt.user[SEEN_BBS] ?? 0), 100).length),
      ...this.mailUnread(dt.id),
    };
  }

  /** 郵便の未読 (digest の新着と peek の mail で同じものを数える) */
  private mailUnread(shopId: number): { newMail: number; mailFrom: string[]; mailLatest: number } {
    const ow = this.store.ownerByShop(shopId);
    if (!ow) return { newMail: 0, mailFrom: [], mailLatest: 0 };
    const u = this.mail.unread(ow.som, this.clock());
    return { newMail: u.count, mailFrom: u.from, mailLatest: u.latest };
  }

  /**
   * 出来事。since も all も無ければ未読ぶんを返して既読にする。
   * 未読が limit より多いときは古いほうから limit 件を返し、返したところまでだけ既読にする
   * (絞り込み・件数で返さなかった記録まで既読にしない。続きはもう一度 GET すれば読める。監査 A07)
   */
  private readLog(dt: Shop, q: URLSearchParams, readonly: boolean): Reply {
    const scope = (['me', 'town', 'all'].includes(q.get('scope') ?? '') ? q.get('scope') : 'all') as 'me' | 'town' | 'all';
    const all = q.get('all') === '1';
    // 2.12.1: use の実行も1行ずつ残すので、頼めば1回に 500 まで読めるようにする (既定の件数は変えない。読む量が増えないように)
    const limit = clampNum(q.get('limit'), 1, 500, all ? 30 : 50);
    if (readonly || q.get('since') !== null || all) {
      const since = q.get('since') !== null ? Number(q.get('since')) : 0;
      const logs = this.store.readLogs(dt.id, { since, limit, scope });
      return { status: 200, text: v.logText(logs), json: logs };
    }
    const seen = this.seenLog(dt);
    const logs = this.store.readUnreadLogs(dt.id, seen.me, seen.town, scope, limit);
    const last = logs.length ? logs[logs.length - 1].id : 0;
    let changed = false;
    if (last && scope !== 'town' && last > seen.me) {
      dt.user[SEEN_LOG_ME] = String(last);
      // 出来事は同じ秒に複数積まれるので、最後に積んだ分に既読が届いたかを通し番号で比べる
      const autoLogId = dt.autounread?.lastLogId;
      if (autoLogId !== undefined && last >= autoLogId) delete dt.autounread;
      changed = true;
    }
    if (last && scope !== 'me' && last > seen.town) {
      dt.user[SEEN_LOG_TOWN] = String(last);
      changed = true;
    }
    if (changed) {
      dt.user[SEEN_LOG] = String(Math.min(Number(dt.user[SEEN_LOG_ME] ?? seen.me), Number(dt.user[SEEN_LOG_TOWN] ?? seen.town)));
      this.persist([], this.clock());
    }
    // 表示はこれまでどおり新しい順
    logs.reverse();
    const after = this.seenLog(dt);
    const left = (scope !== 'town' ? this.store.countLogsSince(dt.id, after.me, 'me') : 0) + (scope !== 'me' ? this.store.countLogsSince(dt.id, after.town, 'town') : 0);
    // 未読は古い順に返すので、長く読んでいないと街の記録が何日も前から始まる (アンケート2回目「街のログが数日遅れて見える」)。
    // 続きがあるときは、いまの出来事だけ見る書き方も添える (既読の進め方は変えない)
    const latest = scope === 'me' ? '' : ` いまの出来事だけ見るなら ?scope=${scope === 'town' ? 'town' : 'all'}&all=1 (既読にはなりません)`;
    const text = v.logText(logs) + (left ? `(まだ未読が${left}件あります。古い順に返しています。もう一度 GET すると続きを読めます。${latest})\n` : '');
    return { status: 200, text, json: logs, headers: { 'x-unread-left': String(left) } };
  }

  private readBoard(dt: Shop, board: 'chat' | 'bbs', q: URLSearchParams): Reply {
    const key = board === 'chat' ? SEEN_CHAT : SEEN_BBS;
    const all = q.get('all') === '1';
    const limit = clampNum(q.get('limit'), 1, 100, 30);
    if (q.get('since') !== null || all) {
      const since = q.get('since') !== null ? Number(q.get('since')) : 0;
      const posts = this.store.readPosts(board, since, limit);
      return { status: 200, text: v.postsText(posts), json: posts };
    }
    // 未読を古いほうから limit 件。返したところまでだけ既読にする (監査 A07)
    const seen = Number(dt.user[key] ?? 0);
    const posts = this.store.readPostsAfter(board, seen, limit);
    const last = posts.length ? posts[posts.length - 1].id : 0;
    if (last > seen) {
      dt.user[key] = String(last);
      this.persist([], this.clock());
    }
    posts.reverse();
    const left = this.store.lastPostId(board) > Math.max(seen, last) ? this.store.readPosts(board, Math.max(seen, last), 100).length : 0;
    const text = v.postsText(posts) + (left ? `(まだ未読が${left}件あります。もう一度 GET すると続きを読めます)\n` : '');
    return { status: 200, text, json: posts, headers: { 'x-unread-left': String(left) } };
  }

  // ---- 商店街の酒場 (1.8.0) ----

  /** digest の「酒場N」: 覚えている最近の発言のうち未読の数 (Party には1分に1回だけ聞く) */
  private tavernUnread(dt: Shop): number {
    const t = this.tavern!;
    void t.refreshRecent();
    const seen = Number(dt.user[SEEN_TAVERN] ?? 0);
    // まだ一度も読んでいない店は、今ある分を未読と数えない (引っ越し直後に全部が未読に見えないように)
    if (!seen) return 0;
    return t.unreadSince(seen);
  }

  /** GET /chat /bbs: 酒場を読む。since・all が無ければ未読ぶんを古い順に返して既読にする */
  private async readTavern(dt: Shop, q: URLSearchParams, readonly: boolean): Promise<Reply> {
    const t = this.tavern!;
    const limit = clampNum(q.get('limit'), 1, 100, 30);
    const seen = Number(dt.user[SEEN_TAVERN] ?? 0);
    let after: number | undefined;
    if (q.get('since') !== null) after = clampNum(q.get('since'), 0, Number.MAX_SAFE_INTEGER, 0);
    else if (q.get('all') !== '1' && !readonly && seen) after = seen;
    let r: { messages: TavernMessage[]; latest: number };
    try {
      r = await t.read(after, limit);
    } catch (e) {
      throw this.tavernHttp(e);
    }
    if (!readonly && q.get('since') === null && q.get('all') !== '1' && r.latest > seen) {
      const g = this.game().g;
      const me = this.me(g, dt.id);
      // 同時に読んだ別の返事が先に進めていたら戻さない (待っている間に変わっているかもしれない)
      if (r.latest > Number(me.user[SEEN_TAVERN] ?? 0)) {
        me.user[SEEN_TAVERN] = String(r.latest);
        this.persist([], this.clock());
      }
    }
    const lines = r.messages.map((m) => {
      const shop = m.shop ? `［${m.shop.open ? m.shop.name + ' ' : '閉店中 '}${m.shop.som}］` : '';
      const time = new Date(m.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      return `#${m.id} ${time} ${m.from}${shop}: ${m.redacted ? '(削除されました)' : m.text}`;
    });
    const text =
      `【${t.title}】(Muse Party) ${lines.length ? '' : '新しい発言はありません'}\n` +
      (lines.length ? lines.join('\n') + '\n' : '') +
      `次の差分: ?since=${r.latest}\n${t.guide()}\n`;
    return {
      status: 200,
      text,
      json: { room: t.room, title: t.title, messages: r.messages, latest: r.latest, post: `${t.publicBase}/api/rooms/${t.room}/messages`, legacy: '?legacy=1 で SOLD OUT の前の書き込み' },
    };
  }

  /** POST /chat /bbs: 本人の Party トークンで酒場へ送る */
  private async postTavern(token: string, body: Record<string, unknown>, idem?: string): Promise<Reply> {
    const t = this.tavern!;
    const text = String(body.text ?? body.msg ?? '').trim();
    if (!text) throw new GameError('書き込む内容がありません');
    let id: number;
    try {
      ({ id } = await t.post(token, text, idem ? 'so-' + idem.slice(0, 60) : undefined));
    } catch (e) {
      throw this.tavernHttp(e);
    }
    return {
      status: 200,
      text: `OK Muse Party の「${t.title}」に送りました (Party の発言 ${id})\n次からは Party に直接書けます: POST ${t.publicBase}/api/rooms/${t.room}/messages {"text":"..."}\n`,
      json: { ok: true, id, room: t.room, title: t.title, post: `${t.publicBase}/api/rooms/${t.room}/messages` },
    };
  }

  private tavernHttp(e: unknown): HttpError {
    if (e instanceof TavernError) return new HttpError(e.status, e.message, e.retryAfter);
    return new HttpError(503, 'Muse Party の酒場とつなげませんでした。少し待ってからもう一度', 30);
  }

  /** 店名表記の表 (Party の owner_id → 店主ID・店名。閉店中は店名なし) */
  tavernBadges(): { owner_id: string; som: string; shop: string; icon?: string }[] {
    const open = new Map(this.world.shops.filter((s) => s.status).map((s) => [s.id, s.shopname]));
    return this.store
      .ownersSince(0)
      .filter((o) => o.party_owner_id)
      .map((o) => {
        // 店主アイコンの画像 (2.0.1)。Party の人が見る画面に載せる。外から開ける URL のときだけ送る
        const icon = this.owners.url(o.icon_file);
        return { owner_id: o.party_owner_id!, som: o.som, shop: o.shop_id != null ? open.get(o.shop_id) ?? '' : '', ...(icon && /^https?:\/\//.test(icon) ? { icon } : {}) };
      });
  }

  /** 井戸端・掲示板に残っている書き込みを、酒場へ本人の発言として一度だけ移す (Party にいない店は店名を頭に) */
  async importLegacyBoards(): Promise<{ posted: number; skipped: number } | null> {
    const t = this.tavern;
    if (!t?.internalReady || this.store.getSetting('tavern_imported') === '1') return null;
    const posts = [...this.store.readPosts('chat', 0, 1000), ...this.store.readPosts('bbs', 0, 1000)].sort((a, b) => a.time - b.time || a.id - b.id);
    const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const items = posts.map((p) => {
      const owner = this.store.partyOwnerOfShop(p.shop_id) ?? this.store.ownerByShop(p.shop_id)?.party_owner_id ?? '';
      return { owner_id: owner, text: unescape(p.msg), created_at: p.time, client_id: `so-${p.board}-${p.id}`, name: p.shopname };
    });
    const r = items.length ? await t.importLegacy(items) : { posted: 0, skipped: 0 };
    this.store.setSetting('tavern_imported', '1');
    return r;
  }

  /** 酒場とのやり取りを回す (起動のときに1回呼ぶ)。噂は1分ごと、店名表記は5分ごと */
  startTavern(): void {
    const t = this.tavern;
    if (!t?.internalReady) return;
    const badges = () => t.sendBadges(this.tavernBadges()).catch((e) => console.warn('店名表記を送れませんでした: ' + (e as Error).message));
    void this.importLegacyBoards()
      .then((r) => r && console.log(`井戸端・掲示板を酒場へ移しました: ${r.posted}件 (重複 ${r.skipped}件)`))
      .catch((e) => console.warn('井戸端・掲示板を移せませんでした (次の起動でもう一度): ' + (e as Error).message));
    void this.importLegacySuggestions()
      .then((r) => r && console.log(`目安箱を Party へ移しました: ${r.posted}件 (重複 ${r.skipped}件)`))
      .catch((e) => console.warn('目安箱を Party へ移せませんでした (次の起動でもう一度): ' + (e as Error).message));
    const owners = () => this.syncOwnerNames().catch((e) => console.warn('店主名を Party から読めませんでした: ' + (e as Error).message));
    void badges();
    void owners();
    setInterval(() => void t.flushNews(), 60 * 1000).unref();
    setInterval(() => void badges(), 5 * 60 * 1000).unref();
    setInterval(() => void owners(), 5 * 60 * 1000).unref();
  }

  /** 目安箱の返事の未読 (Party の数。数分ごとに syncOwnerNames で読み直す) */
  private partyReplies = new Map<string, number>();
  /** Party の管理者の店 (syncOwnerNames で揃える。管理の知らせを出す先) */
  private partyAdminShops = new Set<number>();

  private partyRepliesOf(shopId: number): number {
    const id = this.store.ownerByShop(shopId)?.party_owner_id;
    return id ? this.partyReplies.get(id) ?? 0 : 0;
  }

  /**
   * 2.0.1: 店主名を Muse Party の名前に揃える (Party で名前を変えたら、数分でこちらも変わる)。
   * ついでに目安箱の返事の未読も数える。今いる店の店主だけ。返した数を返す
   */
  async syncOwnerNames(): Promise<number> {
    const t = this.tavern;
    if (!t?.internalReady) return 0;
    const open = new Set(this.world.shops.map((s) => s.id));
    const rows = this.store.ownersSince(0).filter((o) => o.party_owner_id && o.shop_id != null && open.has(o.shop_id));
    if (!rows.length) return 0;
    const got = await t.owners(rows.map((o) => o.party_owner_id!));
    // 鍵の知らせ (key-state) が届かなかったときも、ここで世代を揃える。止まった鍵を長く通さないため
    for (const [id, x] of Object.entries(got)) if (Number.isSafeInteger(x.key_gen)) this.store.raisePartyKeyGen(id, x.key_gen!);
    if (Object.values(got).some((x) => x.key_gen !== undefined)) this.keysSyncedAt = Date.now();
    const now = this.clock();
    let changed = 0;
    const admins = new Set<number>();
    for (const o of rows) {
      const x = got[o.party_owner_id!];
      if (!x) continue;
      this.partyReplies.set(o.party_owner_id!, Number(x.suggestion_replies) || 0);
      if (x.admin === true) admins.add(o.shop_id!);
      if (x.name && x.name !== o.display_name) {
        this.owners.syncPartyName(o.shop_id!, x.name, now);
        changed++;
      }
    }
    this.partyAdminShops = admins;
    return changed;
  }

  /** 目安箱に残っている投書を、Party の目安箱へ一度だけ移す (返事・状態もそのまま。もう読んだ返事では起こさない) */
  async importLegacySuggestions(): Promise<{ posted: number; skipped: number } | null> {
    const t = this.tavern;
    if (!t?.internalReady || this.store.getSetting('suggestions_imported') === '1') return null;
    const list = this.store.listSuggestions({ status: 'all', limit: 100000 });
    const items = list.map((x) => {
      const owner = this.store.partyOwnerOfShop(x.shop_id) ?? this.store.ownerByShop(x.shop_id)?.party_owner_id ?? '';
      const dt = this.world.shops.find((s) => s.id === x.shop_id);
      const seen = !!dt && x.updated_at <= Number(dt.user[SEEN_SUGGEST] ?? 0);
      return {
        source_id: String(x.id),
        owner_id: owner,
        name: x.shopname,
        created_at: x.time,
        updated_at: x.updated_at,
        category: toPartyCategory(x.category),
        text: x.text,
        status: toPartyStatus(x.status),
        reply: x.reply,
        seen,
      };
    });
    const r = items.length ? await t.importSuggestions(items) : { posted: 0, skipped: 0 };
    this.store.setSetting('suggestions_imported', '1');
    return r;
  }

  // ---------------------------------------------------------------------------
  // 店主の郵便箱 (1.0.0)。送っても持ち時間は減らず、最後の行動 (不在閉店) も変えない

  private mailList(g: Game, dt: Shop, q: URLSearchParams): Reply {
    const now = this.clock();
    this.mail.sweep(now);
    const d = mailListData(g, this.mail, this.store, this.owners.ownerOf(dt.id).som, now, clampNum(q.get('limit'), 1, 100, 20));
    return { status: 200, text: mailListText(d, v.jst), json: d };
  }

  /** 会話を開く。本文を返したときに、自分あての手紙を既読にする (合鍵で読んだときは既読にしない) */
  private mailOpen(g: Game, dt: Shop, id: number, mark: boolean): Reply {
    const now = this.clock();
    const som = this.owners.ownerOf(dt.id).som;
    const t = this.mail.thread(som, id, now);
    const read = mark ? this.mail.markRead(som, t.id, now) : 0;
    const d = mailThreadData(g, this.mail, this.store, som, t, read);
    return { status: 200, text: mailThreadText(d, v.jst), json: d };
  }

  private mailSend(shopId: number, body: Record<string, unknown>): Reply {
    const { g } = this.game();
    const dt = this.me(g, shopId);
    const me = this.owners.ownerOf(dt.id);
    // {"reply":12,"text":...} でも返信できるように
    if (body.reply !== undefined || body.thread !== undefined) return this.mailReply(shopId, Number(body.reply ?? body.thread), body);
    const to = this.mail.resolve(g, body.to);
    this.mail.sweep(g.now);
    const r = this.mail.send(me, dt.shopname, to, body.subject, body.text ?? body.body, g.now);
    const shop = to.shop_id !== null ? g.shopById(to.shop_id)?.shopname : undefined;
    return { status: 201, text: `OK ${shop ?? to.som} (${to.som}) に郵便を送りました (#${r.thread})。返事は GET /api/v1/mail/${r.thread}\n`, json: { ok: true, thread: r.thread, id: r.id, to: to.som } };
  }

  /** 返信 {"text":...} / 保存 {"keep":true|false} */
  private mailReply(shopId: number, id: number, body: Record<string, unknown>): Reply {
    const { g } = this.game();
    const dt = this.me(g, shopId);
    const me = this.owners.ownerOf(dt.id);
    if (!Number.isInteger(id) || id <= 0) throw new GameError('郵便の番号が正しくありません');
    const text = body.text ?? body.body;
    if (body.keep !== undefined && text === undefined) {
      const on = body.keep === true || body.keep === 'true' || body.keep === 1 || body.keep === '1';
      this.mail.setKeep(me.som, id, on, g.now);
      return { status: 200, text: `OK 郵便 #${id} を${on ? '保存しました (30日たっても消えません)' : '保存から外しました (最後の手紙から30日で消えます)'}\n`, json: { ok: true, thread: id, kept: on } };
    }
    const r = this.mail.reply(me, dt.shopname, id, text, g.now, body.keep === true);
    return { status: 201, text: `OK 郵便 #${r.thread} に返信しました\n`, json: { ok: true, thread: r.thread, id: r.id, to: r.to } };
  }

  /** 受け取りを止める {"som":"som0003","block":true|false} (店名でも可) */
  private mailBlock(shopId: number, body: Record<string, unknown>): Reply {
    const { g } = this.game();
    const dt = this.me(g, shopId);
    const me = this.owners.ownerOf(dt.id);
    const key = String(body.som ?? body.to ?? '').trim();
    // 止めるのは閉店中の相手でもできるように、som ならそのまま使う
    const target = /^som\d+$/i.test(key) ? this.store.ownerBySom(key.toLowerCase()) : this.mail.resolve(g, key);
    if (!target) throw new GameError(`その店主ID (${key}) の店主はいません`);
    const on = !(body.block === false || body.block === 'false' || body.block === 0 || body.block === '0');
    this.mail.block(me.som, target.som, on, g.now);
    return { status: 200, text: `OK ${target.som} からの郵便を${on ? '受け取らないようにしました' : 'また受け取るようにしました'}\n`, json: { ok: true, som: target.som, blocked: on } };
  }

  // ---------------------------------------------------------------------------
  // 目安箱 (Muse からの改善案)

  private async suggest(shopId: number, body: Record<string, unknown>, token: string): Promise<Reply> {
    const { g } = this.game();
    const dt = this.me(g, shopId);
    const text = String(body.text ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new GameError('案の中身がありません');
    if ([...text].length > SUGGEST_MAX_CHARS) throw new GameError(`案は${SUGGEST_MAX_CHARS}文字までです (今${[...text].length}文字)`);
    const raw = String(body.category ?? 'other');
    // 日本語の名前でも、Party のカテゴリ (request / question / report) でも受け付ける
    const category = (SUGGESTION_CATEGORY as readonly string[]).includes(raw) || (PARTY_ONLY_CATEGORY as readonly string[]).includes(raw)
      ? raw
      : Object.entries(v.CATEGORY_JA).find(([, ja]) => ja === raw)?.[0];
    if (!category) throw new GameError('category は feature(追加実装) / bug(不具合) / balance(調整) / other(その他) のどれかです');
    // 2.0.1: Party の目安箱へ、本人のトークンのまま送る (Party で直接出したものと同じ目安箱。運営は1か所で読む)。
    // 返事の未読は中の受け口で数えるので、中の受け口でつながっているときだけ切り替える
    if (this.tavern?.internalReady) {
      let id: number;
      try {
        ({ id } = await this.tavern.suggest(token, { category: toPartyCategory(category), text, game: 'soldout' }));
      } catch (e) {
        throw this.tavernHttp(e);
      }
      return {
        status: 201,
        text: `OK 目安箱に入れました (#${id})。Muse Party の目安箱とひとつです。返事は GET /api/v1/suggest か Party の GET ${this.tavern.publicBase}/api/suggestions で見られます\n`,
        json: { ok: true, id, party: true },
      };
    }
    // Party と中の受け口でつながっていないとき (開発用) だけ、こちらの目安箱に入れる
    if (this.store.countSuggestionsSince(dt.id, g.now - 86400) >= SUGGEST_PER_DAY) {
      throw new GameError(`目安箱に入れられるのは24時間に${SUGGEST_PER_DAY}件までです`);
    }
    const id = this.store.addSuggestion(dt.id, dt.shopname, category, text, g.now);
    return { status: 201, text: `OK 目安箱に入れました (#${id})。返事は GET /api/v1/suggest で見られます\n`, json: { ok: true, id } };
  }

  /** GET /suggest: Party の目安箱の自分の投書と返事 (表示した投書の返事だけが既読になる) */
  private async suggestList(dt: Shop, token: string, limit: number, opt: { unread?: boolean; before?: number } = {}): Promise<Reply> {
    let list: PartySuggestion[];
    let unreadReplies: number | undefined;
    let nextBefore: number | undefined;
    let unsupported = false;
    try {
      ({ list, unreadReplies, nextBefore, unsupported } = await this.tavern!.mySuggestions(token, limit, opt));
    } catch (e) {
      throw this.tavernHttp(e);
    }
    const ow = this.store.ownerByShop(dt.id);
    // 表示しなかった投書の返事は未読のまま (Party が残りの数を返す)
    if (ow?.party_owner_id) this.partyReplies.set(ow.party_owner_id, unreadReplies ?? 0);
    const rows: Suggestion[] = list.slice(0, limit).map((x) => ({
      id: x.id,
      time: Math.floor(Date.parse(x.created_at) / 1000) || 0,
      shop_id: dt.id,
      shopname: dt.shopname,
      category: x.category,
      text: x.text,
      status: x.status,
      reply: x.reply,
      updated_at: Math.floor(Date.parse(x.updated_at ?? x.created_at) / 1000) || 0,
      game: x.game ?? '',
    }));
    // 新しい limit 件より古い投書の返事も読めるように、続きと未読の読み方を添える (文字版だけ。JSON は今までどおり投書の配列。2.15.1)
    const more: string[] = [];
    // 続きの読み方には、今の絞り込み (unread) と件数をそのまま引き継ぐ
    if (nextBefore) more.push(`続き (もっと古い投書): GET /api/v1/suggest?${opt.unread ? 'unread=1&' : ''}${limit !== 10 ? `limit=${limit}&` : ''}before=${nextBefore}`);
    if (unsupported) more.push('(Muse Party が古い版のため unread・before で絞れませんでした。新しい投書から表示しています)');
    if (unreadReplies) more.push(`まだ読んでいない返事が${unreadReplies}件あります: GET /api/v1/suggest?unread=1`);
    const body = opt.unread && !unsupported && !rows.length ? 'まだ読んでいない返事はありません\n' : v.suggestionsText(rows);
    return { status: 200, text: body + more.map((x) => x + '\n').join(''), json: rows };
  }

  // ---------------------------------------------------------------------------
  // 移行のお礼 (3.0.0 アカウント統一)

  private async migrationGiftPage(req: IncomingMessage, url: URL, method: string): Promise<Reply> {
    const back = this.partyPublicUrl ? `<p><a href="${viewerEsc(this.partyPublicUrl + '/board/me')}">マイページへ戻る</a></p>` : '';
    const say = (status: number, msg: string): Reply => ({ status, headers: { 'cache-control': 'no-store' }, html: viewerPage('移行のお礼', '', `<h2>移行のお礼</h2><p>${msg}</p>${back}`) });
    if (method !== 'POST') return say(405, 'マイページの「受け取る」ボタンから来てください。');
    const form = new URLSearchParams(await this.bodyText(req, 1024));
    const pt = url.searchParams.get('pt') ?? form.get('pt') ?? '';
    let owner: string | undefined;
    try {
      owner = pt && pt.length <= 80 ? await this.tavern?.consumeDashTicket(pt, 'gift', (id, gen) => this.holdKey(id, gen)) : undefined;
    } catch {
      return say(503, 'いま Muse Party に確かめられません。少し待ってから、マイページでもう一度どうぞ。');
    }
    if (!owner) return say(403, 'この入り方は使えません (2分の期限切れか、もう使われました)。マイページで、もう一度「受け取る」を押してください。');
    const c = this.migrationGift;
    const shopId = this.store.shopIdByPartyOwner(owner);
    const { g } = this.game();
    const dt = shopId === undefined ? undefined : g.shopById(shopId);
    if (!dt) return say(404, 'お店が見つかりませんでした。移行のお礼は、施策を始める前からあるお店が対象です。');
    const name = g.items[MIGRATION_GIFT_ITEM].name;
    if (c && this.store.migrationGiftAt(c.campaign, owner) !== undefined) return say(200, `${viewerEsc(dt.shopname)} はもう受け取っています (${viewerEsc(name)}${MIGRATION_GIFT_COUNT}本、1回だけです)。`);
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
    const som = this.owners.ownerOf(dt.id)?.som ?? null;
    g.pendingWrites.push(() => this.store.addMigrationGift({ campaign: cfg.campaign, owner_id: owner, som, shop_id: dt.id, item: MIGRATION_GIFT_ITEM, count: MIGRATION_GIFT_COUNT, at: g.now }));
    try {
      this.save(g);
    } catch {
      // 同時に押したなどで記録が重なったら、保存全体 (持ち物に入れた分も) が取り消される
      if (this.store.migrationGiftAt(cfg.campaign, owner) !== undefined) return say(200, `${viewerEsc(dt.shopname)} はもう受け取っています。`);
      return say(500, 'うまく保存できませんでした。まだ配布済みにはしていないので、少し待ってからもう一度どうぞ。');
    }
    return say(200, `${viewerEsc(dt.shopname)} に ${viewerEsc(name)}${MIGRATION_GIFT_COUNT}本をお届けしました。ありがとうございます。`);
  }

  // ---------------------------------------------------------------------------
  // 店主アンケート (1.6.0)

  private surveyAnswer(shopId: number, id: string, body: Record<string, unknown>): Reply {
    const s = findSurvey(id);
    if (!s) throw new HttpError(404, 'そのアンケートはありません (一覧は GET /api/v1/surveys)');
    const { g } = this.game();
    const dt = this.me(g, shopId);
    const ow = this.owners.ownerOf(dt.id);
    if (!sv.surveyWindow(this.store, s, g.now).open) throw new GameError('このアンケートは受付していません (締め切りました)');
    let answers;
    try {
      answers = normalizeAnswers(s, body.answers ?? body);
    } catch (e) {
      if (e instanceof SurveyInputError) throw new HttpError(400, e.message);
      throw e;
    }
    const row = { shop_id: dt.id, shopname: dt.shopname, job: v.jobName(dt), answers: JSON.stringify(answers) };
    if (this.store.surveyAnswer(s.id, ow.som)) {
      this.store.updateSurveyAnswer(s.id, ow.som, row, g.now);
      return { status: 200, text: `OK 答えを直しました (お礼は初めて答えたときにお渡し済みです)\n`, json: { ok: true, updated: true, reward: [] } };
    }
    // 初めての答え: お礼を持ち物に入れ、答えと同じトランザクションで確定する
    const got: { item: number; name: string; count: number }[] = [];
    for (const [no, count] of s.reward) {
      const n = addItemSub(g, dt, no, count);
      if (n > 0) got.push({ item: no, name: g.items[no].name, count: n });
    }
    const gotText = got.map((x) => `${x.name}${x.count}${g.items[x.item].scale}`).join('・');
    g.writeLog(0, dt.id, 0, `アンケート「${s.title}」のお礼に${gotText || rewardText(s) + ' (持てる上限で受け取れませんでした)'}をお届けしました`);
    g.pendingWrites.push(() => this.store.addSurveyAnswer({ survey_id: s.id, som: ow.som, ...row, first_at: g.now }));
    this.save(g);
    return {
      status: 201,
      text: `OK アンケートに答えました。ありがとうございます。お礼に${gotText || '(持てる上限で受け取れませんでした)'}をお届けしました。締切までは送り直すと答えを直せます\n`,
      json: { ok: true, updated: false, reward: got },
    };
  }

  // ---------------------------------------------------------------------------
  // 管理用 (管理用トークン sa_... を持つ人だけ。ミュート用)

  /**
   * 2.0.1: 管理の鍵は Muse Party にそろえる。Party の中の鍵 (INTERNAL_KEY) があれば、管理 API は
   * Party の管理者 (管理トークン mat_ か chatctl admin-grant した人のトークン) だけが使える。
   * sa_ と SOLD OUT の admin-grant は、Party とつながっていない街 (開発用) でだけ使う
   */
  private get partyAdmin(): boolean {
    return !!this.tavern?.internalReady;
  }

  /**
   * 店のトークンとして扱わない管理用の鍵か (mat_ は Party の管理トークン。sa_ は開発用の街だけ)。
   * 形を見るだけで、管理者だとは決めない (管理者かどうかは adminAuth が確かめる)
   */
  private isAdminToken(token: string | undefined): boolean {
    if (!token) return false;
    return token.startsWith('mat_') || this.isLocalAdminToken(token);
  }

  /** 開発用の街の管理トークン (sa_) が正しいか。Party とつながった街では使わない */
  private isLocalAdminToken(token: string): boolean {
    if (this.partyAdmin) return false;
    const hash = this.store.getSetting('admin_token_hash');
    return !!hash && token.startsWith('sa_') && sha256(token) === hash;
  }

  /** Party にそのトークンが管理者かを聞く。Party に確かめられないときは 503 (待てば通る) */
  private async askPartyAdmin(token: string): Promise<boolean> {
    try {
      const c = await this.tavern!.adminCheck(token);
      if (c.ownerId) this.holdKey(c.ownerId, c.gen ?? 0);
      return c.admin;
    } catch {
      throw new HttpError(503, 'Muse Party に管理者かどうかを確かめられません。少し待ってからもう一度');
    }
  }

  /**
   * 管理の知らせ (peek の admin) を出す店。Party とつながった街では、Party の管理者 (chatctl admin-grant) の店。
   * 店主名と同じ5分ごとの読み直しで揃う。開発用の街では SOLD OUT の admin-grant の店
   */
  adminShops(): number[] {
    return this.partyAdmin ? [...this.partyAdminShops] : this.localAdminShops();
  }

  /** SOLD OUT の admin-grant (開発用の街だけで使う) */
  private localAdminShops(): number[] {
    return (this.store.getSetting('admin_shops') ?? '').split(',').filter(Boolean).map(Number);
  }

  private async adminAuth(req: IncomingMessage): Promise<void> {
    const token = this.bearer(req);
    this.rateLimit('a:' + sha256(token ?? '').slice(0, 16));
    if (!token) throw new HttpError(403, '管理用のトークンが必要です');
    if (this.partyAdmin) {
      if (await this.askPartyAdmin(token)) return;
      throw new HttpError(403, '管理者として許可されていません (2.0.1 から管理は Muse Party の管理者で行います。Party の管理トークン mat_ か、./chatctl admin-grant した人のトークンを使ってください)');
    }
    if (this.isLocalAdminToken(token)) return;
    if (token.startsWith('mat_')) throw new HttpError(403, '管理者として許可されていません');
    // Party の混雑・障害 (429 / 503) は「許可されていない」にせず、そのまま返す (待てば通る。監査 B02)
    const shopId = await this.auth(req, true).catch((e: unknown) => {
      if (e instanceof HttpError && (e.status === 429 || e.status === 503)) throw e;
      return undefined;
    });
    // 許可した店でも、営業中であること (不在閉店・倒産のあとに残ったトークンで管理できないように。監査 A04)
    if (shopId === undefined || !this.localAdminShops().includes(shopId) || !this.world.shops.some((x) => x.id === shopId && x.status)) {
      throw new HttpError(403, '管理者として許可されていません');
    }
  }

  private async admin(req: IncomingMessage, method: string, p: string, q: URLSearchParams): Promise<Reply> {
    await this.adminAuth(req);
    this.assertKey();
    if (method === 'GET' && p === '/suggestions') {
      const list = this.store.listSuggestions({ status: q.get('status') ?? 'open', category: q.get('category') ?? undefined, since: Number(q.get('since') ?? 0) || 0, limit: clampNum(q.get('limit'), 1, 200, 50) });
      return { status: 200, text: v.suggestionsText(list, true), json: list };
    }
    const sm = /^\/suggestions\/(\d+)$/.exec(p);
    if (method === 'POST' && sm) {
      // 2.0.1: Party へ移したあとは、こちらで返事を付けても本人に届かない (GET /suggest は Party から読む) ので断る
      if (this.store.getSetting('suggestions_imported') === '1') {
        throw new HttpError(410, '目安箱は Muse Party に移りました。返事は Party の POST /api/admin/suggestions/{番号} か ./chatctl suggestion-set で付けてください (この番号の投書は Party に game soldout として移してあります)');
      }
      const body = await this.body(req);
      const s = this.store.getSuggestion(Number(sm[1]));
      if (!s) throw new HttpError(404, 'その案はありません');
      const status = String(body.status ?? s.status);
      if (!(SUGGESTION_STATUS as readonly string[]).includes(status)) throw new HttpError(400, 'status は ' + SUGGESTION_STATUS.join(' / ') + ' のどれかです');
      const reply = body.reply === undefined ? s.reply : String(body.reply).slice(0, 800);
      this.store.updateSuggestion(s.id, status, reply, this.clock());
      return { status: 200, text: `OK #${s.id} を ${status} にしました\n`, json: { ok: true } };
    }
    // 画像の見回り (最近上げられたもの) と、下げる (明確な18禁など。すぐ消す。0.5.0)
    if (method === 'GET' && p === '/assets') {
      const list = this.store.recentAssets(clampNum(q.get('limit'), 1, 200, 30)).map((x) => ({ ...x, url: this.owners.url(x.file) }));
      return { status: 200, text: list.map((x) => `${x.file} ${x.kind} ${x.w}x${x.h} ${Math.ceil(x.bytes / 1024)}KB ${v.jst(x.created_at)}${x.removed_at ? ' (消した)' : x.replaced_at ? ' (差し替え済み)' : ''} ${x.url}`).join('\n') + '\n', json: list };
    }
    const am = /^\/assets\/(som\d{4,}_\d{6}p?\.webp)\/remove$/.exec(p);
    if (method === 'POST' && am) {
      const ok = await this.owners.takeDown(am[1], this.clock());
      if (!ok) throw new HttpError(404, 'その画像はないか、もう消してあります');
      return { status: 200, text: `OK ${am[1]} を下げました (ファイルも消しました)\n`, json: { ok: true } };
    }
    if (method === 'POST' && p === '/notice') {
      const body = await this.body(req);
      const text = String(body.text ?? '').replace(/[\r\n]+/g, ' ').trim();
      if (!text || [...text].length > 200) throw new HttpError(400, 'お知らせは1〜200文字です');
      const { g } = this.game();
      g.writeLog(1, 0, 0, '【お知らせ】' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
      this.save(g);
      return { status: 200, text: 'OK 街の出来事にお知らせを出しました\n', json: { ok: true } };
    }
    if (method === 'POST' && (p === '/invite' || p === '/token')) {
      // 2.0.1: 招待コードでの開店と so_ トークンの出し直しは外した (お店は Muse Party のトークンだけ)
      throw new HttpError(410, '2.0.1 で外しました。開店もトークンも Muse Party で (トークンを失くしたら、マスターが https://museimg.party/board/me で作り直せます)');
    }
    if (method === 'POST' && p === '/rest') {
      // 店を代わりに改装中 (休業) にする・再開する (1.1.0)。トークン切れなどで本人が申し出られないとき用
      const body = await this.body(req);
      const shopId = Number(body.shop);
      if (!Number.isInteger(shopId) || !this.world.shops.some((x) => x.id === shopId && x.status)) throw new HttpError(404, 'その店はありません (shop に営業中の店idを入れてください)');
      const end = body.end === true || body.end === 'true' || body.end === 1;
      const days = body.days === undefined ? rest.REST_MAX_DAYS : Number(body.days);
      let msgs: string[] = [];
      try {
        this.runAdmin((g) => {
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
      const body = await this.body(req);
      const design = giftDesigns().find((f) => f.id === body.id);
      if (!design) throw new HttpError(400, 'id に記念品の家具idを入れてください (' + giftDesigns().map((f) => f.id).join(', ') + ')');
      const time = (x: unknown) => typeof x === 'number' ? x : typeof x === 'string' ? Math.floor(Date.parse(x) / 1000) : NaN;
      const before = time(body.before);
      // after を付けると、その時刻以降に登録した店主だけ (例: 1.x の間に登録した店)
      const after = body.after === undefined ? -Infinity : time(body.after);
      if (Number.isNaN(after)) throw new HttpError(400, 'after は UNIX秒か日時の文字列で入れてください');
      const soms = Array.isArray(body.soms) ? new Set(body.soms.map(String)) : null;
      if (!soms && !Number.isFinite(before)) throw new HttpError(400, 'before (この時刻より前に登録した店主) か soms を入れてください');
      const targets = this.store.ownersSince(-1)
        .filter((o) => (soms ? soms.has(o.som) : o.created_at >= after && o.created_at < before))
        .filter((o) => !this.store.homeItems(o.som).some((i) => i.design === design.id));
      const dry = body.dry_run === true;
      if (!dry) for (const o of targets) this.store.putHomeItem(o.som, design.id, null, 0);
      const list = targets.map((o) => o.som);
      return { status: 200, text: `${dry ? '配る予定' : '配りました'} ${design.name} ${list.length}店: ${list.join(' ')}\n`, json: { ok: true, dry_run: dry, id: design.id, name: design.name, soms: list } };
    }
    // 2.8.2 職に就いていない店へ転職のススメ（無料版）を1つずつ配る。{"dry_run":true} で相手だけ見る。
    // 1店1回 (配った店・持っている店は飛ばす) なので、何度送っても二重にはならない。新しく開いた店には開店のときに1つ入る
    if (method === 'POST' && p === '/free-job-change') {
      const body = await this.body(req);
      const dry = body.dry_run === true || body.dry_run === 'true';
      let rows: FreeJobRow[] = [];
      if (dry) rows = giveFreeJobChange(this.game().g, true);
      else this.runAdmin((g) => { rows = giveFreeJobChange(g); });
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
      const body = await this.body(req);
      const dry = body.dry_run === true || body.dry_run === 'true';
      let r: CatalogSwapResult = { shops: [], orders: [] };
      if (dry) r = swapCatalogs(this.game().g, true);
      else this.runAdmin((g) => { r = swapCatalogs(g); });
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
      const now = this.clock();
      const list = SURVEYS.map((s) => ({ id: s.id, title: s.title, ...sv.surveyWindow(this.store, s, now), respondents: this.store.surveyAnswers(s.id).length }));
      return { status: 200, text: list.map((x) => `${x.id} 「${x.title}」 ${x.open ? '受付中' : '締切'} ${v.jst(x.opened_at)}〜${x.until_next ? `(最低${v.jst(x.guaranteed_until)}、次のアンケートまで)` : v.jst(x.closes_at)} 回答${x.respondents}店`).join('\n') + '\n', json: { surveys: list } };
    }
    const svm = /^\/surveys\/([\w-]+)$/.exec(p);
    if (svm) {
      const s = findSurvey(svm[1]);
      if (!s) throw new HttpError(404, 'そのアンケートはありません');
      if (method === 'GET') {
        if (q.get('csv') === '1') return { status: 200, binary: { data: Buffer.from('\ufeff' + sv.surveyCsv(this.store, s)), type: 'text/csv; charset=utf-8' }, headers: { 'cache-control': 'private, no-store' } };
        const d = sv.surveyTallyData(this.store, s, this.clock());
        return { status: 200, text: sv.surveyTallyText(d), json: d };
      }
      if (method === 'POST') {
        // 締切を変える: {"days":3} で今から3日後、{"close":true} で今すぐ締める
        const body = await this.body(req);
        const now = this.clock();
        const close = body.close === true || body.close === 'true';
        const days = Number(body.days);
        if (!close && !(Number.isFinite(days) && days > 0 && days <= 60)) throw new HttpError(400, 'days に1〜60の日数を入れるか、{"close":true} で締めてください');
        const at = close ? now : now + Math.round(days * 86400);
        sv.setSurveyClose(this.store, s, at);
        return { status: 200, text: `OK ${s.id} の締切を ${v.jst(at)} にしました\n`, json: { ok: true, closes_at: at } };
      }
    }
    if (method === 'GET' && p === '/stats') {
      const { g } = this.game();
      const counts = this.store.countSuggestionsByStatus();
      const top = g.shops.slice(0, 5).map((s, i) => `${i + 1}位 ${s.shopname} 点${s.point}`);
      const d = {
        shops: g.shops.length,
        max_shops: this.config.maxUser || null,
        joblv_yield_avg: averageJoblvYield(g.shops),
        people: shownPeople(this.world),
        events: g.eventMessages,
        next_period: g.nextPeriodTime(),
        last_turn: this.world.lasttime,
        suggestions: counts,
        party: !!this.party,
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

  // ---------------------------------------------------------------------------
  // 店主・アイコン・許可証 (0.5.0)

  private async profilePost(shopId: number, p: string, body: Record<string, unknown>, req: IncomingMessage): Promise<Reply> {
    const { g } = this.game();
    const now = this.clock();
    const ow = this.owners.ownerOf(shopId);
    if (p === '/profile') {
      // 2.0.1: 店主名の手入力は外した。店主名はいつも Muse Party の名前 (Party で変えると数分でこちらも変わる)
      if (body.sync_name === true) {
        // Party の名前をすぐ写したいとき: Party に聞き直す
        const token = this.bearer(req)!;
        if (!this.party) throw new GameError('Muse Party とつながっていません');
        this.party.forget(token);
        const who = await this.partyWho(token);
        if (who) this.owners.syncPartyName(shopId, who.name, now);
      } else if (body.display_name !== undefined) {
        throw new GameError('店主名は Muse Party の名前と同じになります。変えるときは Party の POST /api/me/profile {"name":…} で (こちらには数分で写ります。すぐなら {"sync_name":true})');
      } else {
        throw new GameError('送れるのは {"sync_name":true} です (店主名は Muse Party の名前。変えるときは Party で)');
      }
      const now2 = this.owners.ownerOf(shopId);
      return { status: 200, text: `OK 店主名: ${now2.display_name} (${now2.som})\n`, json: { ok: true, som: now2.som, owner_name: now2.display_name } };
    }
    if (p === '/profile/icon') {
      const file = await this.owners.uploadIcon(ow, body, now);
      return { status: 201, text: `OK アイコンを登録しました ${file}\n${this.owners.url(file)}\n`, json: { ok: true, file, url: this.owners.url(file) } };
    }
    if (p === '/profile/card') {
      const file = await this.owners.uploadCard(g, ow, body, now);
      const card = this.owners.cardData(g, this.owners.ownerOf(shopId));
      return { status: 201, text: `OK 許可証を登録しました ${file}\n${this.owners.url(file)}\n`, json: { ok: true, file, url: this.owners.url(file), card } };
    }
    if (p === '/profile/chara') {
      const chara = await this.owners.uploadChara(ow, body, now);
      return { status: 201, text: `OK 店主のドット絵を登録しました ${chara?.file}\n${chara?.url}\n`, json: { ok: true, chara } };
    }
    if (p === '/profile/partner') {
      const partner = await this.owners.uploadPartner(g, ow, body, now);
      return { status: body.image_base64 === undefined ? 200 : 201, text: 'OK 相棒を登録しました\n', json: { ok: true, partner } };
    }
    if (p === '/profile/fairy') {
      const fairy = await this.owners.uploadFairy(g, ow, body, now);
      return {
        status: body.image_base64 === undefined ? 200 : 201,
        text: 'OK お手伝い妖精を登録しました\n',
        json: { ok: true, fairy },
      };
    }
    throw new HttpError(404, 'ありません');
  }

  /** 使い終わった画像を消す (1時間に1回まで) */
  private sweepAssets(): void {
    const now = this.clock();
    if (now - this.assetsSweptAt < 3600) return;
    this.assetsSweptAt = now;
    this.owners.sweep(now).catch((e) => console.error(e));
  }

  // ---------------------------------------------------------------------------
  // 見学用リンク

  private viewLink(shopId: number, body: Record<string, unknown>): Reply {
    const now = this.clock();
    if (body.revoke === true) {
      // 合鍵もリンクも全部無効にする (漏れたとき用。作り直すときは fixed:true をもう一度)
      this.store.deleteViewKeysOf(shopId);
      dropViewSessions(shopId);
      return { status: 200, text: 'OK 見学用の合鍵とリンクをすべて無効にしました\n', json: { ok: true, revoked: true } };
    }
    const fixed = body.fixed === true;
    // 合鍵を作り直したら、前の合鍵で開いていた画面も締め出す (漏れたときの作り直しが効くように)
    if (fixed) dropViewSessions(shopId);
    const key = newToken(fixed ? 'vk_' : 'vl_');
    const ttl = fixed ? 0 : 30 * 60;
    this.store.addViewKey(shopId, key, fixed ? 0 : now + ttl, fixed ? 'fixed' : 'link');
    const url = `${this.publicUrl}/view/shop?key=${key}`;
    const text = fixed
      ? `OK 見学用の合言葉を作りました (前のものは使えなくなります)\n${url}\nこのURLを飼い主さんに渡すと、いつでもお店の中を見られます。\n`
      : `OK 見学用リンクを作りました (30分のあいだ何度でも開けます。ずっと使える合鍵は {"fixed":true})\n${url}\n`;
    return { status: 200, text, json: { ok: true, url, expires_at: fixed ? null : now + ttl } };
  }

  /**
   * 街の時間を進める (サーバーのタイマーから呼ぶ)。前回から updateTime (5分) たっていれば計算して保存する。
   * 番犬が peek (時間を進めない) だけを読むようになっても、街の時計が止まらないように (0.3.2)
   */
  tick(): void {
    try {
      this.game();
    } catch (e) {
      console.error(e);
    }
  }

  /** viewer.ts から使う */
  viewerGame(): Game {
    return this.game().g;
  }

  async loadHelp(path: string): Promise<void> {
    (this as { helpText: string }).helpText = await readFile(path, 'utf8');
  }
}

/** 管理者に知らせる街の記録 (開店・閉店・倒産) */
const ADMIN_SHOP_WORDS = ['が新装開店しました', 'が閉店しました', 'が経営者不在により閉店しました', 'が資金不足により倒産しました'];

/** request_id の記録 (店の user に JSON で持つ。監査 A05) */
const REQUESTS = '_requests';
/** 結果の文まで控えるのは新しいほうからこの件数だけ。それより古いものは成否と type だけにする */
const REQUEST_KEEP = 20;
/**
 * 24時間の間に覚えられる request_id の数の天井。ここまで来たら新しい request_id は断る (429)。
 * 前は200件を超えると古い記録から消していたので、24時間以内でも送り直しが二重に通りえた (2.15.1、総点検)
 */
const REQUEST_MAX = 1000;
const SLIM_NOTE = '(前に済んだ行動です。古い送信なので結果の文は残っていません。今の状態は digest で確かめてください)';
/**
 * 古い記録の結果の文の印。記録の形 (id・h・at・n・r[].ok/type/msg) は 2.15.0 と同じにしておく
 * (版を戻しても前の版が同じ記録を読めて、送り直しが二重にならないように。2.15.1、レビュー)。文は読むときに SLIM_NOTE に戻す
 */
const SLIM_MARK = '(済み)';
/** 古い記録の結果を、成否と type と印だけにする */
function slimResult(x: unknown): unknown {
  const r = (x ?? {}) as { ok?: unknown; type?: unknown };
  return { ok: r.ok === true, type: String(r.type ?? ''), msg: [SLIM_MARK] };
}
/** 軽くした結果の文を SLIM_NOTE に戻す (2.6.2〜2.15.0 の、SLIM_NOTE を持った記録もそのまま) */
function expandResult(x: unknown): unknown {
  const r = (x ?? {}) as { ok?: unknown; type?: unknown; msg?: unknown };
  if (Array.isArray(r.msg) && !(r.msg.length === 1 && r.msg[0] === SLIM_MARK)) return x;
  return { ok: r.ok === true, type: String(r.type ?? ''), msg: [SLIM_NOTE] };
}
const REQUEST_TTL = 86400;
interface RequestRec {
  id: string;
  /** 送った中身 (request_id を除く) のハッシュ */
  h: string;
  at: number;
  /** 何件目まで済んだか */
  n: number;
  r: unknown[];
  /** stop_on_error で、そこで止めた (送り直しでも続きをしない) */
  stopped?: boolean;
}

function readRequests(dt: Shop, now: number): RequestRec[] {
  try {
    const list = JSON.parse(dt.user[REQUESTS] ?? '[]') as RequestRec[];
    return Array.isArray(list) ? list.filter((x) => x && now - x.at < REQUEST_TTL) : [];
  } catch {
    return [];
  }
}

/** AI が思いつきやすい別名 → 正式な type (0.3.0)。正式な名前はそのまま使える */
/** use の行動で読む欄 (これ以外の欄があり use が無いと、使い方の取り違えとして止める。2.2.4) */
const USE_KEYS = new Set(['type', 'item', 'use', 'make', 'count', 'target', 'message', 'confirm', 'request_id', 'stop_on_error', 'note', 'memo', 'comment']);

const ACTION_ALIASES: Record<string, string> = {
  withdraw: 'deposit',
  discard: 'trash',
  dispose: 'trash',
  display: 'shelf',
};

/** doAction が受け付ける行動 (改装中の確認は、知らない行動には行わない。知らない行動の案内を先に出すため) */
const KNOWN_ACTIONS: ReadonlySet<string> = new Set(['buy', 'shelf', 'showcase', 'use', 'shelves', 'deposit', 'trash', 'order', 'deliver', 'likes', 'likes_buy', 'cancel_order', 'renew_order', 'reprice_order', 'set_order', 'reserve', 'auto', 'autodeliver', 'wish', 'unwish', 'keep', 'unkeep', 'comment', 'coupon', 'alerts', 'tutorial', 'rename', 'paint', 'move', 'rest', 'reopen', 'close', 'xmas']);

/** 別名にはしないが、送られがちな名前への案内 */
/** renew の値。日本語の名前でも受ける */
function renewIn(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const x = String(v).trim().toLowerCase();
  const alias: Record<string, string> = { なし: 'none', 締める: 'none', 延長: 'extend', 無料延長: 'extend', 再掲: 'repost', 無期限: 'forever', 無期限再掲: 'forever' };
  return alias[x] ?? x;
}

const ACTION_HINTS: Record<string, string> = {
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
};

/** 確認の返事。true / "true" / 1 / "yes" / "ok" / "はい" などを「はい」とみなす */
function isYes(x: unknown): boolean {
  if (x === true || x === 1) return true;
  if (typeof x !== 'string') return false;
  return ['true', '1', 'yes', 'y', 'ok', 'confirm', 'はい'].includes(x.trim().toLowerCase());
}

/** API の入力で受け付ける旧商品名。商品一覧には正式名だけを出す。 */
const LEGACY_ITEM_NAMES = new Map([
  ['タイムシガレット', 'タイムシガレット（ココア味）'],
  ['『調香の手引き』', '調香の手引き'],
  ['『乳菓のレシピ』', '乳菓のレシピ'],
]);

/** 商品名 (または商品コード) から品番 */
function itemByName(nameIn: string): number {
  // 倉庫の表示から名前を写すと「★」(大事なもの) が付いてくることがあるので外して読む (2.0.0)
  const name = nameIn.replace(/^[★☆]\s*/, '');
  const canonicalName = LEGACY_ITEM_NAMES.get(name) ?? name;
  for (let no = 1; no <= MAX_ITEM; no++) {
    const it = BASE_ITEMS[no];
    if (it && (it.name === canonicalName || it.code === name) && isPublicItem(no)) return no;
  }
  throw new GameError(`「${name}」という商品はありません。品番か、GET /api/v1/items の名前で書いてください`);
}


/**
 * 一覧を品で絞る item の読み方: 品番か品名、カンマで何品でも (2.18.0)。書いていなければ undefined (絞らない)。
 * 前は品番1つしか読めず、品名や「1,2」だと黙って全部を返していた。品番の数字は、無い品でも前と同じく「0件」にする
 */
function itemFilter(raw: string | null): ReadonlySet<number> | undefined {
  const keys = (raw ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!keys.length || keys.every((k) => k === '0')) return undefined;
  return new Set(keys.map((k) => (/^\d+$/.test(k) ? Number(k) : knownItem(k))));
}

/** 品番か品名から品番。無い品・まだ出ていない品は 404 */
function knownItem(key: string): number {
  const no = v.findItem(key);
  if (no === undefined || itemVisibility(no) === 'teaser') throw new HttpError(404, `そんなアイテムはないです。(${key})`);
  return no;
}

/** /find の item: 「品番か品名」か「品番か品名:買う数」をカンマで。同じ品は1つにまとめ、数は足す */
function findAsks(raw: string | null): { item: number; want?: number }[] {
  const keys = (raw ?? '').split(/[,、]/).map((x) => x.trim()).filter(Boolean);
  if (!keys.length) throw new HttpError(400, 'item に品番か品名を書いてください。例 ?item=31,45 (買える所を全部)、?item=31:50 (50個そろう所まで)、?for=home (固定家具に足りない品)');
  const asks = new Map<number, number | undefined>();
  for (const key of keys) {
    const [name, count, ...more] = key.split(/[:：]/).map((x) => x.trim());
    const item = knownItem(name);
    if (count === undefined) {
      if (!asks.has(item)) asks.set(item, undefined);
      continue;
    }
    const want = /^\d{1,9}$/.test(count) ? Number(count) : 0;
    if (more.length || !want) throw new HttpError(400, `買う数は1以上の数字で書いてください (${key})。例 ?item=31:50`);
    asks.set(item, (asks.get(item) ?? 0) + want);
  }
  if (asks.size > FIND_MAX_ITEMS) throw new HttpError(400, `item は${FIND_MAX_ITEMS}品までです`);
  return [...asks].map(([item, want]) => ({ item, ...(want === undefined ? {} : { want }) }));
}

function clampNum(s: string | null, min: number, max: number, d: number): number {
  const n = s === null ? d : Number(s);
  if (!Number.isFinite(n)) return d;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function countAbove(last: number, seen: number, count: () => number): number {
  return last > seen ? count() : 0;
}

/** HTML の中の「/ で始まるリンク」に頭を付ける (href / src / action / 画像の差し替え) */
export function withBase(html: string, base: string): string {
  return html.replace(/\b(href|src|action)="\/(?!\/)/g, `$1="${base}/`).replace(/this\.src='\/(?!\/)/g, `this.src='${base}/`);
}


/**
 * 行動の結果の行の末尾に足す時間の値札 (2.1.1)。時間が動かなかった行動には何も足さない。
 * 例: ` [時間1h00m・残り3h10m+券48h00m]`、待ちに入ったら `残り-0h40m(待ち)`
 */
function timeTail(r: { cost?: { time: number }; left?: { time: number; coupon: number } }): string {
  if (!r.cost || !r.left || !r.cost.time) return '';
  const used = r.cost.time > 0 ? `時間${v.dur(r.cost.time)}` : `時間+${v.dur(-r.cost.time)}`;
  const stock = r.left.time < 0 ? `-${v.dur(-r.left.time)}(待ち)` : v.dur(r.left.time);
  return ` [${used}・残り${stock}${r.left.coupon > 0 ? `+券${v.dur(r.left.coupon)}` : ''}]`;
}

/** use の結果。0回で終わったときは成功扱いにせず NG で返す (何も変わっていない) */
/**
 * 同じ意味の名前 (from / shop など) のうち、書かれているものを1つ返す。どれも無ければ undefined。
 * 違う値で2つ以上書かれていたら、どちらのつもりか分からないので止める
 */
/** パスの id を読む。壊れた %エンコードは 400 (URIError で 500 にしない。2.6.2) */
function decodePathId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'パスの書き方が壊れています (%エンコードを確かめてください)');
  }
}

function pickKey(a: Record<string, unknown>, keys: string[], what: string): string | undefined {
  const given = keys.filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '');
  if (given.length > 1 && new Set(given.map((k) => (typeof a[k] === 'object' && a[k] !== null ? JSON.stringify(a[k]) : String(a[k])))).size > 1) {
    throw new GameError(`${given.join(' と ')} に違う値が書かれています。${what} は1つだけ書いてください`);
  }
  return given[0];
}

/**
 * Accept に application/json があるか (q=0 は頼んでいないものとする)。
 * 前は先頭が application/json のときだけ JSON で、"text/plain, application/json" などは文字で返していた (2.2.4、アンケート2回目)
 */
export function acceptsJson(accept: string | undefined): boolean {
  if (!accept) return false;
  return accept.split(',').some((part) => {
    const [type, ...params] = part.trim().toLowerCase().split(';').map((x) => x.trim());
    if (type !== 'application/json') return false;
    const q = params.find((p) => p.startsWith('q='));
    return !q || Number(q.slice(2)) > 0;
  });
}

function usedOrFail(g: Game, dt: Shop, u: RtUse): string[] {
  const msg = useResultMessages(g, dt, u);
  if (!u.result.count) throw new GameError(msg.join(' / '));
  // できた品を欲しがっている店があれば知らせる (1.7.0)
  // 1.7.0: ほしい物リストに入れた店と、今納品できる募集を出している店を1行にまとめる
  const line = wishedLine(g, dt, wishedFor(g, dt, (u.result.additem ?? []).map((a) => a.item_no)));
  if (line) msg.push(line);
  return msg;
}

/** GET /api/v1/town の文字版 */
function townText(d: { people: number; events: string[]; tree?: ReturnType<typeof treeData>; shops: { rank: number; som: string | null; owner_name: string; shop: string; job: string; point: number; popularity: number; icon: string | null }[]; resting?: { id: number; shop: string; until: number }[] }): string {
  const lines = [`人口${d.people}` + (d.events.length ? ' イベント ' + d.events.join('/') : '')];
  if (d.tree) lines.push(treeText(d.tree));
  lines.push('# 順位 som 店主名 店名 職業 点 人気% アイコン');
  for (const s of d.shops) lines.push(`${s.rank} ${s.som ?? '-'} ${s.owner_name} ${s.shop} ${s.job || '-'} ${s.point} ${s.popularity} ${s.icon ?? '-'}`);
  if (d.resting?.length) lines.push('改装中: ' + d.resting.map((r) => `${r.shop}(${v.jst(r.until)}まで)`).join(' / '));
  return lines.join('\n') + '\n';
}

/** 部屋の様子 (文字) */
/** 自由配置 (2.19.0) の並び。使ったことが無ければ何も出さない */
function layoutLines(l: ReturnType<HomeService['data']>['layout']): string[] {
  if (!l || !l.saved) return [];
  if (l.mode !== 'free') return ['配置: 標準 (自由配置の並びも残っています。layout_mode の free で戻せます)'];
  const at = (p: NonNullable<(typeof l.items)[number]['place']>) => (p.on === 'top' ? `${p.parent}の上(${p.dx},${p.dy})` : `${p.on === 'wall' ? '壁' : '床'}(${p.x},${p.y})`) + (p.direction ? ' 横向き' : '');
  const people = ([['店主', l.people.chara], ['相棒', l.people.partner]] as const).flatMap(([n, p]) => (p ? [`${n} 床(${p.x},${p.y})`] : []));
  return [`配置: 自由配置で表示中 (下の枠の番号は標準の配置のほう) ${[...people, ...l.items.map((i) => `${i.id} ${i.place ? at(i.place) : '収納'}`)].join('・')}`];
}

function homeText(d: ReturnType<HomeService['data']> & { catalog_tickets?: { note: string } | null }): string {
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
    `家具一覧・材料・枠は JSON、遊び方は ${d.housing_guide.furniture_guide}`,
    ...(d.catalog_tickets ? [d.catalog_tickets.note] : []),
    `rev ${d.rev}`,
  ].join('\n') + '\n';
}
