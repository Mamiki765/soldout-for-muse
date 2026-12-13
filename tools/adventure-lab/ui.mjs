const $=id=>document.getElementById(id);
const yen=n=>n.toLocaleString('ja-JP')+' G';
const clock=n=>Math.floor(n/4+1)+'日目 '+String(n%4*6).padStart(2,'0')+':00';
const btn=(act,label,cls='',disabled=false)=>'<button data-act="'+act+'" class="'+cls+'" '+(disabled?'disabled':'')+'>'+label+'</button>';
const ico=n=>'<img width="32" height="32" src="'+icons[n]+'" alt="">';
const key='muse-expedition-lab-v3';
function start(){const s=newShop();depart(s);return s;}
let state;
try{state=JSON.parse(localStorage.getItem(key))}catch{}
state??=start();
if(!state.shelf){state.stock={};state.reserve=[];state.sales={};restock(state)}
let past=0,animation,notice;
const current=()=>state.history[past];
const last=r=>r.rows.at(-1);
const gem=x=>'<span class="gem"><i style="--h:'+['#e95372','#ffd260','#af85f6','#68c9ea','#fd823a','#bccee9','#5be8c1','#f1b14a'][x.type]+'"></i></span>';
const title=x=>'<b class="rank'+x.rank+'"><span class="tag">'+ranks[x.rank]+'</span>'+traits[x.type][0]+'の魂・'+traits[x.type][1]+'</b>';
function notify(msg){
  clearTimeout(notice);$('notice').textContent=msg;
  notice=setTimeout(()=>$('notice').textContent='',2800);
}
function show(label,html){
  $('modal').innerHTML='<div class="section"><h2>'+label+'</h2>'+btn('close','閉じる','close')+'</div>'+html;
  if(!$('modal').open)$('modal').showModal();
  $('modal').scrollTop=0;
}
function save(){
  try{localStorage.setItem(key,JSON.stringify(state));$('saved').textContent='　このブラウザに保存中'}
  catch{$('saved').textContent='　保存不可。閉じると試遊データが消えます。'}
}
function eventText(step){
  return '一行の攻撃 '+step.damage+'　'+(step.hit?'被弾 −'+step.hit:'撃破！')+(step.recover?'　回復 +'+step.recover:'')+(step.tags.length?'　'+step.tags.join('・'):'');
}
function bar(name,hp,max,cls=''){
  return '<div class="'+cls+'"><div class="barhead"><b>'+name+'</b><span>'+hp+' / '+max+'</span></div><div class="track"><i style="width:'+100*hp/max+'%"></i></div></div>';
}
function frame(r,row,idx,playing=false){
  const step=row.steps[idx],over=!playing;
  const heading=r.clear?'古王を撃破！':r.cleared===r.f?'下見を完了':row.name+'の前で撤退';
  $('theater').innerHTML='<div class="row"><div><small>'+clock(r.seed)+'　'+themeAt(r.seed)[0]+'　／　'+layers[layer(row.f)]+'</small><h1><b class="accent">地下'+row.f+'階</b>　'+(over?heading:row.name)+'</h1></div>'+
    (over?btn('replay','▶ 再生','compact'):btn('skip','早送り','compact'))+'</div>'+
    '<div class="scene"><canvas width="320" height="96" aria-label="冒険者たちと'+row.name+'"></canvas>'+(playing?'<span id="hit">'+step.damage+'</span>':'')+'</div>'+
    '<div class="bars">'+bar('星見堂一行・'+row.team+'人',step.hp,r.max)+bar(row.name,step.enemy,row.life,'foe')+'</div>'+
    '<div class="message">'+(playing&&row.join?row.join+'が合流！　':'')+(idx+1)+'手目　'+eventText(step)+'</div>';
  paintTeam(document.querySelector('canvas'),row);
}
function finish(){
  clearTimeout(animation);animation=null;
  const r=current();frame(r,last(r),last(r).steps.length-1);
}
function play(){
  clearTimeout(animation);
  const r=current(),frames=[];
  for(const row of r.rows){
    if(row.join||row.boss||row.f===r.f||row.f===1)row.steps.forEach((_,i)=>frames.push([row,i]));
  }
  // 最後の戦闘は必ず残し、長い遠征は途中の通常攻撃を省く。
  const cut=frames.filter(([row,i])=>row.join||row.f===r.f||i===0||i===row.steps.length-1);
  function advance(){
    if(!cut.length){finish();return}
    const [row,i]=cut.shift();
    frame(r,row,i,true);
    animation=setTimeout(advance,row.join?730:520);
  }
  advance();
}
function displayRecord(){
  const r=current(),prev=state.history[past+1];
  finish();
  const beaten=prev&&!r.scout&&prev.f<r.f?r.rows[prev.f-1]:null;
  const comparison=beaten&&beaten.name===last(prev).name&&prev.cleared<prev.f?
    '前回敗れた'+beaten.name+'を'+beaten.steps.length+'手で撃破！　'+prev.sword+' → '+r.sword:
    r.clear?'地下50階を制覇！　残りHP '+last(r).steps.at(-1).hp:
    r.seed===1&&state.turn===1&&state.gear[0]===1?'ヒュドラの残りHPは'+last(r).steps.at(-1).enemy+'。剣を買い替えて、同じ相手に試し斬りしてみよう。':
    r.seed===1&&state.turn===1?'支度が変わりました。「試し斬り」で前回のヒュドラと比べられます。':
    r.scout?'木刀一式の代金を精算。主装備と薬は店に残した。':r.sword+'で地下'+r.cleared+'階まで突破。'+(r.f>r.previous?'自己記録を更新！':'');
  $('result').innerHTML='<div class="summary pad">'+[
    ['最深記録',Math.max(r.previous,r.f)+'階'],['最大ダメージ',r.peak],['薬の使用',r.used+'本'],['持ち帰り','+'+yen(r.coins)]
  ].map(([k,v])=>'<div><small>'+k+'</small><b>'+v+'</b></div>').join('')+'</div><div class="tip">'+comparison+'</div>';
  $('drops').innerHTML='<div class="section"><h2>持ち帰ったアーティファクト</h2>'+btn('bag','倉庫 '+bagCount(state)+' / '+capacity,'compact')+'</div>'+
    (r.lost?.length?'<div class="tip">倉庫が満杯で持ち帰れなかった魂　'+r.lost.map(x=>traits[x.type][0]).join('、')+'</div>':'')+
    (bagCount(state)>warning?'<div class="tip">倉庫の空きが少なくなりました。未使用品の整理をおすすめします。</div>':'')+r.found.map(x=>{
    const owned=state.bag.find(b=>b.id===x.id);
    return '<div class="line">'+gem(x)+'<div class="grow">'+title(x)+'<br><small>'+effect(x)+'</small></div>'+
      (!owned?'<small>手放した</small>':state.slots.includes(x.id)?btn('bag','装備中','compact'):btn('pick '+x.id,'装備','primary'))+'</div>';
  }).join('');
  const options=state.history.map((a,i)=>'<option value="'+i+'" '+(past===i?'selected':'')+'>'+clock(a.seed)+'　'+a.f+'階</option>');
  function entry(row){
    const end=row.steps.at(-1);
    return '<details><summary><span>HP '+row.before+' → '+end.hp+'</span><em>'+row.f+'階</em>'+
      (row.join?row.join+' 合流':row.name+'　'+row.steps.length+'手')+'</summary><div class="steps">'+
      (row.join?'<b>'+row.name+'が現れた！</b>':'')+
      row.steps.map((step,i)=>'<div>'+(i+1)+'手目　'+eventText(step)+'<small>一行 HP '+step.hp+'　'+row.name+' HP '+step.enemy+'</small></div>').join('')+'</div></details>';
  }
  $('journal').innerHTML='<div class="section"><h2>冒険の記録</h2><select aria-label="過去の冒険" id="history">'+options.join('')+'</select></div>'+
    '<div class="pad sub">'+r.sword+'　／　'+party.slice(0,last(r).team).join('・')+'</div><div id="log">'+
    r.rows.filter(x=>x.join||x.boss||x.f===r.f||x.steps.some(t=>t.tags.some(z=>z.includes('ポーション')))).map(entry).join('')+
    '<details><summary>全'+r.f+'階の行動を見る</summary>'+r.rows.map(entry).join('')+'</details></div>';
}
function orders(){
  const triggers={opening:'初手',danger:'HP半分以下',charged:'主の強打',always:'いつでも'};
  const choices={attack:'攻撃',guard:'防御',potion:'薬を使って攻撃'};
  const select=(labels,value,kind)=>'<select aria-label="'+kind+'">'+Object.entries(labels).map(([k,v])=>
    '<option value="'+k+'" '+(k===value?'selected':'')+'>'+v+'</option>').join('')+'</select>';
  const rows=Array.from({length:6},(_,i)=>{
    const r=state.tactics?.[i];
    return '<div class="line tactic">'+(i+1)+' '+select({'off':'指定なし',...triggers},r?.when,'条件'+(i+1))+' → '+select(choices,r?.action,'行動'+(i+1))+'</div>';
  });
  show('10階ごとの主戦の作戦','<div class="tip">上から最初に実行できる行を使います。空のままなら標準の薬設定。指定すると主戦では作戦でのみ薬を使い、該当なしなら攻撃します。</div>'+
    rows.join('')+'<div class="pad">'+btn('orders-save','作戦を保存','primary')+'</div>');
}
function preparation(){
  const s=state,p=stats(s),[name,blessing,pool,hazard]=themeAt(s.turn+1);
  $('cash').textContent=yen(s.cash);
  const equipment=goods.map((g,i)=>{
    const t=s.gear[i],d=s.dur[i];
    return '<div class="line">'+ico(g.id+t)+'<div class="grow"><b>'+gearName(i,t)+'</b><br><small class="'+(d<=wear(maxFloor)?'orange':'')+'">'+(t?'耐久 '+d+'%'+(d<=wear(maxFloor)?'　破損注意':''):'無料')+'</small></div>'+btn('shop '+i,t===3?'補充':'買い替え',!i&&s.turn===1&&t===1?'gold':'compact')+'</div>';
  }).join('');
  const ornaments=jewels.map(([id,name,cost,bonus],i)=>s.jewelry[i]?'<div class="line">'+ico(id)+'<div class="grow"><b>'+name+'</b><br><small>'+bonus+'</small></div></div>':'').join('');
  const sockets=s.slots.map((id,i)=>{
    const x=s.bag.find(a=>a.id===id);
    return x?'<div class="line">'+gem(x)+'<div class="grow">'+title(x)+'<br><small>'+effect(x)+'</small></div>'+btn('detach '+i,'外す')+'</div>':'';
  }).join('');
  const forecast='<div class="pad"><small>次回予告　'+clock(s.turn+1)+'</small><h1 class="teal">'+name+'</h1><p style="margin-top:4px">'+hazard+'。</p><p class="teal" style="font-size:13px">✦ '+blessing+'</p><small>確定枠　'+pool.map(i=>traits[i][0]).join(' または ')+'の魂</small></div>';
  const mode='<div class="run"><div class="row" style="margin-bottom:10px"><b>遠征方針</b><select id="mode" aria-label="遠征方針"><option value="0">最深を目指す</option><option value="1" '+(s.scout?'selected':'')+'>木刀で下見・10階まで</option></select></div>'+
    (s.scout?'<p class="sub">木刀・木の盾・木の胸当てを帰還時に'+yen(scoutCost)+'で精算。主装備と薬は温存。魂は上質まで1個。</p>':'')+
    btn('go','6時間進める・自動遠征　▶','primary')+'</div>';
  const status='<div class="pad"><div class="row"><h2>星見堂（ルナ）　Lv.'+p.lv+'</h2>'+btn('orders','作戦','compact')+btn('portraits','絵','compact')+btn('test','試し斬り','compact')+'</div>'+
    '<div class="ledger"><div>攻撃<b>'+p.attack+'</b></div><div>HP<b>'+p.max+'</b></div><div>会心<b>'+p.crit+'%</b></div></div></div>';
  const supplies='<div class="line">'+ico(30)+'<div class="grow"><b>ポーション　'+s.bottles+' / '+maxPotions+'</b><br><select id="plan" aria-label="薬の使いどころ">'+['HP 55%以下','HP 30%以下','HP 80%以下'].map((l,i)=>'<option value="'+i+'" '+(i===s.plan?'selected':'')+'>'+l+'</option>').join('')+'</select></div>'+btn('supply','+1　'+yen(potionCost),'',s.bottles>=maxPotions||s.cash<potionCost)+'</div>';
  const tip=s.scout?'下見でも魂と店の装飾品は有効です。':
    p.v[4]&&s.plan!==1?'火竜の逆鱗はHP半分以下で発動。薬を30%まで温存すると発動時間が延びますが、一撃に注意。':
    p.v[6]&&!s.bottles?'水精の力を使うにはポーションが必要です。':
    p.v[2]&&!p.v[1]?'雷鳥の追撃は、狼の魂で会心を増やすと出やすくなります。':'';
  $('prep').innerHTML=forecast+mode+status+'<div class="section"><h2>店の装備と薬</h2>'+btn('stock','自店の在庫 '+Object.values(s.stock).reduce((a,b)=>a+b,0))+'<small>'+(s.scout?'下見中は主装備を温存':'盾の軽減 '+p.shield+'%')+'</small></div>'+equipment+supplies+(tip?'<div class="tip">'+tip+'</div>':'')+
    '<div class="section"><h2>店の装飾品</h2>'+btn('jewels','宝飾店へ')+'</div>'+ornaments+
    '<div class="section"><h2>アーティファクト　'+s.slots.filter(Boolean).length+' / '+s.slots.length+'</h2>'+btn('bag','選ぶ')+'</div>'+
    (sockets||'<p class="pad sub">店の装飾品とは別に、魂を4つまで装備できます。</p>');
}
function render(){displayRecord();preparation();save()}
function storefront(i){
  const s=state,items=listings.filter(x=>i===3?x.jewel:x.index===i).reverse();
  show(items[0].shop+' の陳列棚','<div class="tip">購入品は星見堂の在庫に入ります。冒険用に送ると、商品には戻せません。<br>所持金 '+yen(s.cash)+'</div>'+
    items.map(x=>{
      const bonus=x.jewel?jewels[x.jewel][3]:['攻撃 ','基礎HP ','被害軽減 '][i]+goods[i].value[x.t]+(i===2?'%':'');
      const owned=x.jewel&&s.jewelry[x.jewel];
      return '<div class="line">'+ico(x.no)+'<div class="grow"><b>'+x.name+'</b><br><small>'+bonus+'　陳列 '+s.shelf[x.no]+'個</small></div>'+
        (s.stock[x.no]?btn('send '+x.no,'在庫から送る','primary'):btn('buy '+x.no,owned?'装備中':yen(x.price)+'で購入','primary',owned||s.cash<x.price||!s.shelf[x.no]))+'</div>';
    }).join(''));
}
function warehouse(){
  const lines=listings.filter(x=>state.stock[x.no]).map(x=>'<div class="line">'+ico(x.no)+'<div class="grow">'+x.name+' × '+state.stock[x.no]+'</div>'+btn('send '+x.no,'冒険用に送る','primary')+'</div>');
  const reserve=state.reserve.map((x,i)=>'<div class="line">'+ico(x.no)+'<div class="grow">'+listings.find(a=>a.no===x.no).name+'　耐久 '+x.dur+'%</div>'+btn('reuse '+i,'着替える')+'</div>');
  show('星見堂の在庫','<div class="tip">冒険用に送った品は、店の在庫には戻せません。外した主装備は予備に残ります。</div>'+
    (lines.join('')||'<p class="pad sub">未発送の装備はありません。</p>')+
    '<div class="line">'+ico(30)+'薬の在庫 '+state.bottles+'本　出発時に自動で持参</div>'+
    '<h3 class="section">冒険用の予備</h3>'+(reserve.join('')||'<p class="pad sub">予備はありません。</p>'));
}
function pick(id){
  const x=state.bag.find(a=>a.id===id);
  show('魂を装備する','<div class="line">'+gem(x)+'<div>'+title(x)+'<br>'+effect(x)+'</div></div><div class="tip">壊れず、付け替え自由です。一度装備すると売れません。同種は1つまで。</div>'+
    state.slots.map((n,i)=>{
      const old=state.bag.find(a=>a.id===n);
      const same=state.slots.some((m,j)=>j!==i&&state.bag.find(a=>a.id===m)?.type===x.type);
      return '<div class="line"><div class="grow">'+(old?title(old)+'<br><small>'+effect(old)+'</small>':'空き枠 '+(i+1))+'</div>'+btn('equip '+i+' '+id,old?'交換':'ここに装備','primary',same)+'</div>';
    }).join(''));
}
function bag(){
  const list=[...state.bag].sort((a,b)=>a.type-b.type||b.value-a.value);
  show('アーティファクト　'+list.length+'個','<div class="tip">装備中 '+state.slots.filter(Boolean).length+' / 4　　同じ魂は効果の高い順。一度も装備していない魂だけを売れます。</div>'+
    (list.map(x=>{
      const n=state.slots.indexOf(x.id);
      return '<div class="line">'+gem(x)+'<div class="grow">'+title(x)+'<br><small>'+effect(x)+'</small></div>'+
        (n>=0?btn('detach '+n,'外す'):btn('pick '+x.id,'装備','primary')+btn('sell '+x.id,x.bound?'破棄':yen(sale(x))+'で売る'))+'</div>';
    }).join('')||'<p class="pad">荷物は空です。</p>'));
}
function compare(){
  const r=current(),trial=dive(state,r.seed);
  function report(v,title){
    const x=v.rows[r.f-1];
    return '<div class="pad"><h3>'+title+'　／　'+v.sword+'</h3><p class="teal"><b>地下'+v.f+'階　最大ダメージ '+v.peak+'</b></p>'+
      (x?last(r).name+'　'+(x.steps.at(-1).enemy?'残りHP '+x.steps.at(-1).enemy:x.steps.length+'手で撃破'):'この階に届かず')+'　薬 '+v.used+'本</div>';
  }
  show('試し斬り　／　'+themeAt(r.seed)[0],'<div class="tip">選んだ記録と同じ敵・仲間・乱数で、今の支度を試します。時間、耐久、薬は消費しません。</div>'+report(r,'当時')+report(trial,'今の支度')+'<p class="pad sub">次回は「'+themeAt(state.turn+1)[0]+'」。実際の結果は出発ごとに変わります。</p>');
}
document.addEventListener('change',e=>{
  const {id,value}=e.target;
  if(id==='history'){past=+value;displayRecord();window.scrollTo(0,0);return}
  if(id==='mode')state.scout=!!Number(value);
  if(id==='plan')state.plan=+value;
  preparation();save();
});
document.addEventListener('click',e=>{
  const action=e.target.closest('button')?.dataset.act;
  if(!action)return;
  const [a,b,c]=action.split(' '),i=+b,j=+c,s=state;
  const close=()=>$('modal').close();
  if(a==='go'&&animation)return notify('再生中です。「早送り」で結果まで進めます。');
  switch(a){
    case 'skip':return finish();
    case 'replay':return play();
    case 'close':return close();
    case 'reset':return show('試遊を最初からやり直す','<p class="pad">この試遊の装備と記録を消しますか？</p><div class="pad">'+btn('restart','消して最初から','primary')+'</div>');
    case 'restart':close();state=start();past=0;render();return;
    case 'help':return show('大穴探訪の遊び方','<div class="pad">'+[
      '<b>目標は地下50階の古王を倒すこと。</b> 星見堂が最初の遠征から帰ってきました。まずは陳列棚で剣を買って自店の在庫から冒険用に送り、魂を装備して「試し斬り」をどうぞ。',
      '<b>次回予告を見て支度。</b> 6時間ごとにテーマが替わります。本編ではMuseがAPIで支度し、定刻に自動出発します。試遊では「6時間進める・自動遠征」で1回分をまとめて計算します。再生を飛ばしても結果は同じです。',
      '<b>店で仕入れる品。</b> 剣・鎧・盾は消耗し、壊れると貸出品に戻ります。ポーションは必要な分だけ使い、余りは次回へ。装飾品4点は壊れません。',
      '<b>大穴で拾う品。</b> 魂には固有効果と性能の振れ幅があります。装飾品を買っていなくても4枠使えます。初装備で売却不可。同種の重ね付けはできません。',
      '<b>一行のHPは共有。</b> セラは薬の回復量を増やし、ミナは被害を減らします。仲間は全員攻撃に参加します。3手ごとの主の強打に注意。',
      '<b>下見なら消耗を温存。</b> 木刀一式で10階まで。通常遠征では31階から魂が3個に。撤退しても品とお金は持ち帰れます。',
      '試遊用の仮価格・仮の仲間です。試遊での売却は即時精算、本編は競売です。戦闘の記録は直近8回まで。'
    ].map(t=>'<p>'+t+'</p>').join('')+'</div>');
    case 'orders':return orders();
    case 'orders-save':s.tactics=[...document.querySelectorAll('.tactic')].map(el=>{
      const [when,action]=el.querySelectorAll('select');return {when:when.value,action:action.value};
    }).filter(t=>t.when!=='off');notify('作戦を保存しました');break;
    case 'portraits':return portraits();
    case 'clear-room':case 'clear-adventure':{
      const k=a.slice(6);delete registered[k];delete custom[k];localStorage.setItem(portraitKey,JSON.stringify(custom));finish();return portraits();
    }
    case 'shop':return storefront(i);
    case 'test':return compare();
    case 'bag':return bag();
    case 'pick':return pick(i);
    case 'jewels':return storefront(3);
    case 'stock':return warehouse();
    case 'reuse':if(!reuse(s,i))return;notify('予備の装備に替えた！');break;
    case 'supply':if(!purchase(s,30))return;notify('こむぎ薬局からポーションを1本仕入れた');break;
    case 'buy':if(!purchase(s,i))return;save();preparation();return warehouse();
    case 'send':if(!send(s,i))return;notify(listings.find(x=>x.no===i).name+'を冒険用に送った！');break;
    case 'equip':if(!socket(s,i,j))return;notify('魂を装備した！');break;
    case 'detach':if(bagCount(s)>=capacity){show('倉庫が満杯です','<p class="pad">魂を交換するか、空きを作ってください。</p>');return;}s.slots[i]=0;break;
    case 'sell':{
      const x=s.bag.find(y=>y.id===i);
      if(!x)return;
      return show(x.bound?'魂を破棄':'魂を売却','<div class="pad">'+title(x)+'<p>'+effect(x)+'</p><p>'+btn('confirm '+i,x.bound?'破棄する':yen(sale(x))+'で売る','primary')+'</p></div>');
    }
    case 'confirm':remove(s,i);save();preparation();displayRecord();return bag();
    case 'go':{
      const r=depart(s);past=0;render();window.scrollTo(0,0);
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches)play();
      if(!r.scout&&s.gear.includes(0))notify('耐久切れの部位は貸出品に替わりました。');
      return;
    }
    default:return;
  }
  close();render();
});
render();
