# 人気の一時的な上乗せが、何決算ぶん効くか (turn.ts の式で5分刻み)。
# 売れて上がる分は「人気に比例する客数 × (10-r/1000)^2/5」と置き、つり合いの人気 r0 で下がる分と釣り合うよう係数を決める。
import math
TICK=300; PERIOD=27*3600; SH=8
def down(r): return math.sqrt(TICK)*(r/1000)**5/(5**5*20)*SH
def upf(r,c): return c*(r/1000)*((10-r/1000)**2/5)
for r0 in (2000,4000,6000):
    c=down(r0)/upf(r0,1)
    for bump in (100,300):
        r=r0+bump; extra=0; t=0
        while t<10*PERIOD:
            r+=upf(r,c)-down(r); extra+=(r-r0)/r0*TICK; t+=TICK
        # extra: 売上の比率の増え × 秒 → 決算ぶんの売上に換算
        print(f"人気{r0/100:.0f}% に +{bump/100:.0f}% : 売上の上乗せ 合計 {extra/PERIOD*100:.2f}% (1決算ぶんの売上に対して)")
