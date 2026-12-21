// 店主アンケート (1.6.0): 一覧・問い・答える (お礼は初回だけ)・答え直し・digest の案内・締切・合鍵・管理用の集計
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newToken, sha256, Store } from '../src/store.js';
import { normalizeAnswers, SURVEY_2026_12_BALANCE, SURVEY_2026_12_FEATURES, SURVEY_2026_12_PLAY, SURVEYS, SurveyInputError, type Survey } from '../src/surveys.js';
import { OPEN_ENDED_CLOSES_AT, openSurveys, surveyWindow } from '../src/api/survey-views.js';
import { startServer, registerVia, fakePartyVerifier } from './helpers.js';

const CIG = 132;
const ID = SURVEY_2026_12_BALANCE.id;
const BALANCE_LINE = /アンケート受付中「次の調整についての意見募集」/;
const FEATURES_LINE = /アンケート受付中「使っている機能と、ほしいもののアンケート」/;

async function start(clock: () => number, store = new Store(':memory:')) {
  const admin = newToken('sa_');
  const s = await startServer({ clock, store, prepare: (st) => st.setSetting('admin_token_hash', sha256(admin)) });
  return { ...s, admin };
}

const full = { q1: 'a', q2: 'b', q3: 'c', q4: 'd', q5: 'a', q6: '道具の3職は\n新しい品がほしい' };

test('アンケートの文面: 答えないと送れない選ぶ問いには「異論なし」か「特になし」があり (任意の問いは空欄で答えられる)、金額 (円) を書かない', () => {
  for (const s of SURVEYS) {
    for (const q of s.questions) {
      if (q.kind !== 'text' && q.required) assert.ok(q.choices!.some((c) => /^(異論なし|特になし)/.test(c.label)), `${s.id} ${q.id}`);
      assert.doesNotMatch([q.title, q.body ?? '', ...(q.choices ?? []).map((c) => c.label)].join(''), /円|万円/, `${s.id} ${q.id}`);
      assert.equal(new Set((q.choices ?? []).map((c) => c.key)).size, (q.choices ?? []).length);
    }
    assert.equal(new Set(s.questions.map((q) => q.id)).size, s.questions.length);
    assert.match(s.intro, /マスター/);
  }
});

test('答えの確かめ: 記号でも文面でも選べ、足りない・知らない・長すぎるは理由つきで断る', () => {
  const s = SURVEY_2026_12_BALANCE;
  assert.deepEqual(normalizeAnswers(s, { ...full, q1: '異論なし', q6: '  ' }), { q1: 'a', q2: 'b', q3: 'c', q4: 'd', q5: 'a' });
  assert.throws(() => normalizeAnswers(s, { q1: 'a' }), (e) => e instanceof SurveyInputError && /q2, q3, q4, q5/.test(e.message));
  assert.throws(() => normalizeAnswers(s, { ...full, q9: 'a' }), /q9/);
  assert.throws(() => normalizeAnswers(s, { ...full, q1: 'z' }), /q1 の選択肢/);
  assert.throws(() => normalizeAnswers(s, { ...full, q1: ['a', 'b'] }), /ひとつ/);
  assert.throws(() => normalizeAnswers(s, { ...full, q6: 'あ'.repeat(501) }), /500文字/);
  assert.throws(() => normalizeAnswers(s, 'a'), /answers/);
});

test('アンケート: 答えるとお礼が1回だけ届き、digest の案内が消え、締切まで答え直せる。管理用で集計できる', async () => {
  let now = 1_800_000_000;
  const { base, server, store, admin } = await start(() => now);
  try {
    const open = async (name: string, shopname: string) => {
      const r = await registerVia(base + '/api/v1/register?format=json', { name, shopname });
      const { token, shop_id } = (await r.json()) as { token: string; shop_id: number };
      return { authorization: 'Bearer ' + token, shop: shop_id };
    };
    const a = await open('koucha', '紅茶と栞');
    const b = await open('aina', 'あいな商店');
    const get = (h: { authorization: string }, path: string) => fetch(base + '/api/v1' + path + (path.includes('?') ? '&' : '?') + 'format=json', { headers: { authorization: h.authorization } });
    const post = (h: { authorization: string }, path: string, body: unknown) =>
      fetch(base + '/api/v1' + path + '?format=json', { method: 'POST', headers: { authorization: h.authorization }, body: JSON.stringify(body) });
    const cigs = async (h: { shop: number }) => store.loadWorld(now).shops.find((x) => x.id === h.shop)!.item[CIG - 1] ?? 0;
    const digestText = async (h: { authorization: string }) => (await fetch(base + '/api/v1/digest', { headers: { authorization: h.authorization } })).text();

    // 一覧と digest の案内
    let list = (await (await get(a, '/surveys')).json()) as { surveys: { id: string; open: boolean; answered: boolean; reward: string }[] };
    assert.deepEqual(list.surveys.map((x) => [x.id, x.open, x.answered]), SURVEYS.map((x) => [x.id, true, false]), '版で出したアンケートは、新しい順にどれも受付中');
    assert.equal(list.surveys.find((x) => x.id === ID)!.reward, 'タイムシガレット（ココア味）4本 (2時間)');
    assert.match(await digestText(a), new RegExp(`アンケート受付中「次の調整についての意見募集」.*GET /api/v1/surveys/${ID}`));

    // 問いの文面
    const detail = await (await fetch(base + `/api/v1/surveys/${ID}`, { headers: { authorization: a.authorization } })).text();
    assert.match(detail, /q1 \[ひとつ選ぶ\] 職レベルを細かく/);
    assert.match(detail, /q6 \[自由記述・任意・500文字まで\]/);
    assert.match(detail, /POST \/api\/v1\/surveys\/2026-12-balance \{"answers":\{"q1":"a"/);
    assert.equal((await get(a, '/surveys/nope')).status, 404);

    // 足りないと 400、何も変わらない
    const before = await cigs(a);
    let r = await post(a, `/surveys/${ID}`, { answers: { q1: 'a' } });
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { error: string }).error, /q2/);
    assert.equal(await cigs(a), before);

    // 初めて答える: お礼4本、出来事にも残る、digest の案内が消える
    r = await post(a, `/surveys/${ID}`, { answers: full });
    assert.equal(r.status, 201);
    assert.deepEqual(((await r.json()) as { reward: unknown }).reward, [{ item: CIG, name: 'タイムシガレット（ココア味）', count: 4 }]);
    assert.equal(await cigs(a), before + 4);
    assert.doesNotMatch(await digestText(a), BALANCE_LINE);
    assert.match(await digestText(a), FEATURES_LINE, 'まだ答えていないほうは出たまま');
    assert.match(await digestText(b), BALANCE_LINE, 'ほかの店にはまだ出る');
    const log = await (await fetch(base + '/api/v1/log?all=1', { headers: { authorization: a.authorization } })).text();
    assert.match(log, /アンケート「次の調整についての意見募集」のお礼にタイムシガレット（ココア味）4本/);

    // 答え直し: お礼は増えない。自分の答えが見える
    r = await post(a, `/surveys/${ID}`, { ...full, q1: 'b' }); // answers で包まなくても受け付ける
    assert.equal(r.status, 200);
    assert.equal(await cigs(a), before + 4);
    const mine = (await (await get(a, `/surveys/${ID}`)).json()) as { answered: boolean; my_answers: Record<string, unknown> };
    assert.equal(mine.answered, true);
    assert.equal(mine.my_answers.q1, 'b');

    // 合鍵では読めるが答えられない
    store.addViewKey(a.shop, 'vk_test_survey', 0, 'fixed');
    const vk = { authorization: 'Bearer vk_test_survey' };
    assert.equal((await get(vk, `/surveys/${ID}`)).status, 200);
    assert.equal((await post(vk, `/surveys/${ID}`, { answers: full })).status, 403);

    // b は「いくつ」でも任意の自由記述を省いて答えられる
    r = await post(b, `/surveys/${ID}`, { answers: { q1: 'a', q2: 'a', q3: 'b', q4: 'a', q5: 'f' } });
    assert.equal(r.status, 201);

    // 管理用の集計
    const adm = { authorization: 'Bearer ' + admin };
    const tally = (await (await get(adm, `/admin/surveys/${ID}`)).json()) as { respondents: number; questions: { id: string; choices?: { key: string; n: number; pct: number }[]; texts?: { text: string }[] }[] };
    assert.equal(tally.respondents, 2);
    const q1 = tally.questions.find((q) => q.id === 'q1')!;
    assert.deepEqual(q1.choices!.filter((c) => c.n).map((c) => [c.key, c.n, c.pct]), [['a', 1, 50], ['b', 1, 50]]);
    assert.deepEqual(tally.questions.find((q) => q.id === 'q6')!.texts!.map((t) => t.text), ['道具の3職は\n新しい品がほしい']);
    const csv = await (await fetch(base + `/api/v1/admin/surveys/${ID}?csv=1`, { headers: adm })).text();
    assert.match(csv, /^﻿?som,shop,job,first_at,updated_at,q1,q2,q3,q4,q5,q6\n/);
    assert.match(csv, /紅茶と栞,.*,b,b,c,d,a,"道具の3職は\n新しい品がほしい"/);
    // 改行を含む答えがあっても、"…" を読める読み方なら 見出し+回答数 の行になる (行数で数えると多くなる)
    const records = (text: string) => {
      let n = 0, quoted = false;
      for (const ch of text.replace(/^\ufeff/, '')) {
        if (ch === '"') quoted = !quoted;
        else if (ch === '\n' && !quoted) n++;
      }
      return n;
    };
    assert.equal(records(csv), tally.respondents + 1);
    assert.ok(csv.split('\n').length - 1 > tally.respondents + 1, '自由記述の改行で、ただの行数は回答数より多くなる');
    assert.match(await (await fetch(base + `/api/v1/admin/surveys/${ID}`, { headers: adm })).text(), /回答2店[\s\S]*行数/);
    assert.equal((await get(a, `/admin/surveys/${ID}`)).status, 403, '店のトークンでは集計を見られない');
    // CSV はキャッシュさせない。式に見える答えは ' を付けて出す
    await post(b, `/surveys/${ID}`, { answers: { q1: 'a', q2: 'a', q3: 'b', q4: 'a', q5: 'f', q6: '=1+1' } });
    const csvRes = await fetch(base + `/api/v1/admin/surveys/${ID}?csv=1`, { headers: adm });
    assert.equal(csvRes.headers.get('cache-control'), 'private, no-store');
    assert.match(await csvRes.text(), /,'=1\+1\n/);

    // 締切: 7日たつと答えられず、digest の案内も出ない
    now += 7 * 86400;
    const c = await open('chai', 'チャイ堂');
    const dg = await digestText(c);
    assert.doesNotMatch(dg, BALANCE_LINE, '締切のあるアンケートは締め切った');
    assert.doesNotMatch(dg, FEATURES_LINE);
    for (const sv of SURVEYS.filter((x) => x.untilNext)) assert.match(dg, new RegExp(`アンケート受付中「${sv.title}」次のアンケートが始まるまで`), '次のアンケートまで受け付けるものは続く');
    assert.equal((await post(c, `/surveys/${ID}`, { answers: full })).status, 409);
    // 管理用で締切を延ばせる
    r = await fetch(base + `/api/v1/admin/surveys/${ID}?format=json`, { method: 'POST', headers: adm, body: JSON.stringify({ days: 2 }) });
    assert.equal(r.status, 200);
    assert.equal((await post(c, `/surveys/${ID}`, { answers: full })).status, 201);
    r = await fetch(base + `/api/v1/admin/surveys/${ID}?format=json`, { method: 'POST', headers: adm, body: JSON.stringify({ close: true }) });
    assert.equal(r.status, 200);
    assert.equal((await post(c, `/surveys/${ID}`, { answers: full })).status, 409, '締めたあとは答え直しもできない');
  } finally {
    server.close();
  }
});

test('アンケートの受付は、その版で初めて起きたときから始まる (再起動しても延びない)', async () => {
  let now = 1_800_000_000;
  const store = new Store(':memory:');
  const s1 = await start(() => now, store);
  s1.server.close();
  now += 6 * 86400;
  const s2 = await start(() => now, store);
  try {
    const adm = { authorization: 'Bearer ' + s2.admin };
    const d = (await (await fetch(s2.base + '/api/v1/admin/surveys?format=json', { headers: adm })).json()) as { surveys: { id: string; opened_at: number; closes_at: number; guaranteed_until: number; open: boolean }[] };
    assert.equal(d.surveys.length, SURVEYS.length);
    for (const x of d.surveys) {
      const sv = SURVEYS.find((y) => y.id === x.id)!;
      assert.equal(x.opened_at, 1_800_000_000, x.id);
      assert.equal(x.guaranteed_until, 1_800_000_000 + sv.days * 86400, x.id);
      // 次のアンケートまで受け付けるもので、次がまだ無ければ締切は決まっていない (日付として読めるよう遠い先の日付)
      assert.equal(x.closes_at, sv.untilNext && SURVEYS[0] === sv ? OPEN_ENDED_CLOSES_AT : 1_800_000_000 + sv.days * 86400, x.id);
      assert.equal(x.open, true, x.id);
    }
  } finally {
    s2.server.close();
  }
});

test('2回目のアンケート: 機能ごとの問いは「使った・知っていた・初めて知った」から1つ、細かい仕様は別の問い。「いくつでも」は並べて選べ、自由記述は省ける', () => {
  const s = SURVEY_2026_12_FEATURES;
  const know = s.questions.filter((q) => q.kind === 'one' && q.choices!.some((c) => c.label === '使ったことがある'));
  assert.ok(know.length > 0);
  for (const q of know) {
    const heads = ['使ったことがある', '知っていた', 'このアンケートで初めて知った', '特になし'];
    assert.equal(q.choices!.length, heads.length, q.id);
    q.choices!.forEach((c, i) => assert.ok(c.label.startsWith(heads[i]), `${q.id} ${c.label}`));
  }
  // 機能を知っていたかと、細かい仕様 (納品のお礼・その味) を知っていたかは、別の問いで聞く
  const spec = s.questions.find((q) => /細かい仕様/.test(q.title))!;
  assert.equal(spec.kind, 'many');
  assert.ok(know.some((q) => /買い取り募集に納品/.test(q.title)));
  const labels = spec.choices!.map((c) => c.label);
  assert.ok(labels.some((l) => /お礼/.test(l) && /1期2本/.test(l)));
  assert.ok(labels.some((l) => /ハッカ味/.test(l) && /ココア味/.test(l)), 'お礼の味が変わったことは、お礼があることとは別の選択肢');

  // 職業を決めていない理由は全店に同じ問いを出し、決めている店の答えを最初に置く (CSV の列がそろう)。なんでも屋も案内する
  const job = s.questions.find((q) => /職業を決めていない/.test(q.title))!;
  assert.equal(job.kind, 'one');
  assert.equal(job.required, true);
  assert.equal(job.choices![0].label, 'すでに職業を決めている');
  assert.match(job.body!, /なんでも屋/);

  const req = s.questions.filter((q) => q.required).map((q) => q.id);
  assert.ok(s.questions.filter((q) => q.kind === 'text').every((q) => !q.required), '自由記述は任意');
  const ans = Object.fromEntries(req.map((id) => [id, 'a']));
  const multi = s.questions.find((q) => q.kind === 'many')!;
  const [k1, k2] = [multi.choices![2].key, multi.choices![1].key];
  const out = normalizeAnswers(s, { ...ans, [multi.id]: [k1, k2, k1] });
  assert.deepEqual(out[multi.id], [k2, k1], '重ねて選んでも1つ、並びは選択肢の順');
  const other = s.questions.filter((q) => q.kind === 'many')[1];
  assert.deepEqual(out[other.id], ['a'], '1つだけでも並びにする');
  assert.throws(() => normalizeAnswers(s, { q1: 'a' }), (e) => e instanceof SurveyInputError && e.message.includes(req.filter((x) => x !== 'q1').join(', ')));
  assert.throws(() => normalizeAnswers(s, { ...ans, [know[0].id]: ['a', 'b'] }), /ひとつ/);
});

test('次のアンケートまで受け付けるアンケート: 最低の日数は必ず受け付け、次のアンケートが始まったら締める', () => {
  const store = new Store(':memory:');
  const play = SURVEY_2026_12_PLAY;
  assert.ok(play.untilNext);
  const t0 = 1_800_000_000;
  const min = t0 + play.days * 86400;
  openSurveys(store, t0, [play]);
  // 次がまだ無いうちは、最低の日数を過ぎても受け付ける
  let w = surveyWindow(store, play, min + 30 * 86400, [play]);
  assert.equal(w.open, true);
  // 締切が決まっていない間も closes_at は日付 (null にしない)。最低の締切より後で、受け付けている今より後
  assert.equal(typeof w.closes_at, 'number');
  assert.equal(w.closes_at, OPEN_ENDED_CLOSES_AT);
  assert.ok(w.closes_at > min + 30 * 86400);
  assert.equal(w.guaranteed_until, min);
  assert.equal(w.until_next, true);

  const next: Survey = { id: 'test-next', title: '次', intro: 'マスター', days: 7, reward: [], questions: [] };
  // 最低の日数のうちに次が始まっても、最低の日数までは締めない
  const early = new Store(':memory:');
  openSurveys(early, t0, [play]);
  openSurveys(early, t0 + 86400, [next, play]);
  w = surveyWindow(early, play, t0 + 2 * 86400, [next, play]);
  assert.equal(w.closes_at, min);
  assert.equal(w.open, true);
  assert.equal(surveyWindow(early, play, min, [next, play]).open, false);
  // 最低の日数を過ぎてから次が始まったら、その時刻で締める
  const late = t0 + 20 * 86400;
  openSurveys(store, late, [next, play]);
  assert.equal(surveyWindow(store, play, late - 1, [next, play]).open, true);
  w = surveyWindow(store, play, late, [next, play]);
  assert.equal(w.open, false);
  assert.equal(w.closes_at, late);
  assert.equal(w.until_next, false);
});

test('3回目のアンケート: どの問いも空欄で送れるが、全部空欄ではお礼だけ受け取れない', () => {
  const s = SURVEY_2026_12_PLAY;
  assert.ok(s.questions.every((q) => !q.required), '全問任意');
  assert.deepEqual(normalizeAnswers(s, { q1: 'b' }), { q1: 'b' });
  assert.deepEqual(normalizeAnswers(s, { q17: 'たのしい', q3: ['c', 'b'] }), { q3: ['b', 'c'], q17: 'たのしい' });
  assert.throws(() => normalizeAnswers(s, {}), (e) => e instanceof SurveyInputError && /1問以上/.test(e.message));
  assert.throws(() => normalizeAnswers(s, { q1: '', q3: [], q17: '  ' }), /1問以上/);
});
