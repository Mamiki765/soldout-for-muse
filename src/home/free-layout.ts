// SOLD OUT for Muse — 部屋の自由配置 (2.19.0)。
// 枠の番号ではなく、床・壁・天板の好きな所に飾り家具と立ち絵を置く。標準の配置 (home_items の slot) とは別に持つので、行き来しても両方残る。
// 範囲の判定・重なりの警告・前後の順番は kit/home-editor.js (キット・観戦画面と同じファイル) が決める。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import footprints from './footprints.json' with { type: 'json' };
import { GameError } from '../engine/game.js';

/** [手前の角の x, y (絵の左上から), 右下へ向かう軸の長さ, 左下へ向かう軸の長さ] */
export type Foot = [number, number, number, number];
export type Place =
  | { on: 'floor' | 'wall'; x: number; y: number; direction?: 'across' }
  | { on: 'top'; parent: string; dx: number; dy: number; direction?: 'across' };
export type Places = Record<string, Place | null>;
export interface Point { x: number; y: number }
export interface FreeDesign {
  name: string;
  mount: string;
  size: number[];
  feet: number[];
  url: string;
  across_url: string | null;
  foot: Foot;
  foot_across?: Foot;
  top?: Foot;
  top_across?: Foot;
}
export interface FreePerson extends Point { [k: string]: unknown; name?: string | null; url: string | null; size: number[]; feet: number[] }
export type People = Partial<Record<'chara' | 'partner', FreePerson>>;
export interface LayoutWarning { id: string; with: string | null; kind: 'edge' | 'overlap'; text: string }
export interface FreeLayer { id: string; name: string; url: string; size: number[]; feet: number[]; x: number; y: number; depth: number; person?: true }

interface Geometry {
  FLOOR: { u: number; v: number };
  FIXED: Record<string, { name: string; x: number; y: number; size: [number, number]; foot: Foot }>;
  FIXED_TOPS: Record<string, { x: number; y: number; u: number; v: number }>;
  toXY(u: number, v: number): [number, number];
  problem(designs: Record<string, FreeDesign>, places: Places, id: string): string | null;
  floorProblem(x: number, y: number): string | null;
  warnings(designs: Record<string, FreeDesign>, places: Places, people?: People): LayoutWarning[];
  turnTop(places: Places, parent: string, skip?: (id: string) => boolean): void;
  merge(base: Record<string, unknown>, mine: Record<string, unknown>, theirs: Record<string, unknown>): { places: Record<string, unknown>; clash: string[] };
  compose(designs: Record<string, FreeDesign>, places: Places, people?: People, fixedUrl?: (id: string) => string): FreeLayer[];
}

/** 部屋の計算と編集画面 (リポジトリの kit/。dist/src/home から3つ上) */
export const EDITOR_FILE = fileURLToPath(new URL('../../../kit/home-editor.js', import.meta.url));
runInThisContext(readFileSync(EDITOR_FILE, 'utf8'), { filename: EDITOR_FILE });
export const geometry = (globalThis as unknown as { HomeLayout: Geometry }).HomeLayout;

/** 固定家具の切り抜き (今の部屋の絵から抜いたもの。後ろに置いた家具を隠す) */
export const frontFile = (id: string) => (id === 'sofa' ? 'sofa-front.png' : `fixed-front/${id}.png`);
export const FRONT_FILES = Object.keys(geometry.FIXED).map(frontFile);

/** 天板のある飾り家具: [足もとの点から天板の中心までの x, y, 右下へ向かう軸の広さ, 左下へ向かう軸の広さ] */
const TOPS: Record<string, { along: Foot; across?: Foot }> = {
  'coffee-table': { along: [0, -23, 35, 13], across: [0, -23, 13, 35] },
  'side-table': { along: [0, -24, 13, 10] },
  'stone-bench': { along: [0, -22, 14, 20], across: [0, -22, 20, 14] },
  'nordic-cabinet': { along: [-12, -60, 34, 17] },
  'display-case': { along: [-1, -45, 17, 9] },
};

export function shapeOf(id: string): Pick<FreeDesign, 'foot' | 'foot_across' | 'top' | 'top_across'> {
  const f = (footprints as unknown as Record<string, { along: Foot; across?: Foot }>)[id];
  const t = TOPS[id];
  return {
    foot: f?.along ?? [0, 0, 0, 0],
    ...(f?.across ? { foot_across: f.across } : {}),
    ...(t ? { top: t.along } : {}),
    ...(t?.across ? { top_across: t.across } : {}),
  };
}

/** 保存する形。形を変えるときは v を上げて、前の形も読めるようにする */
export interface SavedLayout { v: 1; places: Record<string, Place>; people: { chara?: Point; partner?: Point } }

export function readSaved(json: string): SavedLayout {
  const s = JSON.parse(json) as SavedLayout;
  if (s.v !== 1) throw new Error(`自由配置の形 v${String(s.v)} は読めません`);
  return s;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 送られた置き場所から、決まった欄だけを取り出す (値の判定は geometry.problem) */
function parsePlace(raw: Record<string, unknown>, before: Place | null): Place {
  const direction = raw.direction ?? before?.direction ?? 'along';
  const turn = direction === 'along' ? {} : { direction: direction as 'across' };
  if (raw.on === 'top') {
    if (typeof raw.parent !== 'string') throw new GameError('天板に置くときは parent に台の id を書いてください (帳簿机は desk、鏡台は vanity)');
    return { on: 'top', parent: raw.parent, dx: (raw.dx ?? 0) as number, dy: (raw.dy ?? 0) as number, ...turn };
  }
  if (raw.on !== 'floor' && raw.on !== 'wall') throw new GameError('place の on は floor (床)・wall (右の壁)・top (天板) のどれかです。しまうときは "place":null');
  return { on: raw.on, x: raw.x as number, y: raw.y as number, ...turn };
}

/**
 * まとめて置く。全部を当てはめてから確かめ、1つでも決まりに合わなければ何も変えない。
 * 台をしまうと上の小物も一緒にしまい、stored に入れて返す
 */
export function applyChanges(saved: SavedLayout, designs: Record<string, FreeDesign>, raw: unknown): { next: SavedLayout; stored: string[] } {
  if (!Array.isArray(raw) || !raw.length) throw new GameError('changes に [{"id":"coffee-table","place":{"on":"floor","x":375,"y":290}}] のように、動かすものを並べてください');
  const next = structuredClone(saved);
  const touched = new Set<string>();
  for (const c of raw as unknown[]) {
    if (!isObject(c) || typeof c.id !== 'string') throw new GameError('changes のそれぞれに id を書いてください');
    const { id, place } = c;
    if (touched.has(id)) throw new GameError(`${id} が changes に2回あります`);
    touched.add(id);
    if (place !== null && !isObject(place)) throw new GameError(`${id}: place に置き場所か null (しまう) を書いてください`);
    if (id === 'chara' || id === 'partner') {
      if (place === null) { delete next.people[id]; continue; }
      const { x, y } = place;
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new GameError(`${id}: x・y は整数で書いてください`);
      const why = geometry.floorProblem(x as number, y as number);
      if (why) throw new GameError(`${id}: ${why}`);
      next.people[id] = { x: x as number, y: y as number };
      continue;
    }
    if (!Object.hasOwn(designs, id)) throw new GameError(`${id} は置けません (持っていないか、製作中の家具です)`);
    if (place === null) delete next.places[id];
    else next.places[id] = parsePlace(place, next.places[id] ?? null);
  }
  // 向きを変えた台の小物は台に合わせて移す (編集画面と同じ計算)。一緒に置き場所を書いた小物は、書いたとおり
  for (const id of touched) {
    const was = saved.places[id], is = next.places[id];
    if (was?.on === 'floor' && is?.on === 'floor' && was.direction !== is.direction) geometry.turnTop(next.places, id, (k) => touched.has(k));
  }
  const stored: string[] = [];
  for (const [id, p] of Object.entries(next.places)) {
    // 台が無くなった小物。自分で動かした物でなければ、台と一緒にしまう
    if (p.on === 'top' && !touched.has(id) && touched.has(p.parent) && !next.places[p.parent] && !Object.hasOwn(geometry.FIXED_TOPS, p.parent)) {
      delete next.places[id];
      stored.push(id);
    }
  }
  // 動かした物と、動かした台 (向きを変えた台も) に乗っている物を確かめる
  for (const [id, p] of Object.entries(next.places)) {
    if (!touched.has(id) && !(p.on === 'top' && touched.has(p.parent))) continue;
    const why = geometry.problem(designs, next.places, id);
    if (why) throw new GameError(`${designs[id]?.name ?? id} (${id}): ${why}`);
  }
  return { next, stored };
}
