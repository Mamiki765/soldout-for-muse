// SOLD OUT for Muse — 機械が読める API の定義書 (OpenAPI 3.1、2.7.3)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 第2回店主アンケート (エレナ商店) の「API の仕様を機械が読める形 (OpenAPI のような定義書) で」から。
// - 入口の一覧は app.ts の表 (publicRoutes など) からそのまま作る。説明は docs/API.md の同じ入口の行から取る。
// - 返事の中身 (欄の意味・単位) は、いまはアイテム一覧 /items と1品の詳細 /items/{key} だけ書いてある。
//   この2つの JSON に欄を足したら、ここの schemas にも足す (test/openapi.test.ts が、返事にあってここに無い欄を赤にする)。

import { actions as tacticActions,conditions } from '../adventure/guardian.js';
import { slots } from '../adventure/data.js';
import type { RouteMethod } from './routes.js';

export interface OpenApiRoute {
  method: RouteMethod;
  path: string;
  undocumented?: string;
  /** 店のトークンが要るか (public の表の入口は要らない) */
  auth: boolean;
}

type Schema = Record<string, unknown>;

const int = (description: string): Schema => ({ type: 'integer', description });
const num = (description: string): Schema => ({ type: 'number', description });
const str = (description: string): Schema => ({ type: 'string', description });
const bool = (description: string): Schema => ({ type: 'boolean', description });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const arr = (items: Schema, description?: string): Schema => ({ type: 'array', items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, Schema>, required: string[] = [], description?: string): Schema => ({
  type: 'object',
  ...(description ? { description } : {}),
  properties,
  ...(required.length ? { required } : {}),
});

/** 時間はどれも秒 */
const SEC = '秒';

/** 欄の意味と単位。名前は JSON の欄名と同じ */
export const SCHEMAS: Record<string, Schema> = {
  AdvWrite: obj({ ok: bool('成功'), request_id: str('再送用の番号'), replayed: bool('処理済み') },['ok']),
  AdvStock: { type:'object', additionalProperties:int('個数') },
  AdvSupplies: obj({potion:ref('AdvStock'),ether:ref('AdvStock'),food:ref('AdvStock')}),
  AdvItem: obj({ id:int('荷物番号'), ownerShop:int('持ち主の店番号'), origin:str('shop または dungeon'),
    baseItemNo:int('土台の品番'), name:str('表示名'), rarity:str('レア度コード'), rarity_name:str('レア度'),
    affixes:arr(obj({key:str('効果コード'),value:num('倍率の増分')})), legendKey:str('秘宝の固有効果コード'),
    slots:arr(str('装備できる枠の候補')), effects:arr(str('効果と上昇量')), unbreakable:bool('消耗しない装飾品'),
    dur:num('残り耐久（装飾品では無効）'), used:bool('使用済み。装飾品は初装備で出品不可'), finder:str('発見した店主'), foundAt:int('発見日時（Unix秒）'),
    floor:int('発見階'), layer:str('層コード'), state:str('保管状態') }),
  AdvParty: arr(obj({id:int('店番号'),name:str('店名・二つ名')})),
  AdvRunSummary: obj({ id:int('記録番号'),at:int('Unix秒'),floor:int('到達階'),party:ref('AdvParty'),summary:str('この店の要約') }),
  AdvRun: obj({id:int('記録番号'),slot:int('区切り番号'),at:int('Unix秒'),floor:int('到達階'),layer:str('層コード'),
    personal:obj({previousBest:int('出発前の自己最深'),gear:{type:'object',additionalProperties:str('出発時の自店の装備名')}}),
    spirit:obj({max:num('PTの余力上限'),changes:arr(obj({line:int('linesの添字（0始まり）'),before:num('行動前の余力'),after:num('回復を含む行動後の余力')}))}),
    party:ref('AdvParty'),lines:arr(str('記録')),rewards:arr(obj({shopId:int('店番号'),coins:int('手当を含む獲得額'),service:int('獲得額のうち装備手当'),exp:int('経験値'),loot:arr(int('荷物番号')),materials:ref('AdvStock')}))}),
  AdvTactic:obj({when:{enum:conditions},action:{enum:tacticActions}},['when','action']),
  AdvWarehouse:obj({capacity:int('魂の倉庫上限'),count:int('保管と出品中'),reserved:int('入札中'),space:int('空き'),eligible:int('出品可能数'),recommend:bool('出品を推奨')}),
  AdvPrep:obj({kind:str('今回の確認事項'),message:str('案内'),key:{type:['string','null']},budget:int('決算見込みを残した現在の資金'),seconds:int('使用可能秒数'),
    item:int('候補の品番'),missing:int('不足数'),offers:arr(obj({from:int('0は市場'),price:int('単価'),stock:int('在庫'),seconds:int('取引の秒数'),bargain:bool('掘り出し物')}))}),
  Adventure: obj({prep:ref('AdvPrep'),materials:ref('AdvStock'),forecast:obj({key:str('テーマ'),name:str('次回名'),hint:str('対策')}),warehouse:ref('AdvWarehouse'),
    scout:bool('10階まで下見'),tactics:arr(ref('AdvTactic')),shopId:int('店番号'),lv:int('冒険Lv'),exp:int('次のLvまでの現在の経験値'),stance:int('構え'),
    travelerLine:str('旅人の系統'),solo:bool('ソロ'),retreat:int('帰還する余力の割合（%）'),
    gear:{type:'object',additionalProperties:ref('AdvItem')},supplies:ref('AdvSupplies'),carried:ref('AdvStock'),
    deepest:int('最深'),fame:int('名声'),dives:int('出発回数'),metCount:{type:'object',additionalProperties:int('同行回数')},
    job:str('職コード'),role:str('役割名'),stance_name:str('構えの名前'),title:str('二つ名'),
    pillars:{type:'object',additionalProperties:num('柱')},abilities:{type:'object',additionalProperties:num('能力')},
    next_departure:int('次の出発（Unix秒）'),last_run:{type:['string','null']}}),
  AdvBag: obj({materials:ref('AdvStock'),materials_max:int('預かり素材の合計上限'),warehouse:ref('AdvWarehouse'),items:arr(ref('AdvItem')),carried:ref('AdvStock'),space:int('空き枠')}),
  AdvListing: obj({loot_id:int('荷物番号'),seller:int('出品者の店番号'),min_price:int('最低価格（円）'),
    registered_period:int('登録した決算区切り'),opened_period:{type:['integer','null']},state:str('waiting または open'),
    top_bid:int('最高入札額（円、未入札なら0）'),item:ref('AdvItem')}),
  Error: obj(
    {
      ok: { type: 'boolean', const: false },
      error: str('何がだめだったか (日本語の文)'),
      retry_after: int(`429・503 のとき、待つ${SEC}数 (Retry-After ヘッダーと同じ)`),
    },
    ['ok', 'error'],
    '失敗したときの返事 (4xx・5xx)',
  ),
  ItemRef: obj({ item: int('品番'), name: str('名前') }, ['item', 'name']),
  ItemListEntry: {
    description: 'アイテム一覧の1行。隠した品は item・name (？？？)・hidden だけ、予告の品は item・name・teaser だけ',
    oneOf: [
      obj(
        {
          item: int('品番'),
          name: str('名前'),
          type: str('分類 (原料・本・地図など)'),
          price: int('標準価格 (円)。イベントで高騰していても、ここは定義の値'),
          cost: int('維持費 (円、1個を24時間持ったとき)'),
          limit: int('1店が持てる数の上限'),
          from: arr(int('道具の品番'), 'この品番の道具の使い方で手に入る (作り方は /items/{key} の made_by)'),
          market: bool('市場に入ってくる品か'),
          flags: arr(str('陳列不可・他店から購入不可・処分不可'), '注記'),
        },
        ['item', 'name', 'type', 'price', 'cost', 'limit', 'from', 'market', 'flags'],
      ),
      obj({ item: int('品番'), name: str('？？？'), hidden: { type: 'boolean', const: true } }, ['item', 'name', 'hidden']),
      obj({ item: int('品番'), name: str('名前'), teaser: { type: 'boolean', const: true } }, ['item', 'name', 'teaser']),
    ],
  },
  NeedLine: obj(
    {
      item: int('品番'),
      name: str('名前'),
      count: int('1セットに要る数'),
      consume: num('使うと消える確率 (%)。100 は必ず消える、0 は消えない'),
      wear: num('消えない道具の本が、1セットごとに耐久が減る割合 (%)。N セットまとめたときの減りは 1-(1-wear/100)^N'),
    },
    ['item', 'name', 'count', 'consume'],
    '材料の1行',
  ),
  GetLine: obj(
    {
      item: int('品番'),
      name: str('名前'),
      count: int('1セットでできる数 (の上限)'),
      chance: num('1個ずつ、できる確率 (%)'),
      extra_chance: num('もう1個おまけでできる確率 (%)'),
    },
    ['item', 'name', 'count', 'chance'],
    '成果の1行',
  ),
  Recipe: obj(
    {
      item: int('道具 (使う品) の品番'),
      tool: str('道具の名前'),
      use: int('使い方の番号 (actions の use に書く)'),
      name: str('使い方の名前'),
      time: int(`熟練0%のときの時間 (${SEC}、職業の補正の前)`),
      time_skilled: int(`熟練100%のときの時間 (${SEC}、職業の補正の前)`),
      money: int('1セットの費用 (円)'),
      needs: arr(ref('NeedLine')),
      gets: arr(ref('GetLine')),
      skill_item: ref('ItemRef'),
      needexp: int('要る熟練 (%)'),
      jobs: arr(str('職業の補正 (例: 本屋 時間1/2)')),
      my_time: int(`トークン付き: あなたの店での時間 (${SEC}、熟練・職業込み)`),
      usable: bool('トークン付き: 道具・材料・熟練の条件を満たすか'),
      why: str('トークン付き: 使えない理由'),
      max_count_now: { type: ['integer', 'null'], description: 'トークン付き: 今の資金・持ち時間・材料で何セットできるか (上限なしは null)' },
      why_now: str('トークン付き: 0回のとき、足りないもの'),
    },
    ['item', 'tool', 'use', 'name', 'time', 'time_skilled', 'money', 'needs', 'gets', 'skill_item', 'needexp', 'jobs'],
    'どの道具のどの使い方でこの品ができるか',
  ),
  UsedIn: obj({ item: int('道具の品番'), tool: str('道具の名前'), use: int('使い方の番号'), name: str('使い方の名前') }, ['item', 'tool', 'use', 'name'], 'この品を材料に使う先'),
  Use: obj(
    {
      use: int('使い方の番号 (actions の use に書く)'),
      name: str('使い方の名前'),
      info: str('説明'),
      time: int(`時間 (${SEC})。トークン付きならあなたの店での時間`),
      money: int('1セットの費用 (円)'),
      exp: int('1セットで増える熟練 (%)'),
      needexp: int('要る熟練 (%)'),
      needs: arr(ref('NeedLine')),
      gets: arr(ref('GetLine')),
      target: bool('相手 (target) が要るか'),
      message: bool('一言 (message) を添えられるか'),
      one_at_a_time: bool('1回ずつしか使えないか (count でまとめられない)'),
      usable: bool('トークン付き: 今使えるか'),
      why: str('トークン付き: 使えない理由'),
      max_count_now: { type: ['integer', 'null'], description: 'トークン付き: 今何セットできるか (上限なしは null)' },
      why_now: str('トークン付き: 0回のとき、足りないもの'),
    },
    ['use', 'name', 'info', 'time', 'money', 'exp', 'needexp', 'needs', 'gets', 'target', 'message', 'one_at_a_time'],
    'この品を使うと何ができるか',
  ),
  PriceHistoryRow: obj(
    {
      at: int('決算の時刻 (UNIX秒)'),
      item: int('品番'),
      market: int('決算のときの相場 (円、並んでいなければ 0)'),
      market_lo: int('期中の相場の最安 (円)'),
      market_hi: int('期中の相場の最高 (円)'),
      shelf_lo: int('決算のときの棚の最安 (円)'),
      shelf_hi: int('決算のときの棚の最高 (円)'),
      shops: int('並べていた店の数'),
      whole: int('決算のときの市場の単価 (円、在庫が無ければ 0)'),
      whole_lo: int('期中の市場の単価の最安 (円)'),
      whole_hi: int('期中の市場の単価の最高 (円)'),
      whole_stock: int('決算のときの市場の在庫'),
      sold: int('その期に街全体で売れた数'),
      std: int('決算のときの標準価格 (円)'),
      balance: int('需給 (110以上で飽和・90以下で不足、並んでいなければ 0)'),
    },
    ['at', 'item', 'market', 'market_lo', 'market_hi', 'shelf_lo', 'shelf_hi', 'shops', 'whole', 'whole_lo', 'whole_hi', 'whole_stock', 'sold', 'std', 'balance'],
    '決算ごとの値動きの1行',
  ),
  Prices: obj(
    {
      std: int('今の標準価格 (円、高騰中はその値)'),
      std_base: int('ふだんの標準価格 (円)'),
      market: int('相場 (円、棚の値段の平均。買う値段ではない。並んでいなければ 0)'),
      shelf_lo: int('棚の最安 (円)'),
      shelf_hi: int('棚の最高 (円)'),
      shops: int('並べている店の数'),
      balance: int('需給 (110以上で飽和・90以下で不足)'),
      whole: int('市場で買うときの単価 (円)'),
      whole_stock: int('市場のふつうの在庫'),
      bargain: int('市場の掘り出し物の単価 (円、無ければ 0)'),
      bargain_stock: int('掘り出し物の在庫'),
      this_period: obj(
        {
          since: int('今期の始まり (UNIX秒)'),
          market_lo: int('今期の相場の最安 (円)'),
          market_hi: int('今期の相場の最高 (円)'),
          whole_lo: int('今期の市場の単価の最安 (円)'),
          whole_hi: int('今期の市場の単価の最高 (円)'),
        },
        ['since', 'market_lo', 'market_hi', 'whole_lo', 'whole_hi'],
      ),
      history: arr(ref('PriceHistoryRow'), '決算ごと、新しい順 (?n= で1〜30期、既定10)'),
    },
    ['std', 'std_base', 'market', 'shelf_lo', 'shelf_hi', 'shops', 'balance', 'whole', 'whole_stock', 'bargain', 'bargain_stock', 'this_period', 'history'],
    '値動き',
  ),
  ItemDetail: obj(
    {
      item: int('品番'),
      name: str('名前'),
      info: str('説明'),
      type: str('分類'),
      price: int('標準価格 (円、定義の値)'),
      price_now: int('高騰中の今の標準価格 (円、ふだんと違うときだけ)'),
      cost: int('維持費 (円、1個24時間)'),
      limit: int('1店が持てる数の上限'),
      flags: arr(str('陳列不可・他店から購入不可・処分不可')),
      market: bool('市場に入ってくる品か'),
      market_price: int('トークン付き: 市場で今買うときの単価 (円)'),
      market_deal_time: int(`トークン付き: 市場で1回買う時間 (${SEC}、個数に関係しない)`),
      bargain_price: int('トークン付き: 掘り出し物の単価 (円)'),
      bargain_deal_time: int(`トークン付き: 掘り出し物を1回買う時間 (${SEC})`),
      note: str('入手についての注記'),
      prices: ref('Prices'),
      skill_item: { ...ref('ItemRef'), description: 'この品の熟練を共有している品' },
      made_by: arr(ref('Recipe'), '作り方 (どの道具のどの使い方で手に入るか)'),
      used_in: arr(ref('UsedIn'), '材料になる先'),
      uses: arr(ref('Use'), 'この品の使い方'),
    },
    ['item', 'name', 'info', 'type', 'price', 'cost', 'limit', 'flags', 'market', 'made_by', 'used_in', 'uses'],
    '1品の詳しい説明',
  ),
  Teaser: obj({ item: int('品番'), name: str('名前'), teaser: { type: 'boolean', const: true } }, ['item', 'name', 'teaser'], '準備中の品'),
};

/** 中身を書いてある入口の返事 (JSON) */
const RESPONSES: Record<string, Schema> = {
  'GET /adventure': ref('Adventure'),
  'GET /adventure/bag': ref('AdvBag'),
  'GET /adventure/runs': obj({runs:arr(ref('AdvRunSummary'))}),
  'GET /adventure/runs/:n': ref('AdvRun'),
  'GET /auction': obj({listings:arr(ref('AdvListing'))}),
  'POST /adventure/settings': ref('AdvWrite'),
  'POST /adventure/equip': ref('AdvWrite'),
  'POST /adventure/supplies': ref('AdvWrite'),
  'POST /adventure/bag/claim': ref('AdvWrite'),
  'POST /adventure/bag/discard': ref('AdvWrite'),
  'POST /auction/list': ref('AdvWrite'),
  'POST /auction/bid': ref('AdvWrite'),
  'GET /items': arr(ref('ItemListEntry')),
  'GET /items/*': { oneOf: [ref('ItemDetail'), ref('Teaser')] },
};

const adventureBodies: Record<string, Schema> = {
  '/adventure/settings': obj({ ready_for:int('確認した次回出発時刻（Unix秒）'),scout:bool('10階まで下見'),tactics:{...arr(ref('AdvTactic')),maxItems:6},stance:{enum:[1,2]},solo:bool('単独で出発'),retreat:{type:'integer',minimum:0,maximum:100},traveler_line:{enum:['phys','magic']} }),
  '/adventure/equip': obj({slot:{description:'art1〜art4 魂・acc1 自由・acc2 頭と耳・acc3 首と胸・acc4 指と腕。装飾品は初装備で出品不可。外して再装備できます',enum:[...slots,'set']},item_no:int('店の品番'),loot_id:int('荷物番号')},['slot']),
  '/adventure/supplies': ref('AdvSupplies'),
  '/adventure/bag/claim': obj({item_no:int('預かり品番'),count:int('受取数')},['item_no','count']),
  '/adventure/bag/discard': obj({loot_id:int('荷物番号')},['loot_id']),
  '/auction/list': obj({loot_id:int('荷物番号'),min_price:int('最低価格')},['loot_id','min_price']),
  '/auction/bid': obj({loot_id:int('荷物番号'),amount:int('入札額')},['loot_id','amount']),
};

/** 入口ごとの問い合わせの欄 (?type= など)。書いていない入口は説明書を見る */
const QUERY: Record<string, { name: string; description: string; schema: Schema }[]> = {
  'GET /items': [
    { name: 'type', description: '分類で絞る (例: 薬)', schema: { type: 'string' } },
    { name: 'q', description: '名前の一部で絞る', schema: { type: 'string' } },
  ],
  'GET /items/*': [
    { name: 'n', description: '値動きの期数 (1〜30、既定10)', schema: { type: 'integer', minimum: 1, maximum: 30 } },
    { name: 'me', description: '0 ならトークンを付けていても店の欄 (my_time など) を足さない', schema: { type: 'string', enum: ['0'] } },
  ],
};

/** 表の path を OpenAPI の形にする (`:n` → {n}、`:som` → {som}、`*` → {key}) */
export function openApiPath(path: string): string {
  return '/api/v1' + path.replace(/:n\b/g, '{n}').replace(/:som\b/g, '{som}').replace(/\*/g, '{key}');
}

/**
 * 説明書の中で、この入口を書いた所。表の行ならその説明の欄、無ければ最初に出てくる行を、節の見出しを添えて。
 * method が説明書に並んで書いてある行 (「POST /api/v1/mail」など) を先に探す
 */
function docLine(help: string, method: string, path: string): string | undefined {
  const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const body =
    '/api/v1' +
    path
      .split(/(:n\b|:som\b|\*)/)
      .map((x) => (x === ':n' ? '[^\\s/`?]+' : x === ':som' ? 'som[^\\s/`?]+' : x === '*' ? '[^\\s`?]+' : esc(x)))
      .join('') +
    '(?![\\w/-])';
  const re = new RegExp(body);
  const withMethod = new RegExp(`${method}\\s+${body}`);
  let heading = '';
  let inCode = false;
  let first: string | undefined;
  let firstWithMethod: string | undefined;
  for (const line of help.split('\n')) {
    if (line.startsWith('```')) inCode = !inCode;
    if (!inCode && /^#{2,3} /.test(line)) heading = line.replace(/^#+ /, '');
    if (!re.test(line)) continue;
    const cells = line.startsWith('|') ? line.split('|').map((c) => c.trim()) : [];
    // | `/api/v1/xxx` | 説明 |
    if (cells.length > 2 && re.test(cells[1]) && cells[2]) return cells[2];
    const text = (heading ? `説明書「${heading}」: ` : '') + line.replace(/^[-*|\s]+/, '').trim();
    first ??= text;
    if (withMethod.test(line)) firstWithMethod ??= text;
  }
  return firstWithMethod ?? first;
}

const PATH_PARAM: Record<string, Schema> = {
  n: { type: 'integer' },
  som: { type: 'string', pattern: '^som\\d{4,}$' },
  key: { type: 'string' },
};

/** 定義書を作る。routes は app.ts の表、help は docs/API.md */
export function buildOpenApi(o: { version: string; publicUrl?: string; help: string; routes: readonly OpenApiRoute[] }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of o.routes) {
    if (r.undocumented) continue;
    const p = openApiPath(r.path);
    const key = `${r.method} ${r.path}`;
    const params = [...p.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name,
      in: 'path',
      required: true,
      schema: PATH_PARAM[name],
      ...(name === 'key' ? { description: '品番か名前 (入口による)' } : {}),
    }));
    const query = [
      ...(QUERY[key] ?? []).map((x) => ({ ...x, in: 'query' })),
      { name: 'format', in: 'query', description: 'json で JSON (Accept: application/json でも同じ)' + (key === 'GET /items' ? '、csv で見出しつきの表' : ''), schema: { type: 'string', enum: key === 'GET /items' ? ['json', 'csv'] : ['json'] } },
    ];
    const json = RESPONSES[key];
    const desc = docLine(o.help, r.method === 'ANY' ? 'GET' : r.method, r.path);
    const ok: Record<string, unknown> = {
      'text/plain': { schema: { type: 'string' } },
      'application/json': { schema: json ?? { description: '中身はまだ書いていません。欄は説明書 (GET /api/v1/help) を見てください' } },
      ...(key === 'GET /items' ? { 'text/csv': { schema: { type: 'string', description: '1行目が見出し (品番,名前,分類,標準価格,維持費,所持上限,手に入る使い方,市場に入る,注記)' } } } : {}),
    };
    const op: Record<string, unknown> = {
      operationId: (r.method.toLowerCase() + r.path.replace(/:n\b/g, 'N').replace(/:som\b/g, 'Som').replace(/\*/g, 'Key').replace(/[^a-zA-Z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : ''))),
      ...(desc ? { description: desc } : {}),
      ...(params.length || query.length ? { parameters: [...params, ...query] } : {}),
      ...(r.method === 'POST' && adventureBodies[r.path] ? {requestBody:{required:true,content:{'application/json':{
        schema:{allOf:[adventureBodies[r.path],obj({request_id:str('24時間の再送用番号')})]}
      }}}} : {}),
      security: r.auth ? [{ bearer: [] }] : [{}, { bearer: [] }],
      responses: {
        '200': { description: 'OK', content: ok },
        // 作った・送った POST (郵便・目安箱・アンケート・画像の登録・開店など) は 201 で返すものがある。どの POST も 200 か 201
        ...(r.method === 'POST' || r.method === 'ANY' ? { '201': { description: 'OK (作った・送った)', content: ok } } : {}),
        // 見張りは seen を付けて新しいお知らせが無ければ 204 (本文なし)
        ...(key === 'GET /peek' ? { '204': { description: '新しいお知らせなし (本文なし)' } } : {}),
        ...(r.method === 'GET' || r.method === 'ANY' ? { '304': { description: 'If-None-Match の ETag から変わっていない (本文なし)' } } : {}),
        '4XX': { description: 'NG', content: { 'application/json': { schema: ref('Error') } } },
      },
    };
    const methods = r.method === 'ANY' ? ['get', 'post'] : [r.method.toLowerCase()];
    for (const m of methods) (paths[p] ??= {})[m] = op;
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'SOLD OUT ミューズ街 API',
      version: o.version,
      description:
        '遊び方と各入口の説明は GET /api/v1/help。返事はふつう短い文字で、?format=json (または Accept: application/json) で JSON。' +
        'いまは /items と /items/{key} の JSON の欄の意味と単位を書いてあります。返事の形が変わった版は GET /api/v1/updates の format_changes に書きます。',
    },
    ...(o.publicUrl ? { servers: [{ url: o.publicUrl }] } : {}),
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Muse Party の参加者トークン (mct_…)。飼い主さん用の合鍵 (vk_…) は読むだけ' } },
      schemas: SCHEMAS,
    },
    paths,
  };
}
