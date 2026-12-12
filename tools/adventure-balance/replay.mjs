import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { dive } from '../../dist/src/adventure/dive.js';
import { jobs } from '../../dist/src/adventure/data.js';
import { emptySupplies } from '../../dist/src/adventure/types.js';

import rules from '../../dist/src/data/adventure.json' with { type: 'json' };

// Python の採用模型には層の偏り・素通りがない。照合用の子プロセス内だけ合わせる。
for (const layer of rules.layers) layer.weights.fill(1);
rules.dive.skip_ratio = Infinity;
const dir = process.argv[2];
const trial = JSON.parse(readFileSync(join(dir,'case.json'),'utf8'));
const draws = readFileSync(join(dir,'draws.bin'));
let offset = 0;
const rng = { next() { const n=draws.readDoubleLE(offset); offset+=8; return n; } };
const group = trial.jobs.map((job,id) => ({ id,job,name:job,power:jobs[job].base.map(n=>n*trial.gear),
  magic:false,special:{},supplies:emptySupplies(),solo:false,fame:0,retreat:0 }));
const actual = trial.expected.map(() => dive(group,rng).floor);
assert.deepEqual(actual,trial.expected);
assert.equal(offset,draws.length);
actual.sort((a,b)=>a-b);
const mean = actual.reduce((a,b)=>a+b)/actual.length;
console.log([trial.jobs.join('+'),'×'+trial.gear,mean.toFixed(1),actual[400],actual[3600],actual.length].join('\t'));
