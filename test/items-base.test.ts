// 品のデータの土台 (2.0.2 から)。items.json は土台 tools/items-base-2.0.1.json に 2.0.2 以降の差分を重ねて作る。
// 土台は、原作の定義に 2.0.1 までの差分 (記録) を重ねたものと1バイトも違わないこと。
// (items.json が tools/dump-items.pl の出力と同じことは fashion.test.ts が確かめる)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

test('土台 items-base-2.0.1.json は、原作＋2.0.1 までの記録から作り直したものと同じ (記録や土台を書き換えていない)', () => {
  const replay = execFileSync('perl', ['tools/replay-items-2.0.1.pl', 'normal'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(replay, readFileSync('tools/items-base-2.0.1.json', 'utf8'));
});
