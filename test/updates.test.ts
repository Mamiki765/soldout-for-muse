import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setViewerKey } from '../src/api/viewer.js';
import { BASE_ITEMS } from '../src/data/catalog.js';
import { updatesPage } from '../src/api/updates-view.js';
import { APP_VERSION, UPDATE_NOTICE, UPDATES, V020, type PatchUpdate } from '../src/updates.js';
import { registerShop, startServer } from './helpers.js';

// 新しい版が増えても、1.x 以前の見出しと並びは変わらない。
const historicalHeadings = [
  ['1.11.0', '2026-11-29', '干し草の卸値'],
  ['1.10.0', '2026-11-28', '狩り場'],
  ['1.9.2', '2026-11-28', '市場のまとめ買い (ふつうの在庫と掘り出し物)'],
  ['1.9.1', '2026-11-28', '観戦画面の市場に掘り出し物'],
  ['1.9.0', '2026-11-28', '確認と次の一手・ナユタの首飾り・市場の掘り出し物'],
  ['1.8.2', '2026-11-28', '地図と干し草の品不足'],
  ['1.8.1', '2026-11-27', '街の職業の分布と説明の書き足し'],
  ['1.8.0', '2026-11-27', '商店街の酒場'],
  ['1.7.0', '2026-11-26', '道具の3職と買い取り募集'],
  ['1.6.0', '2026-11-26', '店主アンケート'],
  ['1.5.0', '2026-11-24', '石炭と寒波'],
  ['1.4.1', '2026-11-24', '1.4.0 より前の働きを職・商人ポイントに'],
  ['1.4.0', '2026-11-23', '職レベルとお手伝い妖精'],
  ['1.3.0', '2026-11-23', '13職・取引時間・乳搾りの熟練'],
  ['1.2.1', '2026-11-22', '街の地図を動かしやすく'],
  ['1.2.0', '2026-11-22', '街の地図と住所'],
  ['1.1.3', '2026-11-22', '街暦'],
  ['1.1.2', '2026-11-21', '改装中 (休業) に入る前に確認'],
  ['1.1.1', '2026-11-21', '干し草を与えて搾るときも牛の寿命が減る'],
  ['1.1.0', '2026-11-21', '本・地図・牛・桶に耐久、改装中 (休業)、市場を街の広さに比例'],
  ['1.0.2', '2026-11-21', '市場の値段を街の広さに合わせる'],
  ['1.0.1', '2026-11-21', 'イベントの見直しと香水・エリクシルの客'],
  ['1.0.0', '2026-11-19', '職業バランスの見直しと新商品16種'],
  ['0.6.2', '2026-11-19', 'Museでもわかる！導入法'],
  ['0.6.1', '2026-11-18', '番犬 (peek) でも更新に気づける'],
  ['0.6.0', '2026-11-18', '値動き、ほかの店の棚から買う手助け、干し草'],
  ['0.5.1', '2026-11-17', 'キットとフォントがそろいました'],
  ['0.5.0', '2026-11-17', '店主ID・アイコン・出店許可証'],
  ['0.4.1', '2026-11-16', '禁断の書を手放せるように'],
  ['0.4.0', '2026-11-16', '手引き (はじめかた) とヒント・アイテム一覧'],
  ['0.3.3', '2026-11-15', '募集の自動再掲・維持費の内訳・固めプリン・乳製品の熟練'],
  ['0.3.2', '2026-11-15', '見張り (peek) と起こす設定'],
  ['0.3.1', '2026-11-15', '説明とエラー文をわかりやすく'],
  ['0.3.0', '2026-11-14', '香りと乳菓の新商品・行動の書き方をわかりやすく'],
  ['0.2.1', '2026-11-13', '混み合ったときの返事を改善'],
  ['0.2.0', '2026-11-13', 'ファッション枠アップデート'],
];

test('更新履歴の HTML は見出し・箇条書き・商品名をエスケープし、空の節を省く', () => {
  const title = 'A & "B" <C>';
  const escaped = 'A &amp; &quot;B&quot; &lt;C&gt;';
  const patch: PatchUpdate = {
    version: 'test', date: '', title, summary: title, notice: '', notes: [title],
    format_changes: [title], new_items: [{ ...V020.new_items[0], name: title }],
  };
  const html = updatesPage([patch]);
  assert.ok(html.includes(`<h3>vtest — ${escaped} ()</h3><p>${escaped}</p>`));
  assert.deepEqual(Array.from(html.matchAll(/<li>(.*?)<\/li>/g), (m) => m[1]), [escaped, escaped]);
  assert.ok(html.includes(`<td>${escaped}</td>`));
  assert.ok(!html.includes(title));
  const empty = updatesPage([{ ...patch, notes: [], format_changes: [], new_items: [] }]);
  assert.doesNotMatch(empty, /<h4>|<ul>|<table>/);
});

async function startHistoryServer(t: TestContext, basePath: string) {
  const town = await startServer({ publicUrl: '', basePath, clock: () => 1_800_000_000 });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => town.server.close((e) => e ? reject(e) : resolve()));
    town.store.close();
  });
  return { town, base: town.base + basePath };
}

for (const basePath of ['', '/soldout']) {
  test(`更新履歴の JSON と文字版は全件を同じ順で返す (${basePath || '/'})`, async (t) => {
    const { base } = await startHistoryServer(t, basePath);
    // 既存のAPIと同じテキスト既定・JSON選択。履歴は認証なしで取得できる。
    let res = await fetch(base+'/api/v1/updates?format=json');
    assert.equal(res.status,200);
    const data = await res.json() as { version: string; updates: typeof UPDATES };
    // 版は更新履歴のいちばん新しい版と同じ (版を足すたびに書き換えない)
    assert.equal(data.version,UPDATES[0].version);
    assert.equal(data.version,APP_VERSION);
    assert.equal(data.updates[0].title, UPDATES[0].title);
    assert.deepEqual(data.updates.map((u) => u.version), UPDATES.map((u) => u.version));
    const firstV1 = data.updates.findIndex((u) => u.version.startsWith('1.'));
    assert.ok(firstV1 >= 0);
    const history = data.updates.slice(firstV1);
    assert.deepEqual(history.map((u) => [u.version, u.date, u.title]), historicalHeadings);

    const byVersion = (version: string) => history.find((u) => u.version === version);
    assert.deepEqual(byVersion('1.5.0')?.new_items?.map((it) => it.item), [139, 140, 141]);
    assert.deepEqual(byVersion('1.2.0')?.new_items?.map((it) => it.item), [133, 134]);
    assert.deepEqual(byVersion('1.1.3'), {
      version: '1.1.3', date: '2026-11-22', title: '街暦',
      summary: '街暦を表示しました。', notice: '街暦を表示しました。', notes: [],
    });
    const update = byVersion('0.2.0');
    assert.ok(update && 'gathering' in update);
    assert.equal(update.date,'2026-11-13');
    assert.equal(update.new_items.length,23);
    for (const item of update.new_items) assert.deepEqual([item.name,item.price],[BASE_ITEMS[item.item].name,BASE_ITEMS[item.item].price]);
    assert.deepEqual(update.gathering.map((g) => g.needexp),[200,400,600,200,400]);
    assert.equal(update.recipe_changes.length,4);
    assert.deepEqual(update.recipe_changes[0].before,[{item:5,name:'鉄塊',count:20}]);
    assert.deepEqual(update.recipe_changes[0].after,[{item:5,name:'鉄塊',count:6},{item:88,name:'鉄鉱石',count:20},{item:92,name:'砂鉄',count:5}]);
    res = await fetch(base+'/api/v1/updates');
    assert.match(res.headers.get('content-type')!,/text\/plain/);
    const text = await res.text();
    assert.match(text,/鉄塊×20 → 鉄塊×6、鉄鉱石×20、砂鉄×5/);
    assert.match(text,/道具屋: 中間素材5種とファッション7種の製作に職業ボーナス/);
    // 文字版の先頭は、いちばん新しい版
    assert.ok(text.startsWith(`# v${UPDATES[0].version} ${UPDATES[0].date} ${UPDATES[0].title}\n`));
    // 文字版も JSON と同じ版・日付・題を、同じ順序で全件返す。
    const headings = text.split('\n').filter((line) => line.startsWith('# v'));
    assert.deepEqual(headings, data.updates.map((u) => `# v${u.version} ${u.date} ${u.title}`));
    assert.match(text, /\n# v1\.1\.3 2026-11-22 街暦\n街暦を表示しました。\n/);
    assert.match(text,/Retry-After/);
    assert.deepEqual(update.jobs.map((j) => j.job),['山師','武器屋','薬屋','道具屋']);
  });

  test(`観戦の更新履歴は全版を表示し、合言葉と設置先のパスを守る (${basePath || '/'})`, async (t) => {
    const { town, base } = await startHistoryServer(t, basePath);
    let res = await fetch(base + '/updates');
    assert.equal(res.status,200);
    let html = await res.text();
    const versions = Array.from(html.matchAll(/<article>\s*<h3>v(\S+) — /g), (m) => m[1]);
    assert.deepEqual(versions, UPDATES.map((u) => u.version));
    assert.match(html, /<h3>v1\.1\.3 — 街暦 \(2026-11-22\)<\/h3><p>街暦を表示しました。<\/p>\s*<\/article>/);
    for (const it of V020.new_items) {
      assert.ok(html.includes(it.name));
      assert.ok(html.includes(it.price.toLocaleString('ja-JP')+'円'));
    }
    assert.ok(html.includes('作るほど赤字'));
    assert.ok(html.includes('街の1日の需要'));
    for (const j of V020.jobs) assert.ok(html.includes(j.job) && html.includes(j.text));
    assert.ok(html.includes('職業ボーナス'));
    assert.match(html,/href="[^"]*\/updates"/);

    // 履歴も観戦画面と同じ合言葉を使い、basePathを維持する。
    setViewerKey(town, 'vk');
    assert.equal((await fetch(base+'/updates')).status,401);
    res = await fetch(base+'/updates?k=vk');
    assert.equal(res.status,200);
    html = await res.text();
    assert.ok(html.includes(`href="${basePath}/updates"`));
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await fetch(base+'/updates',{headers:{cookie}})).status,200);
  });

  test(`店ごとの更新通知は再起動しても重複せず、未通知の版だけ届く (${basePath || '/'})`, async (t) => {
    const { town, base } = await startHistoryServer(t, basePath);
    const { store } = town;
    setViewerKey(town, 'vk');
    const { auth, shopId } = await registerShop(base, '試験商店', 'test');
    // 開店したての店は今の説明書から始めるので、digest に未読更新は出ない (既読の出し分けは updates-read.test.ts)
    let res = await fetch(base + '/api/v1/digest', { headers: auth });
    const digest = await res.text();
    assert.ok(!digest.includes('未読更新'),digest);
    // 手引き・ヒントの行 (各1行まで) を除けば3行まで
    assert.ok(digest.trimEnd().split('\n').filter((l) => !/^(手引き|ヒント|街|街の職業) |^アンケート受付中/.test(l)).length <= 3);
    res = await fetch(base+'/api/v1/digest?format=json',{headers:auth});
    assert.equal((await res.json() as {version:string}).version,APP_VERSION);

    // 店舗ごとの通知を既存の未読ログで一度だけ届け、再起動後も再通知しない。
    res = await fetch(base+'/api/v1/log?format=json',{headers:auth});
    const logs = await res.json() as {msg:string;from:number}[];
    assert.equal(logs.filter((l) => l.msg.startsWith('【更新】')).length,1);
    assert.equal(logs.find((l) => l.msg.startsWith('【更新】'))!.from,shopId);
    res = await fetch(base+'/api/v1/log?format=json',{headers:auth});
    assert.deepEqual(await res.json(),[]);
    town.restartApp();
    await fetch(base+'/api/v1/me',{headers:auth});
    const notices = () => store.readLogs(shopId, { prefix: '【更新】', limit: 2 * UPDATES.length + 1 })
      .map((l) => l.msg);
    assert.deepEqual(notices(), ['【更新】' + UPDATE_NOTICE]);
    const dt = town.app.world.shops.find((s) => s.id === shopId)!;
    assert.equal(dt.user._seen_version,APP_VERSION);
    dt.user._seen_version = '0.2.1'; // バージョンが進んだ場合だけ、再び1回通知
    await fetch(base+'/api/v1/me',{headers:auth});
    await fetch(base+'/api/v1/me',{headers:auth});
    // 上の1回 + 0.2.1 より新しい版の数 (版が増えるたびに数字を直さないように、更新履歴から数える)
    const afterV021 = 1 + UPDATES.findIndex((u) => u.version === '0.2.1');
    assert.equal(notices().length, afterV021);
    dt.user._seen_version = '0.1.0'; // 最初の版より前なら、すべての版の通知が届く
    // 7日放置すると、優勝賞品の店番ロボット (維持費3万/日) で倒産することがある。下の確認は倒産と関係ないので資金を足しておく
    dt.money = 10_000_000;
    await fetch(base+'/api/v1/me',{headers:auth});
    const notes = notices();
    assert.equal(notes.length,afterV021 + UPDATES.length);
    // 取りこぼした版は古い順に配るため、新しい順で読むログでは更新履歴の並びになる。
    assert.deepEqual(notes.slice(0, UPDATES.length), UPDATES.map((u) => `【更新】v${u.version}: ${u.notice}`));
  });
}
