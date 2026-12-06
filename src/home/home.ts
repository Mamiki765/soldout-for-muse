// SOLD OUT for Muse — 部屋 (ハウジング 2.0.0-beta)。
// 部屋の表示・店主の選択・家具の操作。
// 部屋は som にひも付ける。家財と工賃を使う操作は、街の在庫や資金と同じトランザクションで保存する。
// 閉店して建て直しても同じ som なので、部屋はそのまま引き継がれる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import art from './art.json' with { type: 'json' };
import { decorData, fixedData, decorFiles, planFurniture, planUpgrade } from './furniture.js';
import type { Shop } from '../engine/types.js';
import type { Game } from '../engine/game.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { GameError } from '../engine/game.js';
import type { HomeRoom, Owner, Store } from '../store.js';
import type { OwnerHub } from '../api/owners.js';
import { CHARA_SIZE } from '../api/owners.js';

/** 部屋の背景 (720×405 の平行投影。固定家具13は絵に描き込み済み) */
export const ROOMS = {
  'room-1': { file: 'room-1.png', size: [720, 405] as [number, number] },
} as const;
export type RoomId = keyof typeof ROOMS;
export const DEFAULT_ROOM: RoomId = 'room-1';

/** 立ち位置 (足もとの点。背景の 1 倍の座標)。仮。家具の当たり判定は後で */
export const SPOTS: readonly { no: number; x: number; y: number }[] = [
  { no: 1, x: 182, y: 270 },
  { no: 2, x: 252, y: 238 },
  { no: 3, x: 452, y: 266 },
  { no: 4, x: 398, y: 292 },
  { no: 5, x: 518, y: 282 },
  { no: 6, x: 330, y: 326 },
];
/** 相棒の立ち位置を決めていないとき、店主の右に少しずらす */
const PARTNER_BESIDE = { dx: 44, dy: 6 };
/** ドット絵の中の足もとの点 (96×96 なら 48,88。48×48 なら 24,44) */
export function feetOf(size: number): [number, number] {
  return [size / 2, Math.round((size * 88) / 96)];
}

/** ドット絵の作り方の見本。画像の箱 (ASSETS_BASE_URL) が別のサーバーでも読めるよう、部屋の背景と同じくこのサーバーが配る */
export const HOME_KIT_REFS = ['home-ref-mute-style.webp', 'home-ref-mute-96.webp', 'home-ref-fairy-48.webp', 'home-ref-room-scale.webp'];

/** 部屋の書き換えは1店1時間にこの回数まで */
export const HOME_WRITES_PER_HOUR = 60;

/** ドット絵の無い店の立ち絵 (Muse の既定の絵 Jolly)。その店は相棒も出さない */
export const DEFAULT_CHARA = { name: 'Jolly', file: 'jolly-96.webp', size: [CHARA_SIZE, CHARA_SIZE] as [number, number] };

const PUBLIC_HOME = fileURLToPath(new URL('../../../public/home/', import.meta.url));
const KIT_HOME = fileURLToPath(new URL('../../../kit/home/', import.meta.url));
const KIT_HOME_FILES = new Set([
  'room-decorated.png', 'room-alternate.png', 'free-furniture.png', 'furniture-art.png', 'furniture-in-room.png',
  'fixed/architecture.png', 'fixed/fixtures.json',
  ...art.map(furniture => 'art/' + furniture.file),
]);
const STATIC: Record<string, string> = {
  ...Object.fromEntries([...KIT_HOME_FILES].map(name => [name,name.endsWith('.png') ? 'image/png' : 'application/json'])),
  'layout.json': 'application/json',
  'art.json': 'application/json',
  ...Object.fromEntries(decorFiles.map(name => [name,'image/png'])),
  'HOUSING-BETA.md': 'text/markdown; charset=utf-8',
  'room-1.png': 'image/png',
  'jolly-96.webp': 'image/webp',
  'HOUSING-SPRITE.md': 'text/markdown; charset=utf-8',
  'home-ref-mute-style.webp': 'image/webp',
  'home-ref-mute-96.webp': 'image/webp',
  'home-ref-fairy-48.webp': 'image/webp',
  'home-ref-room-scale.webp': 'image/webp',
};
const staticCache = new Map<string, Buffer>();

/** /view/home/static/… (誰の情報も含まないので合言葉なしで読める) */
export async function homeStatic(name: string): Promise<{ data: Buffer; type: string } | undefined> {
  const type = Object.hasOwn(STATIC,name) ? STATIC[name] : undefined;
  if (!type) return undefined;
  let data = staticCache.get(name);
  if (!data) {
    const source = name === 'layout.json' || name === 'art.json'
      ? new URL(name, import.meta.url)
      : join(KIT_HOME_FILES.has(name) ? KIT_HOME : PUBLIC_HOME, name);
    data = await readFile(source);
    staticCache.set(name, data);
  }
  return { data, type };
}

export class HomeService {
  private writes = new Map<string, number[]>();

  constructor(
    private readonly store: Store,
    private readonly owners: OwnerHub,
    /** 静的な絵の URL の頭 (BASE_PATH 込み、末尾の / なし) */
    private readonly staticBase: string,
  ) {}

  private room(som: string): HomeRoom {
    return this.store.homeRoom(som) ?? { som, bg: DEFAULT_ROOM, chara_spot: 1, partner_spot: null, chara_pick: null, partner_pick: null, rev: 0, updated_at: 0 };
  }

  private spot(no: number) {
    return SPOTS.find((s) => s.no === no) ?? SPOTS[0];
  }

  /**
   * 今出す店主の絵。選んだものが無くなっていたら (外した・下げた) 自動に戻す。
   * 自動は 本人の投稿 → 集合絵のドット (000000) → Jolly の順。
   */
  private pickChara(ow: Owner, pick: string | null) {
    const o = this.owners.spriteOptions(ow, 'chara');
    if (pick === 'default') return { kind: 'default' as const, sprite: null };
    if (pick === 'seed' && o.seed) return { kind: 'seed' as const, sprite: o.seed };
    if (pick === 'own' && o.own) return { kind: 'own' as const, sprite: o.own };
    if (o.own) return { kind: 'own' as const, sprite: o.own };
    if (o.seed) return { kind: 'seed' as const, sprite: o.seed };
    return { kind: 'default' as const, sprite: null };
  }

  private pickPartner(ow: Owner, pick: string | null) {
    const o = this.owners.spriteOptions(ow, 'partner');
    if (pick === 'none') return null;
    if (pick === 'seed' && o.seed) return { kind: 'seed' as const, sprite: o.seed };
    if (pick === 'own' && o.own) return { kind: 'own' as const, sprite: o.own };
    if (o.own) return { kind: 'own' as const, sprite: o.own };
    if (o.seed) return { kind: 'seed' as const, sprite: o.seed };
    return null;
  }

  /** 部屋の様子 (GET /api/v1/home と観戦ページで共通) */
  data(ow: Owner, now = Math.floor(Date.now() / 1000)) {
    const r = this.room(ow.som);
    const bgId: RoomId = r.bg in ROOMS ? (r.bg as RoomId) : DEFAULT_ROOM;
    const bg = ROOMS[bgId];
    const cs = this.spot(r.chara_spot);
    const c = this.pickChara(ow, r.chara_pick);
    const jolly = { file: null, url: `${this.staticBase}/${DEFAULT_CHARA.file}`, size: DEFAULT_CHARA.size };
    const cSprite = c.sprite ?? jolly;
    const chara = { kind: c.kind, ...(c.kind === 'default' ? { name: DEFAULT_CHARA.name } : {}), ...cSprite, spot: cs.no, x: cs.x, y: cs.y, feet: feetOf(cSprite.size[0]) };
    // 店主が既定の Jolly のときは相棒を出さない
    const p = c.kind === 'default' ? null : this.pickPartner(ow, r.partner_pick);
    let partner = null;
    if (p) {
      const ps = r.partner_spot === null ? { no: null, x: cs.x + PARTNER_BESIDE.dx, y: cs.y + PARTNER_BESIDE.dy } : this.spot(r.partner_spot);
      partner = { kind: p.kind, name: ow.partner_name ?? ow.fairy_name, ...p.sprite, spot: ps.no, x: ps.x, y: ps.y, feet: feetOf(p.sprite.size[0]) };
    }
    const co = this.owners.spriteOptions(ow, 'chara');
    const po = this.owners.spriteOptions(ow, 'partner');
    const housingGuide = {
      furniture_guide: this.staticBase + '/HOUSING-BETA.md',
      furniture_gallery: this.staticBase + '/free-furniture.png',
      furniture_art: this.staticBase + '/furniture-art.png',
      furniture_in_room: this.staticBase + '/furniture-in-room.png',
      furniture_art_catalog: this.staticBase + '/art.json',
      guide: `${this.staticBase}/HOUSING-SPRITE.md`,
      refs: HOME_KIT_REFS.map((f) => `${this.staticBase}/${f}`),
    };
    return {
      som: ow.som,
      owner_name: ow.display_name,
      bg: { id: bgId, url: `${this.staticBase}/${bg.file}`, size: bg.size },
      spots: SPOTS,
      decor: decorData(this.store,ow.som,this.staticBase,now),
      fixed: fixedData(this.store,ow.som),
      chara,
      partner,
      // 選べるもの (chara_pick / partner_pick に送る値)
      choices: {
        chara: [...(co.own ? ['own'] : []), ...(co.seed ? ['seed'] : []), 'default'],
        partner: [...(po.own ? ['own'] : []), ...(po.seed ? ['seed'] : []), 'none'],
      },
      picks: { chara: r.chara_pick, partner: r.partner_pick },
      // ハウジングの絵の作り方・遊び方 (AI に渡す文と見本)。2.2.4 で housing_guide に改名
      // (スペース用キットの zip = card/frames の kit と紛れたため)。kit は前の名前で、同じ中身を残す
      housing_guide: housingGuide,
      kit: { ...housingGuide, note: 'これはハウジングの絵の作り方です (新しい名前は housing_guide)。スペース用キットの zip はここではなく GET /api/v1/card/frames の kit にあります' },
      rev: r.rev,
    };
  }

  editFurniture(ow: Owner, shop: Shop, body: Record<string,unknown>, g: Game, save: (write: () => void) => void) {
    const now = g.now;
    const cur = this.room(ow.som);
    if (!Number.isSafeInteger(body.if_rev)) throw new GameError('家具操作には現在の if_rev が必要です');
    if (body.if_rev !== cur.rev) return {conflict:true, room:this.data(ow,now)};
    const plan = body.action === 'contribute' || body.action === 'upgrade'
      ? planUpgrade(this.store,ow.som,body,shop,now) : planFurniture(this.store,ow.som,body,shop,g);
    if (!plan) return {conflict:false, room:this.data(ow,now)};
    const recent = this.recentWrites(ow.som,now);
    if (recent.length >= HOME_WRITES_PER_HOUR) return {limited:Math.max(1,recent[0]+3600-now)};
    const write = () => {
      if (!this.store.saveHomeRoom(cur,now,cur.rev)) throw new GameError('部屋が更新されました。読み直してください');
      plan.write();
    };
    if ('pay' in plan && plan.pay) {
      plan.pay();
      save(write);
    } else this.store.homeTransaction(write);
    this.recordWrite(ow.som,now,recent);
    return {conflict:false, room:this.data(ow,now)};
  }

  private recentWrites(som: string, now: number) {
    return (this.writes.get(som) ?? []).filter(t => t > now-3600);
  }

  private recordWrite(som: string, now: number, recent: number[]) {
    recent.push(now);
    this.writes.set(som,recent);
    if (this.writes.size > 2000) for (const [k,v] of this.writes) if (!v.some(t => t > now-3600)) this.writes.delete(k);
  }

  /** 立ち位置を変える。{chara_spot?, partner_spot? (null で店主のそば), if_rev?} */
  update(ow: Owner, body: Record<string, unknown>, now: number) {
    const cur = this.room(ow.som);
    const spotNo = (v: unknown, what: string): number => {
      if (typeof v !== 'number' || !SPOTS.some((s) => s.no === v)) throw new GameError(`${what}は ${SPOTS.map((s) => s.no).join('・')} のどれかです`);
      return v;
    };
    const charaSpot = body.chara_spot === undefined ? cur.chara_spot : spotNo(body.chara_spot, 'chara_spot');
    const partnerSpot = body.partner_spot === undefined ? cur.partner_spot : body.partner_spot === null ? null : spotNo(body.partner_spot, 'partner_spot');
    const pickOf = (v: unknown, allowed: string[], what: string): string | null => {
      if (v === null) return null;
      if (typeof v !== 'string' || !allowed.includes(v)) throw new GameError(`${what}は ${allowed.join(' / ')} か null (自動) です`);
      return v;
    };
    const charaPick = body.chara_pick === undefined ? cur.chara_pick : pickOf(body.chara_pick, ['own', 'seed', 'default'], 'chara_pick');
    const partnerPick = body.partner_pick === undefined ? cur.partner_pick : pickOf(body.partner_pick, ['own', 'seed', 'none'], 'partner_pick');
    // 持っていないものは選べない (自分の投稿が無いのに own など)
    const co = this.owners.spriteOptions(ow, 'chara');
    const po = this.owners.spriteOptions(ow, 'partner');
    if (body.chara_pick !== undefined && ((charaPick === 'own' && !co.own) || (charaPick === 'seed' && !co.seed))) {
      throw new GameError(charaPick === 'own' ? '店主のドット絵がまだありません (POST /api/v1/profile/chara で登録)' : 'この店には集合絵のドット (初期配置) がありません');
    }
    if (body.partner_pick !== undefined && ((partnerPick === 'own' && !po.own) || (partnerPick === 'seed' && !po.seed))) {
      throw new GameError(partnerPick === 'own' ? '相棒のドット絵がまだありません (POST /api/v1/profile/partner で登録)' : 'この店には相棒の初期配置がありません');
    }
    if (['chara_spot', 'partner_spot', 'chara_pick', 'partner_pick'].every((k) => body[k] === undefined)) {
      throw new GameError('chara_spot・partner_spot・chara_pick・partner_pick のどれかを送ってください');
    }
    if (partnerSpot !== null && partnerSpot === charaSpot) throw new GameError('店主と相棒は同じ立ち位置に立てません');
    let ifRev: number | undefined;
    if (body.if_rev !== undefined) {
      if (typeof body.if_rev !== 'number' || !Number.isInteger(body.if_rev) || body.if_rev < 0) throw new GameError('if_rev は GET /api/v1/home の rev (整数) です');
      ifRev = body.if_rev;
    }
    const recent = this.recentWrites(ow.som,now);
    if (recent.length >= HOME_WRITES_PER_HOUR) return { limited: Math.max(1, recent[0] + 3600 - now) };
    const saved = this.store.saveHomeRoom({ som: ow.som, bg: cur.bg, chara_spot: charaSpot, partner_spot: partnerSpot, chara_pick: charaPick, partner_pick: partnerPick }, now, ifRev);
    if (saved === false) return { conflict: true as const, room: this.data(ow, now) };
    this.recordWrite(ow.som,now,recent);
    return { conflict: false as const, room: this.data(ow, now) };
  }
}
