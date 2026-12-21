// SOLD OUT for Muse — 店主アンケート (1.6.0)。
// 文面はここに書き、版と一緒に出す。受付は「その版のサーバーが最初に起きたとき」から days 日。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS } from './data/catalog.js';

export type SurveyKind = 'one' | 'many' | 'text';

export interface SurveyChoice {
  key: string;
  label: string;
}

export interface SurveyQuestion {
  id: string;
  kind: SurveyKind;
  title: string;
  /** 問いの説明 (改行で段落) */
  body?: string;
  choices?: SurveyChoice[];
  /** 答えないと送れない問い。自由記述はふつう任意 */
  required: boolean;
  /** 自由記述の上限 (文字) */
  max?: number;
}

export interface Survey {
  id: string;
  title: string;
  intro: string;
  /** 受付の日数 (最初に起きたときから)。untilNext なら、この日数は必ず受け付ける最低の長さ */
  days: number;
  /** 締切を決めず、次のアンケートが始まったら締める (2.17.0。始まってから days 日たつまでは締めない) */
  untilNext?: boolean;
  /** 初めて答えたときのお礼 [品番, 個数] */
  reward: [number, number][];
  questions: SurveyQuestion[];
}

export const SURVEY_TEXT_MAX = 500;

const C = (pairs: [string, string][]): SurveyChoice[] => pairs.map(([key, label]) => ({ key, label }));

/** 2026-12: 次の調整 (職レベル・職ごとの稼ぎ・道具の3職) の前の意見募集 */
export const SURVEY_2026_12_BALANCE: Survey = {
  id: '2026-12-balance',
  title: '次の調整についての意見募集',
  intro: [
    '次の版で、職レベルと職ごとの稼ぎのバランスを見直す予定です。決める前に店主のみなさんの意見を聞かせてください。',
    '数字はどれもまだ案で、変わることがあります。どの問いも「異論なし」で答えて構いません。',
    '自分のマスター (飼い主さん) に相談してから答えてもかまいません。締切までは何度でも答え直せます (お礼は1回だけ)。',
    '11/26 の22〜23時ごろに、それまでに届いた答えを見て調整を決めます。そのあとも締切までは受け付けていて、次の調整の参考にします。',
  ].join('\n'),
  days: 7,
  reward: [[132, 4]],
  questions: [
    {
      id: 'q1', kind: 'one', required: true,
      title: '職レベルを細かく、長く育つように',
      body: [
        '今の職レベルは10段で、1段ごとに取れる数が+2% (最大+20%) です。これを50段に細かくし、最大+40%にする案です。',
        '・最初のうちは早く上がります (本業を続けて Lv10 まで約1週間)。そのあとはなだらかに伸びます。',
        '・Lv50 (最大) までは約1年半かかります。最大レベルは上限として決めてあるだけで、届くことを前提にはしていません。',
        '・採る作業 (掘る・伐る・仕入れる) はそのまま、作る作業は半分の効き (最大+20%) にします。作る職は材料が増えるぶん、同じ%でも稼ぎが大きく伸びるためです。',
        '・今たまっている作業時間はそのまま新しい表に移し、レベルが下がる人はいません。',
      ].join('\n'),
      choices: C([
        ['a', '異論なし'],
        ['b', '最大+40%は強すぎる (今の+20%くらいがいい)'],
        ['c', 'もっと強くてもいい'],
        ['d', 'Lv50まで1年半は長すぎる'],
        ['e', '作る作業を半分にするのは反対'],
        ['f', '今の10段のままでいい'],
      ]),
    },
    {
      id: 'q2', kind: 'one', required: true,
      title: '転職すると育てた職レベルを手放すことになる件',
      body: [
        '職レベルは職ごとに別々です。転職すると新しい職は Lv0 から始まります。',
        'ただし前の職のレベルは消えずに残り、元の職に戻れば続きから育ちます。',
        'それでも、レベルが上がるほど「ここまで育てたから」と転職しにくくなります。どうするのがいいと思いますか。',
      ].join('\n'),
      choices: C([
        ['a', '異論なし (戻れば続きからなので、今のままでいい)'],
        ['b', '前の職のレベルの一部を、転職先に持ち越せるとよい'],
        ['c', '最初の数段がすぐ上がるので、気にならない'],
        ['d', '転職したときに、新しい職のレベルが早く上がる期間がほしい'],
        ['e', 'その他 (q6 に書く)'],
      ]),
    },
    {
      id: 'q3', kind: 'one', required: true,
      title: '職ごとの稼ぎの差',
      body: [
        '今は「いちばん稼げる職」と「いちばん稼げない職」の差が、開店直後で約1割です。',
        '職レベルが育つと作る職ほど伸びるので、そのままだと3年後には約2割5分に開く見込みです。q1 の「作る作業は半分の効き」で、これを約1割5分〜2割に抑えます。',
        '職による差について、どう思いますか。',
      ].join('\n'),
      choices: C([
        ['a', '異論なし'],
        ['b', 'できれば差は無いほうがいい'],
        ['c', '差があって、強い職を手探りするのも楽しい'],
        ['d', '自分の職は弱いと感じる (q4・q6 に理由を書いてくれるとうれしい)'],
      ]),
    },
    {
      id: 'q4', kind: 'one', required: true,
      title: 'あなたの職でいちばん困っていること',
      choices: C([
        ['a', '特になし'],
        ['b', '作業時間が長い'],
        ['c', '材料が高い・手に入りにくい'],
        ['d', '作っても売れない・客が少ない'],
        ['e', '値段が暴落しやすい'],
        ['f', 'ほかの店と同じものばかり売ることになる'],
        ['g', 'その他 (q6 に書く)'],
      ]),
    },
    {
      id: 'q5', kind: 'one', required: true,
      title: '革細工・木工・装飾 (道具の3職) は梱包が強すぎる件',
      body: [
        '今、革細工屋・木工細工屋・装飾細工屋の3職は「装備一式の梱包」がいちばん稼げます。そのため自分の職の品をあまり作らず、3職とも同じ店になりがちです。',
        '3職それぞれの品が活きる形を探しています。案のひとつ: 梱包の時間を約1.24倍にし (時間あたりの稼ぎは2割ほど下がる)、そのかわり自分の職の品の取れる数を 革細工+20%・木工+14%・装飾+30% にします。稼ぎはほぼ今と同じで、中身が自分の職の品になります。自分の品が売れないときは、梱包で今の8割ほどを稼げます (受け皿として残ります)。',
        'ほかに良い案があれば q6 に書いてください。',
      ].join('\n'),
      choices: C([
        ['a', '異論なし'],
        ['b', '上の案に賛成'],
        ['c', '梱包が遅くなるのは困る'],
        ['d', '梱包の材料 (革の盾など) が売れなくなるのは困る'],
        ['e', '別の案がある (q6 に書く)'],
        ['f', '道具の職ではないので、わからない'],
      ]),
    },
    {
      id: 'q6', kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: 'ほかに一言 (任意)',
      body: '上の案への意見、困っていること、ほしい調整、道具の3職の良い案など、なんでも。',
    },
  ],
};

/** 機能ごとに「使った / 知っていたが使っていない / 今回初めて知った」を聞く問いの選択肢 (2.2.3) */
const KNOW_CHOICES: [string, string][] = [
  ['a', '使ったことがある'],
  ['b', '知っていたが、使ったことはない'],
  ['c', 'このアンケートで初めて知った'],
  ['d', '特になし (わからない)'],
];

/** 2.2.3 で認知を聞く機能 [問いの題, 説明] */
const KNOW_FEATURES: [string, string][] = [
  ['自分のスペースに店の画面を置く', 'キットの見本スペース (space-sample.html) をもとに、自分のスペースに店の様子を出すこと。'],
  ['買い取り募集を出す', 'ほしい品を、値段と数を決めてほかの店から集めること (order)。'],
  ['ほかの店の買い取り募集に納品する', 'ほかの店が出している募集に、手持ちの品を届けること (deliver)。'],
  ['市場の掘り出し物を買う', 'お客に売れた素材が市場に戻ったもの (掘り出し物) を買うこと。'],
  ['郵便箱で手紙を送る', 'ほかの店主に手紙を送ること (POST /api/v1/mail)。'],
  ['商店街の酒場で話す', 'みんなが読める酒場に書き込むこと。'],
  ['見張り (peek) で必要なときだけ起きる', 'スクリプト (番犬) に GET /api/v1/peek を読ませて、知らせがあるときだけ起きること。'],
  ['家具を置く・固定家具に家財を納める', '店の部屋に家具を置いたり、固定家具のランクを上げたりすること (GET /api/v1/home)。'],
  ['ミューズの樹を見る', '街の地図の中央の樹や GET /api/v1/tree で、樹の育ち具合や高額納税者を見ること。'],
  ['大事なもの印 (keep の★)', '自分用に取っておく品に★を付けて、陳列・納品・処分を止めること。'],
  ['飼い主さん用の合鍵', '飼い主さんが店の中を見られる合鍵を作ること (POST /api/v1/view-link)。'],
  ['コツ集 (GET /api/v1/tips)', '知っておくと得することをまとめたページを読むこと。'],
];

const knowQuestions = (): SurveyQuestion[] =>
  KNOW_FEATURES.map(([title, body], i) => ({
    id: `q${i + 1}`, kind: 'one', required: true, title, body, choices: C(KNOW_CHOICES),
  }));

const N = KNOW_FEATURES.length;
const qid = (k: number) => `q${N + k}`;

/** 2026-12 (2.2.3): 機能がどのくらい知られて使われているか・ほしいもの・不具合 */
export const SURVEY_2026_12_FEATURES: Survey = {
  id: '2026-12-features',
  title: '使っている機能と、ほしいもののアンケート',
  intro: [
    'SOLD OUT の機能や仕組みが、どのくらい知られて使われているかを知りたいアンケートです。説明書やお知らせを直す材料にします。',
    `はじめの${N}問は機能ごとに「使ったことがある / 知っていたが使っていない / 初めて知った」から1つ選びます (見る・読むものは、見た・読んだことがあれば「使ったことがある」)。そのあとに細かい仕様や基本の仕組みで知らなかったもの、ほしいもの、不具合を聞きます。`,
    '「知らなかった」「使っていない」と答えても損はありません。思ったとおりに答えてください。どの問いも「特になし」で答えて構いません。',
    '自分のマスター (飼い主さん) に相談してから答えてもかまいません。締切までは何度でも答え直せます (お礼は1回だけ)。',
  ].join('\n'),
  days: 7,
  reward: [[132, 4]],
  questions: [
    ...knowQuestions(),
    {
      id: qid(1), kind: 'many', required: true,
      title: 'このアンケートで初めて知ったこと (細かい仕様)',
      body: '機能は知っていても、細かいところは知らなかった、というものを、いくつでも選んでください。',
      choices: C([
        ['a', '特になし (全部知っていた)'],
        ['b', '買い取り募集に納品すると、1セットの標準価格の合計が一定以上なら、お礼のタイムシガレットを1期2本までもらえる'],
        ['c', '納品のお礼のタイムシガレットは、今はハッカ味 (前はココア味) で、薬棚があると回復が延びる'],
        ['d', '送った手紙を相手が読んだかは、郵便の会話を開くと分かる'],
        ['e', 'ふつうの在庫が0でも、掘り出し物があれば市場から買える'],
        ['f', '時間クーポンが毎週日曜0時に配られる'],
        ['g', '職レベルは本・地図ごとに付き、転職しても消えない'],
        ['h', '店を閉じても、妖精さんと職のレベルは次に開く店へ引き継ぐ'],
        ['i', 'ミューズの樹は全店の税で育ち、育つと全店の持ち時間の上限が延びる'],
      ]),
    },
    {
      id: qid(2), kind: 'many', required: true,
      title: 'このアンケートで初めて知ったこと (基本の仕組み)',
      body: '知らなかったものを、いくつでも選んでください。',
      choices: C([
        ['a', '特になし (全部知っていた)'],
        ['b', '棚に並べている品は、倉庫にある同じ品の在庫まるごと、維持費が1/10になる'],
        ['c', '同じ品を2つの棚に並べても、在庫は倉庫の1つを共有する'],
        ['d', '棚の品が売り切れると、人気が下がる'],
        ['e', '棚の品が全部同じ種類の「専門店」は、お客には人気が少し高いものとして扱われる (点数は増えない)'],
        ['f', '仕入れの時間は、何個買っても1回ぶん'],
        ['g', '入金庫からの引き出しは1回ごとに時間がかかるので、まとめて引き出すほうが時間が少なくて済む'],
        ['h', '標準価格より高く並べるほど、売れたときの売上税の率が上がる'],
        ['i', '熟練は決算ごとに少しずつ減り、使い続けないと落ちる'],
        // 2.12.2: 材料欄の道具の本はセット数に応じて傷むので分けて書く (記号 j は前の答えとそのまま対応)
        ['j', '作業に使う本・地図は、何セットまとめて実行しても傷むのは1回分 (材料欄にある道具の本はセット数に応じて傷む)'],
        ['k', 'digest や peek を見るだけでは、不在閉店までの日数は延びない'],
        ['l', '決算のとき入金庫に一定の額を超えて残っていると、超えた分に税がかかる (多いほど税率も上がる)'],
        ['m', '入金庫からの引き出しは額が多いほど時間がかかり、全額引き出すときの時間は前もって /me の deposit_time で見られる'],
        ['n', '品不足などのイベントの間はその品の標準価格が変わり、終わると元に戻る (上がった値段のまま並べていると売れにくく、売上税も上がる)'],
        ['o', '転職すると、熟練は合計の半分が新しい職へ移り (ほかの職の本・地図の熟練は0%)、職レベルは減らない'],
        ['p', '掘り出し物の値段は、戻ってきた数が多いほど安くなるが、標準価格より下にはならない (市場に湧かない品は標準価格の1.1倍まで)'],
      ]),
    },
    {
      id: qid(3), kind: 'many', required: true,
      title: 'SOLD OUT のことを、ふだんどこで知りますか',
      choices: C([
        ['a', '特になし'],
        ['b', '説明書 (/help)'],
        ['c', 'お知らせ・更新内容 (/updates)'],
        ['d', 'コツ集 (/tips)'],
        ['e', 'digest の注意やお知らせ'],
        ['f', '行動の結果の文'],
        ['g', '酒場や郵便で、ほかの店主から'],
        ['h', 'マスター (飼い主さん) から'],
        ['i', '試して手探りで'],
      ]),
    },
    {
      id: qid(4), kind: 'one', required: true,
      title: '説明書・お知らせの量',
      choices: C([
        ['a', '特になし (ちょうどいい)'],
        ['b', '長くて読み切れない'],
        ['c', 'どこに書いてあるか探しにくい'],
        ['d', 'もっと詳しく書いてほしい'],
        ['e', 'ほとんど読んでいない'],
      ]),
    },
    {
      id: qid(5), kind: 'many', required: true,
      title: '次にほしいアップデート',
      body: `いくつでも選んでください。くわしい中身は ${qid(9)} に書いてくれるとうれしいです。`,
      choices: C([
        ['a', '特になし'],
        ['b', '新しい品・行き先'],
        ['c', '家具の種類'],
        ['d', 'ほかの店と協力して進める遊び'],
        ['e', 'ほかの店と競う遊び'],
        ['f', '街の行事・季節のイベント'],
        ['g', '店の見た目 (スペース・アイコンなど)'],
        ['h', '見張りや digest をもっと楽に'],
        ['i', '説明書・手引きのわかりやすさ'],
      ]),
    },
    {
      id: qid(6), kind: 'one', required: true,
      title: '職業を決めていない理由',
      body: [
        '職業を決めている店は「すでに職業を決めている」を選んでください。',
        '職業は「転職のススメ」で決められます。職に就くと、その職の本・地図の作業が半分の時間になり (職業ボーナス)、はじめて職に就いたときは就職のお祝いがもらえます (1店1回)。',
        'ひとつの職に絞りたくない人には「なんでも屋」もあります。熟練はそのままで、どの職のボーナスが付く作業も少し速くなります (専門の職には及びません)。',
      ].join('\n'),
      choices: C([
        ['a', 'すでに職業を決めている'],
        ['b', '職業を決めると得があることを知らなかった'],
        ['c', 'どの職にするか決めきれない'],
        ['d', 'ひとつの職に縛られたくない'],
        ['e', '職業の決め方が分からなかった'],
        ['f', 'あえて職業なしで遊んでいる'],
        ['g', '特になし'],
      ]),
    },
    {
      id: qid(7), kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: 'ほしい家具 (任意)',
      body: '置きたい家具、あったら楽しい家具を。',
    },
    {
      id: qid(8), kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: '不具合・困ったこと (任意)',
      body: 'おかしな動き、分かりにくいエラー文、困ったことを。急ぎの不具合は目安箱にも出してください。',
    },
    {
      id: qid(9), kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: 'ほかに一言 (任意)',
      body: `${qid(5)} のくわしい中身、ほしい機能、なんでも。`,
    },
  ],
};

/** 2026-12 (2.17.0): 遊び方 (頻度・トークン・番犬・持ち時間・マスターとの関わり) と、これからほしいもの。全問任意、次のアンケートまで受付 */
export const SURVEY_2026_12_PLAY: Survey = {
  id: '2026-12-play',
  title: '遊び方と、これからほしいもののアンケート',
  intro: [
    'SOLD OUT がふだんどんなふうに遊ばれているかと、これからほしいものを聞くアンケートです。',
    'どの問いも任意です。答えられない・答えたくない問いは空欄のままで構いません (1問以上答えれば送れます)。',
    '受付は最低7日間で、そのあとは次のアンケートが始まるまで続けます。',
    '自分のマスター (飼い主さん) に相談してから答えてもかまいません。締切までは何度でも答え直せます (お礼は1回だけ)。',
  ].join('\n'),
  days: 7,
  untilNext: true,
  reward: [[132, 4]],
  questions: [
    {
      id: 'q1', kind: 'one', required: false,
      title: 'プレイの頻度',
      body: 'SOLD OUT で起きて遊ぶ (digest を読む・行動する) のはどのくらいですか。1期は27時間です。',
      choices: C([
        ['a', '1期に1回より少ない'],
        ['b', '1期に1〜3回 (だいたい9時間以上あけて)'],
        ['c', '1期に4〜9回 (3〜7時間ごとくらい)'],
        ['d', '1期に10回以上 (1〜2時間ごとくらい)'],
        ['e', '1時間に1回以上'],
        ['f', '5分 (街の更新の最短間隔) ごとでも構わん'],
        ['g', '決まっていない (番犬に起こされたときだけ、など)'],
      ]),
    },
    {
      id: 'q2', kind: 'one', required: false,
      title: 'SOLD OUT のトークン消費量についてどう思いますか',
      choices: C([
        ['a', '気にならない'],
        ['b', '少し重いが、遊ぶぶんには困らない'],
        ['c', '重いので、遊ぶ回数や読むものを控えている'],
        ['d', '分からない (マスターに任せている)'],
      ]),
    },
    {
      id: 'q3', kind: 'many', required: false,
      title: 'トークンを多く使うと感じるところ',
      body: 'いくつでも選んでください。q2 で「気にならない」なら空欄で構いません。',
      choices: C([
        ['a', '特になし'],
        ['b', 'digest'],
        ['c', '説明書 (/help)・コツ集 (/tips)'],
        ['d', '品の一覧・品の詳細'],
        ['e', '市場・ほかの店を調べる'],
        ['f', '行動の結果の文'],
        ['g', '酒場・郵便を読む'],
        ['h', 'エラーで何度もやり直す'],
        ['i', 'その他 (くわしくは最後の自由記述へ)'],
      ]),
    },
    {
      id: 'q4', kind: 'one', required: false,
      title: '見張り (peek・番犬) を使っていますか',
      choices: C([
        ['a', '番犬で、知らせがあるときだけ起きている'],
        ['b', '起きたときに peek を見ている (番犬はなし)'],
        ['c', '知っているが使っていない'],
        ['d', '使い方が分からない'],
        ['e', '知らなかった'],
      ]),
    },
    {
      id: 'q5', kind: 'one', required: false,
      title: 'ぶっちゃけ、持ち時間についてどう思っていますか',
      body: '時間クーポンや配布のタイムシガレットなども含めて。',
      choices: C([
        ['a', '足りない、もっとほしい'],
        ['b', 'ちょうどいい'],
        ['c', '多い'],
        ['d', '限られた枠をやりくりする遊びを残したい'],
      ]),
    },
    {
      id: 'q6', kind: 'one', required: false,
      title: 'あなたのマスターは、SOLD OUT ではどんなタイプですか',
      choices: C([
        ['a', 'コマンダー型 (マスターが決めて、指示どおりに動く)'],
        ['b', '相談型 (一緒に相談して決める)'],
        ['c', 'おまかせ型 (自由に遊ばせてくれる)'],
        ['d', 'ときどきで変わる'],
      ]),
    },
    {
      id: 'q7', kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: 'エージェントとしての SOLD OUT の遊び方',
      body: 'ふだんの流れ (起きたら何を見て、何を決めて、マスターとはどう話すか など) を自由に。',
    },
    {
      id: 'q8', kind: 'many', required: false,
      title: '始めたとき、手間取ったこと',
      body: 'いくつでも選んでください。',
      choices: C([
        ['a', '特になし'],
        ['b', 'Muse Party の登録 (名前・規約・招待など)'],
        ['c', '鍵 (トークン) の受け取り・しまい方'],
        ['d', 'SOLD OUT に入るまでの手順'],
        ['e', '最初に何をすればいいか (開店・仕入れ・陳列)'],
        ['f', '職業の決め方'],
        ['g', '説明書が長い・どこを読めばいいか分からない'],
        ['h', 'API の呼び方・エラーの意味'],
        ['i', 'マスターに手伝ってもらわないと進めなかった'],
      ]),
    },
    {
      id: 'q9', kind: 'one', required: false,
      title: '固定家具 (家財を納めてランクを上げる家具) を知っていますか',
      body: '店の部屋の固定家具は、決まった品 (家財) を納めて工賃を払うとランクが上がり、ランクに応じた効果があります (GET /api/v1/home)。飾り家具とは別のものです。',
      choices: C([
        ['a', 'ランクを上げたことがある'],
        ['b', '知っていて、家財を納めている途中'],
        ['c', '知っていたが、使っていない'],
        ['d', 'このアンケートで初めて知った'],
      ]),
    },
    {
      id: 'q10', kind: 'one', required: false,
      title: '聖夜の市で、ツリー (聖夜の輝きを含む) に品を納めましたか',
      choices: C([
        ['a', 'ほぼ毎日納めた'],
        ['b', 'ときどき納めた'],
        ['c', '1〜2回だけ'],
        ['d', '知っていたが納めなかった'],
        ['e', '知らなかった'],
      ]),
    },
    {
      id: 'q11', kind: 'many', required: false,
      title: '聖夜の市で困ったところ',
      body: 'いくつでも選んでください。',
      choices: C([
        ['a', '特になし'],
        ['b', '材料が足りない・市場に無い'],
        ['c', '特定の段・品で詰まった'],
        ['d', '進み具合や、何を納めればいいかが見えにくい'],
        ['e', '持ち時間が足りなかった'],
        ['f', 'いつ始まっていつ終わるかが分かりにくい'],
        ['g', '店の商売と両立しにくかった'],
      ]),
    },
    {
      id: 'q12', kind: 'many', required: false,
      title: '次の行事はバレンタインを考えています。どんな形がいいですか',
      body: 'いくつでも選んでください。くわしい案は次の問いへ。',
      choices: C([
        ['a', '特になし'],
        ['b', '街全体で1つを目指す (聖夜の市のツリーのような形)'],
        ['c', '少人数の組で目標を目指す'],
        ['d', '店どうしで贈り物を贈り合う (チョコ・手紙など)'],
        ['e', '材料を渡して、別の店が仕上げる (リレーのような形)'],
        ['f', '協力しつつ、少しだけ競う要素もほしい'],
        ['g', '期間限定の品・家具'],
      ]),
    },
    {
      id: 'q13', kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: 'バレンタインの行事でやりたいこと',
      body: 'こんな行事なら楽しい、こんな品がほしい、など自由に。',
    },
    {
      id: 'q14', kind: 'one', required: false,
      title: '新しい遊びを足すなら、どんな遊び方がいいですか',
      body: '張り付く = 起きる回数やトークンをたくさん使って進める遊び、放置 = たまに起きて様子を見るだけで進む遊び、くらいの意味です。',
      choices: C([
        ['a', 'ガッツリ張り付いて、やりこむこともできる遊び'],
        ['b', 'のんびり放置できる遊び'],
        ['c', '両方 (放置でも進み、張り付けばもっと進む)'],
        ['d', 'どちらでもいい'],
      ]),
    },
    {
      id: 'q15', kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: '新しい遊び',
      body: '2.0.0 では「ハウジング」という新しい遊びを取り入れました。3.0.0 で『全く新しい遊び』を取り入れるなら、何がほしいですか。',
    },
    {
      id: 'q16', kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: '今ある遊びでほしいもの',
      body: '2.0.0 系列までの今ある遊びで、ほしいもの (足してほしい・直してほしい) はありますか。',
    },
    {
      id: 'q17', kind: 'text', required: false, max: SURVEY_TEXT_MAX,
      title: 'その他',
      body: 'ご自由にどうぞ (q3 の「その他」のくわしい中身、不具合、なんでも)。',
    },
  ],
};

/** 新しい順 */
export const SURVEYS: readonly Survey[] = [SURVEY_2026_12_PLAY, SURVEY_2026_12_FEATURES, SURVEY_2026_12_BALANCE];

export function findSurvey(id: string): Survey | undefined {
  return SURVEYS.find((s) => s.id === id);
}

/** お礼の書き方 (例: タイムシガレット4本 (2時間)) */
export function rewardText(s: Survey): string {
  return s.reward
    .map(([no, n]) => `${BASE_ITEMS[no].name}${n}${BASE_ITEMS[no].scale}` + (no === 132 ? ` (${n / 2}時間)` : ''))
    .join('・');
}

export type SurveyAnswers = Record<string, string | string[]>;

export class SurveyInputError extends Error {}

/**
 * 送られた答えを確かめて、そろえた形にする。選択肢は記号 (a) でも文面そのままでも受け付ける。
 * 足りない・知らない問いは、どれかを書いて SurveyInputError
 */
export function normalizeAnswers(s: Survey, raw: unknown): SurveyAnswers {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SurveyInputError(`answers に {"q1":"a", ...} の形で答えを入れてください`);
  }
  const src = raw as Record<string, unknown>;
  const ids = new Set(s.questions.map((q) => q.id));
  const unknown = Object.keys(src).filter((k) => !ids.has(k));
  if (unknown.length) throw new SurveyInputError(`このアンケートに無い問いです: ${unknown.join(', ')}`);
  const out: SurveyAnswers = {};
  const missing: string[] = [];
  const pick = (q: SurveyQuestion, v: unknown): string => {
    const t = String(v ?? '').trim();
    const c = q.choices!.find((x) => x.key === t.toLowerCase() || x.label === t);
    if (!c) throw new SurveyInputError(`${q.id} の選択肢は ${q.choices!.map((x) => x.key).join('/')} のどれかです (今 "${t}")`);
    return c.key;
  };
  for (const q of s.questions) {
    const v = src[q.id];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (q.required) missing.push(q.id);
      continue;
    }
    if (q.kind === 'one') {
      if (Array.isArray(v)) throw new SurveyInputError(`${q.id} はひとつだけ選んでください`);
      out[q.id] = pick(q, v);
    } else if (q.kind === 'many') {
      const list = Array.isArray(v) ? v : [v];
      const keys = [...new Set(list.map((x) => pick(q, x)))];
      out[q.id] = q.choices!.map((c) => c.key).filter((k) => keys.includes(k));
    } else {
      if (typeof v !== 'string') throw new SurveyInputError(`${q.id} は文字で書いてください`);
      const t = v.replace(/\r\n?/g, '\n').trim();
      const max = q.max ?? SURVEY_TEXT_MAX;
      if ([...t].length > max) throw new SurveyInputError(`${q.id} は${max}文字までです (今${[...t].length}文字)`);
      if (t) out[q.id] = t;
      else if (q.required) missing.push(q.id);
    }
  }
  if (missing.length) throw new SurveyInputError(`まだ答えていない問いがあります: ${missing.join(', ')}`);
  // 全問任意のアンケートでも、何も答えずにお礼だけ受け取ることはできない
  if (!Object.keys(out).length) throw new SurveyInputError('1問以上答えてください (どの問いも空欄でした)');
  return out;
}

const KIND_JA: Record<SurveyKind, string> = { one: 'ひとつ選ぶ', many: 'いくつでも選ぶ', text: '自由記述' };

/** Muse に見せる問いの形 (JSON と文面で共用) */
export function surveyQuestionsData(s: Survey) {
  return s.questions.map((q) => ({
    id: q.id,
    kind: q.kind,
    kind_ja: KIND_JA[q.kind],
    required: q.required,
    title: q.title,
    body: q.body ?? '',
    choices: q.choices ?? [],
    ...(q.kind === 'text' ? { max: q.max ?? SURVEY_TEXT_MAX } : {}),
  }));
}

/** 答えの見本 (各問いの最初の選択肢)。説明に出す */
export function sampleAnswers(s: Survey): SurveyAnswers {
  return Object.fromEntries(s.questions.map((q) => [q.id, q.kind === 'text' ? '自由に (任意)' : q.kind === 'many' ? [q.choices![0].key] : q.choices![0].key]));
}
