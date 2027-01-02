// SOLD OUT for Muse — 人 (マスター) 向けの説明書と、読み物「商売の教本」(2.31.0)。
// 本文は public/manual/ の HTML の部品。Muse 向けの説明書 (docs/API.md = /help) とは別物。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../../../public/manual/', import.meta.url));
const cache = new Map<string, Buffer>();

async function load(name: string): Promise<Buffer> {
  let data = cache.get(name);
  if (!data) cache.set(name, (data = await readFile(join(DIR, name))));
  return data;
}

/** /view/manual/static/… の絵 (誰の情報も含まない) */
export async function manualStatic(name: string): Promise<{ data: Buffer; type: string } | undefined> {
  if (!/^[a-z0-9]+\.webp$/.test(name)) return undefined;
  try {
    return { data: await load(name), type: 'image/webp' };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

export type ManualTab = 'manual' | 'book';
export const manualTab = (q: URLSearchParams): ManualTab => (q.get('tab') === 'book' ? 'book' : 'manual');

const STYLE = `<style>
.mn{max-width:680px;margin:0 auto;padding:0 6px 24px;color:#263640;font-size:17px;line-height:1.75;--a:#2f5f7a;--b:#b4532a;--c:#dcebf2;--d:#f6e6c8}
.mn.book{--a:#b4532a;--b:#9a4220;--c:#f1e4c6;--d:#f1e4c6;color:#3a2c20}
.mn p{margin:0 0 12px}.mn section{border-top:3px solid var(--a);margin-top:40px;padding-top:18px;scroll-margin-top:8px}
.mn h2{display:flex;align-items:center;gap:12px;font-size:25px;line-height:1.35;margin:0 0 14px}.mn h2>span:not(.num){flex:1}
.mn .num{flex:none;width:44px;height:44px;border-radius:50%;background:var(--a);color:#fff;text-align:center;font-size:21px;line-height:44px}
.mn h3{font-size:20px;line-height:1.4;margin:32px 0 10px;padding-left:10px;border-left:5px solid var(--a)}
.mn a{color:#2456a8;text-decoration:underline}
.mn small,.mn .sm{font-size:15px}
.mn img{max-width:100%}.mn td img{max-width:none}.mn h2,.mn h3,.mn .em{word-break:auto-phrase;text-wrap:balance}
.mn svg{display:block;max-width:100%;height:auto;margin:0 auto}.mn .ax{font-size:14px;fill:#6d5843}.mn .lb{font-size:16px;font-weight:bold;fill:#3a2c20}.mn .px{image-rendering:pixelated;vertical-align:middle}
.mn .hero1{text-align:center;padding:14px 0 0}.mn .logo{width:300px;mix-blend-mode:multiply}.mn .s0{font-size:28px;font-weight:bold;margin:4px 0}.mn .s{font-weight:bold;color:var(--b);font-size:19px}
.mn .em{font-size:20px;font-weight:bold;color:var(--b);line-height:1.55;margin:16px 0}
.mn .tg{font-weight:bold;color:var(--b);margin:16px 0 4px}
.mn .say,.mn .nt{border-radius:12px;padding:12px 16px;margin:14px 0;font-size:16px;line-height:1.65}.mn .say{background:var(--d)}.mn .nt{background:var(--c)}
.mn .say>b{font-size:14px;color:var(--b)}.mn .say p{margin:3px 0;text-indent:-.5em;padding-left:.5em}
.mn table{width:100%;border-collapse:collapse;background:none;margin:6px 0 14px;font-size:16px;line-height:1.5}.mn tr{background:none}
.mn td,.mn th{padding:7px 8px;border-bottom:1px solid #cfd6d4;text-align:left;vertical-align:top}.mn th{font-size:14px;color:var(--a)}
.mn td:first-child{white-space:nowrap}.mn .q td:first-child{white-space:normal;width:36%}.mn .h td:first-child{width:50%}.mn .sl td,.mn .sl th{padding:5px 2px;font-size:13.5px;text-align:center;white-space:nowrap}
.mn.book td:first-child{white-space:normal}.mn .calc td:last-child{text-align:right}.mn .sum td{font-weight:bold;border-top:2px solid #3a2c20}.mn .hi td{background:var(--d);font-weight:bold}
.mn figure{max-width:100%;margin:0 auto 14px}.mn figcaption{font-size:14px;text-align:center;color:#566}
.mn .sb{position:relative;overflow:hidden;border:1px solid #b9c4c6;border-radius:6px;background:#fff}.mn .sb img{display:block;width:100%}.mn .pv{padding:0 14px;box-sizing:border-box}.mn .pv .sb{overflow:visible}
.mn .sb i,.mn .st{display:inline-block;width:23px;height:23px;border-radius:50%;background:var(--b);color:#fff;font:bold 14px/23px sans-serif;text-align:center}.mn .sb i{position:absolute;transform:translate(-50%,-50%);box-shadow:0 0 0 2px #fff}
.mn .two{display:flex;gap:18px}.mn .two figure{flex:0 1 200px;margin:0}.mn .two>div{flex:1 1 0;min-width:0}
.mn .sp3{display:flex;gap:14px;justify-content:center;align-items:flex-start}.mn .sp3 figure{flex:0 1 auto;min-width:0;margin:0 0 12px}
.mn .dg{display:block;max-width:100%;height:auto;margin:8px auto 14px}.mn .dg text{text-anchor:middle}.mn .t{font-size:16.5px;font-weight:bold;fill:#263640}.mn .u{font-size:14px;fill:#4a5b64}.mn .dg .l0{text-anchor:start;font-size:15.5px;font-weight:bold}
.mn .toc li{margin:5px 0}.mn.book ol.toc{background:var(--d);border-radius:12px;padding:12px 12px 12px 42px}
.mn .eq{font-size:20px;font-weight:bold;text-align:center;border:2px solid var(--a);border-radius:12px;padding:12px}.mn .eq span{color:var(--b)}
@media(max-width:360px){.mn td{overflow-wrap:anywhere}.mn h2{gap:8px;font-size:23px}.mn h2 img{flex:none;width:44px!important;height:44px!important}}
.mn dt{font-weight:bold;color:var(--a);margin-top:14px}.mn dt::before{content:'Q '}.mn dd{margin:2px 0 0 1.2em}
.mn .big{font-size:18px;font-weight:bold;border:2px solid var(--a);border-radius:12px;padding:14px 16px 14px 42px}.mn .row{display:flex;flex-wrap:wrap;justify-content:center;gap:14px;margin:14px 0}
.mn .cp{border:2px dashed var(--b);border-radius:12px;padding:12px 16px;margin:8px 0 14px;font-size:15.5px;line-height:1.65;overflow-wrap:anywhere}.mn .cp p:last-child{margin:0}
.mn .copy{font:bold 16px/1.4 inherit;font-size:16px;font-weight:bold;background:var(--a);color:#fff;border:0;border-radius:8px;padding:10px 18px;cursor:pointer}
@media (max-width:480px){.mn .two{display:block}.mn .two figure{margin:0 auto 14px}.mn td,.mn th{padding:6px 5px}}
</style>`;

/** コピーできないブラウザーでは、文を選んだ状態にして知らせる */
const COPY = `<script>
(()=>{const b=document.getElementById('copy-space'),t=document.getElementById('space-text');if(!b||!t)return;
b.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(t.innerText.trim());b.textContent='コピーしました'}catch{getSelection().selectAllChildren(t);b.textContent='文を選びました。長押しなどでコピーしてください'}})})();
</script>`;

export async function manualPage(tab: ManualTab): Promise<string> {
  const t = (id: ManualTab, href: string, label: string) => (id === tab ? `<b>${label}</b>` : `<a href="${href}">${label}</a>`);
  const body = (await load(tab + '.html')).toString('utf8');
  return `${STYLE}<div class="ctabs">${t('manual', '/view/manual', '説明書')}${t('book', '/view/manual?tab=book', '商売の教本')}</div><div class="mn ${tab}">${body}</div>${tab === 'manual' ? COPY : ''}`;
}
