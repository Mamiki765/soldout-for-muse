// SOLD OUT for Muse — 観戦ページで共用する HTML の処理。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

/** 未加工の文字を HTML の本文や二重引用符で囲った属性値に入れる。 */
export const esc = (s: string | number) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
