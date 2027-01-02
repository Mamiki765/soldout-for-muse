// SOLD OUT for Muse — HTTP API 本体。
// 1 プロセスで街の状態をメモリに持ち、リクエストのたびに原作と同じく「経過時間ぶんの計算」をしてから処理する。
// Node は 1 スレッドなので、リクエストは 1 件ずつ順番に処理される (原作の Lock の代わり)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { giveOtoshidama, OTOSHIDAMA_KEY } from '../engine/campaign.js';
import { NEWYEAR_TIMES } from '../engine/newyear-state.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_CONFIG, GAME_TITLE, type GameConfig } from '../config.js';
import { MAX_ITEM } from '../data/catalog.js';
import { carryOver, freeJobDue, rebuiltThisPeriod } from '../engine/carry.js';
import * as act from '../engine/actions.js';
import { recountFixed } from '../home/recount.js';
import { doubleMaterials } from '../engine/material-double.js';
import { Game, GameError } from '../engine/game.js';
import * as sv from './survey-views.js';
import { mathRandom, type Rng } from '../engine/rng.js';
import { turn } from '../engine/turn.js';
import { observePrices, PRICE_HISTORY_KEEP } from '../engine/prices.js';
import { SHOP_HISTORY_KEEP } from '../engine/shop-history.js';
import type { LogEntry, Shop, World } from '../engine/types.js';
import { applyFairyBackfill, planFairyBackfill, type FairyBackfillSnapshot } from '../engine/fairy-backfill.js';
import * as ord from '../engine/orders.js';
import { legacyLikes } from '../engine/likes.js';
import { periodTaxRows, plantTree, taxRanking } from '../engine/tree.js';
import * as tut from '../engine/tutorial.js';
import { sha256, Store } from '../store.js';
import * as v from './views.js';
import { publicView } from './guest-view.js';
import { dropViewSessions, renderViewer } from './viewer.js';
import type { MigrationGiftConfig } from '../engine/migration-gift.js';
import { treeStatic } from './tree-view.js';
import { manualStatic } from './manual-view.js';
import { renderOnboarding, renderWatchGuide } from './onboarding.js';
import { SourceTree } from './source.js';
import { EMERGENCY_AFTER_MIN, PARTY_WATCH_MS, PartyOutage, SEEN_KEY_KEEP_MS } from './party-outage.js';
import { keyAgeValid, PartyAuth, PartyBlocked, PartyKeyNotice, type CheckedPartyWho, type PartyVerifier, type PartyWho, type WhoMode } from './party.js';
import { APP_VERSION, newerVersion, UPDATE_NOTICE, UPDATES, UPDATES_READ } from '../updates.js';
import { ASSET_FILE_RE, OwnerHub } from './owners.js';
import { HomeService, homeStatic } from '../home/home.js';
import { Visits } from '../home/visits.js';
import { MailBox } from './mail.js';
import { MOVE_ITEM, PAINT_ITEM, TownService, type ShopInfo } from '../town/town.js';
import * as tv from './town-view.js';
import { Tavern } from './tavern.js';
import { findRoute, type RouteMethod } from './routes.js';
import type { OpenApiRoute } from './openapi.js';
import { keyUnconfirmed } from './confirm-key.js';
import { acceptsJson, HttpError, type Reply, type ShopCtx } from './http.js';
import { migrationGiftPage } from './migration-gift-page.js';
import { toPartyCategory, toPartyStatus } from './suggest-routes.js';
import { SEEN_SUGGEST } from './unread.js';
import { publicRoutes } from './public-routes.js';
import { shopDeleteRoutes, shopEarlyRoutes, shopGetRoutes, shopPostRoutes } from './shop-routes.js';

/** 街の保存と同じトランザクションで書くもの (App.prepareSave) */
interface SaveWrites {
  extra: (() => void) | undefined;
  /** 値動きの新しい行があるか */
  newPrices: boolean;
}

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
  /** Party が続けて落ちてから非常モードに入るまで (分)。既定は EMERGENCY_AFTER_MIN */
  partyEmergencyAfterMinutes?: number;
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

/** Party と鍵の世代を揃えたのがこれより前なら、鍵が止まったのを聞き逃しているかもしれないとみなす (揃えるのは5分ごと) */
const KEY_SYNC_MAX_MS = 10 * 60 * 1000;
/** やり直せない操作の前に Party へ聞く回数 (1トークン1分)。まとめて送れば1回で済む */
const KEY_CONFIRM_PER_MINUTE = 20;

export class App {
  readonly store: Store;
  readonly config: GameConfig;
  readonly rng: Rng;
  readonly clock: () => number;
  readonly publicUrl: string;
  /** 部屋の背景・家具の絵の URL の頭 */
  readonly homeStaticUrl: string;
  readonly helpText: string;
  readonly maxBbs: number;
  readonly maxChat: number;
  readonly ratePerMinute: number;
  readonly registerPerMinute: number;
  readonly partyChecksPerMinute: number;
  /** Party が長く落ちているか (非常モード) */
  private readonly partyOutage: PartyOutage;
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
  private worldState: World;
  /** 読み戻しに失敗した中途半端な街は、読むだけの入口にも渡さない。
   * 時間を進めずに見る /peek なども、未確定の閉店を見て紐付けを消さないようにする。 */
  get world(): World {
    if (this.worldNeedsReload) this.loadSavedWorld();
    return this.worldState;
  }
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
    this.partyOutage = new PartyOutage(this.store, (o.partyEmergencyAfterMinutes ?? EMERGENCY_AFTER_MIN) * 60 * 1000);
    // Party に聞きに行くのは「覚えていないトークン」のときだけ。その回数を全体で数える (毎回違うトークンで来られても Party に殺到しない)
    this.party = o.partyVerifier
      ? new PartyAuth(o.partyVerifier, undefined, undefined, (known) =>
          this.rateLimit(known ? 'party-known' : 'party', this.partyChecksPerMinute, '混み合っています (Muse Party への確認が集中しています)'),
          undefined, undefined, (owner) => this.store.partyKeyGen(owner), () => !this.tavern?.internalReady || Date.now() - this.keysSyncedAt < KEY_SYNC_MAX_MS, undefined,
          {
            load: (hash) => this.store.seenKey(hash),
            save: (hash, who, at) => {
              // 新しい鍵で認証された事実も世代変更の知らせになる。同期・通知を待って前の鍵を通し続けない。
              const gen = who.gen ?? 0;
              this.rememberPartyGen(who.ownerId, gen);
              this.store.saveSeenKey(hash, who, at, SEEN_KEY_KEEP_MS);
            },
            drop: (hash) => this.store.dropSeenKey(hash),
          },
          this.partyOutage)
      : undefined;
    this.partyPublicUrl = (o.partyPublicUrl ?? '').replace(/\/$/, '');
    this.migrationGift = o.migrationGift;
    this.tavern = o.tavern;
    this.basePath = (o.basePath ?? '').replace(/\/+$/, '');
    if (this.basePath && !this.basePath.startsWith('/')) this.basePath = '/' + this.basePath;
    this.worldState = this.store.loadWorld(this.clock());
    this.plantTreeIfMissing(this.world);
    // 点数 (point) は保存しないので、読み込んだら並べ直して計算しておく
    new Game(this.world, this.config, this.rng, this.clock()).sortShops();
    this.owners = new OwnerHub(this.store, {
      assetsDir: o.assetsDir,
      assetsBaseUrl: (o.assetsBaseUrl ?? this.publicUrl + '/assets').replace(/\/+$/, ''),
      kitDir: o.kitDir,
      beforePublish: () => this.assertKey(),
    });
    this.homeStaticUrl = this.publicUrl + '/view/home/static';
    this.home = new HomeService(this.store, this.owners, this.homeStaticUrl, this.config.freeLayout);
    this.visits = new Visits(this.store);
    // 0.5.0 より前からある店に som を渡す (開店日の古い順)
    this.owners.migrate(this.world, (id) => this.store.partyOwnerOfShop(id), this.clock());
    this.owners.hideOldCards(this.clock());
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
  async markUpdatesRead(req: IncomingMessage): Promise<number | null> {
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
  async markTipsRead(req: IncomingMessage): Promise<void> {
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
    const now = this.clock();
    const g = new Game(this.world, this.config, this.rng, now);
    g.savedLottery = (period) => this.store.lotteryRanksByShop(period);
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
    let writes: SaveWrites;
    try {
      writes = this.prepareSave(g);
    } catch (e) {
      // 書く前の読み取りで落ちても、計算の済んだメモリの街だけが残ると、次の保存で決算の記録や家具の無いまま確定してしまう
      this.reloadWorld();
      throw e;
    }
    this.persist(g.newLogs, g.now, writes.extra);
    if (writes.newPrices) this.prevPrices = undefined;
    g.newPriceRows.length = 0;
    g.newTaxes.clear();
    g.newLotteryRanks.clear();
    g.changedLikes.clear();
    g.newLogs.length = 0;
  }

  /** 保存で街と一緒に書くものをそろえる。ここでは DB に書かない */
  private prepareSave(g: Game): SaveWrites {
    // 値動きと税額は街と一緒に確定する。閉店・倒産のsomを切り離す前に書く。
    const rows = g.newPriceRows;
    const shopRows = g.newShopRows.splice(0);
    const writes = g.pendingWrites.splice(0);
    // 店主の家に届ける飾り家具 (2.4.0 聖夜の市)。持っている店主は飛ばす
    const delivered = new Set<string>();
    for (const hg of g.homeGifts.splice(0)) {
      for (const id of hg.shops) {
        const som = this.store.ownerByShop(id)?.som;
        const key = `${som}:${hg.design}`;
        // 止まっていて決算を続けて行うと、同じ家具が2回並ぶことがある
        if (!som || delivered.has(key) || this.store.homeItems(som).some((i) => i.design === hg.design)) continue;
        delivered.add(key);
        writes.push(() => this.store.putHomeItem(som, hg.design, null, 0));
        if (hg.note) g.writeLog(0, id, 0, hg.note, false, true);
      }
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
    const extra = rows.length || shopRows.length || g.newTaxes.size || g.newLotteryRanks.size || writes.length || closed.length ? () => {
      if (rows.length) this.store.addPriceRows(rows, PRICE_HISTORY_KEEP);
      // 店の決算記録は閉じた店の som を切り離す前に (調べもの用、2.1.0)
      if (shopRows.length) this.store.addShopRows(shopRows, SHOP_HISTORY_KEEP);
      if (g.newTaxes.size) this.store.addTaxTotals(g.newTaxes);
      if (g.newLotteryRanks.size) this.store.addLotteryRanks(g.newLotteryRanks);
      for (const w of writes) w();
      for (const s of closed) this.store.archiveShop(s, this.store.ownerByShop(s.id)?.som ?? null);
    } : undefined;
    return { extra, newPrices: rows.length > 0 };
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
      this.assertKey();
      this.store.saveWorld(this.world, newLogs, now, this.config.logExpireTime * 2, extra);
    } catch (e) {
      this.reloadWorld();
      throw e;
    }
    // ここから先は確定済み。後で送る噂の列を積めなくても、済んだ行動・決算を失敗にして巻き戻さない。
    try {
      this.tavern?.onLogs(newLogs);
    } catch (e) {
      console.warn('保存済みの街の噂を追加できませんでした:', e);
    }
  }

  /**
   * この通信をどの鍵 (持ち主と世代) で通したか。確かめたあとに待ち (本文・ファイル・Party) が入る口があるので、
   * 書き込みを確定する所 (assertKey) で、まだ今の鍵かをまとめて見る。このサーバーは1本の流れで動くので、
   * assertKey から書き終わりまで待ちが無ければ、あいだに鍵は変わらない
   */
  private readonly keyLease = new AsyncLocalStorage<{ owner?: string; gen: number; guarded?: boolean; proof?: Pick<CheckedPartyWho, 'checkedAt' | 'epoch'> }>();
  /** Party と鍵の世代を最後に揃えた時刻 (syncOwnerNames) */
  private keysSyncedAt = 0;

  private rememberPartyGen(owner: string, gen: number): void {
    if (Number.isSafeInteger(gen) && gen > 0 && gen > this.store.partyKeyGen(owner)) this.store.raisePartyKeyGen(owner, gen);
  }

  holdKey(owner: string, gen: number, proof?: Pick<CheckedPartyWho, 'checkedAt' | 'epoch'>): void {
    // proof が無い呼び出しは Party の管理確認か、入場券を使った直後。ここでも世代を覚える。
    if (!proof) this.rememberPartyGen(owner, gen);
    const l = this.keyLease.getStore();
    if (l) Object.assign(l, { owner, gen, proof });
  }

  /** この通信は、非常モードのあいだ受けない (やり直せない操作・管理の書き込み)。確定する所 (assertKey) でも、もう一度見る */
  private guardEmergency(): void {
    this.refuseInEmergency();
    const l = this.keyLease.getStore();
    if (l) l.guarded = true;
  }

  private refuseInEmergency(): void {
    if (this.partyOutage.active()) {
      throw new HttpError(503, 'Muse Party が長く落ちているあいだ (非常モード) は、やり直せない操作と管理の書き込みは受けません。この操作はしていません。Party が戻ってから、もう一度送ってください', 60, { error: 'party_emergency' });
    }
  }

  /** 確かめたあとに鍵が変わっていたら (非常モードに受けない通信なら、非常モードに入っていても)、書き込みを確定しない */
  assertKey(fresh = false): void {
    const l = this.keyLease.getStore();
    if (l?.guarded || fresh) this.refuseInEmergency();
    if (l?.owner !== undefined && l.gen < this.store.partyKeyGen(l.owner)) {
      throw new HttpError(401, 'たったいま鍵が変わったので、この操作はしていません。今の鍵で、もう一度送ってください', undefined, { error: 'key_changed' });
    }
    const proof = l?.proof;
    if (proof) {
      const now = Date.now();
      if (proof.epoch !== this.partyOutage.recoveredAt || !(keyAgeValid(proof.checkedAt, now) || this.partyOutage.covers(proof.checkedAt, now))) {
        throw new HttpError(503, 'Muse Party の鍵の確認が古くなったので、この操作はまだしていません。今の鍵でもう一度送ってください', PARTY_RETRY_SECONDS);
      }
    }
  }

  private worldNeedsReload = false;

  /** 保存してある街を読み直す (メモリの街を捨てる) */
  private loadSavedWorld(): void {
    const world = this.store.loadWorld(this.clock());
    this.plantTreeIfMissing(world);
    new Game(world, this.config, this.rng, this.clock()).sortShops();
    this.worldState = world;
    this.worldNeedsReload = false;
  }

  /** 高額納税者の順位 (前期 = 前の決算で納めた税、累計 = 記録を始めてからの納税)。/tree と観戦ページで共通 */
  treeRanking(g: Game, myId: number) {
    const shops = g.allShops.filter((s) => s.status);
    const totals = this.store.taxTotalsByShop();
    const lottery = this.store.lotteryRanksByShop(g.nextPeriodTime());
    return {
      // 次の決算で、この順位の1位が納税1位になる (engine/keepsake.ts)
      period: taxRanking(periodTaxRows(shops, g.nextPeriodTime() - this.config.oneDayTime, (id) => lottery.get(id)?.recent ?? 0), myId),
      total: taxRanking(shops.map((s) => ({ shop_id: s.id, shop: s.shopname, tax: Math.min(Number.MAX_SAFE_INTEGER, (totals.get(s.id) ?? 0) + (lottery.get(s.id)?.total ?? 0)) })), myId),
    };
  }

  /**
   * 2.2.0 ミューズの樹を植える (まだ無い街だけ)。過去の納税は記録してある合計 (今期すでに払われた分も含む)。
   * 植えたあとに払われた税は Game.recordTax で数えて次の決算で足すので、二重に数えない。B は導入直前の前期の街の税収から。
   * 植えた樹は次の保存で街と一緒に残る。保存の前に読み直しても、同じ値で植え直すだけ
   */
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
      this.worldState = snapshot;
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

  /**
   * お年玉ポチ袋 (2.29.0): 元日0時 (日本時間) を過ぎていて、まだなら全店に配って保存する。三が日を過ぎたら配らない。
   * 街の時間・売上・乱数は進めない (turn を呼ばない)。失敗したら、保存してある街に戻して投げる。返すのは次に見る時刻 (秒、もう要らなければ undefined)
   */
  sendOtoshidama(): number | undefined {
    const now = this.clock();
    if (now < NEWYEAR_TIMES.start) return NEWYEAR_TIMES.start;
    if (now >= NEWYEAR_TIMES.end || this.world.gifted?.[OTOSHIDAMA_KEY]) return undefined;
    const g = new Game(this.world, this.config, this.rng, now);
    let shops: number;
    try {
      shops = giveOtoshidama(g)?.length ?? 0;
    } catch (e) {
      this.reloadWorld();
      throw e;
    }
    this.save(g); // 保存に失敗したら、save が保存してある街に戻す
    console.log(`お年玉ポチ袋を ${shops} 店に配りました`);
    return undefined;
  }

  /** 元日0時に sendOtoshidama を呼ぶ。止まっていて過ぎていたらすぐ、失敗したら retryMs ごとにやり直す (main.ts から1回だけ呼ぶ) */
  scheduleOtoshidama(retryMs = 30_000): void {
    let wait = retryMs;
    try {
      const next = this.sendOtoshidama();
      if (next === undefined) return;
      wait = Math.min(Math.max(next * 1000 - Date.now(), 100), 86_400_000);
    } catch (e) {
      console.error('お年玉ポチ袋を配れませんでした (あとでやり直します):', e);
    }
    setTimeout(() => this.scheduleOtoshidama(retryMs), wait).unref();
  }

  /** 管理の操作を1件実行する (店の行動ではないので lastlogin は動かさない)。失敗したら元に戻す */
  runAdmin(fn: (g: Game) => void): void {
    this.game();
    const snapshot = structuredClone(this.world);
    const g = new Game(this.world, this.config, this.rng, this.clock());
    g.savedLottery = (period) => this.store.lotteryRanksByShop(period);
    try {
      fn(g);
      g.sortShops();
      this.save(g);
    } catch (e) {
      this.worldState = snapshot;
      throw e;
    }
  }

  onShopClosed(shopId: number): void {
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
  async partyWho(token: string, mode: WhoMode = 'usual'): Promise<PartyWho | undefined> {
    if (!this.party || token.startsWith('so_')) return undefined;
    try {
      const who = await this.party.who(token, mode);
      if (who) {
        this.holdKey(who.ownerId, who.gen ?? 0, { checkedAt: who.checkedAt, epoch: who.epoch });
        this.assertKey(mode !== 'usual');
      }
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
   * やり直せない操作の前に、覚えている結果を使わず、鍵がいまも正しいかを Party に聞く (対象は confirm-key.ts)。
   * 鍵が使えないと分かったら、ふだんの鍵切れと同じエラーを投げる。聞けなかったときは、その操作だけを断るためのエラーを返す
   */
  async confirmKey(req: IncomingMessage, shopId: number): Promise<HttpError | undefined> {
    const token = this.bearer(req);
    if (!token || !this.party) return undefined;
    let who: PartyWho | undefined;
    try {
      this.refuseInEmergency();
      this.rateLimit('confirm:' + sha256(token).slice(0, 16), KEY_CONFIRM_PER_MINUTE, `やり直せない操作の前の確認は1分${KEY_CONFIRM_PER_MINUTE}回まで`);
      who = await this.partyWho(token, 'fresh');
      this.guardEmergency(); // 断るときは、同じ送信のほかの行動まで止めないよう、印は確かめられてから付ける
    } catch (e) {
      if (!(e instanceof HttpError) || (e.status !== 503 && e.status !== 429)) throw e;
      return keyUnconfirmed(e.retryAfter ?? PARTY_RETRY_SECONDS);
    }
    if (!who) throw this.badToken(token, true);
    if (this.store.shopIdByPartyOwner(who.ownerId) !== shopId) throw new HttpError(401, 'この鍵の持ち主が変わったので、この操作はしていません。GET /api/v1/me でお店を確かめてください', undefined, { error: 'key_changed' });
    this.assertKey();
    return undefined;
  }

  /**
   * POST /api/internal/key-state {"owner_id","gen",…} — 鍵が変わったという Party からの知らせ (docker の中からだけ。2.24.0)。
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
  async authInfo(req: IncomingMessage, strict = false): Promise<{ shopId: number; readonly: boolean }> {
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
    let who = await this.partyWho(token, strict ? 'strict' : 'usual');
    if (!who) throw this.badToken(token, !!this.party);
    let shopId = this.store.shopIdByPartyOwner(who.ownerId);
    // 店が見つからないときは、覚えていた持ち主が古いのかもしれない (Party でトークンが元の登録に付け替えられた)。
    // 確かめてから1分以上たっていれば、一度だけ Party に聞き直す
    if (shopId === undefined && this.party?.forgetIfOlder(token, 60 * 1000)) {
      who = await this.partyWho(token, strict ? 'strict' : 'usual');
      if (!who) throw this.badToken(token, true);
      shopId = this.store.shopIdByPartyOwner(who.ownerId);
    }
    if (shopId === undefined) {
      throw new HttpError(404, 'まだお店がありません。開店を頼まれたら、今の鍵で POST /api/v1/register に {"shopname":"お店の名前","tavern":false} を送ります。閉店歴がある場合は再出店の希望を確認してください');
    }
    // 店主名は Party の名前。Party と中の受け口でつながっていれば数分ごとに揃える (syncOwnerNames)。
    // つながっていないときだけ、トークンを確かめたついでに写す (確認はふだん1時間に1回ほど)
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
        binary: { data: a.data, type: a.type },
        headers: {
          // 許可証は途中 (Cloudflare) に残さない。見た人のブラウザだけが覚える
          ...(a.card ? { 'x-robots-tag': 'noindex' } : {}),
          'cache-control': a.card ? 'private, max-age=31536000, immutable' : immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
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
    // 説明書の絵 (誰の情報も含まない。2.31.0)
    if (method === 'GET' && path.startsWith('/view/manual/static/')) {
      const f = await manualStatic(path.slice('/view/manual/static/'.length));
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
  // API の入口の表 (2.0.2)。中身は public-routes.ts と shop-routes.ts

  private readonly publicRoutes = publicRoutes(this);
  private readonly shopEarlyRoutes = shopEarlyRoutes(this);
  private readonly shopGetRoutes = shopGetRoutes(this);
  private readonly shopDeleteRoutes = shopDeleteRoutes(this);
  private readonly shopPostRoutes = shopPostRoutes(this);

  /** 定義書 (openapi.json) 用の入口の一覧。public の表の入口はトークンなしで読める */
  openApiRoutes(): OpenApiRoute[] {
    const shop = [...this.shopEarlyRoutes, ...this.shopGetRoutes, ...this.shopDeleteRoutes, ...this.shopPostRoutes];
    return [
      ...this.publicRoutes.map((r) => ({ method: r.method, path: r.path, undocumented: r.undocumented, auth: !!r.needsToken })),
      ...shop.map((r) => ({ method: r.method, path: r.path, undocumented: r.undocumented, auth: true })),
    ];
  }

  /** 表の全部 (照合する順)。テストが説明書と照らし合わせる用 */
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

  async register(req: IncomingMessage): Promise<Reply> {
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
  private openAndSave(g: Game, req: { name: string; shopname: string }, link: (shopId: number) => void, carryFrom?: Shop, som?: string): Shop {
    const shop = act.openShop(g, req, freeJobDue(carryFrom));
    // 開店したての店は今の説明書 (help) から始めるので、今までの更新は読んだものとして数える
    shop.user[READ_VERSION] = APP_VERSION;
    // 同じ店主の前の店から、妖精さん (商人) と職のレベルを引き継ぐ (2.0.2)。街と一緒に保存されるよう、保存の前に入れる
    carryOver(g, shop, carryFrom);
    // 前の店のベッドは、開店した時刻から数える。link の中 (店の行を書いたあと) で入れると保存に載らないので、ここで入れる
    if (som && this.store.homeRanks(som).bed) shop.user._housing_bed_since = String(g.now);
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
    }, carryFrom, prevOwner?.som);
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
    if (this.tavern?.internalReady) void this.tavern.sendBadges(this.tavernBadges(), publicView(this.store)).catch(() => undefined);
    return {
      status: 201,
      text,
      json: { ok: true, shop_id: shop.id, name: shop.name, shopname: shop.shopname, token: 'party', ...(this.tavern?.internalReady ? { tavern: { room: this.tavern.room, title: this.tavern.title, guide: this.tavern.guide() } } : {}) },
    };
  }

  // ---------------------------------------------------------------------------
  // Muse Party との決まったやり取り (店名表記・店主名・前の書き込みの引っ越し。1.8.0)

  /** 店名表記の表 (Party の owner_id → 店主ID・店名。閉店中は店名なし。改装中 (休業) は resting を付ける: Party のトップの「営業中」の数に入れないため) */
  tavernBadges(): { owner_id: string; som: string; shop: string; icon?: string; resting?: true }[] {
    const open = new Map(this.world.shops.filter((s) => s.status).map((s) => [s.id, s]));
    return this.store
      .ownersSince(0)
      .filter((o) => o.party_owner_id)
      .map((o) => {
        // 店主アイコンの画像 (2.0.1)。Party の人が見る画面に載せる。外から開ける URL のときだけ送る
        const icon = this.owners.url(o.icon_file);
        const shop = o.shop_id != null ? open.get(o.shop_id) : undefined;
        return { owner_id: o.party_owner_id!, som: o.som, shop: shop?.shopname ?? '', ...(icon && /^https?:\/\//.test(icon) ? { icon } : {}), ...(shop?.rest ? { resting: true as const } : {}) };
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
    const badges = async () => {
      try { await t.sendBadges(this.tavernBadges(), publicView(this.store)); }
      catch (e) { console.warn('店名表記を送れませんでした: ' + (e as Error).message); }
    };
    void this.importLegacyBoards()
      .then((r) => r && console.log(`井戸端・掲示板を酒場へ移しました: ${r.posted}件 (重複 ${r.skipped}件)`))
      .catch((e) => console.warn('井戸端・掲示板を移せませんでした (次の起動でもう一度): ' + (e as Error).message));
    void this.importLegacySuggestions()
      .then((r) => r && console.log(`目安箱を Party へ移しました: ${r.posted}件 (重複 ${r.skipped}件)`))
      .catch((e) => console.warn('目安箱を Party へ移せませんでした (次の起動でもう一度): ' + (e as Error).message));
    const owners = () => this.syncOwnerNames().catch((e) => console.warn('店主名を Party から読めませんでした: ' + (e as Error).message));
    void badges();
    void owners();
    void this.watchParty();
    setInterval(() => void this.watchParty(), PARTY_WATCH_MS).unref();
    setInterval(() => void t.flushNews(), 60 * 1000).unref();
    setInterval(() => void badges(), 5 * 60 * 1000).unref();
    setInterval(() => void owners(), 5 * 60 * 1000).unref();
  }

  /** Party が動いているかを見て、非常モードに入る・戻る (party-outage.ts) */
  async watchParty(now?: number): Promise<void> {
    if (!this.tavern?.internalReady) return;
    const up = await this.tavern.healthy();
    if (this.partyOutage.note(up, now ?? Date.now())) this.party?.resume();
  }

  /** 目安箱の返事の未読 (Party の数。数分ごとに syncOwnerNames で読み直す) */
  partyReplies = new Map<string, number>();
  /** Party の管理者の店 (syncOwnerNames で揃える。管理の知らせを出す先) */
  private partyAdminShops = new Set<number>();

  partyRepliesOf(shopId: number): number {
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
  isAdminToken(token: string | undefined): boolean {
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

  async adminAuth(req: IncomingMessage): Promise<void> {
    const token = this.bearer(req);
    this.rateLimit('a:' + sha256(token ?? '').slice(0, 16));
    if (!token) throw new HttpError(403, '管理用のトークンが必要です');
    if (this.partyAdmin) {
      // 読むだけの口は、Party が管理者だと答えれば通す
      if (req.method !== 'GET' && req.method !== 'HEAD') this.guardEmergency();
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
  // 外 (サーバーのタイマー・観戦ページ・起動) から使う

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


/** HTML の中の「/ で始まるリンク」に頭を付ける (href / src / action / 画像の差し替え) */
export function withBase(html: string, base: string): string {
  return html.replace(/\b(href|src|action)="\/(?!\/)/g, `$1="${base}/`).replace(/this\.src='\/(?!\/)/g, `this.src='${base}/`);
}


