# 2段の買い手: 富豪 (レア以上、財布=店数×3万/決算、買われたら人気) と 庶民 (マジック、別の財布、人気なし)。
# 全員が潜る。深さで3つに分ける (割合, マジック率, レア率, レジェ率, 薬・修理/決算)。
import random, statistics as st
RUNS=4.5; FEE=0.10; ASK=0.9
DEPTH={'浅い':(0.3,0.30,0.01,0.0,5000),'中':(0.5,0.30,0.05,0.003,20000),'深い':(0.2,0.25,0.10,0.008,40000)}
VAL={'magic':(10000,30000),'rare':(80000,200000),'legend':(500000,2000000)}
POP={'rare':100,'legend':300}
def sim(shops=130, rich=30000, common=20000, periods=40, seed=2):
    rnd=random.Random(seed); kinds=[]
    for k,(sh,*_ ) in DEPTH.items(): kinds+= [k]*round(shops*sh)
    shops=len(kinds); inc={k:[] for k in DEPTH}; pop={k:[] for k in DEPTH}; used=[0,0]
    for _ in range(periods):
        L={'magic':[],'rich':[]}
        for p,k in enumerate(kinds):
            _,pm,pr,pl,_c=DEPTH[k]; n=int(RUNS)+(rnd.random()<RUNS%1)
            for _ in range(n):
                for t,pp in (('magic',pm),('rare',pr),('legend',pl)):
                    if rnd.random()<pp:
                        v=rnd.uniform(*VAL[t]); L['magic' if t=='magic' else 'rich'].append((v,p,t))
        got=[0]*shops; pp=[0]*shops
        for key,budget0 in (('rich',rich*shops),('magic',common*shops)):
            b=budget0
            for v,p,t in sorted(L[key],reverse=True):
                price=v*ASK
                if price<=b:
                    b-=price; got[p]+=price*(1-FEE)
                    if t in POP: pp[p]=min(300,pp[p]+POP[t]*1.2)
            used[0 if key=='rich' else 1]+=budget0-b
        acc={k:[] for k in DEPTH}; accp={k:[] for k in DEPTH}
        for p,k in enumerate(kinds): acc[k].append(got[p]-DEPTH[k][4]); accp[k].append(pp[p])
        for k in DEPTH: inc[k].append(st.mean(acc[k])); pop[k].append(st.mean(accp[k]))
    s=f"富豪{rich//10000}万×店数 庶民{common/10000:g}万×店数: "
    s+=' / '.join(f"{k} 手取り{st.mean(inc[k])/1e4:.1f}万 人気+{st.mean(pop[k])/100:.2f}%" for k in DEPTH)
    s+=f" / 使われた額 富豪{used[0]/periods/1e4:.0f}万 庶民{used[1]/periods/1e4:.0f}万 (財布 {rich*shops/1e4:.0f}万・{common*shops/1e4:.0f}万)"
    print(s)
for c in (0,10000,20000,30000): sim(common=c)
sim(rich=50000,common=20000)
