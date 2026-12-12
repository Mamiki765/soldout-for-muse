import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import rules from '../src/data/adventure.json' with { type: 'json' };
import { dive, type Explorer } from '../src/adventure/dive.js';
import { formParties, partyPower } from '../src/adventure/party.js';
import { departure } from '../src/adventure/schedule.js';
import { AdventureStore } from '../src/adventure/store.js';
import { emptySupplies, type Vec4 } from '../src/adventure/types.js';
import { seededRng } from '../src/engine/rng.js';

function member(id: number, power: Vec4): Explorer {
  return { id, power, name: String(id), job: '', magic: false, solo: false,
    fame: 0, retreat: 0, supplies: emptySupplies(), special: {} };
}
test('同じ区切りの結果を再現でき、単独でも進み、余力が尽きると打ち切り前に戻る', () => {
  const party = [member(1, [1,1,1,1])];
  const result = dive(party, seededRng(18));
  assert.deepEqual(result, dive(party, seededRng(18)));
  assert.ok(result.floor > rules.dive.start_floor && result.floor < rules.dive.safety_floor_cap);
  assert.ok(rules.names.fairy.includes(result.lines.at(-1)!));
});
test('4本の柱の得意分野が別々の組は、同じ柱の4人より平均で深く潜る', () => {
  const roles: Vec4[] = [[5,1,1,1],[1,5,1,1],[1,1,5,1],[1,1,1,5]];
  const mixed = roles.map((v,i) => member(i+1,v));
  const same = mixed.map(m => ({ ...m, power: roles[0] }));
  const average = (p: Explorer[]) => Array.from({length: 400}, (_,s) => dive(p,seededRng(s)).floor)
    .reduce((a,b) => a+b) / 400;
  assert.ok(average(mixed) > average(same));
  assert.ok(average(mixed.map(m => ({ ...m, power: m.power.map(x => x*10) as Vec4 }))) < average(mixed)*10);
});
test('単独の設定・定員を守り、入力順が変わっても組み合わせが再現できる', () => {
  const group = Array.from({length: 17}, (_,i) => member(i+1,[2,2,2,2]));
  group[2].solo = true;
  const parties = formParties(group, seededRng(1));
  assert.deepEqual(parties, formParties([...group].reverse(), seededRng(1)));
  assert.equal(parties.flat().length, new Set(parties.flat()).size);
  assert.equal(parties.flat().length, group.length);
  assert.equal(parties.find(p => p.includes(group[2]))?.length, 1);
  assert.ok(parties.every(p => p.length <= rules.party.max));
  assert.deepEqual(partyPower([group[0].power]), group[0].power);
});
test('JSTの全出発境界で一度だけ進み、次の境界を返す', () => {
  const midnight = Date.parse('2026-12-10T00:00:00+09:00') / 1000;
  for (const h of rules.schedule.dive_hours_jst) {
    const t = midnight + h*3600;
    assert.equal(departure(t-1).next, t);
    assert.equal(departure(t).slot, departure(t-1).slot+1);
    assert.equal(departure(t).slot, departure(departure(t).next-1).slot);
  }
});
test('区切りと冒険記録は同じトランザクションで戻り、履歴は参加者と保存期限に限る', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new AdventureStore(db);
    db.exec('BEGIN');
    assert.ok(store.advance('last_slot', 7));
    db.exec('ROLLBACK');
    assert.equal(store.last('last_slot'), undefined);
    assert.ok(store.advance('last_slot', 9));
    assert.equal(store.advance('last_slot', 9), false);
    assert.equal(store.advance('last_slot', 8), false);
    const now = 1000;
    const id = store.addRun({ slot: 9, at: now, floor: 3, layer: 'mine', lines: ['test'],
      party: [{id: 12, name: '仲間'}], rewards: [] });
    assert.equal(store.runs(2, now, id).length, 0);
    assert.equal(store.runs(12, now, id).length, 1);
    const expiry = now + rules.schedule.keep_days * 86400 + 1;
    assert.equal(store.runs(12, expiry).length, 0);
    store.sweep(expiry);
    assert.equal(store.runs(12, now).length, 0);
  } finally {
    db.close();
  }
});

test('装飾品に関係なく薬は失敗時に、エーテルは通過階数に応じて消費する', () => {
  const m = member(1,[10,10,10,10]);
  m.magic = true;
  const potion = +Object.keys(rules.supplies.potion.items)[0];
  const [etherKey,effect] = Object.entries(rules.supplies.ether.items)[0];
  const ether = +etherKey;
  m.supplies.potion[potion] = 3;
  m.supplies.ether[ether] = 20;
  const {floor,remaining} = dive([m],seededRng(15));
  assert.ok(remaining[0].potion[potion] < m.supplies.potion[potion]);
  const need = Math.floor(floor/rules.supplies.ether.floors_per);
  assert.ok(need > 0);
  assert.equal(remaining[0].ether[ether],m.supplies.ether[ether]-Math.ceil(need/effect));
});
