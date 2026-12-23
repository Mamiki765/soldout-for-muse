// SOLD OUT for Muse — 部屋の自由配置 (2.19.0)。
// 床・壁・天板の範囲、重なりの警告、前後の順番と、ドラッグで並べる編集画面。
// サーバー・観戦画面・キットの見本が同じこのファイルを使うので、編集中の絵と保存したあとの絵がずれない。
// <script src="home-editor.js"></script> で読むと window.HomeLayout ができる。画面を使わない計算だけなら Node でも動く。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
(() => {
  'use strict';

  // ---- 部屋の形 (720×405 の平行投影) ----
  // 床の座標 (u, v): 奥の角が原点。u は右下 (右の壁に沿う)、v は左下 (左の壁に沿う)。1 は画面で横1.5px・縦0.5px
  const CORNER = [303, 148];
  const FLOOR = { u: 245, v: 168 };
  const WALL_HEIGHT = 126;
  const toUV = (x, y) => {
    const a = (x - CORNER[0]) / 1.5, b = (y - CORNER[1]) * 2;
    return [(a + b) / 2, (b - a) / 2];
  };
  const toXY = (u, v) => [CORNER[0] + 1.5 * (u - v), CORNER[1] + 0.5 * (u + v)];

  // 固定家具 (絵の左上・大きさ・床に接する範囲)。foot は [手前の角の x, y (絵の左上から), u の長さ, v の長さ]
  const FIXED = {
    desk: { name: '帳簿机', x: 146, y: 131, size: [84, 79], foot: [26.7, 79, 17.8, 38.2] },
    chair: { name: '帳簿机の椅子', x: 203, y: 161, size: [40, 51], foot: [19.4, 51, 12.9, 13.8] },
    vanity: { name: '鏡台', x: 215, y: 102, size: [51, 82], foot: [18.8, 82, 12.5, 21.5] },
    coffer: { name: '出金箱', x: 254, y: 119, size: [63, 52], foot: [23, 52, 15.4, 26.6] },
    larder: { name: '食料棚', x: 307, y: 112, size: [66, 65], foot: [44.5, 65, 29.7, 14.3] },
    books: { name: '書架', x: 359, y: 96, size: [65, 98], foot: [44.9, 98, 29.9, 13.4] },
    hearth: { name: '暖炉', x: 407, y: 105, size: [107, 129], foot: [74.2, 129, 49.5, 21.9] },
    sofa: { name: 'ソファ', x: 290, y: 202, size: [101, 69], foot: [67.8, 69, 45.2, 22.1] },
    armor: { name: '鎧立て', x: 493, y: 174, size: [35, 75], foot: [19.3, 75, 12.9, 10.5] },
    bed: { name: '寝台', x: 519, y: 174, size: [145, 107], foot: [104.2, 107, 69.5, 27.2] },
  };
  // 固定家具の天板 (中心の画面座標と、中心から見た広さ)
  const FIXED_TOPS = {
    desk: { x: 187, y: 159, u: 19, v: 36 },
    vanity: { x: 240, y: 140, u: 13, v: 21 },
  };
  // 下に敷くもの。ほかの家具や人が上に乗ってよく、いつも下に描く
  const FLAT = new Set(['hay-rug', 'floor-cushion']);
  const EDGE = 3; // 天板のふちの遊び

  const footOf = (d, direction) => (direction === 'across' && d.foot_across) || d.foot;
  const topOf = (d, direction) => (direction === 'across' && d.top_across) || d.top;
  const urlOf = (d, direction) => (direction === 'across' && d.across_url) || d.url;
  /** 床に接する範囲 (足もとの点 x,y に置いたとき) */
  function boxAt(x, y, feet, foot) {
    const [u, v] = toUV(x - feet[0] + foot[0], y - feet[1] + foot[1]);
    return { u0: u - foot[2], u1: u, v0: v - foot[3], v1: v };
  }
  /** 立ち絵は足もとの点を中心に小さく */
  function personBox(p) {
    const [u, v] = toUV(p.x, p.y);
    return { u0: u - 7, u1: u + 7, v0: v - 7, v1: v + 7 };
  }
  const corners = (b) => [toXY(b.u0, b.v0), toXY(b.u1, b.v0), toXY(b.u1, b.v1), toXY(b.u0, b.v1)];
  const overlap = (a, b, slack) => Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0) > slack && Math.min(a.v1, b.v1) - Math.max(a.v0, b.v0) > slack;

  /** 天板の中心 (画面座標) と広さ。台が床に無ければ undefined */
  function surface(designs, places, parent) {
    if (Object.hasOwn(FIXED_TOPS, parent)) return FIXED_TOPS[parent];
    const p = places[parent], d = designs[parent];
    const top = d && p && p.on === 'floor' ? topOf(d, p.direction) : undefined;
    return top && { x: p.x + top[0], y: p.y + top[1], u: top[2], v: top[3] };
  }
  /** 足もとの点 (画面座標) */
  function pointOf(designs, places, id) {
    const p = places[id];
    if (!p) return undefined;
    if (p.on !== 'top') return [p.x, p.y];
    const s = surface(designs, places, p.parent);
    return s && [s.x + p.dx, s.y + p.dy];
  }
  const num = (n) => typeof n === 'number' && Number.isInteger(n) && Math.abs(n) <= 2000;

  /**
   * 1つの置き場所が決まりに合うか。合わなければ理由の文、合えば null
   * place: {on:"floor",x,y} | {on:"wall",x,y} | {on:"top",parent,dx,dy}
   */
  function problem(designs, places, id) {
    const p = places[id], d = designs[id];
    if (!d) return '持っていない家具です';
    if (p.direction !== undefined && p.direction !== 'along' && !(p.direction === 'across' && d.across_url)) return 'その家具で選べない向きです';
    if (p.on === 'floor') {
      // 自由配置では、天板用の小物も床に置ける
      if (d.mount === 'wall') return '壁の家具です (on は wall)';
      if (!num(p.x) || !num(p.y)) return 'x・y は整数で書いてください';
      return floorProblem(p.x, p.y);
    }
    if (p.on === 'wall') {
      if (d.mount !== 'wall') return '壁に掛ける家具ではありません';
      if (!num(p.x) || !num(p.y)) return 'x・y は整数で書いてください';
      const half = d.size[0] / 2;
      if (p.x - half < CORNER[0] - 2 || p.x + half > 672) return '右の壁の幅からはみ出します (x は壁の中に)';
      const h = CORNER[1] + (p.x - CORNER[0]) / 3 - p.y;
      if (h < 0) return '壁より下です (y を小さく)';
      if (h + d.feet[1] > WALL_HEIGHT) return '壁より上です (y を大きく)';
      return null;
    }
    if (p.on === 'top') {
      if (d.mount !== 'tabletop' && d.mount !== 'surface') return '台の上に置ける家具ではありません (床か壁の家具です)';
      if (!num(p.dx) || !num(p.dy)) return 'dx・dy は天板の中心からの整数です';
      const s = surface(designs, places, p.parent);
      if (!s) return `台「${p.parent}」が床に置かれていないか、天板のある家具ではありません`;
      const a = p.dx / 1.5, b = p.dy * 2;
      const u = (a + b) / 2, v = (b - a) / 2;
      if (Math.abs(u) > s.u / 2 + EDGE || Math.abs(v) > s.v / 2 + EDGE) return '足もとの点が天板の外です (dx・dy を0に近づけるか、on を floor に)';
      return null;
    }
    return 'on は floor・wall・top のどれかです';
  }
  function floorProblem(x, y) {
    const [u, v] = toUV(x, y);
    if (u >= -0.5 && v >= -0.5 && u <= FLOOR.u + 0.5 && v <= FLOOR.v + 0.5) return null;
    const near = toXY(Math.min(FLOOR.u - 1, Math.max(1, u)), Math.min(FLOOR.v - 1, Math.max(1, v))).map(Math.round);
    return `床の外です (いちばん近い床は x ${near[0]}・y ${near[1]})`;
  }

  /** 置けるけれど気になるところ (接地の範囲は絵からの推定)。people は {chara:{x,y,free}, partner} */
  function warnings(designs, places, people = {}) {
    const out = [];
    const floor = [], wall = [], tops = {};
    for (const [id, p] of Object.entries(places)) {
      const d = designs[id];
      if (!p || !d) continue;
      if (p.on === 'floor') {
        const box = boxAt(p.x, p.y, d.feet, footOf(d, p.direction));
        if (box.u0 < -4 || box.v0 < -4 || box.u1 > FLOOR.u + 4 || box.v1 > FLOOR.v + 4) out.push({ id, with: null, kind: 'edge', text: `${d.name}が床のふちから少しはみ出しています` });
        if (!FLAT.has(id)) floor.push({ id, name: d.name, box });
      } else if (p.on === 'wall') wall.push({ id, name: d.name, x: p.x, y: p.y - (p.x - CORNER[0]) / 3, d });
      else if (p.on === 'top') {
        const at = pointOf(designs, places, id);
        if (!at) continue;
        const box = boxAt(at[0], at[1], d.feet, footOf(d, p.direction));
        const s = surface(designs, places, p.parent), [u, v] = toUV(s.x, s.y);
        if (box.u0 < u - s.u / 2 - EDGE || box.v0 < v - s.v / 2 - EDGE || box.u1 > u + s.u / 2 + EDGE || box.v1 > v + s.v / 2 + EDGE) out.push({ id, with: null, kind: 'edge', text: `${d.name}が台のふちから少しはみ出しています` });
        (tops[p.parent] ??= []).push({ id, name: d.name, box });
      }
    }
    const hit = (a, b) => out.push({ id: a.id, with: b.id, kind: 'overlap', text: `${a.name}と${b.name}の足もとが重なっています` });
    const others = Object.entries(FIXED).map(([id, f]) => ({ id, name: f.name, box: boxAt(f.x, f.y, [0, 0], f.foot) }));
    for (const [id, name] of [['chara', '店主'], ['partner', '相棒']]) if (people[id]) others.push({ id, name, box: personBox(people[id]) });
    floor.forEach((a, i) => {
      for (const b of floor.slice(i + 1)) if (overlap(a.box, b.box, 3)) hit(a, b);
      for (const b of others) if (overlap(a.box, b.box, 3)) hit(a, b);
    });
    for (const list of Object.values(tops)) list.forEach((a, i) => { for (const b of list.slice(i + 1)) if (overlap(a.box, b.box, 1)) hit(a, b); });
    wall.forEach((a, i) => {
      for (const b of wall.slice(i + 1)) {
        const w = Math.min(a.x - a.d.feet[0] + a.d.size[0], b.x - b.d.feet[0] + b.d.size[0]) - Math.max(a.x - a.d.feet[0], b.x - b.d.feet[0]);
        const h = Math.min(a.y - a.d.feet[1] + a.d.size[1], b.y - b.d.feet[1] + b.d.size[1]) - Math.max(a.y - a.d.feet[1], b.y - b.d.feet[1]);
        if (w > 4 && h > 4) out.push({ id: a.id, with: b.id, kind: 'overlap', text: `${a.name}と${b.name}が壁で重なっています` });
      }
    });
    return out;
  }

  /**
   * 奥から手前へ並べた絵。depth は 1 からの連番で、この順に重ねる。
   * 床に接する範囲どうしの前後で順番を決める (足もとの y だけだと、長い寝台の脇に置いた物が寝台の後ろに回る)
   */
  function compose(designs, places, people = {}, fixedUrl = (id) => id) {
    const sprite = (id, x, y) => {
      const d = designs[id];
      return { id, name: d.name, url: urlOf(d, places[id].direction), size: d.size, feet: d.feet, x, y };
    };
    const walls = [], flats = [], nodes = [], children = {};
    for (const [id, p] of Object.entries(places)) {
      if (!p || !designs[id]) continue;
      const at = pointOf(designs, places, id);
      if (!at) continue;
      const s = sprite(id, at[0], at[1]);
      if (p.on === 'wall') walls.push(s);
      else if (p.on === 'top') (children[p.parent] ??= []).push(s);
      else if (FLAT.has(id)) flats.push(s);
      else nodes.push({ sprites: [s], box: boxAt(p.x, p.y, designs[id].feet, footOf(designs[id], p.direction)), id });
    }
    for (const [id, f] of Object.entries(FIXED)) {
      nodes.push({ id, box: boxAt(f.x, f.y, [0, 0], f.foot), sprites: [{ id: id === 'sofa' ? 'sofa-front' : 'fixed-' + id, name: '', url: fixedUrl(id), size: f.size, feet: [0, 0], x: f.x, y: f.y }] });
    }
    const byY = (a, b) => a.y - b.y || a.x - b.x;
    for (const n of nodes) n.sprites.push(...(children[n.id] ?? []).sort(byY));
    for (const id of ['chara', 'partner']) {
      const c = people[id];
      if (c) nodes.push({ id, box: personBox(c), sprites: [{ id, name: c.name ?? '', url: c.url, size: c.size, feet: c.feet, x: c.x, y: c.y, person: true }] });
    }
    for (const n of nodes) {
      const l = n.sprites.map((s) => s.x - s.feet[0]), t = n.sprites.map((s) => s.y - s.feet[1]);
      n.screen = [Math.min(...l), Math.min(...t), Math.max(...n.sprites.map((s, i) => l[i] + s.size[0])), Math.max(...n.sprites.map((s, i) => t[i] + s.size[1]))];
      n.front = n.box.u0 + n.box.u1 + n.box.v0 + n.box.v1;
      n.behind = new Set(); // これより奥のもの
    }
    nodes.forEach((a, i) => {
      for (const b of nodes.slice(i + 1)) {
        if (a.screen[0] >= b.screen[2] || b.screen[0] >= a.screen[2] || a.screen[1] >= b.screen[3] || b.screen[1] >= a.screen[3]) continue;
        // どちらかの軸でいちばん離れている向きを前後とみる (重なっていれば、めり込みの浅い向き)
        const aBack = Math.max(b.box.u0 - a.box.u1, b.box.v0 - a.box.v1);
        const bBack = Math.max(a.box.u0 - b.box.u1, a.box.v0 - b.box.v1);
        if (aBack > bBack || (aBack === bBack && a.front <= b.front)) b.behind.add(a);
        else a.behind.add(b);
      }
    });
    const rest = [...nodes].sort((a, b) => a.front - b.front);
    const ordered = [];
    while (rest.length) {
      let k = rest.findIndex((n) => ![...n.behind].some((m) => rest.includes(m)));
      if (k < 0) k = 0; // 三すくみのときは奥のものから
      ordered.push(...rest.splice(k, 1)[0].sprites);
    }
    return [...walls.sort(byY), ...flats.sort(byY), ...ordered].map((s, i) => ({ ...s, depth: i + 1 }));
  }

  /**
   * 台の向きを変えたとき、上の小物も天板に合わせて移す (places を書き換える)。
   * 天板は2つの軸が入れ替わるので、小物の (u, v) も入れ替える。画面では dx の正負が逆になるだけで、はみ出さず、戻せば元に戻る。
   * skip(id) が true の小物 (自分で置き場所を書いた物) は動かさない
   */
  function turnTop(places, parent, skip = () => false) {
    for (const [id, p] of Object.entries(places)) {
      if (p?.on === 'top' && p.parent === parent && !skip(id)) places[id] = { ...p, dx: 0 - p.dx };
    }
  }

  /**
   * 編集のあいだに部屋が変わっていたとき、こちらで動かした物だけを今の部屋に重ねる。
   * base: 編集を始めたときの配置、mine: 編集中、theirs: 今の部屋。両方で違う所へ動かした物は clash に入れる (places にはこちらの位置)
   */
  function merge(base, mine, theirs) {
    const places = {}, clash = [];
    for (const id of Object.keys(theirs)) {
      const moved = !same(mine[id], base[id]);
      places[id] = structuredClone((moved ? mine[id] : theirs[id]) ?? null);
      if (moved && !same(theirs[id], base[id]) && !same(mine[id], theirs[id])) clash.push(id);
    }
    return { places, clash };
  }

  /** GET /api/v1/home の返事から、計算に使う家具の表と置き場所を作る */
  function fromHome(h) {
    const designs = {}, places = {};
    for (const it of h.layout.items) {
      const c = h.decor.catalog.find((f) => f.id === it.id);
      if (!c) continue;
      designs[it.id] = { name: c.name, mount: c.mount, size: c.size, feet: c.feet, url: c.url, across_url: c.across_url, ...it.shape };
      places[it.id] = it.place;
    }
    return { designs, places };
  }

  // ---- 編集画面 ----
  const CSS = `
.hl { --hl-line:#b77a37; font-size:14px; }
.hl-view { overflow:auto; max-width:100%; max-height:75vh; background:#120d16; border-radius:8px; }
.hl-size { position:relative; margin:0 auto; }
.hl-stage { position:absolute; left:0; top:0; width:720px; height:405px; transform-origin:0 0; isolation:isolate; }
.hl-stage img { position:absolute; max-width:none; image-rendering:pixelated; user-select:none; -webkit-user-drag:none; pointer-events:none; }
.hl-stage img.hl-can { pointer-events:auto; cursor:grab; touch-action:none; }
.hl-stage img.hl-on { filter:drop-shadow(0 0 1px #fff) drop-shadow(0 0 2px #ffd76a); }
.hl-stage img.hl-ghost { z-index:8999; opacity:.4; }
.hl-stage svg { position:absolute; inset:0; z-index:9000; pointer-events:none; }
.hl-bar { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin:8px 0; }
.hl-bar button, .hl-bar select, .hl-bar input { width:auto; font:inherit; padding:6px 10px; border:1px solid var(--hl-line); border-radius:8px; background:transparent; color:inherit; }
.hl-bar select option { color:#2b2118; background:#fff; }
.hl-bar input[type=number] { width:5.5em; }
.hl-bar input[type=checkbox] { width:auto; }
.hl-bar button { cursor:pointer; min-width:38px; }
.hl-bar button:disabled { opacity:.45; cursor:default; }
.hl-bar button.hl-main { background:var(--hl-line); color:#fff; }
.hl-busy { opacity:.6; pointer-events:none; }
.hl-clash { margin:8px 0; padding:8px 10px; border:2px solid #d9534a; border-radius:8px; }
.hl-clash ul { margin:6px 0; padding-left:1.4em; }
.hl-warn { margin:6px 0; padding-left:1.4em; }
.hl textarea { width:100%; box-sizing:border-box; min-height:7em; font:12px/1.5 monospace; }`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const LIMIT = 4000; // POST /home の本文は 4KiB まで

  /**
   * 編集画面を el の中に作る。home は GET /api/v1/home (または /home/som…) の JSON。
   * save(body) を渡すと「保存」が出る (body は POST /api/v1/home の本文)。渡さなければ「Muse に渡す文」だけ。
   * 保存の失敗は投げる。409 のときは返事の room を e.room に付けると、並べた内容を残したまま今の部屋と比べる (rev だけ替えて送り直さないこと)。
   * close() を渡すと「閉じる」が出る
   */
  function mount(el, home, { save, close, note } = {}) {
    let designs, places, people, spot, pos;
    let base; // 読んだときの配置 (家具と立ち位置)。動かした物を見分ける元なので、編集する places・pos とは別に持つ
    function load(h) {
      home = h;
      ({ designs, places } = fromHome(h));
      people = {};
      pos = { chara: null, partner: null };
      for (const id of ['chara', 'partner']) {
        if (!h[id]) continue;
        people[id] = { ...h[id], name: id === 'chara' ? '店主' : '相棒' };
        pos[id] = h.layout.people?.[id] ?? null;
      }
      spot = h.layout.spots; // 番号の立ち位置 (自由な位置をやめたとき)
      base = structuredClone({ ...places, ...pos });
    }
    load(home);
    const history = [];
    let clash = []; // ほかでも動かされていて、どちらの位置にするか選んでいない物
    let sel = Object.keys(designs).find((id) => places[id]) ?? 'chara', snap = true, zoom = 1, busy = false, message = '';
    const isPerson = (id) => id === 'chara' || id === 'partner';
    const snapshot = () => JSON.stringify([places, pos]);
    const remember = () => { history.push(snapshot()); if (history.length > 100) history.shift(); };
    const now = () => {
      const r = {};
      for (const id of Object.keys(people)) r[id] = { ...people[id], ...(pos[id] ?? { x: spot[id].x, y: spot[id].y }) };
      return r;
    };
    const fixedUrl = (id) => home.layout.fixed_front.find((f) => f.id === id).url;

    el.classList.add('hl');
    el.innerHTML = `<style>${CSS}</style>
      <div class="hl-view"><div class="hl-size"><div class="hl-stage"></div></div></div>
      <div class="hl-tools"></div>`;
    const view = el.querySelector('.hl-view'), sizeBox = el.querySelector('.hl-size'), stage = el.querySelector('.hl-stage'), tools = el.querySelector('.hl-tools');
    let scale = 1;
    function resize() {
      scale = Math.max(0.3, (view.clientWidth || 720) / 720) * zoom;
      sizeBox.style.width = 720 * scale + 'px';
      sizeBox.style.height = 405 * scale + 'px';
      stage.style.transform = `scale(${scale})`;
    }

    function changes() {
      const list = [];
      for (const id of Object.keys(designs)) {
        // 向きを変えた台の上の小物は、サーバーも台に合わせて移すので、元と同じ位置でもはっきり書く
        const on = places[id]?.on === 'top' ? places[id].parent : undefined;
        const turned = places[on] && base[on] && places[on].direction !== base[on].direction;
        if (same(places[id], base[id]) && !turned) continue;
        const p = places[id] ?? null;
        // direction を省くと今の向きのままになるので、横向きから戻したときは along と書く
        list.push({ id, place: p && !p.direction && base[id]?.direction ? { ...p, direction: 'along' } : p });
      }
      for (const id of Object.keys(people)) if (!same(pos[id], base[id])) list.push({ id, place: pos[id] });
      return list;
    }
    const body = () => ({ action: 'layout_update', if_rev: home.rev, changes: changes() });

    function draw() {
      const who = now();
      const layers = compose(designs, places, who, fixedUrl);
      const warn = warnings(designs, places, who);
      const poly = (pts, attr) => `<polygon points="${pts.map((p) => p.join(',')).join(' ')}" ${attr}/>`;
      let svg = '';
      const d = designs[sel], p = places[sel];
      const mount_ = isPerson(sel) ? 'floor' : d?.mount;
      if (mount_ && mount_ !== 'wall') svg += poly([toXY(0, 0), toXY(FLOOR.u, 0), toXY(FLOOR.u, FLOOR.v), toXY(0, FLOOR.v)], 'fill="none" stroke="#7fe0a0" stroke-dasharray="4 3"');
      if (mount_ === 'wall') svg += poly([[CORNER[0], CORNER[1]], [669, 270], [669, 270 - WALL_HEIGHT], [CORNER[0], CORNER[1] - WALL_HEIGHT]], 'fill="none" stroke="#7fe0a0" stroke-dasharray="4 3"');
      if (mount_ === 'tabletop' || mount_ === 'surface') for (const id of tables()) {
        const s = surface(designs, places, id);
        const [u, v] = toUV(s.x, s.y);
        svg += poly(corners({ u0: u - s.u / 2, u1: u + s.u / 2, v0: v - s.v / 2, v1: v + s.v / 2 }), 'fill="#7fe0a033" stroke="#7fe0a0"');
      }
      const bad = warn.some((w) => w.id === sel || w.with === sel);
      const style = `fill="${bad ? '#ff6b5a44' : '#ffd76a33'}" stroke="${bad ? '#ff6b5a' : '#ffd76a'}"`;
      if (isPerson(sel) && who[sel]) svg += poly(corners(personBox(who[sel])), style);
      else if (p && p.on !== 'wall') {
        const at = pointOf(designs, places, sel);
        if (at) svg += poly(corners(boxAt(at[0], at[1], d.feet, footOf(d, p.direction))), style);
      }
      const bg = `<img src="${esc(home.bg.url)}" alt="部屋" width="720" height="405" style="left:0;top:0;z-index:0">`;
      stage.innerHTML = bg + layers.map((l) => `<img src="${esc(l.url)}" alt="${esc(l.name)}" width="${l.size[0]}" height="${l.size[1]}" ${designs[l.id] || l.person ? `class="hl-can${l.id === sel ? ' hl-on' : ''}" data-hl="${esc(l.id)}"` : ''} style="left:${l.x - l.feet[0]}px;top:${l.y - l.feet[1]}px;z-index:${l.depth}" draggable="false">`).join('')
        // 選んだ物がほかの家具の後ろに隠れても見失わないように、うすく重ねて見せる
        + layers.filter((l) => l.id === sel).map((l) => `<img class="hl-ghost" src="${esc(l.url)}" alt="" width="${l.size[0]}" height="${l.size[1]}" style="left:${l.x - l.feet[0]}px;top:${l.y - l.feet[1]}px">`).join('')
        + `<svg viewBox="0 0 720 405" width="720" height="405">${svg}</svg>`;
      panel(warn);
    }
    const tables = () => [...Object.keys(FIXED_TOPS), ...Object.keys(designs).filter((id) => surface(designs, places, id))];
    const where = (id, p = isPerson(id) ? pos[id] : places[id]) => {
      if (isPerson(id)) return p ? '自由な位置' : '番号の立ち位置';
      if (!p) return '収納中';
      return p.on === 'floor' ? '床' : p.on === 'wall' ? '壁' : (FIXED[p.parent]?.name ?? designs[p.parent]?.name) + 'の上';
    };
    const nameOf = (id) => people[id]?.name ?? designs[id].name;
    const spell = (id, p) => where(id, p) + (p ? ` (${p.on === 'top' ? `dx ${p.dx}・dy ${p.dy}` : `x ${p.x}・y ${p.y}`}${p.direction ? '・横向き' : ''})` : '');
    /** Muse に渡す文。書いたあとに部屋が変わっていても、ほかの編集を消さないように元の位置も添える */
    function request() {
      const b = body();
      const before = Object.fromEntries(b.changes.map((c) => [c.id, base[c.id] ?? null]));
      return `部屋の家具を、次のとおりに並べてください。\nPOST /api/v1/home\n${JSON.stringify(b)}\n`
        + '409 のときは、rev だけ替えて送り直さないでください。GET /api/v1/home の layout (items の place と people) を見て、動かす物が下の「元の位置」のままなら今の rev に替えて送り、違っていたら、ほかで動かされているので、どうするか聞いてください。\n'
        + `元の位置 (null は収納中、chara・partner は番号の立ち位置): ${JSON.stringify(before)}`;
    }
    function panel(warn) {
      const p = isPerson(sel) ? (pos[sel] ?? spot[sel]) : places[sel];
      const d = designs[sel];
      const list = changes();
      const text = request();
      const long = new TextEncoder().encode(JSON.stringify(body())).length > LIMIT;
      const xy = p && (p.on === 'top' ? ['dx', 'dy'] : ['x', 'y']);
      tools.innerHTML = `
        <div class="hl-bar"><label>選ぶ <select data-hl-pick>${[...Object.keys(people), ...Object.keys(designs)].map((id) => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(nameOf(id))} (${esc(where(id))})</option>`).join('')}</select></label>
          <button data-hl-do="zoom">${zoom === 1 ? '大きく見る' : '全体を見る'}</button>
          <label><input type="checkbox" data-hl-snap${snap ? ' checked' : ''}> 目盛りにそろえる</label></div>
        <div class="hl-bar">
          ${p ? `<button data-hl-move="-1,0" aria-label="左へ">←</button><button data-hl-move="0,-1" aria-label="上へ">↑</button><button data-hl-move="0,1" aria-label="下へ">↓</button><button data-hl-move="1,0" aria-label="右へ">→</button>
          ${xy.map((k) => `<label>${k} <input type="number" step="1" data-hl-num="${k}" value="${p[k]}"></label>`).join('')}` : ''}
          ${d?.across_url && p ? `<button data-hl-do="turn">向きを変える</button>` : ''}
          ${isPerson(sel) ? (pos[sel] ? '<button data-hl-do="spot">番号の立ち位置に戻す</button>' : '') : `<button data-hl-do="${p ? 'store' : 'put'}">${p ? '収納する' : '部屋に出す'}</button>`}
          <button data-hl-do="undo"${history.length ? '' : ' disabled'}>元に戻す</button></div>
        ${clash.length ? `<div class="hl-clash" role="alert">編集しているあいだに、次の物はほかの画面か Muse でも動かされていました。どちらにするか選ぶと保存できます。
          <ul>${clash.map((id) => `<li>${esc(nameOf(id))}: この画面 ${esc(spell(id, isPerson(id) ? pos[id] : places[id]))} ／ 今の部屋 ${esc(spell(id, base[id]))}</li>`).join('')}</ul>
          <div class="hl-bar"><button data-hl-do="theirs">今の部屋の位置にする</button><button data-hl-do="mine">この画面の位置にする</button></div></div>` : ''}
        ${message ? `<p role="status">${esc(message)}</p>` : ''}
        ${warn.length ? `<ul class="hl-warn">${warn.map((w) => `<li>${esc(w.text)}</li>`).join('')}</ul><small>このままでも保存できます。</small>` : ''}
        <div class="hl-bar">
          ${save ? `<button class="hl-main" data-hl-do="save"${!list.length || long || clash.length ? ' disabled' : ''}>保存する (${list.length}件)</button>` : ''}
          <button data-hl-do="copy"${list.length && !clash.length ? '' : ' disabled'}>Museに渡す文をコピー</button>
          ${close ? '<button data-hl-do="close">閉じる</button>' : ''}</div>
        ${long ? '<p>一度に送れる長さを超えました。いくつか元に戻して、分けて送ってください。</p>' : ''}
        ${note ? `<small>${esc(note)}</small>` : ''}
        ${list.length && !save ? `<textarea readonly aria-label="Museに渡す文">${esc(text)}</textarea>` : ''}`;
      tools.dataset.text = text;
      // 保存の返事を待つあいだは動かせない (返事のあとに描き直すので、動かしても消えてしまう)
      stage.classList.toggle('hl-busy', busy);
      if (busy) for (const c of tools.querySelectorAll('button, input, select')) c.disabled = true;
    }

    const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
    function onFloor(x, y) {
      let [u, v] = toUV(x, y);
      if (snap) { u = Math.round(u / 4) * 4; v = Math.round(v / 4) * 4; }
      const q = toXY(clamp(u, 1, FLOOR.u - 1), clamp(v, 1, FLOOR.v - 1));
      return { x: Math.round(q[0]), y: Math.round(q[1]) };
    }
    function onTop(id, x, y) {
      const s = surface(designs, places, id);
      const a = (x - s.x) / 1.5, b = (y - s.y) * 2;
      const u = clamp((a + b) / 2, -s.u / 2, s.u / 2), v = clamp((b - a) / 2, -s.v / 2, s.v / 2);
      return { on: 'top', parent: id, dx: Math.round(1.5 * (u - v)), dy: Math.round((u + v) / 2) };
    }
    /** 画面の点 x,y (足もと) の置き場所へ。小物は天板の上ならそこに、外なら床に。ontop なら近くの台に載せる */
    function moveTo(id, x, y, ontop = false) {
      if (isPerson(id)) { pos[id] = onFloor(x, y); return; }
      const d = designs[id];
      const turn = places[id]?.direction === 'across' ? { direction: 'across' } : {};
      if (d.mount === 'wall') {
        const half = d.size[0] / 2;
        const px = Math.round(clamp(x, CORNER[0] - 2 + half, 672 - half));
        const line = CORNER[1] + (px - CORNER[0]) / 3;
        let h = line - y;
        if (snap) h = Math.round(h / 4) * 4;
        places[id] = { on: 'wall', x: px, y: Math.ceil(line - clamp(h, 1, WALL_HEIGHT - d.feet[1])), ...turn };
        return;
      }
      const near = tables().filter((t) => t !== id).map((t) => {
        const s = surface(designs, places, t);
        const q = onTop(t, x, y);
        return { t, far: Math.hypot(s.x + q.dx - x, (s.y + q.dy - y) * 2) };
      }).sort((a, b) => a.far - b.far)[0];
      if (d.mount !== 'floor' && near && (ontop || near.far < 4)) places[id] = { ...onTop(near.t, x, y), ...turn };
      else places[id] = { on: 'floor', ...onFloor(x, y), ...turn };
    }
    const at = (id) => isPerson(id) ? [now()[id].x, now()[id].y] : pointOf(designs, places, id);

    let drag;
    stage.addEventListener('pointerdown', (ev) => {
      if (busy) return;
      const box = stage.getBoundingClientRect();
      const x = (ev.clientX - box.left) / scale, y = (ev.clientY - box.top) / scale;
      const hit = ev.target.closest('[data-hl]');
      if (!hit) return;
      sel = hit.dataset.hl;
      const from = at(sel);
      drag = { id: sel, dx: from[0] - x, dy: from[1] - y, x, y, moved: false, pointer: ev.pointerId };
      stage.setPointerCapture(ev.pointerId);
      ev.preventDefault();
      draw();
    });
    stage.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.pointer) return;
      const box = stage.getBoundingClientRect();
      const x = (ev.clientX - box.left) / scale, y = (ev.clientY - box.top) / scale;
      if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) * scale < 4) return;
      if (!drag.moved) { remember(); drag.moved = true; message = ''; }
      moveTo(drag.id, x + drag.dx, y + drag.dy);
      draw();
    });
    const drop = () => { drag = undefined; };
    stage.addEventListener('pointerup', drop);
    stage.addEventListener('pointercancel', drop);

    /** 台をしまうと、上の小物も一緒にしまう */
    function store_(id) {
      const kids = Object.keys(places).filter((k) => places[k]?.on === 'top' && places[k].parent === id);
      for (const k of [id, ...kids]) places[k] = null;
      message = kids.length ? `上の ${kids.map((k) => designs[k].name).join('・')} も一緒に収納します` : '';
    }
    /** 今の部屋と合わせたあと、台が無くなった・天板からはみ出した小物を直す。直した物の名前を返す */
    function tidy() {
      const fixed = [];
      for (const [id, p] of Object.entries(places)) {
        if (!p || !problem(designs, places, id)) continue;
        const s = p.on === 'top' ? surface(designs, places, p.parent) : undefined;
        places[id] = s ? { ...p, ...onTop(p.parent, s.x + p.dx, s.y + p.dy) } : null;
        fixed.push(`${designs[id].name} (${where(id)})`);
      }
      return fixed.length ? `台に合わせて直しました: ${fixed.join('・')}。` : '';
    }
    /** 保存しようとしたら部屋が変わっていた。動かした物を残したまま、ほかの変更を取り込む */
    function catchUp(room) {
      const before = base, mine = { ...places, ...pos };
      load(room);
      const m = merge(before, mine, base);
      for (const id of Object.keys(places)) places[id] = m.places[id];
      for (const id of Object.keys(people)) pos[id] = m.places[id];
      clash = m.clash;
      history.length = 0; // 前の部屋の並びには戻せない
      if (!isPerson(sel) && !designs[sel] || isPerson(sel) && !people[sel]) sel = 'chara';
      const note_ = tidy();
      message = !changes().length ? 'この並びは、もう部屋に入っています。'
        : `まだ保存していません。編集しているあいだに部屋が変わっていたので、今の部屋に合わせました。${note_}${clash.length ? '' : '並びを確かめて、もう一度「保存する」を押してください。'}`;
    }
    /** 値を直接変える。決まりに合わなければ戻して理由を出す */
    function edit(fn) {
      const before = snapshot();
      fn();
      const why = isPerson(sel) ? floorProblem(now()[sel].x, now()[sel].y) : places[sel] && problem(designs, places, sel);
      if (why) { restore(before); message = why; } else { history.push(before); message = ''; }
      draw();
    }
    function restore(s) {
      const [a, b] = JSON.parse(s);
      for (const k of Object.keys(places)) delete places[k];
      Object.assign(places, a);
      Object.assign(pos, b);
    }
    const target = () => isPerson(sel) ? (pos[sel] ??= { x: spot[sel].x, y: spot[sel].y }) : places[sel];
    tools.addEventListener('change', (ev) => {
      if (busy) return;
      const t = ev.target;
      if (t.dataset.hlPick !== undefined) { sel = t.value; message = ''; draw(); }
      if (t.dataset.hlSnap !== undefined) snap = t.checked;
      if (t.dataset.hlNum) edit(() => { target()[t.dataset.hlNum] = Math.round(Number(t.value)); });
    });
    tools.addEventListener('click', async (ev) => {
      const b = ev.target.closest('button');
      if (!b || busy) return;
      if (b.dataset.hlMove) {
        const [mx, my] = b.dataset.hlMove.split(',').map(Number);
        edit(() => { const p = target(); if (p.on === 'top') { p.dx += mx; p.dy += my; } else { p.x += mx; p.y += my; } });
        return;
      }
      switch (b.dataset.hlDo) {
        case 'zoom': zoom = zoom === 1 ? 2 : 1; resize(); draw(); break;
        case 'turn': edit(() => { const p = target(); if (p.direction === 'across') delete p.direction; else p.direction = 'across'; turnTop(places, sel); }); break;
        case 'store': remember(); store_(sel); draw(); break;
        case 'put': remember(); message = ''; moveTo(sel, 400, designs[sel].mount === 'wall' ? 120 : 300, designs[sel].mount === 'tabletop'); draw(); break;
        case 'spot': remember(); pos[sel] = null; draw(); break;
        case 'undo': restore(history.pop()); message = ''; draw(); break;
        case 'close': close(); break;
        case 'copy':
          try { await navigator.clipboard.writeText(tools.dataset.text); message = 'コピーしました。Museに貼って渡してください'; }
          catch { message = 'コピーできませんでした。下の文を選んでコピーしてください'; }
          draw();
          if (message.startsWith('コピーできません') && !tools.querySelector('textarea')) tools.insertAdjacentHTML('beforeend', `<textarea readonly>${esc(tools.dataset.text)}</textarea>`);
          break;
        case 'save':
          drop();
          busy = true; message = '保存しています'; draw();
          try { await save(body()); message = '保存しました'; }
          catch (e) {
            if (e.room?.layout) catchUp(e.room);
            else message = '保存できませんでした: ' + e.message + ' (並べた内容はこの画面に残っています)';
          }
          busy = false; draw(); break;
        case 'theirs': case 'mine': {
          if (b.dataset.hlDo === 'theirs') for (const id of clash) (isPerson(id) ? pos : places)[id] = structuredClone(base[id] ?? null);
          clash = [];
          message = tidy();
          draw(); break;
        }
      }
    });
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : undefined;
    watch?.observe(view);
    resize();
    draw();
    return { changes, body, destroy: () => { watch?.disconnect(); el.innerHTML = ''; } };
  }

  globalThis.HomeLayout = { FLOOR, CORNER, WALL_HEIGHT, FIXED, FIXED_TOPS, FLAT, toUV, toXY, boxAt, overlap, surface, pointOf, problem, floorProblem, warnings, compose, turnTop, merge, fromHome, mount };
})();
