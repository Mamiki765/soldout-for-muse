# SOLD OUT for Muse — 倒産した店の洗い出し（読み取り専用）。
# This program is free software under the GNU GPL v2 or later. See LICENSE.
#
# 本番DBは mode=ro で読むだけ。バックアップは一時フォルダにコピーしてから読む（元のファイルには触らない）。
# 使い方（VM）: cd ~/apps/soldout && sudo python3 tools/check/bankrupt-check.py som0095
#   （このファイルだけ別の場所に置いたときも、~/apps/soldout で動かせば読める）
# 調べること:
#   1. logs に残る倒産・閉店の記録
#   2. バックアップ・world_legacy に残る、倒れる前の店の写し（商人pt・職lv pt・在庫・決算明細）
#   3. SQLite の空きページ・WAL に残った、より新しい写しの切れ端（商人pt・資金など）
#   4. その店の最後の出来事（logs）
import sqlite3, json, os, re, sys, glob, shutil, tempfile, datetime as D

JST = D.timezone(D.timedelta(hours=9))
SOM = sys.argv[1] if len(sys.argv) > 1 else "som0095"
SINCE = int(D.datetime(2026, 11, 25, tzinfo=JST).timestamp())
here = os.path.dirname(os.path.abspath(__file__))
APP = os.path.abspath(os.path.join(here, "..", ".."))
if not os.path.exists(os.path.join(APP, "data", "soldout.sqlite")):
    APP = os.getcwd()  # /tmp などに落として ~/apps/soldout で動かしたとき
LIVE = os.path.join(APP, "data", "soldout.sqlite")
OUT = os.path.join(os.path.expanduser("~" + os.environ.get("SUDO_USER", "")), "bankrupt-check.txt")
out = []


def p(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    out.append(s)


def ts(t):
    return D.datetime.fromtimestamp(t, JST).strftime("%m/%d %H:%M") if t else "-"


try:
    NAMES = {it["no"]: it["name"] for it in json.load(open(os.path.join(APP, "src", "data", "items.json")))["items"]}
except Exception:
    NAMES = {}


def nm(no):
    return NAMES.get(int(no), f"#{no}")


def tables(db):
    return {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def snapshots(db, label):
    """[(保存時刻, ラベル, {店id: 店}, {店id: som}, {店id: 明細})]"""
    t = tables(db)
    owners = {}
    if "owners" in t:
        owners = {r[0]: r[1] for r in db.execute("SELECT shop_id, som FROM owners WHERE shop_id IS NOT NULL")}
    res = []
    if "world_shops" in t:
        saved = db.execute("SELECT max(saved_at) FROM world_shops").fetchone()[0]
        shops = {r[0]: json.loads(r[1]) for r in db.execute("SELECT id, json FROM world_shops")}
        reps = {}
        if "world_shop_reports" in t:
            reps = {r[0]: json.loads(r[1]) for r in db.execute("SELECT shop_id, json FROM world_shop_reports")}
        res.append((saved or 0, label + " [world_shops]", shops, owners, reps))
    for name in ("world", "world_legacy"):
        if name in t:
            row = db.execute(f"SELECT json, saved_at FROM {name} WHERE id=1").fetchone()
            if row:
                shops = {s["id"]: s for s in json.loads(row[0]).get("shops", [])}
                res.append((row[1] or 0, f"{label} [{name}]", shops, owners, {}))
    return res


def copy_db(path):
    d = tempfile.mkdtemp(prefix="bk-")
    for f in (path, path + "-wal"):
        if os.path.exists(f):
            shutil.copy2(f, os.path.join(d, os.path.basename(f)))
    return os.path.join(d, os.path.basename(path)), d


live = sqlite3.connect(f"file:{LIVE}?mode=ro", uri=True)

# 1) 閉店の記録
p("== 11/25 からの倒産・閉店（logs）")
evs = list(live.execute(
    "SELECT time, msg FROM logs WHERE time >= ? AND (msg LIKE '%が資金不足により倒産しました' OR msg LIKE '%が経営者不在により閉店しました' OR msg LIKE '%が閉店しました') ORDER BY time",
    (SINCE,)))
for t, m in evs:
    p(" ", ts(t), m)

# 2) 写し
files = set()
for pat in ["/home/*/backup/**/*.sqlite", "/home/*/backup/**/*.db", "/home/*/apps/soldout/**/*.sqlite", "/home/*/apps/soldout/**/*.bak", "/home/*/*.sqlite"]:
    for f in glob.glob(pat, recursive=True):
        if "sister" in f or "chat" in os.path.basename(f) or os.path.abspath(f) == LIVE:
            continue
        files.add(f)
snaps = []
p("\n== 写し（バックアップ・本番）")
for f in sorted(files):
    try:
        c, d = copy_db(f)
        db = sqlite3.connect(c)
        for s in snapshots(db, f):
            snaps.append(s)
            p(f"  {ts(s[0])} 店{len(s[2])} {s[1]}")
        db.close()
        shutil.rmtree(d, ignore_errors=True)
    except Exception as e:
        p("  読めない", f, e)
for s in snapshots(live, "本番"):
    snaps.append(s)
    p(f"  {ts(s[0])} 店{len(s[2])} {s[1]}")
snaps.sort(key=lambda x: x[0])

# 対象の店id
ids = {sid for _, _, _, ow, _ in snaps for sid, som in ow.items() if som == SOM}
if "survey_answers" in tables(live):
    ids |= {r[0] for r in live.execute("SELECT shop_id FROM survey_answers WHERE som = ?", (SOM,))}
cur = live.execute("SELECT display_name, shop_id FROM owners WHERE som = ?", (SOM,)).fetchone()
p(f"\n== {SOM} 今の店主名 {cur[0] if cur else '?'} 今の店id {cur[1] if cur else '?'} / これまでの店id {sorted(ids)}")


def brief(s, reps):
    item = s.get("item") or []
    stock = sorted(((i + 1, n) for i, n in enumerate(item) if n), key=lambda x: -x[1])
    jl = s.get("joblvpt") or {}
    p(f"   店名 {s.get('shopname')} 職 {s.get('job')} 資金 {s.get('money')} 入金庫 {s.get('moneystock')} 今期の維持費(途中) {s.get('costtoday')} 棚 {s.get('showcasecount')}")
    p(f"   商人pt {s.get('merchantpt')} (今期の円 {s.get('merchantYen')})  職lv pt {dict(sorted(((int(k), int(v)) for k, v in jl.items()), key=lambda x: -x[1]))}  到達 {s.get('joblvReached')}")
    p(f"   熟練 {dict((nm(k), v) for k, v in (s.get('exp') or {}).items())}")
    p(f"   倉庫 {[(nm(no), n) for no, n in stock[:15]]}")
    sc, pr = s.get("showcase") or [], s.get("price") or []
    p(f"   棚 {[(nm(x), pr[i] if i < len(pr) else None) for i, x in enumerate(sc[: s.get('showcasecount') or 0]) if x]}")
    for r in (reps or s.get("costreports") or [])[:3]:
        lines = sorted(r.get("lines", []), key=lambda l: -(l[1] + l[2]))[:5]
        p(f"   決算明細 {ts(r.get('at'))} 計{r.get('total')} 棚{r.get('showcase')} 品{r.get('items')} 税{r.get('tax')} 上位{[(nm(l[0]), l[1], l[2]) for l in lines]}")


for sid in sorted(ids):
    have = [(sv, lab, sh[sid], rp.get(sid)) for sv, lab, sh, _, rp in snaps if sid in sh]
    p(f"\n-- 店id {sid}: 写しは {len(have)} 個")
    if have:
        sv, lab, s, rp = have[-1]
        p(f"   いちばん新しい写し {ts(sv)} {lab}")
        brief(s, rp)

    # 3) 空きページ・WAL の切れ端
    hits = {}
    pat = re.compile(rb'\{"id":' + str(sid).encode() + rb',')
    for f in [LIVE, LIVE + "-wal"] + sorted(files) + [x + "-wal" for x in sorted(files)]:
        if not os.path.exists(f):
            continue
        b = open(f, "rb").read()
        for m in pat.finditer(b):
            chunk = b[m.start(): m.start() + 4000]
            if b'"shopname"' not in chunk[:600]:
                continue
            g = {}
            for k in ("money", "moneystock", "merchantpt", "costtoday", "time", "saletoday"):
                mm = re.search(rb'"' + k.encode() + rb'":(-?\d+)', chunk)
                g[k] = int(mm.group(1)) if mm else None
            key = (g["merchantpt"], g["money"], g["moneystock"], g["costtoday"])
            hits.setdefault(key, (g, os.path.basename(f)))
    p(f"   切れ端 {len(hits)} 種（商人ptの大きい順・上位8）")
    for (mp, mo, ms, ct), (g, fn) in sorted(hits.items(), key=lambda x: -(x[0][0] or -1))[:8]:
        p(f"     商人pt {mp} 資金 {mo} 入金庫 {ms} 今期の維持費 {ct} 売上 {g['saletoday']} 時刻欄 {ts(g['time']) if g['time'] and g['time'] > 1.7e9 else g['time']}  ({fn})")

    # 4) 最後の出来事
    rows = list(live.execute("SELECT time, msg FROM logs WHERE (from_id = ? OR to_id = ?) ORDER BY id DESC LIMIT 40", (sid, sid)))
    p(f"   最後の出来事 {len(rows)} 件（新しい順）")
    for t, m in rows:
        p("    ", ts(t), m[:110])

open(OUT, "w").write("\n".join(out) + "\n")
print(f"\nおわり（{OUT} にも保存）")
