# エンドレス案: 全員1階から。成功では余力が減らず、毎階少し回復。失敗で-30。0で妖精さんに引っぱられる。
import sys, random, statistics as st
sys.path.insert(0, __import__('os').path.dirname(__file__))
import depth_sim as D
def dive(P,rnd,regen=2,NG=30):
    f=0;R=100
    while R>0 and f<500:
        f+=1; d=D.D0*D.STEP**f; k=rnd.randrange(4); r=P[k]/d
        if rnd.random()<1/(1+(1/r)**D.K):
            if r>1: f+=int(rnd.random()*D.SHORT*(1-1/r)+0.5)
        else: R-=NG
        R=min(100,R+regen)
    return f
def show(n,m,g=1.0,**kw):
    rnd=random.Random(1); P=D.pillars(m,g); r=sorted(dive(P,rnd,**kw) for _ in range(4000))
    print(f"  {n:<14} 平均{st.mean(r):5.1f} ぶれ±{st.pstdev(r):4.1f} 下1割{r[400]} 上1割{r[3600]}")
for regen in (0,2,4):
  print('毎階の回復',regen)
  show('揃い',['探鉱夫','薬屋','本屋','革細工屋'],regen=regen)
  show('同じ職4',['本屋']*4,regen=regen)
  show('ソロ',['本屋'],regen=regen)
  for g in (2,4,10,100): show(f'揃い 装備×{g}',['探鉱夫','薬屋','本屋','革細工屋'],g,regen=regen)
