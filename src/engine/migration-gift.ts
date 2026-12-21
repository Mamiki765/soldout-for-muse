// 3.0.0 アカウント統一の移行のお礼。Party の避難所で「自分で決めたログインID＋パスワード」を登録した既存店に、
// タイムシガレット（ハッカ味）を1回だけ贈る。受け取りはマスターがマイページから (ログインや閲覧だけでは配らない)。
// 決まり:
//  - 施策を始めた時点 (before) より前に開いた店だけ。新しく開いた店の景品にはしない
//  - 施策ごとに持ち主 (Party の owner_id) 1人1回。記録と持ち物への追加は同じ保存で確定する
//  - 本数ぶん全部は持てないときは配らない (配布済みにもしない)。持ち物を空けてから、もう一度受け取れる
// 開始日時・終了日時・施策の名前は運用で決めるので、設定 (main.ts の環境変数) で渡す。既定は止めておく。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';
import type { Shop } from './types.js';

export const MIGRATION_GIFT_ITEM = itemNoByName('タイムシガレット（ハッカ味）');
export const MIGRATION_GIFT_COUNT = 10;

export interface MigrationGiftConfig {
  /** 配るか (配布を止めるスイッチ。ログインとは別) */
  on: boolean;
  /** 施策の名前 (記録の鍵。同じ名前のあいだは1人1回) */
  campaign: string;
  /** この時刻 (秒) より前に開いた店が対象 */
  before: number;
  /** この時刻 (秒) まで受け付ける (0 = 期限なし) */
  until: number;
}

export type GiftCheck = { ok: true } | { ok: false; reason: 'off' | 'ended' | 'new_shop' | 'full' };

/** 配れるかを確かめる (配りはしない) */
export function checkMigrationGift(g: Game, dt: Shop, c: MigrationGiftConfig | undefined): GiftCheck {
  if (!c || !c.on || !c.campaign || !(c.before > 0)) return { ok: false, reason: 'off' };
  if (c.until > 0 && g.now > c.until) return { ok: false, reason: 'ended' };
  if (!(dt.foundation < c.before)) return { ok: false, reason: 'new_shop' };
  const it = g.items[MIGRATION_GIFT_ITEM];
  if (it.limit - (dt.item[MIGRATION_GIFT_ITEM - 1] ?? 0) < MIGRATION_GIFT_COUNT) return { ok: false, reason: 'full' };
  return { ok: true };
}

/** 環境変数から設定を読む。MIGRATION_GIFT=on と開始日時 (MIGRATION_GIFT_BEFORE) が無ければ止まったまま */
export function migrationGiftFromEnv(env: NodeJS.ProcessEnv): MigrationGiftConfig {
  const t = (v: string | undefined): number => {
    if (!v) return 0;
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? Math.trunc(ms / 1000) : 0;
  };
  return {
    on: env.MIGRATION_GIFT === 'on',
    campaign: env.MIGRATION_GIFT_ID || 'account-unify-2026',
    before: t(env.MIGRATION_GIFT_BEFORE),
    until: t(env.MIGRATION_GIFT_UNTIL),
  };
}
