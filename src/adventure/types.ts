export type Pillar = 'cope' | 'attack' | 'guard' | 'heal';
export type Vec4 = [number, number, number, number];
export type ArtifactSlot = 'art1' | 'art2' | 'art3' | 'art4';
export interface Tactic {
  when: 'opening' | 'danger' | 'charged' | 'always';
  action: 'attack' | 'guard' | 'potion';
}
export type Slot = ArtifactSlot | 'weapon' | 'armor' | 'shield' | 'acc1' | 'acc2' | 'acc3' | 'acc4';
export type Line = 'phys' | 'magic';
export type Rarity = 'normal' | 'magic' | 'rare' | 'legend';
export type Stock = Record<number, number>;
export interface Supplies {
  potion: Stock;
  ether: Stock;
  food: Stock;
}
export type GearRef = { kind: 'shop'; itemNo: number; dur: number; lootId: number }
  | { kind: 'loot'; lootId: number };

export interface AdvChar {
  shopId: number;
  lv: number;
  exp: number;
  stance: 1 | 2;
  travelerLine: Line;
  solo: boolean;
  retreat: number;
  scout?: boolean;
  tactics?: Tactic[];
  gear: Partial<Record<Slot, GearRef>>;
  supplies: Supplies;
  // 在庫が満杯なら、返せる次の支度までここで預かる。
  carried: Stock;
  materials?: Stock;
  preparedSlot?: number;
  deepest: number;
  fame: number;
  dives: number;
  metCount: Record<number, number>;
}
export interface LootItem {
  id: number;
  ownerShop: number;
  origin: 'shop' | 'dungeon';
  baseItemNo: number;
  rarity: Rarity;
  affixes: { key: string; value: number }[];
  legendKey?: string;
  dur: number;
  used: boolean;
  finder: string;
  foundAt: number;
  floor: number;
  layer: string;
  state: 'bag' | 'equipped' | 'listed' | 'sold' | 'gone';
}
export interface PersonalRun {
  previousBest: number;
  gear: Partial<Record<Slot,string>>;
}
export interface SpiritChange {
  line: number;
  before: number;
  after: number;
}
export interface RunRecord {
  slot: number;
  at: number;
  floor: number;
  layer: string;
  party: { id: number; name: string }[];
  lines: string[];
  spirit?: { max: number; changes: SpiritChange[] };
  rewards: { shopId: number; coins: number; service?: number; exp: number; loot: number[]; materials: Stock }[];
}
export function emptySupplies(): Supplies {
  return { potion: {}, ether: {}, food: {} };
}
export function newChar(shopId: number): AdvChar {
  return { shopId, lv: 1, exp: 0, stance: 1, travelerLine: 'phys', solo: false, retreat: 0,
    scout:false, tactics:[], gear: {}, supplies: emptySupplies(), carried: {}, deepest: 0, fame: 0, dives: 0, metCount: {} };
}
