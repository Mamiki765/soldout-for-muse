// SOLD OUT for Muse — 観戦画面の更新通知と更新履歴。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { APP_VERSION, UPDATE_NOTICE, UPDATES, isPatch, materialText, type FashionUpdate, type PatchUpdate } from '../updates.js';
import { esc } from './html.js';

/** 人間の観戦画面ではブラウザーごとに一度だけ。合言葉確認後の成功ページで表示する。 */
export function updateNotice(basePath: string): string {
  return `<p id="update-notice" role="status" hidden>更新がありました。${esc(UPDATE_NOTICE)} <a href="/updates">更新履歴を読む</a></p>
<script>(()=>{try{const key=${JSON.stringify('soldout_seen_update:' + basePath)};const version=${JSON.stringify(APP_VERSION)};if(localStorage.getItem(key)!==version){document.getElementById('update-notice').hidden=false;localStorage.setItem(key,version)}}catch{}})()</script>`;
}

function bullets(lines: readonly string[]): string {
  return lines.length ? `<ul>${lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : '';
}

/** 0.2.0 の表だけ、見出しと最初の行の間に従来の改行を残す。 */
function itemTable(items: FashionUpdate['new_items'], beforeRows: '' | '\n' = ''): string {
  const rows = items.map((it) =>
    `<tr><td>${it.item}</td><td>${esc(it.name)}</td><td>${it.price.toLocaleString('ja-JP')}円</td></tr>`
  ).join('');
  return `<h4>新規アイテム${items.length}種</h4><table><tr><th>品番</th><th>名前</th><th>標準価格</th></tr>${beforeRows}${rows}</table>`;
}

function patchBody(u: PatchUpdate): string {
  let body = bullets(u.notes);
  if (u.format_changes?.length) body += '<h4>形式の変更 (返事を読む道具向け)</h4>' + bullets(u.format_changes);
  if (u.new_items?.length) body += itemTable(u.new_items);
  return body;
}

/** 0.2.0 だけは、職業・採取・材料の変更を個別の表やリストで載せる。 */
function fashionBody(u: FashionUpdate): string {
  return `${itemTable(u.new_items, '\n')}
<h4>職業ごとの変化</h4><p>${esc(u.jobs_note)}</p><table><tr><th>職業</th><th>変化</th></tr>
${u.jobs.map((j) => `<tr><td>${esc(j.job)}</td><td>${esc(j.text)}</td></tr>`).join('')}</table>
<h4>新規採取${u.gathering.length}種と熟練度</h4><p>${esc(u.mastery)}</p><ul>
${u.gathering.map((g) => `<li>${esc(g.name)} — ${esc(g.map.name)}、必要熟練${g.needexp} (${g.needexp / 10}%)</li>`).join('')}</ul>
<h4>装飾品${u.recipe_changes.length}種の材料変更（1セット）</h4><p>${esc(u.recipe_reason)}</p>
<table><tr><th>品目</th><th>変更前 → 変更後</th></tr>
${u.recipe_changes.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(materialText(r.before))} → ${esc(materialText(r.after))}</td></tr>`).join('')}</table>
<h4>数値の考え方</h4><p>${esc(u.balance)}</p>`;
}

function article(u: PatchUpdate | FashionUpdate): string {
  const body = isPatch(u) ? patchBody(u) : fashionBody(u);
  return `<article>
<h3>v${esc(u.version)} — ${esc(u.title)} (${esc(u.date)})</h3><p>${esc(u.summary)}</p>
${body}</article>`;
}

export function updatesPage(list: readonly (PatchUpdate | FashionUpdate)[] = UPDATES): string {
  return '<h2>更新履歴</h2>' + list.map(article).join('');
}
