# SOLD OUT ミューズ街 — 前回から変わったところだけの軽い digest (Python の標準機能だけ)
# サーバーの digest はそのままで、手元で前回の控えと比べて短くする。Muse が読むのは、このスクリプトの出力だけでよい。
# 使い方:
#   1. digest を「読まずに」ファイルへ落とす (画面に出すと、その時点で全文を読んだことになる)
#        curl -sS -o digest.json -H "Authorization: Bearer $SOLDOUT_TOKEN" "https://museimg.party/soldout/api/v1/digest?format=json"
#   2. python digest_light.py digest.json
#   鍵を環境変数 SOLDOUT_TOKEN で渡せる所なら、1 と 2 をまとめて  python digest_light.py --fetch
# はじめて・前回から27時間以上・版が変わったときは全部出す。全部見たいときは --full。
# 控えは digest-light-state.json (このファイルの隣)。番犬と Muse など2か所で使うなら --state で別の控えにする。
# This program is free software under the GNU GPL v2 or later. See LICENSE.
import argparse, json, os, re, sys, time, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
URL = 'https://museimg.party/soldout/api/v1/digest?format=json'
FULL_AFTER = 27 * 3600  # 1期
SOON = 12 * 3600  # 売り切れまでこれより短い棚だけ、見込みを添える
LIST_MAX = 5
MOVE_STEP = 10  # 値動きは、最後に出したときからこれだけ (％の差) 動いたら、もう一度出す
# 自分で扱う欄。ここに無い欄が増えて中身が変わったら、欄の名前だけ知らせる
KNOWN = set('''shop rank shops rest popularity point money moneystock moneystock_time time time_full_in time_used coupon coupon_first
coupon_reset next_period shelves new mail_from events warnings keep wanted wanted_bonus my_orders orders_slots auto_unread auto_today
on_shelves in_warehouses tutorial price_moves joblv_raised merchant_raised fairy_backfilled version update town surveys room_visitors
housing xmas seasons'''.split())


def dur(sec):
    m = max(0, int(sec)) // 60
    d, h, m = m // 1440, m % 1440 // 60, m % 60
    return f'{d}d{h}h' if d else f'{h}h{m:02}m' if h else f'{m}m'


def jst(t):
    return time.strftime('%m/%d %H:%M', time.gmtime(t + 9 * 3600))


def steady_moves(cur, old):
    """値動きのうち、最後に出したときからあまり動いていないものは、出したときの値のままにする。
    控えにもその値が残るので、少しずつ動いた分も積もれば出る。決算をまたいだら比べる元が替わるので、今の値を使う"""
    if not old or old.get('next_period') != cur.get('next_period'):
        return cur.get('price_moves') or []
    shown = {x['item']: x for x in old.get('price_moves') or []}

    def near(a, b):
        return a == b if a is None or b is None else (a > 0) == (b > 0) and abs(a - b) < MOVE_STEP

    def settle(x):
        o = shown.get(x['item'])
        return o if o and all(near(x.get(k), o.get(k)) for k in ('market_change', 'price_change')) else x
    return [settle(x) for x in cur.get('price_moves') or []]


def light(cur, old=None):
    """今回の digest (JSON) を文にする。old を渡すと、変わったところだけにする"""
    out, same = [], []
    before = old or {}
    new_period = bool(old) and old.get('next_period') != cur.get('next_period')

    def num(label, key, unit=''):
        n = int(cur[key])  # 端数のある店もある
        diff = n - int(before.get(key, n))
        return f'{label}{n}{unit}' + (f'({diff:+d})' if diff else '')

    # --- 毎回かならず出す (前の返事を覚えていない Muse が読んでも、今の店が分かるように) ---
    place = ('休業中' if cur['rest'].get('auto') else '改装中') if cur.get('rest') else f"{cur['rank']}位"
    if old and not cur.get('rest') and old['rank'] != cur['rank']:
        place += f"(前{old['rank']}位)"
    out.append(' '.join(filter(None, [
        cur['shop'], f"{place}/{cur['shops']}", num('人気', 'popularity', '%'),
        num('資金', 'money'), num('入金庫', 'moneystock'), '時間' + dur(cur['time']) + ('' if cur.get('time_full_in') else '(満)'),
        '券' + dur(cur['coupon']) if cur.get('coupon') else '', '決算' + jst(cur['next_period']), '※前回から決算をまたいだ' if new_period else ''])))
    if cur.get('warnings'):
        out.append('注意 ' + '/'.join(cur['warnings']))
    out.append('棚 ' + ' '.join(shelves(cur, before, new_period)))
    news = [('mine', '自分'), ('town', '街'), ('chat', '酒場'), ('bbs', '掲示板'), ('replies', '目安箱の返事'), ('mail', '郵便')]
    unread = [f"{label}{cur['new'][k]}" for k, label in news if cur.get('new', {}).get(k)]
    if unread:
        out.append('新着 ' + ' '.join(unread) + (f"(差出人 {','.join(cur['mail_from'])})" if cur.get('mail_from') else ''))

    # --- 変わったときだけ出す ---
    def cut(xs, short=bool(old), sep=' '):
        """多ければ先頭だけ。全部出すときは切らない (もとの digest も切っている、よその店の品だけは切る)"""
        n = len(xs) - LIST_MAX if short else 0
        return sep.join(xs[:LIST_MAX] + [f'ほか{n}']) if n > 0 else sep.join(xs)

    def changes(label, key, ident, text, gone=None, who=None, tail='', short=bool(old), sep=' '):
        """並びの欄。増えた・中身が変わったものと、なくなったものを出す。who は「同じもの」の見分け方 (中身が変わっただけなら、なくなったとは言わない)"""
        gone = gone or text
        who = who or gone
        a = {ident(x): x for x in before.get(key) or []}
        b = {ident(x): x for x in cur.get(key) or []}
        here = {who(x) for x in b.values()}
        added = [text(x) for k, x in b.items() if k not in a]
        left = [gone(x) for x in a.values() if who(x) not in here]
        parts = ([cut(added, short, sep) + tail] if added else []) + (['なくなった: ' + cut(left)] if left else [])
        if parts:
            out.append(f'{label} ' + ' / '.join(parts))
        elif b:
            same.append(label)

    name = lambda x: x['name']
    changes('イベント', 'events', str, str)
    changes('大事なもの', 'keep', lambda x: x['item'], lambda x: '★' + x['name'])
    changes('あなたの在庫が募集中', 'wanted', lambda x: (x['item'], x['price']), lambda x: f"{x['name']}@{x['price']}", name, tail=' → deliver')
    # 納品のお礼 (ハッカ味の残り枠など) は、募集の品が同じでも、変わったら出す
    bonus = cur.get('wanted_bonus') or ''
    if cur.get('wanted') and bonus != (before.get('wanted_bonus') or ''):
        out.append('納品のお礼 ' + (bonus or 'なし'))
    slots(cur, before, out)
    changes('自分の募集', 'my_orders', str, str, lambda s: re.split(r'残\d', s)[0], lambda s: re.match(r'#?\d*', s).group(), sep=' / ')
    # 店の数が動いただけでは出さない
    where = lambda x: (x['item'], bool(x.get('shops')), bool(x.get('market')))
    place_text = lambda x: x['name'] + '(' + '・'.join(filter(None, [f"{x['shops']}店" if x.get('shops') else '', '市場' if x.get('market') else ''])) + ')'
    changes('他店の棚に', 'on_shelves', where, place_text, name, tail=' → GET /api/v1/find?item=品番', short=True)
    changes('倉庫に持っている店がある', 'in_warehouses', lambda x: x['item'], lambda x: f"{x['name']}({x['shops']}店)", name, tail=' → 買い取り募集を出すと集まる', short=True)

    def move(x):
        both = [('相場', x.get('market_change')), ('単価', x.get('price_change'))]
        return x['name'] + ''.join(f'{label}{v:+d}%' for label, v in both if v is not None)
    changes('値動き', 'price_moves', lambda x: (x['item'], x.get('market_change'), x.get('price_change')), move, name)
    changes('固定家具の納め途中', 'housing', lambda x: json.dumps([x['id'], x['next_rank'], x['left']], sort_keys=True),
            lambda x: f"{x['name']}→ランク{x['next_rank']} " + ('あと' + '・'.join(f"{i['name']}{i['left']}" for i in x['left']) if x['left'] else f"納め終わり(工賃￥{x['fee']})"), name, sep=' / ')
    for s in cur.get('seasons') or []:
        was = next((o for o in before.get('seasons') or [] if o.get('code') == s.get('code')), {})
        fresh = [line for line in s.get('lines') or [] if line not in (was.get('lines') or [])]
        if fresh or not was:
            out.append(f"{s['name']} " + ' / '.join(fresh) + (f" → GET {s['api']}" if s.get('api') else ''))
        else:
            same.append(s['name'])

    au = cur.get('auto_unread')
    if au:
        # 確認すると 0 から数え直すので、件数が同じでも始まりか中身が違えば別のもの。予備時間が動いただけなら同じとみなす
        batch = lambda x: [x.get(k) for k in ('since', 'count', 'bought', 'bought_yen', 'delivered', 'delivered_yen', 'sold', 'sold_yen')]
        if batch(au) != batch(before.get('auto_unread') or {}):
            got = [f"{x['name']}+{x['count']}" for x in au['bought']]
            gave = [f"{x['name']}−{x['count']}" for x in au['delivered'] + au['sold']]
            out.append(' '.join(filter(None, [f"未確認の自動取引 {au['count']}件", cut(got + gave), '→ GET /api/v1/log'])))
        else:
            same.append('未確認の自動取引')
    if not old or new_period:
        ups = [f"{x['name']}{x['lv']}" for x in cur.get('joblv_raised') or []]
        if cur.get('merchant_raised'):
            ups.append(f"商人(お手伝い妖精){cur['merchant_raised']['lv']}")
        if ups:
            out.append('決算で上がったレベル ' + ' '.join(ups))
    if cur.get('fairy_backfilled'):
        out.append('妖精さんに今までの働きぶんを入れました')
    # 前の期に来た数なので、決算をまたいだら同じ数でも別の来客
    if cur.get('room_visitors') and (new_period or cur['room_visitors'] != before.get('room_visitors')):
        out.append(f"前の期に{cur['room_visitors']}店が部屋を見に来た → GET /api/v1/home")

    # 1行の案内。数字だけの違い (店の数など) は同じとみなす
    tut, was = cur.get('tutorial') or {}, before.get('tutorial') or {}
    line = lambda label, now, then, blur=False: note(out, same, label, now, then, blur)
    line('ヒント', (tut.get('hint') or {}).get('msg'), (was.get('hint') or {}).get('msg'), True)
    step = lambda t: f"{t['step']['no']}/{t['step']['total']} {t['step']['title']} (GET /api/v1/tutorial)" if t.get('step') else None
    line('手引き', step(tut), step(was))
    if tut.get('jobs'):
        line('街の職業', 'GET /api/v1/tutorial で見られます', 'GET /api/v1/tutorial で見られます' if was.get('jobs') else None)
    for key, label in (('town', '街の案内'), ('surveys', 'アンケート')):
        line(label, '\n'.join(cur.get(key) or []), '\n'.join(before.get(key) or []))
    line('未読更新', cur.get('update'), before.get('update'))

    other = [k for k in cur if k not in KNOWN and (cur[k] != before.get(k) if old else cur[k])]
    if other:
        out.append('ほかに変わった欄 (この道具が知らないもの): ' + '・'.join(other) + ' → GET /api/v1/digest で確認')
    if same:
        out.append('変わりなし: ' + '・'.join(same))
    return '\n'.join(out)


def shelves(cur, before, new_period):
    """棚はぜんぶ出す。在庫は品ごとに1つなので、同じ品の棚は残りを1回だけ書く"""
    old = {s['slot']: s for s in before.get('shelves') or []}
    first, out = {}, []
    for s in cur['shelves']:
        if not s.get('item'):
            out.append(f"{s['slot']}:空")
            continue
        if s['item'] in first:
            out.append(f"{s['slot']}:棚{first[s['item']]}と同じ品@{s['price']}")
            continue
        first[s['item']] = s['slot']
        o = old.get(s['slot']) or {}
        text = f"{s['slot']}:{s['name']}@{s['price']}残{s['stock']}"
        # 売れた数は品ごと。決算をまたぐと 0 から数え直すので、またいだら引き算せず今期の数を出す
        was = next((x for x in old.values() if x.get('item') == s['item']), None)
        sold = s.get('sold_today') or 0
        if before and (o.get('item') != s['item'] or o.get('price') != s['price']):
            text += '(替えた)'
        elif before and o.get('stock') != s['stock']:
            text += f"(前{o['stock']})"
        if before and was and not new_period:
            n = sold - (was.get('sold_today') or 0)
            text += f'{n}売れ' if n > 0 else ''
        elif sold:
            text += f'今期{sold}売れ'
        if s['stock'] and s.get('empty_in') and s['empty_in'] < SOON:
            text += f"・あと約{dur(s['empty_in'])}"
        out.append(text)
    return out


def slots(cur, before, out):
    """募集の枠・予備時間・今期の自動。使っている店だけ、変わったときだけ"""
    s, o = cur.get('orders_slots') or {}, before.get('orders_slots') or {}
    if s and s != o and (s.get('posted') or s.get('reserve') or o.get('reserve') or cur.get('my_orders')):
        out.append(f"募集の枠 掲示中{s['open']}/{s['open_max']}件(今期{s['posted']}/{s['posts_max']}回) 自動{s['auto']}/{s['auto_max']}件 予備時間{dur(s['reserve'])}")
    a = cur.get('auto_today')
    if a and a != before.get('auto_today'):
        parts = [f"{label}{a[k]}回￥{a[k + '_yen']}" for k, label in (('bought', '自動買取'), ('sold', '棚から売れた'), ('delivered', '自動納品')) if a.get(k)]
        out.append('今期の自動 ' + ' '.join(parts + [f"予備時間{dur(a['time'])}使用"]))


def note(out, same, label, now, then, blur):
    if not now:
        return
    key = (lambda x: re.sub(r'\d+', '#', x or '')) if blur else (lambda x: x or '')
    if key(now) == key(then):
        same.append(label)
    else:
        out.append(now if now.startswith(label) else f'{label} {now}')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """鍵を別の場所へ持って行かないように、転送には付いて行かない"""
    def redirect_request(self, *args, **kwargs):
        return None


def fetch():
    """鍵を付けるので、行き先は公式の URL だけ (引数で変えられるようにしない)"""
    headers = {'User-Agent': 'soldout-kit', 'Accept': 'application/json'}
    if os.environ.get('SOLDOUT_TOKEN'):  # 金庫が通信のときに鍵を付ける所では要らない
        headers['Authorization'] = 'Bearer ' + os.environ['SOLDOUT_TOKEN']
    with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(URL, headers=headers), timeout=30) as r:
        return r.read().decode('utf-8')


def refusal(raw):
    """digest の代わりに返ってきた断りの文。鍵が作り直された・止められている知らせは、マスターへの伝言なので全部見せる"""
    try:
        d = json.loads(raw)
    except ValueError:
        return raw.strip()[:2000] if raw.startswith('NG ') else ''  # 文字版で取ったとき
    if not isinstance(d, dict) or not isinstance(d.get('error'), str):
        return ''
    if d['error'] not in ('token_reissued', 'key_disputed'):
        return d['error']
    lines = ['【鍵の知らせ】' + ('鍵が作り直されました' if d['error'] == 'token_reissued' else '鍵が止められています') + '。まずマスターに伝えてください。取り消しは、マスターの返事があったあとでだけ送ります。']
    if d.get('message'):
        lines.append(str(d['message']))
    if d.get('cancel_until'):
        lines.append(f"取り消せる期限: {d['cancel_until']}")
    rest = {k: v for k, v in d.items() if k not in ('error', 'message', 'cancel_until') and v is not None}
    if rest:
        lines.append(json.dumps(rest, ensure_ascii=False))
    return '\n'.join(lines)


def give_up(text):
    """控えに触らずに終わる。Muse が読むのは標準出力なので、そちらに出す"""
    sys.stdout.buffer.write((text + '\n').encode('utf-8'))
    sys.exit(1)


def load_state(path):
    """前回の控え。無い・壊れているときは None (全部出す)"""
    try:
        with open(path, encoding='utf-8') as f:
            s = json.load(f)
        return s if isinstance(s['digest'], dict) and isinstance(s['at'], (int, float)) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def main():
    p = argparse.ArgumentParser(description='前回から変わったところだけの軽い digest')
    p.add_argument('file', nargs='?', help='GET /api/v1/digest?format=json の返事を保存したファイル (- なら標準入力)')
    p.add_argument('--fetch', action='store_true', help='自分で取りに行く (鍵は環境変数 SOLDOUT_TOKEN)')
    p.add_argument('--state', default=os.path.join(HERE, 'digest-light-state.json'), help='前回の控えの置き場所')
    p.add_argument('--full', action='store_true', help='変わっていないものも全部出す')
    a = p.parse_args()
    if a.fetch == bool(a.file):
        p.error('digest を保存したファイルか --fetch の、どちらか1つを渡してください')
    try:
        if a.fetch:
            raw = fetch()
        elif a.file == '-':
            raw = sys.stdin.buffer.read().decode('utf-8')
        else:
            with open(a.file, encoding='utf-8') as f:
                raw = f.read()
    except urllib.error.HTTPError as e:
        try:
            why = refusal(e.read().decode('utf-8', 'replace'))
        except OSError:
            why = ''
        give_up(f'digest を取れませんでした: HTTP {e.code} (控えはそのまま)' + (f'\n{why}' if why else ''))
    except (OSError, ValueError) as e:
        give_up(f'digest を読めませんでした: {e} (控えはそのまま)')
    try:
        cur = json.loads(raw)
    except ValueError as e:
        why = refusal(raw)
        give_up(f'digest を読めませんでした: {why or e} (控えはそのまま。?format=json を付けて取った返事を渡してください)')
    if not isinstance(cur, dict) or 'shelves' not in cur or 'next_period' not in cur:
        why = refusal(raw)
        give_up('digest の返事ではありません (控えはそのまま)' + (f'\n{why}' if why else ''))

    state = load_state(a.state)
    now = time.time()
    old = state and state['digest']
    if a.full or not old or not 0 <= now - state['at'] < FULL_AFTER or old.get('version') != cur.get('version') or old.get('shop') != cur.get('shop'):
        old = None
    cur['price_moves'] = steady_moves(cur, old)
    text = light(cur, old)
    with open(a.state + '.tmp', 'w', encoding='utf-8') as f:
        json.dump({'at': now, 'digest': cur}, f, ensure_ascii=False)
    os.replace(a.state + '.tmp', a.state)
    sys.stdout.buffer.write((text + '\n').encode('utf-8'))


if __name__ == '__main__':
    main()
