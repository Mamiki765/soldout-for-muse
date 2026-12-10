# 深さの試算: 4つの柱 (対処E・攻撃A・防御D・回復H) と、階ごとの試練くじ。
# PTの柱 = いちばん強い人 + 残りの人の半分。試練は柱を1本くじで引き、成功率 = 1/(1+(難しさ/柱)^K)。
# 余力100から、成功で-4、失敗で-30。0になったら帰る。難しさは階ごとに ×STEP。
import random, statistics as st, itertools, math, sys
SHORT=3; K=3; STEP=1.08; D0=2.0; OK=4; NG=30
JOBS={ # (E,A,D,H) 本役3・副1.5・ほか1
 '剣屋':(1.5,3,1,1),'木こり':(1,3,1,1.5),'木工細工屋':(1.5,3,1,1),'杖屋':(1.5,3,1,1),'本屋':(1.5,3,1,1),
 '探鉱夫':(1.5,1,3,1),'盾屋':(1.5,1,3,1),'鎧屋':(1,1.5,3,1),
 '薬屋':(1.5,1,1,3),'装飾細工屋':(1.5,1,1,3),
 '革細工屋':(3,1.5,1,1),'行商人':(3,1,1,1.5),'酪農家':(1,1,2.25,2.25),
 'なんでも屋':(1.7,1.7,1.7,1.7),'旅人':(1.5,1.5,1.5,1.5)}
POP={'探鉱夫':18,'薬屋':17,'本屋':16,'木こり':12,'酪農家':8,'装飾細工屋':8,'革細工屋':7,'行商人':5,'鎧屋':5,'杖屋':4,'木工細工屋':3,'剣屋':2,'盾屋':2,'なんでも屋':1,'旅人':20}
def pillars(members,gear=1.0):
    out=[]
    for k in range(4):
        v=sorted((JOBS[m][k]*gear for m in members),reverse=True)
        out.append(v[0]+0.5*sum(v[1:]))
    return out
def dive(P,rnd,w=(0.25,0.25,0.25,0.25)):
    R=100; f=0
    while R>0 and f<200:
        f+=1; d=D0*STEP**f; k=rnd.choices(range(4),w)[0]
        r=P[k]/d; s=1/(1+(1/r)**K)
        if rnd.random()<s:
            R-=OK
            if r>1: f+=int(rnd.random()*SHORT*(1-1/r)+0.5)   # 得意な試練は近道 (余分に下りる)
        else: R-=NG
    return f-1
def stat(members,n=4000,seed=1,gear=1.0,w=(0.25,)*4):
    rnd=random.Random(seed); P=pillars(members,gear); r=[dive(P,rnd,w) for _ in range(n)]
    r.sort(); return st.mean(r),st.pstdev(r),r[int(.1*n)],r[int(.9*n)]
def show(name,m,**kw):
    a,s,lo,hi=stat(m,**kw); print(f"{name:<28} 平均{a:5.1f}階 ぶれ±{s:4.1f} (下1割{lo}・上1割{hi})")
if __name__=='__main__':
    print('# 揃ったPTと偏ったPT')
    show('揃い 探鉱夫・薬屋・本屋・革',['探鉱夫','薬屋','本屋','革細工屋'])
    show('揃い 盾・装飾・杖・行商',['盾屋','装飾細工屋','杖屋','行商人'])
    show('攻撃4 本屋×4',['本屋']*4)
    show('タンク4 探鉱夫×4',['探鉱夫']*4)
    show('回復4 薬屋×4',['薬屋']*4)
    show('対処4 革×4',['革細工屋']*4)
    show('攻撃2回復2 本本薬薬',['本屋','本屋','薬屋','薬屋'])
    show('なんでも屋×4',['なんでも屋']*4)
    show('旅人×4',['旅人']*4)
    print('# ソロ')
    for j in JOBS: show('ソロ '+j,[j])
    print('# 街の職の割合で4人をくじで組んだとき、その職が入ったPTの平均')
    rnd=random.Random(5); names=list(POP); wts=[POP[n] for n in names]
    acc={j:[] for j in JOBS}; allv=[]
    for i in range(6000):
        m=rnd.choices(names,wts,k=4); P=pillars(m); d=dive(P,rnd); allv.append(d)
        for j in set(m): acc[j].append(d)
    print(f"くじ全体 平均{st.mean(allv):.1f} ぶれ±{st.pstdev(allv):.1f}")
    for j in JOBS:
        if acc[j]: print(f"  {j:<8} 平均{st.mean(acc[j]):5.1f}")
    print('# 装備の強さ (柱×gear) と深さ: 揃いPT')
    for g in (1,2,4,10,100):
        show(f'装備×{g}',['探鉱夫','薬屋','本屋','革細工屋'],gear=g)
