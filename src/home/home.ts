// SOLD OUT for Muse — 部屋 (ハウジング 2.0.0-beta)。
// 部屋の表示・店主の選択・家具の操作。
// 部屋は som にひも付ける。家財と工賃を使う操作は、街の在庫や資金と同じトランザクションで保存する。
// 閉店して建て直しても同じ som なので、部屋はそのまま引き継がれる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import art from './art.json' with { type: 'json' };
import { roomTaxData } from './fixed.js';
import { decorData, fixedData, isLimited, limitedArt, decorFiles, planFurniture, planUpgrade } from './furniture.js';
import { EDITOR_FILE, FRONT_FILES, applyChanges, frontFile, geometry, readSaved, shapeOf, type FreeDesign, type People, type Place, type SavedLayout } from './free-layout.js';
import { APP_VERSION } from '../updates.js';
import type { Shop } from '../engine/types.js';
import type { Game } from '../engine/game.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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
  // 限定の家具は、誰でも読める一覧 (art.json) には載せず、絵だけを配る
  ...limitedArt,
]);
const STATIC: Record<string, string> = {
  ...Object.fromEntries([...KIT_HOME_FILES].map(name => [name,name.endsWith('.png') ? 'image/png' : 'application/json'])),
  'layout.json': 'application/json',
  'art.json': 'application/json',
  ...Object.fromEntries([...decorFiles, ...FRONT_FILES].map(name => [name,'image/png'])),
  'home-editor.js': 'text/javascript; charset=utf-8',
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
      : name === 'home-editor.js' ? EDITOR_FILE
      : join(KIT_HOME_FILES.has(name) ? KIT_HOME : PUBLIC_HOME, name);
    data = await readFile(source);
    staticCache.set(name, data);
  }
  return { data, type };
}

type Moved = Partial<Record<'chara' | 'partner', { x: number; y: number; depth: number; spot?: null }>>;

export class HomeService {
  private writes = new Map<string, number[]>();

  constructor(
    private readonly store: Store,
    private readonly owners: OwnerHub,
    /** 静的な絵の URL の頭 (BASE_PATH 込み、末尾の / なし) */
    private readonly staticBase: string,
    /** 自由配置 (2.19.0)。FREE_LAYOUT=off で止めると、保存した並びは残したまま標準の配置だけを出す */
    private readonly freeLayout = true,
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
    const decor = decorData(this.store,ow.som,this.staticBase,now);
    const people: People = { chara };
    if (partner) people.partner = partner;
    const layout = this.layoutData(ow.som, decor, people);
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
      decor: layout.layers ? { ...decor, layers: layout.layers } : decor,
      fixed: fixedData(this.store,ow.som),
      // 部屋の割引 (2.31.0): 合計ランクで基本の売上税率が下がる
      room_tax: roomTaxData(this.store.homeRanks(ow.som)),
      // 自由配置のときは、立ち位置と重ねる順 (depth) を自由配置のものに替える
      chara: { ...chara, ...layout.moved.chara },
      partner: partner && { ...partner, ...layout.moved.partner },
      layout: layout.view,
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

  /** 店主のほかの人に見せる部屋 (ほかの店・観戦)。限定の家具は、いま部屋に出ているものだけにする (しまってあるものは、持っていることも見せない) */
  visitorData(ow: Owner, now: number) {
    const d = this.data(ow, now);
    const shown = new Set(d.decor.layers.map((l) => l.id));
    const seen = (id: string) => shown.has(id) || !isLimited(id);
    return {
      ...d,
      decor: { ...d.decor, catalog: d.decor.catalog.filter((f) => seen(f.id)), owned: d.decor.owned.filter((o) => seen(o.design)) },
      layout: d.layout && { ...d.layout, items: d.layout.items.filter((i) => seen(i.id)), tops: d.layout.tops.filter(seen) },
    };
  }

  /** 自由配置で置ける家具 (完成したもの) */
  private freeDesigns(decor: ReturnType<typeof decorData>): Record<string, FreeDesign> {
    const out: Record<string, FreeDesign> = {};
    for (const o of decor.owned) {
      const f = decor.catalog.find((c) => c.id === o.design);
      if (f && o.ready_at <= decor.now) out[f.id] = { name: f.name, mount: f.mount, size: f.size, feet: f.feet, url: f.url, across_url: f.across_url, ...shapeOf(f.id) };
    }
    return out;
  }

  /** 標準の配置を、見た位置のまま自由配置の形にする */
  private fromSlots(decor: ReturnType<typeof decorData>): SavedLayout {
    const places: Record<string, Place> = {};
    for (const o of decor.owned) {
      const slot = decor.slots.find((s) => s.no === o.slot);
      if (!slot || o.ready_at > decor.now) continue;
      const turn = o.direction === 'across' ? { direction: 'across' as const } : {};
      if (slot.mount !== 'tabletop') {
        places[o.design] = { on: slot.mount as 'floor' | 'wall', x: slot.x, y: slot.y, ...turn };
        continue;
      }
      const base = decor.owned.find((i) => slot.support !== null && i.slot === slot.support);
      const baseSlot = decor.slots.find((s) => s.no === slot.support);
      if (base && baseSlot) {
        const shape = shapeOf(base.design);
        const top = (base.direction === 'across' && shape.top_across) || shape.top!;
        places[o.design] = { on: 'top', parent: base.design, dx: slot.x - baseSlot.x - top[0], dy: slot.y - baseSlot.y - top[1], ...turn };
      } else {
        const parent = Object.entries(geometry.FIXED_TOPS).sort(([, a], [, b]) => Math.hypot(a.x - slot.x, a.y - slot.y) - Math.hypot(b.x - slot.x, b.y - slot.y))[0];
        places[o.design] = { on: 'top', parent: parent[0], dx: slot.x - parent[1].x, dy: slot.y - parent[1].y, ...turn };
      }
    }
    return { v: 1, places, people: {} };
  }

  private savedLayout(som: string, decor: ReturnType<typeof decorData>) {
    const row = this.store.homeLayout(som);
    return { mode: row?.mode ?? 'slots' as const, exists: !!row, saved: row ? readSaved(row.json) : this.fromSlots(decor) };
  }

  /** 返事の layout と、自由配置のときの重ねる絵・立ち位置 */
  private layoutData(som: string, decor: ReturnType<typeof decorData>, people: People) {
    if (!this.freeLayout) return { view: null, moved: {} as Moved };
    const designs = this.freeDesigns(decor);
    const { mode, exists, saved } = this.savedLayout(som, decor);
    const free = mode === 'free';
    const who: People = {};
    for (const id of ['chara', 'partner'] as const) if (people[id]) who[id] = { ...people[id], ...(saved.people[id] ?? {}) };
    const url = (file: string) => `${this.staticBase}/${file}`;
    const at = (p?: { x: number; y: number }) => (p ? { x: p.x, y: p.y } : null);
    const view = {
      mode,
      // まだ一度も切り替えていなければ、items は標準の配置を写したもの (切り替えるとここから始まる)
      saved: exists,
      items: Object.keys(designs).map((id) => ({ id, place: saved.places[id] ?? null, shape: shapeOf(id) })),
      people: { chara: saved.people.chara ?? null, partner: saved.people.partner ?? null },
      // 番号の立ち位置に戻したときの座標 (好きな位置に立っているあいだ、chara.x・y は自由な位置のほう)
      spots: { chara: at(people.chara), partner: at(people.partner) },
      tops: [...Object.keys(geometry.FIXED_TOPS), ...Object.keys(designs).filter((id) => designs[id].top && saved.places[id]?.on === 'floor')],
      floor: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => geometry.toXY(u * geometry.FLOOR.u, v * geometry.FLOOR.v).map(Math.round)),
      warnings: free ? geometry.warnings(designs, saved.places, who) : [],
      fixed_front: Object.keys(geometry.FIXED).map((id) => ({ id, url: url(frontFile(id)) })),
      editor: url(`home-editor.js?v=${APP_VERSION}`),
    };
    if (!free) return { view, moved: {} as Moved };
    const all = geometry.compose(designs, saved.places, who, (id) => url(frontFile(id)));
    // 自由な位置に立っているときは番号の立ち位置ではないので spot は null
    const moved: Moved = {};
    for (const s of all) if (s.person) moved[s.id as 'chara' | 'partner'] = { x: s.x, y: s.y, depth: s.depth, ...(saved.people[s.id as 'chara' | 'partner'] ? { spot: null } : {}) };
    return { view, layers: all.filter((s) => !s.person), moved };
  }

  /**
   * 自由配置の操作 (2.19.0)。
   * layout_mode {mode:"free"|"slots", copy?} 表示を切り替える。copy:true なら標準の配置を写し直す
   * layout_update {changes:[…], dry_run?} まとめて置いて、自由配置で表示する
   */
  editLayout(ow: Owner, body: Record<string, unknown>, now: number) {
    if (!this.freeLayout) throw new GameError('自由配置はいま止めています。標準の配置 (枠の番号) を使ってください');
    const cur = this.room(ow.som);
    if (!Number.isSafeInteger(body.if_rev)) throw new GameError('配置の操作には現在の if_rev が必要です');
    if (body.if_rev !== cur.rev) return { conflict: true as const, room: this.data(ow, now) };
    const decor = decorData(this.store, ow.som, this.staticBase, now);
    const old = this.savedLayout(ow.som, decor);
    const designs = this.freeDesigns(decor);
    let mode: 'slots' | 'free' = 'free', next = old.saved, stored: string[] = [];
    if (body.action === 'layout_mode') {
      if (body.mode !== 'free' && body.mode !== 'slots') throw new GameError('mode は free (自由配置) か slots (標準の配置) です');
      if (body.copy !== undefined && typeof body.copy !== 'boolean') throw new GameError('copy は true か false です');
      if (body.copy && body.mode !== 'free') throw new GameError('copy は mode が free のときに使います');
      mode = body.mode;
      if (body.copy) next = this.fromSlots(decor);
    } else if (body.action === 'layout_update') {
      ({ next, stored } = applyChanges(old.saved, designs, body.changes));
    } else throw new GameError('action は layout_update (置く) か layout_mode (表示の切り替え) です');
    const names = stored.map((id) => designs[id]?.name ?? id);
    const notes = names.length ? [`台と一緒に収納しました: ${names.join('・')}`] : [];
    const json = JSON.stringify(next);
    if (body.dry_run === true) {
      const d = this.data(ow, now);
      const who: People = {};
      for (const id of ['chara', 'partner'] as const) {
        const p = d[id];
        const spot = p && (next.people[id] ?? (old.saved.people[id] ? this.spotOf(cur, id) : { x: p.x, y: p.y }));
        if (p && spot) who[id] = { ...p, ...spot };
      }
      return { conflict: false as const, dry: true as const, stored, warnings: geometry.warnings(designs, next.places, who), notes, room: d };
    }
    if (!old.exists || mode !== old.mode || json !== JSON.stringify(old.saved)) {
      const recent = this.recentWrites(ow.som, now);
      if (recent.length >= HOME_WRITES_PER_HOUR) return { limited: Math.max(1, recent[0] + 3600 - now) };
      this.store.homeTransaction(() => {
        if (!this.store.saveHomeRoom(cur, now, cur.rev)) throw new GameError('部屋が更新されました。読み直してください');
        this.store.putHomeLayout(ow.som, mode, json, now);
        // 見えている家具の並びが変わったときだけ模様替えにする (店主・相棒が動いただけ、同じ並びのままの切り替えは数えない)
        const seen = (m: 'slots' | 'free', l: SavedLayout) => (m === 'free' ? l : this.fromSlots(decor)).places;
        if (!isDeepStrictEqual(seen(mode, next), seen(old.mode, old.saved))) this.store.markDecorated(ow.som, now);
      });
      this.recordWrite(ow.som, now, recent);
    }
    const room = this.data(ow, now);
    return { conflict: false as const, stored, warnings: room.layout?.warnings ?? [], notes, room };
  }

  /** 番号の立ち位置の座標 */
  private spotOf(r: HomeRoom, id: 'chara' | 'partner') {
    const c = this.spot(r.chara_spot);
    if (id === 'chara') return { x: c.x, y: c.y };
    if (r.partner_spot === null) return { x: c.x + PARTNER_BESIDE.dx, y: c.y + PARTNER_BESIDE.dy };
    const p = this.spot(r.partner_spot);
    return { x: p.x, y: p.y };
  }

  /** 自由配置で表示しているあいだ、番号での配置は見た目に出ない。前からの操作が空振りに見えないように一言添える */
  slotNote(som: string, body: Record<string, unknown>): string | undefined {
    if (!this.freeLayout) return undefined;
    const row = this.store.homeLayout(som);
    if (row?.mode !== 'free') return undefined;
    const back = '標準の配置を見せるには {"action":"layout_mode","mode":"slots"}';
    if (body.action === 'place') return `いまは自由配置で表示しているので、枠への配置は見た目に出ません (標準の配置のほうに保存しました)。自由配置で動かすには layout_update、${back}`;
    if (body.action !== undefined) return undefined;
    const people = readSaved(row.json).people;
    if ((body.chara_spot !== undefined && people.chara) || (body.partner_spot !== undefined && people.partner)) {
      return `いまは自由配置の好きな位置に立っているので、番号の立ち位置は見た目に出ません。番号に戻すには layout_update で "place":null、${back}`;
    }
    return undefined;
  }

  editFurniture(ow: Owner, shop: Shop, body: Record<string,unknown>, g: Game, save: (write: () => void) => void) {
    const now = g.now;
    const cur = this.room(ow.som);
    if (!Number.isSafeInteger(body.if_rev)) throw new GameError('家具操作には現在の if_rev が必要です');
    if (body.if_rev !== cur.rev) return {conflict:true, room:this.data(ow,now)};
    const plan = body.action === 'contribute' || body.action === 'upgrade'
      ? planUpgrade(this.store,ow.som,body,shop,g) : planFurniture(this.store,ow.som,body,shop,g);
    if (!plan) return {conflict:false, room:this.data(ow,now)};
    const recent = this.recentWrites(ow.som,now);
    if (recent.length >= HOME_WRITES_PER_HOUR) return {limited:Math.max(1,recent[0]+3600-now)};
    const write = () => {
      if (!this.store.saveHomeRoom(cur,now,cur.rev)) throw new GameError('部屋が更新されました。読み直してください');
      plan.write();
      // 自由配置で見せているあいだの枠への配置は、見た目に出ないので数えない
      if (body.action === 'place' && !(this.freeLayout && this.store.homeLayout(ow.som)?.mode === 'free')) this.store.markDecorated(ow.som,now);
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
