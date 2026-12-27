# SOLD OUT ミューズ街 — 部屋を1枚の画像にする (Python + Pillow。2.19.0)
# 絵はこのキットの home/ のものを使うので、サーバーから取るのは配置の JSON と、店主・相棒のドット絵 (はじめの1回) だけ。
# 使い方:
#   curl -s -H "Authorization: Bearer $SOLDOUT_TOKEN" "https://(サーバー)/api/v1/home?format=json" > home.json
#   python make_room.py --home home.json --out room.png      今の部屋 (標準の配置も自由配置も同じ)
#   動く絵 (APNG) の家具が部屋にあると、出てくる PNG も動く。--still なら1コマ目だけの軽い絵
#   python make_room.py --list --out furniture.png           飾り家具ぜんぶの名前つき一覧 (通信なし)
# ほかの店の部屋は /api/v1/home/som0001。--scale 1〜4 で大きさ (既定2倍)。
# This program is free software under the GNU GPL v2 or later. See LICENSE.
import argparse, io, json, os, re, sys, urllib.request
from urllib.parse import unquote, urlsplit
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
KIT_HOME = os.path.join(HERE, 'home')
STATIC = '/view/home/static/'
PAPER, INK, SUB, LINE = (250, 243, 228), (60, 40, 25), (130, 105, 80), (214, 196, 166)
MOUNTS = [('floor', '床に置く'), ('surface', '床にも天板にも置ける'), ('tabletop', '天板に置く (自由配置なら床にも)'), ('wall', '壁に掛ける')]


def decode(data):
    """最後まで読めるか確かめて開き、[(コマの絵, 出しておくミリ秒)] にする。動かない絵は1コマ。絵でない・途中で切れているときは OSError"""
    im = Image.open(io.BytesIO(data))
    frames = []
    for n in range(getattr(im, 'n_frames', 1)):
        im.seek(n)
        frames.append((im.convert('RGBA'), max(10, round(im.info.get('duration') or 100))))
    return frames


def picture(url, cache):
    """URL の絵を開く。キットにあればそれを、無ければ一度だけ取って cache に残す (同じ名前の絵は中身が変わらない)"""
    path = unquote(urlsplit(url).path)
    name = path.split(STATIC, 1)[1] if STATIC in path else os.path.basename(path)
    if not re.fullmatch(r'[\w-][\w.-]*(/[\w-][\w.-]*)*', name):
        raise ValueError(f'絵の名前が読めません: {url}')
    if STATIC in path and os.path.isfile(os.path.join(KIT_HOME, name)):
        with open(os.path.join(KIT_HOME, name), 'rb') as f:
            return decode(f.read())
    file = os.path.join(cache, name.replace('/', '_'))
    try:
        with open(file, 'rb') as f:
            return decode(f.read())
    except OSError:
        pass  # まだ無いか、壊れている。取り直す
    if urlsplit(url).scheme not in ('http', 'https'):
        raise ValueError(f'絵の URL が http ではありません: {url}')
    # 絵は合言葉なしで読める。トークンは送らない
    req = urllib.request.Request(url, headers={'User-Agent': 'soldout-kit'})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read()
    frames = decode(data)  # 絵として読めたものだけを残す
    os.makedirs(cache, exist_ok=True)
    with open(file + '.tmp', 'wb') as f:
        f.write(data)
    os.replace(file + '.tmp', file)
    print(f'取りました: {name}', file=sys.stderr)
    return frames


def enlarge(im, scale):
    return im.resize((im.width * scale, im.height * scale), Image.NEAREST) if scale > 1 else im


def frame_at(frames, ms):
    """始まりから ms ミリ秒のときに出ているコマ。短い動きはくり返す"""
    ms %= sum(d for _, d in frames)
    for im, d in frames:
        if ms < d:
            return im
        ms -= d


def timeline(moves):
    """部屋のコマの [(始まり, ミリ秒)]。いちばん長い動きの1周のあいだに、どれかの絵が変わるところで切る。動く絵が無ければ1コマ"""
    total = max((sum(d for _, d in f) for f in moves), default=0)
    cuts = {0}
    for frames in moves:
        t = 0
        while t < total:
            for _, d in frames:
                t += d
                cuts.add(min(t, total))
    cuts = sorted(cuts)
    return [(a, b - a) for a, b in zip(cuts, cuts[1:])] or [(0, 0)]


def room(home, cache, scale, still=False):
    """
    背景の上に、depth (なければ y) の小さい順に足もとを合わせて重ねる。スペースの私室と同じ重ね方。
    返すのは [(部屋の絵, 出しておくミリ秒)]。動く家具が無ければ1コマ。長さは、いちばん長い動きの1周ぶん
    """
    canvas = Image.new('RGBA', tuple(home['bg']['size']))
    canvas.alpha_composite(picture(home['bg']['url'], cache)[0][0])
    layers = list((home.get('decor') or {}).get('layers') or [])
    layers += [home[k] for k in ('chara', 'partner') if home.get(k)]
    sprites = []
    for c in sorted(layers, key=lambda c: c['y'] if c.get('depth') is None else c['depth']):
        frames = picture(c['url'], cache)
        sprites.append((c, frames[:1] if still else frames))

    def put(on, c, im):
        if im.size != tuple(c['size']):
            im = im.resize(tuple(c['size']), Image.NEAREST)
        # paste と違い alpha_composite は負の位置に置けないので、同じ大きさの透明な紙に置いてから重ねる
        sheet = Image.new('RGBA', on.size)
        sheet.paste(im, (c['x'] - c['feet'][0], c['y'] - c['feet'][1]))
        on.alpha_composite(sheet)

    # いちばん奥の動く家具より後ろは、どのコマでも同じなので1回だけ描く
    while sprites and len(sprites[0][1]) == 1:
        c, frames = sprites.pop(0)
        put(canvas, c, frames[0][0])
    out = []
    for now, ms in timeline([f for _, f in sprites if len(f) > 1]):
        sheet = canvas.copy()
        for c, frames in sprites:
            put(sheet, c, frame_at(frames, now))
        out.append((enlarge(sheet.convert('RGB'), scale), ms))
    return out


def fit_text(d, xy, text, font_path, size, width, fill):
    font = ImageFont.truetype(font_path, size)
    while size > 8 and d.textlength(text, font=font) > width:
        size -= 1
        font = ImageFont.truetype(font_path, size)
    d.text(xy, text, font=font, fill=fill, anchor='ma')


def furniture_list(font_path, scale, cols=8):
    """飾り家具の一覧。名前と、配置に使う id を添える"""
    with open(os.path.join(KIT_HOME, 'layout.json'), encoding='utf-8') as f:
        # 配る店を決めている限定の家具は、一覧には出さない
        items = [i for i in json.load(f)['furniture'] if not i.get('limited')]
    cell, pad, head, label = 118 * scale, 4 * scale, 28 * scale, 30 * scale
    box_w = cell - pad * 2
    box_h = max(i['size'][1] for i in items) * scale
    tall = box_h + label + pad * 3
    rows = []  # (見出し, None) か (None, 家具の並び)
    for mount, title in MOUNTS:
        own = [i for i in items if i['mount'] == mount]
        if own:
            rows.append((f'{title} ({len(own)})', None))
            rows += [(None, own[n:n + cols]) for n in range(0, len(own), cols)]
    canvas = Image.new('RGB', (cell * cols + pad * 2, sum(head if t else tall for t, _ in rows) + pad * 2), PAPER)
    d = ImageDraw.Draw(canvas)
    y = pad
    for title, row in rows:
        if title:
            d.text((pad * 2, y + head // 2), title, font=ImageFont.truetype(font_path, 14 * scale), fill=INK, anchor='lm')
            y += head
            continue
        for n, i in enumerate(row):
            left = pad + cell * n
            x, floor = left + cell // 2, y + pad + box_h
            d.rectangle((left + scale, y, left + cell - scale, y + tall - pad), outline=LINE, width=max(1, scale // 2))
            im = Image.open(os.path.join(KIT_HOME, i.get('file') or i['id'] + '.png')).convert('RGBA')
            # 小さな物も見えるように、枠に入るだけ整数倍で大きくする (部屋の中での大きさの比とは違う)
            im = enlarge(im, max(1, min(box_w // im.width, box_h // im.height, scale * 3)))
            canvas.paste(im, (x - im.width // 2, floor - im.height), im)
            fit_text(d, (x, floor + pad // 2), i['name'], font_path, 12 * scale, box_w, INK)
            fit_text(d, (x, floor + pad // 2 + 17 * scale), i['id'], font_path, 8 * scale, box_w, SUB)
        y += tall
    return canvas


def main():
    ap = argparse.ArgumentParser(description='部屋・家具の一覧を1枚の PNG にする')
    what = ap.add_mutually_exclusive_group(required=True)
    what.add_argument('--home', help='GET /api/v1/home?format=json の返事を保存したファイル (- なら標準入力)')
    what.add_argument('--list', action='store_true', help='飾り家具ぜんぶの名前つき一覧')
    ap.add_argument('--out', help='書き出す PNG (既定は room.png / furniture.png)')
    ap.add_argument('--scale', type=int, choices=[1, 2, 3, 4], default=2, help='ドットを何倍にするか。動く家具のある部屋を4倍で描くとメモリを1GB以上使うことがある (2倍までか --still が安全)')
    ap.add_argument('--still', action='store_true', help='動く家具があっても、動かない軽い PNG にする')
    ap.add_argument('--font', default=os.path.join(HERE, 'fonts', 'ShipporiMinchoB1-ExtraBold.ttf'), help='一覧の文字の書体 (日本語の入ったもの)')
    ap.add_argument('--cache', default=os.path.join(HERE, 'cache'), help='取った絵を残すフォルダ')
    a = ap.parse_args()
    if a.list:
        if not os.path.isfile(a.font):
            sys.exit(f'書体がありません: {a.font} (キットの fonts/ を一緒に置くか、--font で日本語の書体を選んでください)')
        frames = [(furniture_list(a.font, a.scale), 0)]
    else:
        try:
            if a.home == '-':
                home = json.loads(sys.stdin.buffer.read().decode('utf-8-sig'))
            else:
                with open(a.home, encoding='utf-8-sig') as f:
                    home = json.load(f)
        except ValueError:
            sys.exit('JSON として読めません。GET /api/v1/home?format=json の返事をそのまま保存してください (?format=json が無いと文字版が返ります)')
        home = home.get('room', home)  # POST /api/v1/home の返事でもよい
        if 'bg' not in home:
            sys.exit(f"部屋の JSON ではありません: {home.get('error', 'bg がありません')}")
        try:
            frames = room(home, a.cache, a.scale, a.still)
        except (OSError, ValueError) as e:
            sys.exit(f'絵を読めませんでした: {e}')
    out = a.out or ('furniture.png' if a.list else 'room.png')
    im = frames[0][0]
    if len(frames) > 1:
        im.save(out, format='PNG', save_all=True, append_images=[f for f, _ in frames[1:]], duration=[d for _, d in frames], loop=0)
    else:
        im.save(out)
    print(out)


if __name__ == '__main__':
    main()
