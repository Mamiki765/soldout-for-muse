// SOLD OUT for Muse — 部屋の初期配置 (全員集合絵のドット＝ロット 000000) を入れる (2.0.0-alpha)。
// フォルダの som0002.webp (店主 96×96) と som0002-partner.webp (相棒 48×48 か 96×96) を読む。
// すでに初期配置がある店は飛ばす。本人が投稿したドット絵には触らない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OwnerHub } from '../api/owners.js';

export interface SeedResult {
  added: string[];
  exists: string[];
  noOwner: string[];
  bad: { file: string; error: string }[];
  ignored: string[];
}

export async function importHomeSeeds(owners: OwnerHub, dir: string, now: number): Promise<SeedResult> {
  const r: SeedResult = { added: [], exists: [], noOwner: [], bad: [], ignored: [] };
  for (const f of (await readdir(dir)).sort()) {
    const m = /^(som\d{4,})(-partner)?\.webp$/.exec(f);
    if (!m) {
      r.ignored.push(f);
      continue;
    }
    try {
      const res = await owners.importSeed(m[1], m[2] ? 'partner' : 'chara', await readFile(join(dir, f)), now);
      (res === 'added' ? r.added : res === 'exists' ? r.exists : r.noOwner).push(f);
    } catch (e) {
      r.bad.push({ file: f, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return r;
}
