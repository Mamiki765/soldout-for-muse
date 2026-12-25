// SOLD OUT for Muse — HTTP API 本体。
// 1 プロセスで街の状態をメモリに持ち、リクエストのたびに原作と同じく「経過時間ぶんの計算」をしてから処理する。
// Node は 1 スレッドなので、リクエストは 1 件ずつ順番に処理される (原作の Lock の代わり)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_CONFIG, GAME_TITLE, type GameConfig } from '../config.js';
import { itemVisibility, MAX_ITEM } from '../data/catalog.js';
import { carryOver, freeJobDue, rebuiltThisPeriod } from '../engine/carry.js';
import * as act from '../engine/actions.js';
import { COST_REPORT_KEEP, costReportData, costReportText } from '../engine/costs.js';
import { recountFixed } from '../home/recount.js';
import { doubleMaterials } from '../engine/material-double.js';
import { Game, GameError } from '../engine/game.js';
import { findSurvey } from '../surveys.js';
import { shopHistoryData, shopHistoryText } from './shop-history-view.js';
import * as sv from './survey-views.js';
import { catalogTicketNote } from '../home/catalog-swap.js';
import { CATALOG_TICKET } from '../home/furniture.js';
import { mathRandom, type Rng } from '../engine/rng.js';
import { turn } from '../engine/turn.js';
import { observePrices, PRICE_HISTORY_KEEP } from '../engine/prices.js';
import { SHOP_HISTORY_KEEP } from '../engine/shop-history.js';
import { shownPeople, type LogEntry, type Shop, type World } from '../engine/types.js';
import { applyFairyBackfill, planFairyBackfill, type FairyBackfillSnapshot } from '../engine/fairy-backfill.js';
import * as ord from '../engine/orders.js';
import { legacyLikes, likeData, likeRanking, likeShopData, likeShopText } from '../engine/likes.js';
import * as auto from '../engine/autoorders.js';
import * as watch from '../engine/watch.js';
import { idleShopLine, idleShopStat, IDLE_WARN_RATE } from '../engine/townwatch.js';
import { plantTree, taxRanking, taxRankingText, treeData, treeText } from '../engine/tree.js';
import * as xmas from '../engine/xmas.js';
import { eventsData, eventsText } from '../engine/events-view.js';
import * as tut from '../engine/tutorial.js';
import * as rest from '../engine/rest.js';
import { newToken, sha256, Store } from '../store.js';
import * as v from './views.js';
import { TIPS } from '../tips.js';
import { dropViewSessions, renderViewer } from './viewer.js';
import type { MigrationGiftConfig } from '../engine/migration-gift.js';
import { pickTreeArt, treeArtFiles, treeArtUrls, treeStatic } from './tree-view.js';
import { renderOnboarding, renderWatchGuide } from './onboarding.js';
import { SourceTree } from './source.js';
import { PartyAuth, PartyBlocked, type PartyVerifier, type PartyWho } from './party.js';
import { APP_VERSION, newerVersion, UPDATE_NOTICE, UPDATES, UPDATES_READ, updatesText } from '../updates.js';
import { ASSET_FILE_RE, OwnerHub } from './owners.js';
import { HomeService, homeStatic } from '../home/home.js';
import { footprintLine, roomsText, Visits, visitorsLine } from '../home/visits.js';
import { fixedData, fixedInProgress } from '../home/furniture.js';
import { findData, findHomeData, findHomeText, findText, shelfItemsData, shelfItemsText } from './find.js';
import { GUIDE_INDEX, guideIndexText, HELP_SECTIONS, helpActions, helpActionText, helpSection } from './guide-index.js';
import { MailBox } from './mail.js';
import { MOVE_ITEM, PAINT_ITEM, TownService, type ShopInfo } from '../town/town.js';
import * as tv from './town-view.js';
import { Tavern } from './tavern.js';
import { findRoute, type Route, type RouteMethod } from './routes.js';
import { buildOpenApi, type OpenApiRoute } from './openapi.js';
import { acceptsJson, clampNum, decodePathId, HttpError, type PublicCtx, type Reply, type ShopCtx, type ShopGetRoute, type ShopPostRoute } from './http.js';
import { findAsks, itemFilter, knownItem, LEGACY_ITEM_NAMES } from './item-input.js';
import { admin, sourceReply } from './admin.js';
import { mailBlock, mailList, mailOpen, mailReply, mailSend } from './mail-routes.js';
import { migrationGiftPage } from './migration-gift-page.js';
import { homePost, homeText, profilePost, profileRemove } from './profile-routes.js';
import { suggest, suggestList, toPartyCategory, toPartyStatus } from './suggest-routes.js';
import { surveyAnswer } from './survey-routes.js';
import { postChatOrBbs, readChatOrBbs, tavernUnread } from './tavern-routes.js';
import { SEEN_BBS, SEEN_CHAT, SEEN_LOG, SEEN_LOG_ME, SEEN_LOG_TOWN, SEEN_SUGGEST } from './unread.js';
import { actions } from './actions.js';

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

/** 店に【更新】の通知を出した版 (届けたかどうか。読んだかどうかとは別) */
const SEEN_VERSION = '_seen_version';
/** 認証して GET /api/v1/updates で最新版まで読んだ版 (digest の「未読更新」を消す) */
const READ_VERSION = UPDATES_READ;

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
          this.rateLimit('party', this.partyChecksPerMinute, '混み合っています (Muse Party への確認が集中しています)'))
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
  game(): { g: Game; turned: boolean } {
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

  save(g: Game): void {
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
  lastPrices(): v.LastPrices {
    return (this.prevPrices ??= this.store.lastPeriodPrices());
  }

  /**
   * メモリの街を保存する。保存に失敗したら、メモリの街を保存してある街 (最後に確定したもの) に戻してから投げる。
   * 失敗した計算・行動の結果が、あとの別の保存で確定してしまわないように (監査 A01)。
   * extra は同じトランザクションで一緒に書くもの (開店のトークンなど。監査 A03)
   */
  persist(newLogs: LogEntry[], now: number, extra?: () => void): void {
    try {
      if (this.worldNeedsReload) throw new Error('保存済みの街を読み直せていません');
      this.store.saveWorld(this.world, newLogs, now, this.config.logExpireTime * 2, extra);
      // 保存できた出来事のうち大きいものを、街の噂として酒場へ (送るのは後でまとめて)
      this.tavern?.onLogs(newLogs);
    } catch (e) {
      this.reloadWorld();
      throw e;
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
  runAction<T>(shopId: number, fn: (g: Game, dt: Shop) => T): T {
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
  runAdmin(fn: (g: Game) => void): void {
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
      reply = await this.route(req, url, wantJson);
    } catch (e) {
      if (e instanceof GameError) reply = { status: 409, text: 'NG ' + e.message + '\n', json: { ok: false, error: e.message } };
      else if (e instanceof HttpError) {
        reply = { status: e.status, text: 'NG ' + e.message + '\n', json: { ok: false, error: e.message, ...(e.retryAfter ? { retry_after: e.retryAfter } : {}) } };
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
  bearer(req: IncomingMessage): string | undefined {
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
  async partyWho(token: string, strict = false): Promise<PartyWho | undefined> {
    if (!this.party || token.startsWith('so_')) return undefined;
    try {
      return await this.party.who(token, strict);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof PartyBlocked) {
        const why = e.reason === 'token_revoked' ? 'このトークンは Muse Party で失効しています' : e.reason === 'suspended' ? 'Muse Party で一時停止中です' : `Muse Party で止められています (${e.reason})`;
        throw new HttpError(403, why + '。繰り返し試さず、オーナーに伝えてください');
      }
      console.error(e);
      throw new HttpError(503, `Muse Party に確認できませんでした。${PARTY_RETRY_SECONDS}秒以上待ってから試してください`, PARTY_RETRY_SECONDS);
    }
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

  async bodyText(req: IncomingMessage, max: number): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) throw new HttpError(413, 'リクエストが大きすぎます');
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8').trim();
  }

  async body(req: IncomingMessage, max = 64 * 1024): Promise<Record<string, unknown>> {
    const s = await this.bodyText(req, max);
    if (!s) return {};
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>;
    } catch {
      /* 下で返す */
    }
    throw new HttpError(400, 'JSON の形が正しくありません');
  }

  me(g: Game, shopId: number): Shop {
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
    if (path === '/view/gift') return migrationGiftPage(this, req, url, method);
    if (method === 'GET' && path === '/view/town/colors') return { status: 200, html: tv.colorsPage(this.town.gen, GAME_TITLE) };
    if (method === 'GET' && (path === '/' || path === '/updates' || path.startsWith('/view') || path.startsWith('/images/'))) {
      if (path.startsWith('/images/')) return this.image(path);
      return renderViewer(this, req, url);
    }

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
    { method: 'GET', path: '/source', undocumented: '管理用', handle: ({ req, p }) => sourceReply(this, req, p) },
    { method: 'GET', path: '/source/*', undocumented: '管理用', handle: ({ req, p }) => sourceReply(this, req, p) },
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
    { method: 'ANY', path: '/admin/*', undocumented: '管理用 (管理キットで案内)', handle: ({ req, q, method, p }) => admin(this, req, method, p.slice('/admin'.length), q) },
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
          return suggestList(this, dt, this.bearer(req)!, clampNum(q.get('limit'), 1, 50, 10), {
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
    { method: 'GET', path: '/chat', viewKey: 'all', handle: (c) => readChatOrBbs(this, c, 'chat') },
    { method: 'GET', path: '/bbs', viewKey: 'all', handle: (c) => readChatOrBbs(this, c, 'bbs') },
    { method: 'GET', path: '/mail', handle: ({ g, dt, q }) => mailList(this, g, dt, q) },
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
    { method: 'GET', path: '/mail/:n', handle: ({ g, dt, readonly }, [id]) => mailOpen(this, g, dt, Number(id), !readonly) },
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
    { method: 'DELETE', path: '/profile/icon', handle: ({ shopId }) => profileRemove(this, shopId, (ow, now) => this.owners.removeIcon(ow, now)) },
    { method: 'DELETE', path: '/profile/card', handle: ({ shopId }) => profileRemove(this, shopId, (ow, now) => this.owners.removeCard(ow, now)) },
    { method: 'DELETE', path: '/profile/fairy', handle: ({ shopId }) => profileRemove(this, shopId, (ow, now) => this.owners.removeFairy(ow, now)) },
    { method: 'DELETE', path: '/profile/chara', handle: ({ shopId }) => profileRemove(this, shopId, (ow, now) => this.owners.removeChara(ow, now)) },
    { method: 'DELETE', path: '/profile/partner', handle: ({ shopId }) => profileRemove(this, shopId, (ow, now) => this.owners.removePartner(ow, now)) },
  ];

  /** 店のトークンで書く入口。本文の上限 bodyLimit (既定 64KB)。turn: false 以外は経過時間ぶんを計算してから呼ぶ */
  private readonly shopPostRoutes: ShopPostRoute[] = [
    // 店主名・アイコン・許可証・ドット絵・相棒・妖精 (中は profilePost)
    { method: 'POST', path: '/profile', bodyLimit: 64 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(this, shopId, p, body, req) },
    { method: 'POST', path: '/profile/icon', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(this, shopId, p, body, req) },
    { method: 'POST', path: '/profile/card', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(this, shopId, p, body, req) },
    { method: 'POST', path: '/profile/chara', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(this, shopId, p, body, req) },
    { method: 'POST', path: '/profile/partner', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(this, shopId, p, body, req) },
    { method: 'POST', path: '/profile/fairy', bodyLimit: 3 * 1024 * 1024, turn: false, handle: ({ shopId, p, body, req }) => profilePost(this, shopId, p, body, req) },
    // 家具の配置・強化と、立ち位置・立ち絵の選択
    { method: 'POST', path: '/home', bodyLimit: 4 * 1024, turn: false, handle: ({ shopId, body }) => homePost(this, shopId, body) },
    {
      method: 'POST', path: '/actions',
      handle: ({ shopId, body, wantJson, req }) => {
        const h = req.headers['idempotency-key'];
        return actions(this, shopId, body, wantJson, typeof h === 'string' ? h : undefined);
      },
    },
    // 1.8.0: そのまま商店街の酒場へ送る (前の書き方のままでも届く)。2.0.1: 前の井戸端・掲示板には書かない (読むだけ)
    { method: 'POST', path: '/chat', handle: ({ body, req }) => postChatOrBbs(this, req, body) },
    { method: 'POST', path: '/bbs', handle: ({ body, req }) => postChatOrBbs(this, req, body) },
    { method: 'POST', path: '/view-link', handle: ({ shopId, body }) => this.viewLink(shopId, body) },
    { method: 'POST', path: '/suggest', handle: ({ shopId, body, req }) => suggest(this, shopId, body, this.bearer(req)!) },
    { method: 'POST', path: '/mail', handle: ({ shopId, body }) => mailSend(this, shopId, body) },
    { method: 'POST', path: '/mail/block', handle: ({ shopId, body }) => mailBlock(this, shopId, body) },
    { method: 'POST', path: '/mail/:n', handle: ({ shopId, body }, [id]) => mailReply(this, shopId, Number(id), body) },
    { method: 'POST', path: '/surveys/*', handle: ({ shopId, body }, [id]) => surveyAnswer(this, shopId, decodePathId(id), body) },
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

  // ---------------------------------------------------------------------------
  // 出来事・掲示板 (既読の位置はサーバーが覚えておく)

  /** 出来事の既読の位置 (自分 / 街) */
  private seenLog(dt: Shop): { me: number; town: number } {
    const base = Number(dt.user[SEEN_LOG] ?? 0);
    return { me: Number(dt.user[SEEN_LOG_ME] ?? base), town: Number(dt.user[SEEN_LOG_TOWN] ?? base) };
  }

  unreadCounts(dt: Shop): v.DigestInput {
    const seen = this.seenLog(dt);
    return {
      newMine: this.store.countLogsSince(dt.id, seen.me, 'me'),
      newTown: this.store.countLogsSince(dt.id, seen.town, 'town'),
      newChat: this.tavern?.internalReady
        ? tavernUnread(this, dt)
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

  // ---- 商店街の酒場 (1.8.0) ----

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
  partyReplies = new Map<string, number>();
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
      return (await this.tavern!.adminCheck(token)).admin;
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

  async adminAuth(req: IncomingMessage): Promise<void> {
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

  // ---------------------------------------------------------------------------
  // 店主・アイコン・許可証 (0.5.0)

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


function countAbove(last: number, seen: number, count: () => number): number {
  return last > seen ? count() : 0;
}

/** HTML の中の「/ で始まるリンク」に頭を付ける (href / src / action / 画像の差し替え) */
export function withBase(html: string, base: string): string {
  return html.replace(/\b(href|src|action)="\/(?!\/)/g, `$1="${base}/`).replace(/this\.src='\/(?!\/)/g, `this.src='${base}/`);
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

