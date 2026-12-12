"""docs/v300/tools の採用模型を実行し、同じくじで本体の dive を1回ずつ照合する。"""
from array import array
from contextlib import redirect_stdout
import importlib
import io
import json
from pathlib import Path
import random
import subprocess
import sys
from tempfile import TemporaryDirectory

tools = Path(__file__).resolve().parent
root = tools.parent.parent
with TemporaryDirectory() as temp:
    work = Path(temp)
    for name in ("depth_sim", "endless_sim"):
        data = (root / "docs/v300/tools" / f"{name}.py").read_bytes()
        (work / f"{name}.py").write_bytes(data)
    sys.path.insert(0, temp)
    with redirect_stdout(io.StringIO()):
        endless = importlib.import_module("endless_sim")
    roles = {"mine":"探鉱夫", "drug":"薬屋", "book":"本屋", "leather":"革細工屋"}
    mixed = list(roles)
    cases = [(mixed,1), (["book"]*4,1), (["book"],1)] + [(mixed,m) for m in (2,4,10,100)]
    for jobs, gear in cases:
        stream = array("d")
        rnd = random.Random(1)

        class Trace:
            def randrange(self, n):
                value = rnd.randrange(n)
                stream.append((value + 0.5) / n)
                return value

            def random(self):
                value = rnd.random()
                stream.append(value)
                return value

        power = endless.D.pillars([roles[j] for j in jobs], gear)
        expected = []
        for _ in range(4000):
            expected.append(endless.dive(power, Trace()))
            stream.append(0.0)  # 帰還したときに選ぶ妖精の台詞。深さには影響しない。
        if sys.byteorder == "big":
            stream.byteswap()
        (work / "draws.bin").write_bytes(stream.tobytes())
        (work / "case.json").write_text(json.dumps(dict(jobs=jobs, gear=gear, expected=expected)), encoding="utf-8")
        subprocess.run(["node", str(tools / "replay.mjs"), temp], cwd=root, check=True)
