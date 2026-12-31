// SOLD OUT for Muse — サーバーが動いている間の印 (2.29.0)。
// 動いているサーバーは街をメモリに持ち、変わった行だけを上書きする。その間に別の口から街を書くと、一部の店だけ消えることがある。
// DB の隣の空の SQLite を排他で開いたままにして、動いていることを知らせる。錠は OS のものなので、落ちても残らない (別のコンテナからも効く)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** 使う DB の隣に置く錠のファイル (中身は空のまま) */
export const serveLockPath = (dbPath: string): string => join(dirname(dbPath), 'serve-lock.sqlite');

/** 錠を取る。返した関数で放す。ほかが持っていれば waitMs まで待ち、それでもだめなら undefined。錠を試せないときは投げる */
export function takeServeLock(dbPath: string, waitMs = 0): (() => void) | undefined {
  const db = new DatabaseSync(serveLockPath(dbPath));
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.trunc(waitMs)}`);
    db.exec('BEGIN EXCLUSIVE');
  } catch (e) {
    db.close();
    if ((e as { errcode?: number }).errcode === 5) return undefined; // SQLITE_BUSY
    throw e;
  }
  return () => db.close();
}
