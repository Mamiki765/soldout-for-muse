// 絵はローカルの試遊専用。元絵を編集せず、Jollyにだけ小物を重ねる。
const portraitKey='muse-lab-portraits';
let custom={};
try{custom=JSON.parse(localStorage.getItem(portraitKey))??{}}catch{}
async function decodePortrait(url){
  const img=new Image();
  img.src=url;
  await img.decode();
  if(img.naturalWidth!==96||img.naturalHeight!==96)throw Error('96×96の絵を選んでください。');
  return img;
}
const original=await decodePortrait(jollyURL);
const registered={};
for(const k of ['room','adventure']){
  if(/^data:image\/png;base64,/.test(custom[k]))try{registered[k]=await decodePortrait(custom[k])}catch{}
}
function costume(i){
  const cv=document.createElement('canvas');
  cv.width=cv.height=96;
  const c=cv.getContext('2d');
  const r=(x,y,w,h,col)=>{c.fillStyle=col;c.fillRect(x,y,w,h)};
  c.drawImage(original,0,0);
  drawCostume(i,r);
  return cv;
}
const defaults=party.map((_,i)=>costume(i));
function paintTeam(cv,row){
  const bg=document.createElement('canvas');bg.width=320;bg.height=96;
  paint(bg,row);
  cv.width=640;cv.height=192;
  const c=cv.getContext('2d');c.imageSmoothingEnabled=false;
  c.drawImage(bg,0,0,640,192);
  for(let i=row.team-1;i>=0;i--){
    const own=i===0&&(registered.adventure||registered.room);
    c.drawImage(own||defaults[i],184-i*64,i%2?80:70);
  }
}
function portraits(){
  show('星見堂のドット絵','<p class="tip">冒険用 → 部屋の登録絵 → 冒険姿のJolly の順で表示します。試遊用にこのブラウザだけに保存します。</p>'+
    ['room','adventure'].map(k=>'<div class="line"><div class="grow"><b>'+(k==='room'?'部屋の登録絵':'冒険用の絵')+'</b><p><input aria-label="'+k+'" type="file" data-picture="'+k+'" style="max-width:100%" accept="image/png,image/webp"></p></div>'+
    (registered[k]?'<img style="width:72px;height:72px" src="'+registered[k].src+'" alt="">'+btn('clear-'+k,'解除'):'')+'</div>').join('')+
    '<p class="pad sub">透過PNG・WebP、96×96、1MB以内。足元は中央の下から8px付近がおすすめです。</p><p id="uploadError" class="orange"></p>');
}
document.addEventListener('change',async e=>{
  const k=e.target.dataset.picture,file=e.target.files?.[0];
  if(!k||!file)return;
  try{
    if(!['image/png','image/webp'].includes(file.type)||file.size>1048576)throw Error('1MB以内のPNGかWebPを選んでください。');
    const url=URL.createObjectURL(file);
    let img;try{img=await decodePortrait(url)}finally{URL.revokeObjectURL(url)}
    const cv=document.createElement('canvas');cv.width=cv.height=96;
    cv.getContext('2d').drawImage(img,0,0);
    const next={...custom,[k]:cv.toDataURL()};
    localStorage.setItem(portraitKey,JSON.stringify(next));custom=next;registered[k]=await decodePortrait(custom[k]);
    finish();if($('uploadError'))portraits();
  }catch(err){if($('uploadError'))$('uploadError').textContent=err.message}
});
