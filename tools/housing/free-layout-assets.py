#!/usr/bin/env python3
"""SOLD OUT for Muse — 自由配置 (2.19.0) の下ごしらえ。

1. 固定家具の切り抜き public/home/fixed-front/*.png: 今の部屋の絵 (room-1.png) から、固定家具の形だけを抜く。
   部屋の絵に重ねても1画素も変わらず、固定家具の後ろに置いた飾り家具だけが隠れる。
2. 飾り家具の床に接する範囲 src/home/footprints.json: 絵のいちばん下の角 (手前の角) と、そこから床の2軸に沿った長さ。
   絵から推定した値で、重なりの警告と前後の順番に使う (置けるかどうかの判定には使わない)。

使い方: python3 tools/housing/free-layout-assets.py   (Pillow が要る。家具の絵や部屋の絵を足した・替えたときに回す)
This program is free software under the GNU GPL v2 or later. See LICENSE.
"""
import json
import os

from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
at = lambda *p: os.path.join(ROOT, *p)
# 奥に置けるものが無い (壁・床に付いている) 扉・吊り灯・薬棚・絨毯は切り抜かない。ソファは前からある sofa-front.png
FRONT = ['desk', 'chair', 'vanity', 'coffer', 'larder', 'books', 'hearth', 'armor', 'bed']


def cutouts():
    with open(at('kit', 'home', 'fixed', 'fixtures.json'), encoding='utf-8') as f:
        fixtures = json.load(f)['fixtures']
    room = Image.open(at('public', 'home', 'room-1.png')).convert('RGB')
    os.makedirs(at('public', 'home', 'fixed-front'), exist_ok=True)
    for name in FRONT:
        x, y = fixtures[name]['origin']
        mask = Image.open(at('kit', 'home', 'fixed', fixtures[name]['src'])).convert('RGBA').getchannel('A')
        mask = mask.point(lambda a: 255 if a >= 128 else 0)
        part = room.crop((x, y, x + mask.width, y + mask.height)).convert('RGBA')
        part.putalpha(mask)
        clear = Image.new('RGBA', part.size, (0, 0, 0, 0))
        clear.paste(part, (0, 0), mask)
        clear.save(at('public', 'home', 'fixed-front', name + '.png'))


def footprint(path):
    """[手前の角の x, y (絵の左上から), 右下へ向かう軸の長さ, 左下へ向かう軸の長さ]。軸の長さ1は画面で横1.5px・縦0.5px"""
    im = Image.open(path).convert('RGBA')
    a = im.getchannel('A').load()
    solid = [(x, y) for y in range(im.height) for x in range(im.width) if a[x, y] >= 128]
    bottom = max(y for _, y in solid)
    low = [x for x, y in solid if y == bottom]
    fx = (min(low) + max(low) + 1) / 2
    fy = bottom + 1
    # 手前の角から床の線 (横3・縦1の傾き) を引いて、その線の近くか下に絵があるいちばん外まで
    on = [x for x, y in solid if y + 1 >= fy - abs(x + 0.5 - fx) / 3 - 5]
    return [round(fx, 1), fy, round((fx - min(on)) / 1.5, 1), round((max(on) + 1 - fx) / 1.5, 1)]


def footprints():
    with open(at('src', 'home', 'layout.json'), encoding='utf-8') as f:
        furniture = json.load(f)['furniture']
    out = {}
    for d in furniture:
        if d['mount'] == 'wall':
            continue
        path = at('kit', 'home', d['file']) if d.get('file') else at('public', 'home', d['id'] + '.png')
        out[d['id']] = {'along': footprint(path)}
        if d.get('across'):
            out[d['id']]['across'] = footprint(at('public', 'home', d['across']))
    with open(at('src', 'home', 'footprints.json'), 'w', encoding='utf-8') as f:
        f.write('{\n' + ',\n'.join(f'  {json.dumps(k)}: {json.dumps(v)}' for k, v in out.items()) + '\n}\n')


if __name__ == '__main__':
    cutouts()
    footprints()
