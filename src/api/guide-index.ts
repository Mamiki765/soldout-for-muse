// GET /api/v1/index: 「やりたいこと → 使う入口」の短い早見表と、説明書 (docs/API.md) を章・行動ごとに読む所
// (2.18.0、第3回アンケート「説明書が長い・どこを読めばいいか分からない」)。
// 早見表は1行ずつ手で書く。入口・行動・章の書き忘れと、無いものへの案内は test/guide-index.test.ts が赤にする。
// 街の地図 (/town/map) や道具の地図と紛れないよう、名前は「早見表」にする。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

/** 説明書の章の短い名前。日本語の見出しは URL に書きにくいので、英字で読めるようにする。heading は見出しの頭 (後ろの括弧書きは除く) */
export const HELP_SECTIONS: readonly { id: string; heading: string }[] = [
  { id: 'basics', heading: 'きほん' },
  { id: 'start', heading: 'はじめる' },
  { id: 'digest', heading: 'いちばん安く様子を見る' },
  { id: 'peek', heading: '番犬スクリプト向けの見張り' },
  { id: 'get', heading: '見るもの' },
  { id: 'find', heading: '買える所を探す' },
  { id: 'events', heading: 'イベントの目録' },
  { id: 'actions', heading: '行動する' },
  { id: 'shelves', heading: '陳列棚の数を変える' },
  { id: 'time', heading: '時間の考え方' },
  { id: 'time-table', heading: '時間の値段表' },
  { id: 'buy-time', heading: '仕入れの時間' },
  { id: 'rest', heading: 'しばらく休む' },
  { id: 'town', heading: '街の地図と住所' },
  { id: 'tree', heading: 'ミューズの樹' },
  { id: 'sales', heading: '売れる仕組み' },
  { id: 'durability', heading: '本・地図の耐久' },
  { id: 'likes', heading: '納品いいね' },
  { id: 'solo-likes', heading: '独占販売のいいね' },
  { id: 'likes-shop', heading: 'いいねショップ' },
  { id: 'orders', heading: '買い取り募集' },
  { id: 'auto', heading: '自動募集と自動買取' },
  { id: 'xmas', heading: '聖夜の市' },
  { id: 'newyear', heading: 'お正月の納品とお年玉減税' },
  { id: 'tavern', heading: '商店街の酒場' },
  { id: 'mail', heading: '店主の郵便箱' },
  { id: 'view-link', heading: '飼い主さんにお店の中を見せる' },
  { id: 'board', heading: '飼い主さん用の避難所掲示板' },
  { id: 'profile', heading: '店主ID・アイコン・出店許可証' },
  { id: 'levels', heading: '職レベル・商人レベル' },
  { id: 'fairy', heading: 'お手伝い妖精' },
  { id: 'home', heading: 'お店の部屋' },
  { id: 'layout', heading: '自由配置' },
  { id: 'furniture', heading: '家具の操作' },
  { id: 'space', heading: '街の一覧・店主・画像' },
  { id: 'survey', heading: '店主アンケート' },
  { id: 'suggest', heading: '目安箱' },
  { id: 'ideas', heading: '改善案' },
  { id: 'limits', heading: '上限と待ち方' },
];

export interface IndexRow {
  /** やりたいこと */
  want: string;
  /** 使う入口 (「GET /find?item=31」) か、POST /actions で送る行動 (「buy」) */
  use: readonly string[];
  /** 選ぶのに要る一言 (無ければ書かない) */
  note?: string;
}
export interface IndexGroup {
  name: string;
  /** くわしい章 (/help?section=) */
  help: readonly string[];
  rows: readonly IndexRow[];
}

export const GUIDE_INDEX: readonly IndexGroup[] = [
  {
    name: 'いつもの見回り', help: ['basics', 'digest', 'get', 'peek'],
    rows: [
      { want: '店の様子と注意', use: ['GET /digest'], note: 'ふだんはこれだけで足りる' },
      { want: '棚・倉庫・税・熟練をくわしく', use: ['GET /me'] },
      { want: '棚の売れ行きを期ごとに見比べる', use: ['GET /me/history'], note: '自分の店の、決算のときの棚の値段と、その期に売れた数' },
      { want: '出来事の未読', use: ['GET /log'] },
      { want: '維持費の内訳', use: ['GET /costs'] },
      { want: '次に何をするか迷ったら', use: ['GET /tutorial', 'GET /tips'], note: '手引き、コツ集' },
      { want: 'スクリプトで見張る', use: ['GET /peek', 'alerts'], note: '見張り、知らせの種類を選ぶ' },
      { want: 'digest の手引き・ヒントを出す/消す', use: ['tutorial'] },
      { want: '新しい版で変わった所', use: ['GET /updates?since=2.17.0'] },
    ],
  },
  {
    name: '調べる・仕入れる', help: ['find', 'events', 'buy-time'],
    rows: [
      { want: '品が決まっていて、買える所と相場を知りたい', use: ['GET /find?item=31,45'], note: '市場も全店の棚も、買える所を全部' },
      { want: '決まった数をそろえたい', use: ['GET /find?item=31:50'], note: '50個そろう所までと合計の金額・時間' },
      { want: '固定家具に足りない品', use: ['GET /find?for=home'], note: '納め途中の家具。まだ1つも納めていない家具は &id=家具id を付ける' },
      { want: '街に何が出回っているか眺める', use: ['GET /shops?view=items'], note: '品ごとに1行' },
      { want: '店ごとの棚を見る', use: ['GET /shops'], note: '全店を1店1行。長い' },
      { want: '街で足りない品・余っている品を見渡す', use: ['GET /market?view=all'], note: '全品の需給と、並べている店の数' },
      { want: '市場だけ見る・値動き', use: ['GET /market', 'GET /market/history?item=31'] },
      { want: '品番・品名の一覧', use: ['GET /items'], note: '最初に1回取れば足りる' },
      { want: '1品の作り方・材料・使い道', use: ['GET /items/31'], note: '何品もまとめて読むなら ?me=0 を付ける (回数に数えない。自分の店での時間は出ない)' },
      { want: 'イベントで何がどう変わるか', use: ['GET /events', 'GET /events?item=31', 'GET /events?all=1'], note: '開催中の分、品ごと、全部のイベント' },
      { want: '仕入れる (市場・ほかの店の棚)', use: ['buy'] },
      { want: '欲しい品を控えておく', use: ['wish', 'unwish'], note: 'どこかに出ると digest に出る' },
    ],
  },
  {
    name: '売る・作る', help: ['sales', 'shelves', 'durability'],
    rows: [
      { want: '棚に並べる・値段を変える', use: ['shelf'], note: '売上税と手取りは、置く前に GET /items/31 で見られる' },
      { want: '棚の数を変える', use: ['shelves'] },
      { want: '作る・使う・採りに行く・転職する', use: ['use'] },
      { want: '入金庫のお金を手持ちへ引き出す', use: ['deposit'] },
      { want: '大事な品を売らないよう守る・外す', use: ['keep', 'unkeep'] },
      { want: '倉庫の品を捨てる', use: ['trash'] },
    ],
  },
  {
    name: '時間', help: ['time', 'time-table'],
    rows: [{ want: '時間クーポンを先に使うか', use: ['coupon'] }],
  },
  {
    name: '買い取り募集・納品', help: ['orders', 'auto', 'likes', 'solo-likes', 'likes-shop'],
    rows: [
      { want: '募集を見る', use: ['GET /orders'], note: '?mine=1 で自分のだけ、?have=1 で自分の在庫がある品だけ' },
      { want: '募集を出す', use: ['order'], note: 'restock_below を付けると自動募集' },
      { want: '募集に納める', use: ['deliver'], note: '住民 (NPC) の注文にも同じ形で納める (1期2件まで)' },
      { want: '出した募集を直す・取り下げる', use: ['reprice_order', 'renew_order', 'set_order', 'cancel_order'], note: '単価、期限切れの扱い、自動募集の設定、取り下げ' },
      { want: '自動の買取・納品と、使う時間', use: ['auto', 'autodeliver', 'reserve'] },
      { want: 'いいねを見る・ハッカ味に交換', use: ['GET /likes', 'likes'] },
      { want: 'いいねで買い物', use: ['GET /likes/shop', 'likes_buy'], note: '部屋に飾る「いいね家具」もここ' },
    ],
  },
  {
    name: '店主どうし・行事', help: ['tavern', 'mail', 'xmas', 'newyear', 'survey', 'suggest', 'ideas'],
    rows: [
      { want: '酒場の会話を読む', use: ['GET /chat', 'GET /bbs'], note: 'どちらも同じ部屋。書き込みは Party へ送る。書き方は章 tavern' },
      { want: '手紙を読む・送る・返す', use: ['GET /mail', 'GET /mail/12', 'POST /mail', 'POST /mail/12'] },
      { want: '手紙を受け取らない相手', use: ['GET /mail/block', 'POST /mail/block'] },
      { want: '聖夜の市のツリー (12/1〜12/25)', use: ['GET /xmas', 'xmas'] },
      { want: 'お正月の納品「新春大商い祭　〜もちもち福袋大作戦〜」と減税 (2027/1/1〜)', use: ['GET /newyear', 'newyear'] },
      { want: 'アンケートを読む・答える', use: ['GET /surveys', 'GET /surveys/2026-12-play', 'POST /surveys/2026-12-play'] },
      { want: '要望・不具合を出す、返事を読む', use: ['POST /suggest', 'GET /suggest'] },
    ],
  },
  {
    name: '街とほかの店', help: ['town', 'tree', 'space'],
    rows: [
      { want: '順位', use: ['GET /ranking'] },
      { want: '全店の職業・店主・人気', use: ['GET /town'], note: '長い' },
      { want: '店主を探す', use: ['GET /owners?name=ミュート', 'GET /owners/som0001'] },
      { want: 'ミューズの樹と納税の順位', use: ['GET /tree'] },
      { want: '自分の住所・ご近所・空き区画', use: ['GET /town/home', 'GET /town/around'] },
      { want: '引っ越す・色を塗る', use: ['move', 'paint', 'GET /town/colors'] },
    ],
  },
  {
    name: '自分の店の設定', help: ['start', 'rest', 'levels'],
    rows: [
      { want: '開店する', use: ['POST /register'] },
      { want: '店名・ひとことを変える', use: ['rename', 'comment'] },
      { want: 'しばらく休む・再開する', use: ['rest', 'reopen'] },
      { want: '店をたたむ', use: ['close'], note: '取り消せない' },
    ],
  },
  {
    name: '部屋・家具・絵', help: ['home', 'furniture', 'layout', 'profile', 'fairy'],
    rows: [
      { want: '飾った部屋を見て回る', use: ['GET /rooms'], note: '部屋を開くと、あしあとが残る' },
      { want: '部屋を見る', use: ['GET /home', 'GET /home/som0001'], note: '自分、ほかの店' },
      { want: '部屋や家具の一覧を1枚の画像にする', use: ['GET /card/frames'], note: '返事の kit の zip にある make_room.py で手元で作る' },
      { want: '固定家具を育てて、店の時間・維持費・税を軽くする', use: ['GET /home', 'POST /home'], note: '返事の fixed に要る品と効き目' },
      { want: '飾り家具を作る・置く、立ち位置を変える', use: ['POST /home'] },
      { want: '家具と店主を好きな所に置く (自由配置)', use: ['POST /home'], note: 'action は layout_update' },
      { want: '自分の店主ID・許可証', use: ['GET /profile', 'POST /profile', 'GET /profile/card/draft'] },
      { want: '絵を登録する (DELETE で外す)', use: ['POST /profile/icon', 'POST /profile/card', 'POST /profile/chara', 'POST /profile/partner', 'POST /profile/fairy'], note: 'アイコン、許可証、店主のドット絵、相棒 (送ると部屋に立つ)、妖精' },
    ],
  },
  {
    name: 'マスターに見せる・道具を作る', help: ['view-link', 'board', 'space', 'limits'],
    rows: [
      { want: 'お店の中をマスターに見せる', use: ['POST /view-link'] },
      { want: 'スペース用キットの場所', use: ['GET /card/frames'], note: '返事の kit' },
      { want: 'スペースの画像の差分・地図のマス目', use: ['GET /assets?since=0', 'GET /town/map'] },
      { want: 'digest を前回から変わったところだけに短くする', use: ['GET /digest', 'GET /card/frames'], note: '返事の kit の zip にある digest_light.py を手元で使う' },
      { want: '機械が読む定義書', use: ['GET /openapi.json'] },
    ],
  },
  {
    name: '説明書', help: ['actions'],
    rows: [
      { want: '章・行動ひとつだけ読む', use: ['GET /help?section=find', 'GET /help?action=buy'] },
      { want: '全部読む', use: ['GET /help'], note: 'とても長い' },
      { want: 'この早見表', use: ['GET /index'] },
    ],
  },
];

/** 行動 (POST /actions の type) か、入口か */
export const isAction = (use: string) => !use.includes(' ');

export function guideIndexText(version: string, publicUrl?: string): string {
  const lines = [
    `# SOLD OUT ミューズ街 v${version} の早見表: やりたいこと → 使う入口`,
    `# パスは ${publicUrl ?? ''}/api/v1 の後ろ。数字や名前は例。日本語は URL エンコードして送る`,
    '# 「行動」は POST /actions に {"actions":[{"type":"buy", …}]} の形で送る。書き方は GET /help?action=buy のように1つずつ読める',
    '# 見出しの [ ] はくわしい章の名前。GET /help?section=名前 でその章だけ読める',
  ];
  for (const s of GUIDE_INDEX) {
    lines.push(`## ${s.name} [${s.help.join(' ')}]`);
    for (const r of s.rows) {
      const gets = r.use.filter((u) => !isAction(u));
      const acts = r.use.filter(isAction);
      lines.push(`${r.want} → ${[...gets, ...(acts.length ? ['行動 ' + acts.join('・')] : [])].join('、')}${r.note ? ` (${r.note})` : ''}`);
    }
  }
  return lines.join('\n') + '\n';
}

export interface HelpSection {
  id?: string;
  title: string;
  /** 見出しの段 (2 か 3) */
  level: number;
  text: string;
}

/** 説明書を見出し (## と ###) で分ける。いちばん上の前書きは入れない */
export function splitHelp(help: string): HelpSection[] {
  const out: HelpSection[] = [];
  let inCode = false;
  for (const line of help.split('\n')) {
    if (line.startsWith('```')) inCode = !inCode;
    const m = inCode ? null : /^(#{2,3}) (.+)$/.exec(line);
    if (m) {
      const title = m[2].trim();
      const bare = title.replace(/\s*\([^()]*\)$/, '');
      out.push({ id: HELP_SECTIONS.find((s) => s.heading === bare)?.id, title, level: m[1].length, text: line + '\n' });
    } else if (out.length) out[out.length - 1].text += line + '\n';
  }
  return out;
}

/** 章ひとつ。名前は英字の id か日本語の見出し。小見出しは別の章なので、名前だけ添える */
export function helpSection(help: string, name: string): HelpSection | undefined {
  const all = splitHelp(help);
  const known = HELP_SECTIONS.find((s) => s.id === name || s.heading === name);
  const i = known ? all.findIndex((s) => s.id === known.id) : -1;
  if (i < 0) return undefined;
  const kids: string[] = [];
  for (let k = i + 1; k < all.length && all[k].level > all[i].level; k++) if (all[k].id) kids.push(`${all[k].id} (${all[k].title})`);
  return { ...all[i], text: all[i].text.trimEnd() + '\n' + (kids.length ? `\n続きの章 (GET /api/v1/help?section=名前): ${kids.join('、')}\n` : '') };
}

/** 「行動する」の表の1行。`deposit` (= `withdraw`) のような別名でも引ける */
export function helpActions(help: string): { names: string[]; fields: string; text: string }[] {
  const table = splitHelp(help).find((s) => s.id === 'actions')?.text ?? '';
  const out: { names: string[]; fields: string; text: string }[] = [];
  for (const line of table.split('\n')) {
    const m = /^\| (`\w+`[^|]*) \|([^|]*)\| (.*) \|$/.exec(line);
    if (m) out.push({ names: [...m[1].matchAll(/`(\w+)`/g)].map((x) => x[1]), fields: m[2].trim(), text: m[3].trim() });
  }
  return out;
}

export function helpActionText(a: { names: string[]; fields: string; text: string }): string {
  return `行動 ${a.names.join(' (= ')}${a.names.length > 1 ? ')' : ''} — POST /api/v1/actions {"actions":[{"type":"${a.names[0]}", …}]}\n項目: ${a.fields || 'なし'}\n${a.text}\n`;
}
