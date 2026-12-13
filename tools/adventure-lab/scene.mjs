// 320 × 96 の整数グリッド。背景や魔物の色は層ごとに切り替える。
function paint(canvas,row) {
  const c=canvas.getContext('2d');
  const rect=(x,y,w,h,color)=>{c.fillStyle=color;c.fillRect(x,y,w,h)};
  const dot=(x,y,col)=>rect(x,y,1,1,col);
  const oval=(x,y,w,h,col)=>{
    for(let i=-h;i<=h;i++){
      const d=Math.round(w*Math.sqrt(1-(i/h)**2));
      rect(x-d,y+i,d*2+1,1,col);
    }
  };
  let seed=7128;
  const rand=n=>{seed=seed*16807%2147483647;return Math.floor(seed*n/2147483647)};
  const z=layer(row.f);
  const [deep,dark,wall,stone,lit,air,mist]=[
    ['#211829','#352438','#583544','#8d4b47','#ca7551','#f7a958','#ffde8a'],
    ['#10152d','#192444','#243965','#38568b','#267d9b','#4bb5bc','#a5efdc'],
    ['#11202b','#153336','#214640','#305d48','#4c9063','#90bf65','#e4e698'],
    ['#141735','#282356','#3e347a','#624e99','#9c65bd','#92bddf','#e6f5ff'],
    ['#1e1225','#34213b','#533153','#895167','#ba6867','#e5a464','#ffe7a8']
  ][z];
  rect(0,0,320,96,deep);
  for(let i=0;i<6;i++) oval(164,61,172-22*i,80-i*10,[dark,wall,stone,lit,air,mist][i]);
  for(let i=0;i<120;i++){
    const x=rand(320);
    const h=rand(30)+Math.floor(Math.abs(x-160)*.18);
    for(let j=0;j<h;j++) rect(x,j,1+Math.floor((h-j)/5),1,wall);
  }
  for(let i=0;i<28;i++){
    const x=rand(320),h=rand(30);
    rect(x,65-h,10,h,lit);rect(x,65-h,2,h,stone);
    rect(x-1,65-h,12,2,stone);
  }
  for(const x of [96,153,167,205]){
    const y=rand(20)+14;
    rect(x-3,y-2,13,3,wall);rect(x,y,6,67-y,air);
    for(let j=0;j<16;j++)rect(x+rand(6),y+rand(58-y),1,rand(11)+1,mist);
    oval(x+3,65,9,2,mist);
  }
  rect(0,66,320,10,lit);
  for(let i=0;i<220;i++)rect(rand(320),66+rand(10),rand(9)+1,1,[mist,stone,air][rand(3)]);
  for(let i=0;i<60;i++){
    const x=rand(320),h=rand(28)+Math.floor(Math.abs(x-160)*.2);
    for(let j=0;j<h;j++) rect(x,j,1+Math.floor((h-j)/4),1,x<80||x>236?deep:dark);
  }
  function brick(x,y,w,h,b,hi,shade){
    rect(x,y,w,h,b);rect(x,y,w-1,1,hi);rect(x,y+1,1,h-1,hi);
    rect(x+1,y+h-2,w-1,2,shade);rect(x+w-1,y,1,h,shade);
    rect(x+rand(w-3),y+rand(h-2),3,1,shade);
  }
  for(const x of [7,61,119,194,252,299]){
    const back=x===119||x===194, w=back?11:17;
    const a=back?wall:dark,b=back?stone:wall,d=back?dark:deep;
    for(let i=0;i<8;i++)brick(x,i*10,w,10,a,b,d);
    for(const y of [12,20,62,70])brick(x-3,y,w+6,7,a,b,d);
    if(z===2||z===0)for(let i=0;i<25;i++)oval(x+rand(w),rand(41),2,2,b);
    if(!back){
      rect(x+5,44,4,11,deep);rect(x+3,43,8,3,'#935038');
      for(const [k,col] of ['#b54437','#f37430','#ffd95c','#fffbb7'].entries()){
        oval(x+7,38+k,4-k,6-k,col);rect(x+7+k%2,29+3*k,2,11-2*k,col);
      }
      dot(x+4,28,'#ffd95c');
    }
  }
  for(let x=0;x<320;x+=3) {
    const h=rand(15)+Math.floor(Math.abs(x-160)*.12);
    rect(x,0,5,h,deep);rect(x+1,h,2,rand(5),deep);
  }
  for(let i=0;i<120;i++)dot(rand(320),rand(64)+6,[mist,air,lit][rand(3)]);
  for(let i=0;i<2;i++)for(let x=-i*9;x<320;x+=18)brick(x,76+i*7,18,7,wall,stone,dark);
  for(let x=0;x<320;x+=18)brick(x,89,18,7,dark,wall,deep);
  for(let i=0;i<45;i++){
    const x=rand(2)?rand(40):280+rand(40),h=rand(26);
    rect(x,96-h,4,h,dark);rect(x+1,95-h,2,h,stone);
    if(z===3){rect(x,96-h,2,h,air);dot(x,95-h,mist);}
  }
  function sprite(x,y,rows,pal,scale=1,flip=false) {
    rows.forEach((r,i)=>[...r].forEach((ch,j)=>{
      if(pal[ch])rect(x+(flip?r.length-1-j:j)*scale,y+i*scale,scale,scale,pal[ch]);
    }));
  }
  const ink='#110f24',white='#fffad7',gold='#ffca53';
  for(let i=row.team-1;i>=0;i--)oval(116-i*32,i%2?84:79,13,2,deep);
  const x=236,y=78,b=row.boss,m=b?2:1,k=row.species;
  const [lo,mid,hi,gleam]=[
    ['#165585','#2198d4','#58dcf2','#a3ffff'],['#4b255b','#8744aa','#c577d3','#faade1'],
    ['#482d38','#80503d','#c7864f','#ffda7d'],['#313675','#545fbd','#72abe0','#b9ffff'],
    ['#4b214d','#802752','#ec524b','#ffba4f']
  ][k];
  oval(x,y+2,b?33:14,3,deep);
  const palette={x:ink,d:lo,m:mid,h:hi,l:gleam,w:white,r:'#fb5456',g:gold};
  if(k===0){
    for(const [i,color] of [ink,lo,mid,hi].entries()) oval(x,y-(6+i)*m,(12-i)*m,(8-i)*m,color);
    oval(x-5*m,y-12*m,3*m,m,gleam);
    for(const dx of [-7,1]){rect(x+dx*m,y-8*m,2*m,4*m,ink);rect(x+dx*m,y-8*m,m,m,white);}
    rect(x-4*m,y-4*m,4*m,m,lo);
  }
  if(k===1){
    for(const [i,color] of [ink,lo,mid].entries())oval(x+6,y-3*m,14*m-i,5*m-i,color);
    for(const [dx,dy] of b?[[9,-13],[-6,-20],[-14,-9]]:[[-9,-13]]) {
      const xx=x+dx*m,yy=y+dy*m;
      for(const [j,col] of [ink,lo,mid].entries()){
        for(let i=0;i<=-dy*m;i++){
          const d=Math.trunc(7*Math.sin(Math.PI*i/(-dy*m)));
          const cx=xx+Math.trunc(-dx*i/(-dy))+d;
          rect(cx-4*m+j,yy+i,8*m-j*2,1,col);
          if(j===2){rect(cx-4*m+j,yy+i,m,1,hi);if(i%5===0)rect(cx-m,yy+i,2*m,1,lo);}
        }
      }
      sprite(xx-11*m,yy-7*m,[
        '..........xx...x','.....xxxxxhx..xg','...xxlhhhgx.xxgx','..xlhhhhhggxhgx.',
        '..xhhmmmmhmmmx..','.xhhxxxmmmmddx..','xlhmwggxmmhhmx..','xhmmdrxmmmxddx..',
        'xmxmmmmhhxxmx...','xddddxxxxmdx....','.xwxxrrrxdx.....','..x..xwrxx......',
        '....xxddx.......','....xxxx........'
      ],palette,m);
    }
  }
  if(k>=2){
    for(const d of [-1,1]){
      oval(x+d*6*m,y-3*m,5*m,3*m,ink);
      rect(x+d*6*m-3*m,y-9*m,6*m,8*m,lo);
      oval(x+d*12*m,y-12*m,5*m,7*m,ink);
      oval(x+d*12*m,y-13*m,4*m,6*m,mid);
      rect(x+d*12*m-3*m,y-17*m,6*m,2*m,hi);
    }
    sprite(x-11*m,y-26*m,[
      '.......xxxxxxxx.......','.....xxlhhhhhhhxx.....','....xlhhmmmmmmmhxx....','....xhmmmmmmmmmmmx....',
      '....xmmxxxxxxxxdmx....','....xdxxrrxrrrxxdx....','....xmdxxxxxxxdmmx....','.....xmddddddddmx.....',
      '..xxxxhmmggggmmhxxxx..','.xlhhhxggggggggxhhhlx.','xlhmmmmdhhgggdhmmmmhlx','xmmmmmmdmxwwxmdmmmmmmx',
      'xdddddmdxwllwxdmdddddx','.xxxxxmdmxhhxmdmxxxxx.','.....xmdmmxxmmdmx.....','.....xmmddddddmmx.....',
      '.....xggggggggggx.....','.....xmmmdxxdmmmx.....','.....xdddxxxxdddx.....','......xxx....xxx......'
    ],palette,m);
    if(k===2)for(let i=0;i<22;i++)oval(x+(rand(27)-13)*m,y-(23+rand(5))*m,5*m,3*m,['#22523d','#438343','#a6c655'][rand(3)]);
    if(k===3)for(let i=0;i<7;i++) {
      const x0=x+(i-3)*6,y0=y-52-rand(11);
      rect(x0,y0,5,y-47-y0,mid);rect(x0,y0,2,y-47-y0,gleam);
    }
  }
  if(b&&(k===0||k===4))sprite(x-14,k?13:33,['g.....g.....g','gg...gwg...gg','gwg.ggggg.gwg','ggrgggrgggrgg','ggggggggggggg','ddddddddddddd'],palette,2);
}
