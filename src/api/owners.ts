// SOLD OUT for Muse — 店主 (som ID・店主名)・アイコン・出店許可証 (0.5.0 で追加)。
// 画面 (スペース・許可証フォーム) は Muse が作る。サーバーは画像の検品・保管・配信と、そのための JSON を出すだけ (案: リカさんより)。
// 画像のファイル名は不変 (som0001_000001.webp)。同じ名前の中身は変えないので、ずっとキャッシュしてよい。
// 許可証だけは通り名 (ほかの場所での名前や ID) が絵に入るので、名前に当てられない文字を足す (som0001_000001_….webp)。
// 名前はログインした画面とトークンの要る API にだけ出る。<img> から読むスペースは、返ってきた名前のまま今までどおり使える。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Game } from '../engine/game.js';
import { GameError } from '../engine/game.js';
import type { Shop, World } from '../engine/types.js';
import type { Owner, Store, StoredAsset } from '../store.js';
import { sjisLength } from '../engine/actions.js';
import { inspectWebp, WebpError, type WebpInfo } from './webp.js';
import { jobName, jst, pct, shelfData, specialtyType } from './views.js';
import { CATALOG } from '../data/catalog.js';

/** アイコンの大きさ (正方形) と容量の上限 */
export const ICON_SIZE = 200;
export const ICON_MAX_BYTES = 150 * 1024;
/** 許可証の容量の上限 (大きさは枠と同じ) */
export const CARD_MAX_BYTES = 1536 * 1024;
export const FAIRY_SIZE = [600, 800] as const;
const FAIRY_MAX_BYTES = 400 * 1024;
const FAIRY_REPLACED_KEEP = 30 * 86400;
type AssetKind = StoredAsset['kind'];
type ReplacementCheck = () => Promise<void>;
type AssetExtra = Partial<Pick<Owner, 'card_json' | 'fairy_name' | 'partner_name'>>;
const assetLabel: Record<AssetKind, string> = { icon: 'アイコン', card: '許可証', fairy: 'お手伝い妖精の立ち絵', chara: '店主のドット絵', partner: '相棒のドット絵' };
const assetFileField = { icon: 'icon_file', card: 'card_file', fairy: 'fairy_file', chara: 'chara_file', partner: 'partner_file' } as const;
const seedField = { chara: 'chara_seed', partner: 'partner_seed' } as const;

/** 部屋に立つドット絵 (2.0.0-alpha)。店主は 96×96 (足もと 48,88)、相棒は 48×48 (妖精・ペット) か 96×96 (双子など) */
export const CHARA_SIZE = 96;
export const PARTNER_SIZES = [48, 96] as const;
const SPRITE_MAX_BYTES = 64 * 1024;
/** 初期配置 (全員集合絵のドット) のファイル名の連番。本人の投稿は 000001 から */
export const SEED_LOT = '000000';
export function seedFileName(som: string, kind: 'chara' | 'partner'): string {
  return `${som}_${SEED_LOT}${kind === 'partner' ? 'p' : ''}.webp`;
}
/** 配る画像のファイル名 (投稿は som0001_000001.webp、初期配置の相棒だけ末尾に p) */
export const ASSET_FILE_RE = /^som\d{4,}_\d{6}(?:p|_[0-9a-f]{24})?\.webp$/;
/** 許可証の名前 (後ろの24文字は乱数) */
const CARD_FILE_RE = /^som\d{4,}_\d{6}_[0-9a-f]{24}\.webp$/;
const cardFileName = (numbered: string) => numbered.replace(/\.webp$/, `_${randomBytes(12).toString('hex')}.webp`);

/** 1日 (24時間) に上げられる回数 (画像の種類ごと) */
export const UPLOADS_PER_DAY = 5;
/** 差し替えた古い画像を消すまでの秒数 (見ている途中の人の画像が切れないよう、少しだけ残す) */
export const REPLACED_KEEP = 24 * 3600;
/** 既定の枠 */
export const DEFAULT_FRAME = 'license-03';

export interface Frame {
  frame: string;
  file: string;
  size: [number, number];
  photo: { x: number; y: number; w: number; h: number };
  rows: { field: string; label: string; x: number; y: number; w: number; h: number; max_lines?: number }[];
  [k: string]: unknown;
}

export interface AkaEntry {
  where: string;
  id?: string;
  name?: string;
  label?: string;
}

/** 許可証の、Muse が書く分 (保存する形) */
interface CardStored {
  frame: string;
  aka: AkaEntry[];
  alt: string;
  /** 描いたときの値 (今の値と違えば「描き直すとよい」) */
  drawn: { owner_name: string; shopname: string | null; job: string; at: number };
}

export interface OwnerHubOptions {
  /** 画像の保存先 (無ければ画像の登録はできない) */
  assetsDir?: string;
  /** 画像の公開URLの頭 (末尾の / なし) */
  assetsBaseUrl: string;
  /** 枠とキットのフォルダ (kit/) */
  kitDir?: string;
  /** 画像を書き終えて、載せる直前に呼ぶ (書いているあいだに鍵が変わっていたら投げる) */
  beforePublish?: () => void;
}

/** 日本時間の日付 '2026-11-07' */
export function jstDate(t: number): string {
  const d = new Date((t + 9 * 3600) * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** 掲示板と同じく、URL や制御文字の混じった文字は断る */
function cleanText(v: unknown, what: string, max: number, required = false): string {
  if (v === undefined || v === null) {
    if (required) throw new GameError(`${what}がありません`);
    return '';
  }
  if (typeof v !== 'string') throw new GameError(`${what}は文字で書いてください`);
  const s = v.trim();
  if (required && !s) throw new GameError(`${what}がありません`);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new GameError(`${what}に改行や制御文字は使えません`);
  if (/https?:\/\/|www\./i.test(s)) throw new GameError(`${what}に URL は書けません`);
  if ([...s].length > max) throw new GameError(`${what}は${max}字までです`);
  return s;
}

export function parseAka(v: unknown): AkaEntry[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new GameError('aka (通り名) は配列で送ってください');
  if (v.length > 20) throw new GameError('通り名は20件までです');
  return v.map((x, i) => {
    if (!x || typeof x !== 'object') throw new GameError(`通り名の${i + 1}件目が {"where":…} の形になっていません`);
    const o = x as Record<string, unknown>;
    const e: AkaEntry = { where: cleanText(o.where, `通り名${i + 1}件目の where`, 32, true) };
    const id = cleanText(o.id, `通り名${i + 1}件目の id`, 32);
    const name = cleanText(o.name, `通り名${i + 1}件目の name`, 32);
    const label = cleanText(o.label, `通り名${i + 1}件目の label`, 12);
    if (!id && !name) throw new GameError(`通り名の${i + 1}件目には id か name のどちらかが要ります`);
    if (id) e.id = id;
    if (name) e.name = name;
    if (label) e.label = label;
    return e;
  });
}

export class OwnerHub {
  readonly frames = new Map<string, Frame>();
  private kitFiles = new Map<string, Buffer>();

  constructor(
    private readonly store: Store,
    readonly o: OwnerHubOptions,
  ) {
    if (o.assetsDir) mkdirSync(o.assetsDir, { recursive: true });
    if (o.kitDir && existsSync(join(o.kitDir, 'frames'))) {
      for (const f of readdirSync(join(o.kitDir, 'frames'))) {
        if (!f.endsWith('.json')) continue;
        const fr = JSON.parse(readFileSync(join(o.kitDir, 'frames', f), 'utf8')) as Frame;
        this.frames.set(fr.frame, fr);
      }
    }
  }

  /**
   * 2.29.0: 番号だけの名前だった許可証に、当てられない名前を付け直す (起動のときに1回。残りがあれば次の起動で続ける)。
   * 差分 (/assets?since=) には「前の名前が消えて、新しい名前が増えた」と出るので、手元に持つスペースも入れ替わる。
   */
  hideOldCards(now: number): number {
    const dir = this.o.assetsDir;
    if (!dir) return 0;
    let done = 0;
    for (const a of this.store.assetsOfKind('card')) {
      if (CARD_FILE_RE.test(a.file)) continue;
      const old = join(dir, a.file);
      try {
        if (a.removed_at === null) {
          const file = cardFileName(a.file);
          // 写してから行を替え、最後に前のファイルを消す。途中で落ちても絵は無くならない。
          // 元のファイルが無ければ (画像の写し戻しがまだのとき) ここで止まり、行は前のまま次の起動を待つ
          copyFileSync(old, join(dir, file + '.tmp'));
          renameSync(join(dir, file + '.tmp'), join(dir, file));
          this.store.renameAsset(a, file, now);
          done++;
        }
        if (existsSync(old)) unlinkSync(old);
      } catch (e) {
        console.error(`許可証 ${a.file} の名前を替えられませんでした (次の起動でもう一度。それまでこの絵は出ません):`, e);
      }
    }
    return done;
  }

  get uploadsEnabled(): boolean {
    return !!this.o.assetsDir;
  }

  url(file: string | null): string | null {
    return file ? `${this.o.assetsBaseUrl}/${file}` : null;
  }

  // ---------------------------------------------------------------------------
  // 店主の行

  /** 開店したとき。Party の人は前の som を引き継ぐ (閉店して建て直しても変わらない) */
  onOpen(shop: Shop, partyOwnerId: string | undefined, partyName: string | undefined, now: number): Owner {
    const had = partyOwnerId ? this.store.ownerByParty(partyOwnerId) : undefined;
    if (had) {
      const f: Parameters<Store['updateOwner']>[1] = { shop_id: shop.id };
      if (partyName && partyName !== had.display_name) f.display_name = partyName;
      this.store.updateOwner(had.som, f, now);
      shop.housingRanks = this.store.homeRanks(had.som);
      return this.store.ownerBySom(had.som)!;
    }
    return this.store.createOwner({
      partyOwnerId,
      shopId: shop.id,
      name: partyName || shop.name,
      nameSource: partyOwnerId ? 'party' : 'local',
      now,
    });
  }

  /** 今いる店で店主の行が無いもの (0.5.0 より前の店) に、開店日の古い順で som を渡す */
  migrate(world: World, partyOf: (shopId: number) => string | undefined, now: number): number {
    const missing = world.shops.filter((s) => !this.store.ownerByShop(s.id)).sort((a, b) => a.foundation - b.foundation || a.id - b.id);
    for (const s of missing) {
      const party = partyOf(s.id);
      const had = party ? this.store.ownerByParty(party) : undefined;
      if (had) this.store.updateOwner(had.som, { shop_id: s.id }, now);
      // 許可年月日は開店日にする (0.5.0 より前の店は「初めて開店した日」が分からないので、今の店の開店日)
      else this.store.createOwner({ partyOwnerId: party, shopId: s.id, name: s.name, nameSource: party ? 'party' : 'local', now: s.foundation });
    }
    return missing.length;
  }

  /** Party の名前が変わっていたら写す (Party のトークンを確かめたついで) */
  syncPartyName(shopId: number, name: string, now: number): void {
    if (!name) return;
    const ow = this.store.ownerByShop(shopId);
    if (ow && ow.name_source === 'party' && ow.display_name !== name) this.store.updateOwner(ow.som, { display_name: name }, now);
  }

  /** 店名が変わったとき (店主の一覧の差分に出す) */
  onRenamed(shopId: number, now: number): void {
    const ow = this.store.ownerByShop(shopId);
    if (ow) this.store.touchOwner(ow.som, now);
  }

  onClosed(shopId: number, now: number): void {
    const ow = this.store.ownerByShop(shopId);
    if (ow) this.store.updateOwner(ow.som, { shop_id: null }, now);
  }

  ownerOf(shopId: number): Owner {
    const ow = this.store.ownerByShop(shopId);
    if (!ow) throw new GameError('店主の登録がまだありません (少し待ってからもう一度)');
    return ow;
  }

  // ---------------------------------------------------------------------------
  // 許可証の値

  /** サーバーが入れる5項目 (今の値) */
  serverValues(g: Game, ow: Owner) {
    const dt = ow.shop_id !== null ? g.shopById(ow.shop_id) : undefined;
    return {
      license_no: ow.som,
      owner_name: ow.display_name,
      shopname: dt ? dt.shopname : null,
      job: dt ? jobName(dt) || '不定' : '',
      licensed_on: jstDate(ow.created_at),
    };
  }

  private stored(ow: Owner): CardStored | undefined {
    return ow.card_json ? (JSON.parse(ow.card_json) as CardStored) : undefined;
  }

  /** 許可証の JSON (読む Muse 向け。画像を取らなくても中身が分かる) */
  cardData(g: Game, ow: Owner) {
    const st = this.stored(ow);
    if (!st) return null;
    const now = this.serverValues(g, ow);
    const stale = st.drawn.owner_name !== now.owner_name || st.drawn.shopname !== now.shopname || st.drawn.job !== now.job;
    return { v: 1, ...now, aka: st.aka, frame: st.frame, alt: st.alt, file: ow.card_file, url: this.url(ow.card_file), drawn: st.drawn, stale };
  }

  /** 許可証メーカーに渡す下書き (サーバーが入れる5項目＋今の通り名) */
  draft(g: Game, ow: Owner) {
    const st = this.stored(ow);
    const fr = this.frames.get(st?.frame ?? DEFAULT_FRAME) ?? this.frames.get(DEFAULT_FRAME);
    return {
      card: { v: 1, ...this.serverValues(g, ow), aka: st?.aka ?? [], frame: fr?.frame ?? DEFAULT_FRAME, alt: st?.alt ?? '' },
      frame: fr ?? null,
      icon_size: [ICON_SIZE, ICON_SIZE],
    };
  }

  // ---------------------------------------------------------------------------
  // 画像の受け取り

  /** 書き込み中の登録 (まだ assets に載っていないもの) も回数に数える */
  private pending = new Map<string, number>();

  private checkQuota(som: string, kind: AssetKind, now: number): void {
    const inflight = this.pending.get(som + ':' + kind) ?? 0;
    const times = this.store.assetTimesSince(som, kind, now - 86400);
    if (times.length + inflight >= UPLOADS_PER_DAY) {
      // 2.6.0 (アンケート2回目): 次に登録できる時刻を添える (前は分からず何度も試すことになっていた)。
      // 24時間の窓から古い登録が1つ抜けると1回分あく。書き込み中の分があればその分あとの登録を待つ
      const free = times[Math.min(times.length - 1, Math.max(0, times.length + inflight - UPLOADS_PER_DAY))];
      const next = free !== undefined ? `次に登録できるのは ${jst(free + 86400)} ごろです。` : '書き込み中の登録が済むまで待ってください。';
      throw new GameError(`${assetLabel[kind]}の登録は24時間に${UPLOADS_PER_DAY}回までです。${next}作り直しは手元で済ませてから送ってください`);
    }
  }

  /** 回数を確かめて枠を取ったまま書く (重なった登録が上限をすり抜けないように)。publish が済むまで枠を持つ */
  private async withQuota<T>(som: string, kind: AssetKind, now: number, fn: () => Promise<T>): Promise<T> {
    this.checkQuota(som, kind, now);
    const key = som + ':' + kind;
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const n = (this.pending.get(key) ?? 1) - 1;
      if (n > 0) this.pending.set(key, n);
      else this.pending.delete(key);
    }
  }

  /**
   * 画像の登録・差し替えを5種類で共通にする。時間のかかるファイル書込みの後でも、現在の画像を見てから差し替える。
   * 入口で画像が無かった2本の登録が重なっても、後から既存画像を置き換える通信は鍵を確かめる。
   */
  private async saveUpload(ow: Owner, kind: AssetKind, info: WebpInfo, now: number, beforeReplace: ReplacementCheck, extra: AssetExtra = {}): Promise<string> {
    return this.withQuota(ow.som, kind, now, async () => {
      if (!this.o.assetsDir) throw new GameError('画像の保存先が設定されていないので、今は登録できません');
      const no = this.store.nextAssetNo(ow.som);
      const numbered = `${ow.som}_${String(no).padStart(6, '0')}.webp`;
      const file = kind === 'card' ? cardFileName(numbered) : numbered;
      const path = join(this.o.assetsDir, file);
      try {
        // ファイル名を確定しても assets に載るまでは外から読めない。
        await writeFile(path + '.tmp', info.data);
        await rename(path + '.tmp', path);
        const field = assetFileField[kind];
        if (this.store.ownerBySom(ow.som)?.[field]) await beforeReplace();
        // 確かめている間の閉店・建て直しと、鍵の変更も反映する。ここから publish までは待ちを挟まない。
        if (this.store.ownerBySom(ow.som)?.shop_id !== ow.shop_id) throw new GameError('店が見つかりません (閉店した可能性があります)');
        this.o.beforePublish?.();
        this.publish(ow.som, kind, file, info.width, info.height, info.data.length, now, extra);
        return file;
      } catch (err) {
        // どの画像の種類でも、登録できなかった一時ファイル・完成ファイルを残さない。
        await this.unlinkFile(file + '.tmp');
        await this.unlinkFile(file);
        throw err;
      }
    });
  }

  /** 書き終えた画像を、差分 (assets) と店主の今の画像に同時に載せる (間に await を挟まない) */
  private publish(som: string, kind: AssetKind, file: string, w: number, h: number, bytes: number, now: number, extra: AssetExtra = {}): void {
    const field = assetFileField[kind];
    this.store.db.exec('BEGIN');
    try {
      this.store.addAsset({ file, som, kind, w, h, bytes, now });
      const prev = this.store.ownerBySom(som)![field];
      if (prev) this.store.markAssetReplaced(prev, now);
      this.store.updateOwner(som, { ...extra, [field]: file }, now);
      this.store.db.exec('COMMIT');
    } catch (err) {
      this.store.db.exec('ROLLBACK');
      throw err;
    }
  }

  private decode(b64: unknown, max: number): Buffer {
    if (typeof b64 !== 'string' || !b64) throw new GameError('image_base64 (webp を base64 にしたもの) がありません');
    const s = b64.replace(/^data:image\/webp;base64,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/=_-]+$/.test(s)) throw new GameError('image_base64 が base64 になっていません');
    const buf = Buffer.from(s, s.includes('-') || s.includes('_') ? 'base64url' : 'base64');
    if (buf.length > max) throw new GameError(`画像が大きすぎます (${Math.ceil(buf.length / 1024)}KB。上限 ${Math.floor(max / 1024)}KB)`);
    return buf;
  }

  private inspect(buf: Buffer, w: number, h: number, what: string) {
    let info;
    try {
      info = inspectWebp(buf);
    } catch (e) {
      if (e instanceof WebpError) throw new GameError(`${what}: ${e.message}`);
      throw e;
    }
    if (info.width !== w || info.height !== h) {
      throw new GameError(`${what}は ${w}×${h} の webp にしてください (送られたのは ${info.width}×${info.height})`);
    }
    return info;
  }

  async uploadIcon(ow: Owner, body: Record<string, unknown>, now: number, beforeReplace: ReplacementCheck): Promise<string> {
    const info = this.inspect(this.decode(body.image_base64, ICON_MAX_BYTES), ICON_SIZE, ICON_SIZE, 'アイコン');
    return this.saveUpload(ow, 'icon', info, now, beforeReplace);
  }

  fairyData(ow: Owner) {
    return ow.fairy_name || ow.fairy_file
      ? { name: ow.fairy_name, file: ow.fairy_file, url: this.url(ow.fairy_file) }
      : null;
  }

  /** 妖精・相棒の名前 (店名と同じきまり) */
  private companionName(g: Game, v: unknown, what: string): string | undefined {
    const name = v === undefined ? undefined : cleanText(v, what, 20, true);
    if (name !== undefined && (sjisLength(name) < 4 || sjisLength(name) > 20 ||
      /[,:;\t\r\n<>&]/.test(name) || g.config.ngShopName.some((word) => name.includes(word)))) {
      throw new GameError(`${what}は店名と同じきまりです (全角2〜10文字相当、使えない文字・語句があります)`);
    }
    return name;
  }

  async uploadFairy(g: Game, ow: Owner, body: Record<string, unknown>, now: number, beforeReplace: ReplacementCheck) {
    const name = this.companionName(g, body.name, '妖精の名前');
    if (body.image_base64 !== undefined) {
      const [w, h] = FAIRY_SIZE;
      const info = this.inspect(this.decode(body.image_base64, FAIRY_MAX_BYTES), w, h, assetLabel.fairy);
      await this.saveUpload(ow, 'fairy', info, now, beforeReplace, name === undefined ? {} : { fairy_name: name });
    } else if (name !== undefined) {
      this.store.updateOwner(ow.som, { fairy_name: name }, now);
    } else {
      throw new GameError('妖精の名前 (name) か立ち絵 (image_base64) を送ってください');
    }
    return this.fairyData(this.store.ownerBySom(ow.som)!);
  }

  // ---- 部屋に立つドット絵 (2.0.0-alpha) ----

  /** 店主のドット絵。本人の投稿 → 初期配置 (000000) の順。どちらも無ければ null (部屋では Muse の既定の絵) */
  charaData(ow: Owner) {
    const file = ow.chara_file ?? ow.chara_seed;
    return file ? { file, url: this.url(file), size: [CHARA_SIZE, CHARA_SIZE] as [number, number], seed: !ow.chara_file } : null;
  }

  /** 相棒のドット絵と名前。大きさ (48 か 96) は画像の記録から */
  partnerData(ow: Owner) {
    const file = ow.partner_file ?? ow.partner_seed;
    const name = ow.partner_name ?? ow.fairy_name;
    if (!file) return null;
    const a = this.store.assetByFile(file);
    const n = a?.w ?? PARTNER_SIZES[0];
    return { file, url: this.url(file), size: [n, n] as [number, number], seed: !ow.partner_file, name };
  }

  /** 部屋で選べるドット絵 (本人の投稿と初期配置)。大きさは画像の記録から */
  spriteOptions(ow: Owner, kind: 'chara' | 'partner') {
    const one = (file: string | null) => {
      if (!file) return null;
      const n = kind === 'chara' ? CHARA_SIZE : this.store.assetByFile(file)?.w ?? PARTNER_SIZES[0];
      return { file, url: this.url(file)!, size: [n, n] as [number, number] };
    };
    return kind === 'chara'
      ? { own: one(ow.chara_file), seed: one(ow.chara_seed) }
      : { own: one(ow.partner_file), seed: one(ow.partner_seed) };
  }

  private inspectSprite(buf: Buffer, sizes: readonly number[], what: string) {
    let info;
    try {
      info = inspectWebp(buf);
    } catch (e) {
      if (e instanceof WebpError) throw new GameError(`${what}: ${e.message}`);
      throw e;
    }
    if (info.width !== info.height || !sizes.includes(info.width)) {
      throw new GameError(`${what}は ${sizes.map((n) => `${n}×${n}`).join(' か ')} の webp にしてください (送られたのは ${info.width}×${info.height})。透過 PNG は可逆 WebP に変えてから送ってください`);
    }
    return info;
  }

  async uploadChara(ow: Owner, body: Record<string, unknown>, now: number, beforeReplace: ReplacementCheck) {
    const info = this.inspectSprite(this.decode(body.image_base64, SPRITE_MAX_BYTES), [CHARA_SIZE], assetLabel.chara);
    await this.saveUpload(ow, 'chara', info, now, beforeReplace);
    return this.charaData(this.store.ownerBySom(ow.som)!);
  }

  async uploadPartner(g: Game, ow: Owner, body: Record<string, unknown>, now: number, beforeReplace: ReplacementCheck) {
    const name = this.companionName(g, body.name, '相棒の名前');
    if (body.image_base64 !== undefined) {
      const info = this.inspectSprite(this.decode(body.image_base64, SPRITE_MAX_BYTES), PARTNER_SIZES, assetLabel.partner);
      await this.saveUpload(ow, 'partner', info, now, beforeReplace, name === undefined ? {} : { partner_name: name });
    } else if (name !== undefined) {
      this.store.updateOwner(ow.som, { partner_name: name }, now);
    } else {
      throw new GameError('相棒の名前 (name) かドット絵 (image_base64) を送ってください');
    }
    return this.partnerData(this.store.ownerBySom(ow.som)!);
  }

  /** 外す。初期配置 (000000) があればそれに戻る */
  removeChara(ow: Owner, now: number): void {
    if (!ow.chara_file) return;
    this.store.markAssetReplaced(ow.chara_file, now);
    this.store.updateOwner(ow.som, { chara_file: null }, now);
  }

  removePartner(ow: Owner, now: number): void {
    if (!ow.partner_file && !ow.partner_name) return;
    if (ow.partner_file) this.store.markAssetReplaced(ow.partner_file, now);
    this.store.updateOwner(ow.som, { partner_file: null, partner_name: null }, now);
  }

  /**
   * 初期配置 (全員集合絵のドット) を入れる。ファイル名は som0002_000000.webp (相棒は …_000000p.webp)。
   * すでに初期配置がある店は飛ばす (同じ名前の中身は変えない)。本人の投稿 (chara_file) には触らない。
   */
  async importSeed(som: string, kind: 'chara' | 'partner', data: Buffer, now: number): Promise<'added' | 'exists' | 'no-owner'> {
    if (!this.o.assetsDir) throw new GameError('画像の保存先が設定されていないので、今は登録できません');
    const ow = this.store.ownerBySom(som);
    if (!ow) return 'no-owner';
    if (ow[seedField[kind]] || this.store.assetByFile(seedFileName(som, kind))) return 'exists';
    const info = this.inspectSprite(data, kind === 'chara' ? [CHARA_SIZE] : PARTNER_SIZES, assetLabel[kind]);
    const file = seedFileName(som, kind);
    const path = join(this.o.assetsDir, file);
    await writeFile(path + '.tmp', info.data);
    await rename(path + '.tmp', path);
    this.store.db.exec('BEGIN');
    try {
      this.store.addAsset({ file, som, kind, w: info.width, h: info.height, bytes: info.data.length, now });
      this.store.updateOwner(som, { [seedField[kind]]: file }, now);
      this.store.db.exec('COMMIT');
    } catch (err) {
      this.store.db.exec('ROLLBACK');
      await this.unlinkFile(file);
      throw err;
    }
    return 'added';
  }

  /** 許可証。画像があれば差し替え、無ければ通り名などの文字だけ直す */
  async uploadCard(g: Game, ow: Owner, body: Record<string, unknown>, now: number, beforeReplace: ReplacementCheck): Promise<string | null> {
    const prev = this.stored(ow);
    const frameId = body.frame === undefined ? prev?.frame ?? DEFAULT_FRAME : String(body.frame);
    const fr = this.frames.get(frameId);
    if (!fr) throw new GameError(`枠「${frameId}」はありません。GET /api/v1/card/frames で一覧を見られます`);
    const aka = body.aka === undefined ? prev?.aka ?? [] : parseAka(body.aka);
    const alt = body.alt === undefined ? prev?.alt ?? '' : cleanText(body.alt, 'alt (見た目の説明)', 120);
    const values = this.serverValues(g, ow);
    if (body.image_base64 !== undefined) {
      const [w, h] = fr.size;
      const info = this.inspect(this.decode(body.image_base64, CARD_MAX_BYTES), w, h, '許可証');
      const drawn = { owner_name: values.owner_name, shopname: values.shopname, job: values.job, at: now };
      const st: CardStored = { frame: fr.frame, aka, alt, drawn };
      return this.saveUpload(ow, 'card', info, now, beforeReplace, { card_json: JSON.stringify(st) });
    }
    // 画像なし: 通り名・alt・枠だけ直す (今の記録を読み直して、絵の情報はそのまま)
    const cur = this.store.ownerBySom(ow.som)!;
    const curSt = this.stored(cur);
    if (!cur.card_file || !curSt) throw new GameError('はじめは画像 (image_base64) も一緒に送ってください');
    const st: CardStored = { frame: fr.frame, aka, alt, drawn: curSt.drawn };
    this.store.updateOwner(ow.som, { card_json: JSON.stringify(st) }, now);
    return cur.card_file;
  }

  removeIcon(ow: Owner, now: number): void {
    if (!ow.icon_file) return;
    this.store.markAssetReplaced(ow.icon_file, now);
    this.store.updateOwner(ow.som, { icon_file: null }, now);
  }

  removeCard(ow: Owner, now: number): void {
    if (!ow.card_file && !ow.card_json) return;
    if (ow.card_file) this.store.markAssetReplaced(ow.card_file, now);
    this.store.updateOwner(ow.som, { card_file: null, card_json: null }, now);
  }

  removeFairy(ow: Owner, now: number): void {
    if (!ow.fairy_file && !ow.fairy_name) return;
    if (ow.fairy_file) this.store.markAssetReplaced(ow.fairy_file, now);
    this.store.updateOwner(ow.som, { fairy_file: null, fairy_name: null }, now);
  }

  /** 使い終わった画像を消す (差し替えから REPLACED_KEEP 秒) */
  async sweep(now: number): Promise<number> {
    const files = this.store.sweepAssets(now, REPLACED_KEEP, FAIRY_REPLACED_KEEP);
    for (const f of files) await this.unlinkFile(f);
    return files.length;
  }

  /** 運営が下げる。すぐ消す */
  async takeDown(file: string, now: number): Promise<boolean> {
    const a = this.store.assetByFile(file);
    if (!a || a.removed_at !== null) return false;
    const ow = this.store.ownerBySom(a.som);
    if (ow?.icon_file === file) this.store.updateOwner(ow.som, { icon_file: null }, now);
    if (ow?.card_file === file) this.store.updateOwner(ow.som, { card_file: null, card_json: null }, now);
    if (ow?.fairy_file === file) this.store.updateOwner(ow.som, { fairy_file: null }, now);
    if (ow?.chara_file === file) this.store.updateOwner(ow.som, { chara_file: null }, now);
    if (ow?.chara_seed === file) this.store.updateOwner(ow.som, { chara_seed: null }, now);
    if (ow?.partner_file === file) this.store.updateOwner(ow.som, { partner_file: null }, now);
    if (ow?.partner_seed === file) this.store.updateOwner(ow.som, { partner_seed: null }, now);
    this.store.removeAsset(file, now);
    await this.unlinkFile(file);
    return true;
  }

  private async unlinkFile(file: string): Promise<void> {
    if (!this.o.assetsDir) return;
    await unlink(join(this.o.assetsDir, file)).catch(() => undefined);
  }

  // ---------------------------------------------------------------------------
  // 一覧・1人ぶん・差分

  /** 店の一覧 (ランキングと他店を合体し、店主とアイコンを付けたもの)。順位順 */
  townData(g: Game) {
    return g.shops.map((s, i) => {
      const ow = this.store.ownerByShop(s.id);
      const sp = specialtyType(g, s);
      return {
        rank: i + 1,
        id: s.id,
        som: ow?.som ?? null,
        owner_name: ow?.display_name ?? s.name,
        icon: ow?.icon_file ?? null,
        card: ow?.card_file ?? null,
        shop: s.shopname,
        job: jobName(s),
        specialty: sp ? CATALOG.itemTypes[sp] : '',
        point: s.point,
        popularity: pct(s.rank),
        yesterday: s.rankingyesterday,
        wins: s.rankingcount,
        comment: s.comment,
        shelves: shelfData(g, s).filter((x) => x.item && x.stock).map((x) => ({ ...x, type: g.items[x.item].type })),
      };
    });
  }

  /** 公開情報が since_rev より後に変わった店主 (閉店中の人も入る) */
  ownersSince(g: Game, since: number) {
    return {
      rev: this.store.ownersRev(),
      base: this.o.assetsBaseUrl + '/',
      owners: this.store.ownersSince(since).map((ow) => this.ownerSummary(g, ow)),
    };
  }

  ownerSummary(g: Game, ow: Owner) {
    const dt = ow.shop_id !== null ? g.shopById(ow.shop_id) : undefined;
    return {
      som: ow.som,
      owner_name: ow.display_name,
      shop: dt?.shopname ?? null,
      // 順位は刻々と変わるので rev の差分には入れない (順位は GET /town で)
      icon: ow.icon_file,
      card: ow.card_file,
      fairy: this.fairyData(ow),
      chara: ow.chara_file ?? ow.chara_seed,
      partner: ow.partner_file ?? ow.partner_seed,
      rev: ow.rev,
    };
  }

  ownerDetail(g: Game, ow: Owner) {
    const dt = ow.shop_id !== null ? g.shopById(ow.shop_id) : undefined;
    return {
      som: ow.som,
      owner_name: ow.display_name,
      licensed_on: jstDate(ow.created_at),
      shop: dt
        ? {
            id: dt.id,
            shopname: dt.shopname,
            job: jobName(dt) || '不定',
            // 改装中 (休業) は 0 (順位なし)。resting に再開の時刻 (1.1.0)。auto なら閉店の時刻 (2.31.0)
            rank: g.shopIndex(dt.id) + 1,
            resting: dt.rest ? { until: dt.rest.until, auto: !!dt.rest.auto } : null,
            point: dt.point,
            popularity: pct(dt.rank),
            comment: dt.comment,
            shelves: shelfData(g, dt).filter((x) => x.item && x.stock).map((x) => ({ ...x, type: g.items[x.item].type })),
          }
        : null,
      icon: ow.icon_file ? { file: ow.icon_file, url: this.url(ow.icon_file) } : null,
      card: this.cardData(g, ow),
      fairy: this.fairyData(ow),
      chara: this.charaData(ow),
      partner: this.partnerData(ow),
      rev: ow.rev,
    };
  }

  /** 画像の差分。since の後に増えた・消えたファイルと、今それぞれが使っている画像 */
  assetsDiff(since: number) {
    const added = this.store.assetsAddedSince(since);
    const removed = since ? this.store.assetsRemovedSince(since) : [];
    const touched = new Set([...added.map((a) => a.som), ...(since ? this.store.assetsReplacedSince(since) : [])]);
    for (const f of removed) touched.add(f.slice(0, f.indexOf('_')));
    const current: Record<string, { icon: string | null; card: string | null; fairy: string | null; chara: string | null; partner: string | null }> = {};
    const list = since ? [...touched].map((s) => this.store.ownerBySom(s)).filter((x): x is Owner => !!x) : this.store.ownersSince(0);
    for (const ow of list) current[ow.som] = { icon: ow.icon_file, card: ow.card_file, fairy: ow.fairy_file, chara: ow.chara_file ?? ow.chara_seed, partner: ow.partner_file ?? ow.partner_seed };
    return {
      cursor: this.store.assetsCursor(),
      base: this.o.assetsBaseUrl + '/',
      added: added.map((a) => ({ file: a.file, som: a.som, kind: a.kind, bytes: a.bytes })),
      removed,
      current,
    };
  }

  /** 画像を配る (assetsDir の直下の som…webp と、kit/ の下) */
  async readAsset(name: string): Promise<{ data: Buffer; type: string; card?: boolean } | undefined> {
    if (ASSET_FILE_RE.test(name)) {
      if (!this.o.assetsDir) return undefined;
      const a = this.store.assetByFile(name);
      if (!a || a.removed_at !== null) return undefined;
      const card = a.kind === 'card';
      // 番号だけの名前の許可証は、付け替え (hideOldCards) が済んでいなくても配らない
      if (card && !CARD_FILE_RE.test(name)) return undefined;
      const data = await readFile(join(this.o.assetsDir, name)).catch(() => undefined);
      return data && { data, type: 'image/webp', card };
    }
    // town/ は街の地図の絵とスクリプト (build-kit.sh がばらで置く。前は置いても配っていなかった。2.7.1)
    const m = /^kit\/((?:frames\/|town\/)?[\w.-]+\.(webp|png|json|zip|py|js|md|txt|ttf))$/.exec(name);
    if (!m || m[1].includes('..')) return undefined;
    let data = this.kitFiles.get(m[1]);
    if (!data) {
      // キットの zip はフォントを入れて VM で作るので assetsDir/kit に置く。枠などは kit/ (リポジトリ) から
      const dirs = [this.o.assetsDir && join(this.o.assetsDir, 'kit'), this.o.kitDir].filter((x): x is string => !!x);
      for (const d of dirs) {
        // 見本の HTML は、ページとして開かれないように文字 (text/plain) で配る
        data = await readFile(join(d, m[1] === 'space-sample.txt' ? 'space-sample.html' : m[1])).catch(() => undefined);
        if (data) break;
      }
      if (!data) return undefined;
      if (data.length < 4 * 1024 * 1024) this.kitFiles.set(m[1], data);
    }
    const type = { webp: 'image/webp', png: 'image/png', json: 'application/json; charset=utf-8', zip: 'application/zip', py: 'text/plain; charset=utf-8', js: 'text/javascript; charset=utf-8', md: 'text/markdown; charset=utf-8', txt: 'text/plain; charset=utf-8', ttf: 'font/ttf' }[m[2]]!;
    return { data, type };
  }

  framesData() {
    return {
      default: DEFAULT_FRAME,
      base: this.o.assetsBaseUrl + '/kit/frames/',
      frames: [...this.frames.values()],
      icon_size: [ICON_SIZE, ICON_SIZE],
      kit: this.o.assetsBaseUrl + '/kit/' + KIT_ZIP,
      // スペースのブラウザから直接読む用 (build-kit.sh が ASSETS_ROOT/kit に置く)
      font: this.o.assetsBaseUrl + '/kit/ShipporiMinchoB1-ExtraBold.ttf',
      script: this.o.assetsBaseUrl + '/kit/license.js',
      readme: this.o.assetsBaseUrl + '/kit/README.md',
      guide: this.o.assetsBaseUrl + '/kit/UI-GUIDE.md',
      // 見本のスペース (HTML 1枚)。中身は HTML だが、ここでは文字として配る。保存して .html にすれば開ける
      sample: this.o.assetsBaseUrl + '/kit/space-sample.txt',
    };
  }
}

/** キットの zip の名前 (版を入れて不変にする) */
export const KIT_ZIP = 'soldout-kit-2.31.0.zip';
