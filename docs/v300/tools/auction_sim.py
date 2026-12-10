# ハクスラ品オークションの試算 (仮の数字)。1決算=27h、1日4回潜る→1決算 4.5回。
# NPCの収集家は1決算あたりの財布 B を持ち、評価額以下の出品を安い順ではなく「出来の良い順」に買う。財布が尽きたらその決算はもう買わない。
import random, statistics as st, sys
RUNS=4.5
# 1回の探索で1人が拾う確率と、NPCの評価額(円)の幅、NPCに売れたときの人気(100=1%)
TIERS={'magic':(0.30,(10000,30000),30),'rare':(0.05,(80000,200000),100),'legend':(0.003,(500000,2000000),300)}
FEE=0.10           # 手数料 (街へ)
POP_CAP=300        # 1決算に競売で上がる人気の上限 (3%)
COST=20000         # 1決算ぶんの薬・修理 (店の売り物を買う)
def run(players, budget_per_player, periods=30, seed=1, ask=0.9):
    rnd=random.Random(seed); inc={i:[] for i in range(players)}; pops={i:[] for i in range(players)}; spent=[]
    for _ in range(periods):
        listings=[]
        for p in range(players):
            n=int(RUNS)+(rnd.random()<RUNS%1)
            for _ in range(n):
                for t,(pr,(lo,hi),pop) in TIERS.items():
                    if rnd.random()<pr:
                        v=rnd.uniform(lo,hi); listings.append((v,p,pop,v*ask))  # 出品者は評価額の9割で値付け
        budget=budget_per_player*players; got=[0]*players; pp=[0]*players
        for v,p,pop,price in sorted(listings,reverse=True):
            if price<=v and price<=budget:
                budget-=price; got[p]+=price*(1-FEE)
                taper=2-4000/5000  # 人気40%の店
                pp[p]=min(POP_CAP,pp[p]+pop*taper)
        spent.append(budget_per_player*players-budget)
        for p in range(players): inc[p].append(got[p]-COST); pops[p].append(pp[p])
    per=[st.mean(v) for v in inc.values()]; per.sort()
    pp=[st.mean(v) for v in pops.values()]
    q=lambda a,x:a[int(x*(len(a)-1))]
    print(f"参加{players}店 財布/店{budget_per_player//10000}万: 手取り-薬修理 1決算 平均{st.mean(per)/1e4:.1f}万 中央{q(per,.5)/1e4:.1f}万 上位1割{q(per,.9)/1e4:.1f}万 最大{per[-1]/1e4:.1f}万 / 人気+{st.mean(pp)/100:.2f}%/決算 / NPCが使った額 {st.mean(spent)/1e4:.0f}万/決算")
    best=max(max(v) for v in inc.values()); print(f"   1決算の最大の当たり {best/1e4:.0f}万")
for players in (30,60,120):
    for b in (30000,60000,1000000):
        run(players,b)
