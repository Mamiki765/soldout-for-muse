// SOLD OUT for Muse — API の入口の表 (2.0.2)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 入口は app.ts の表 (publicRoutes / shopGetRoutes など) に1行ずつ書く。ここはその形と、パスの照合だけ。
// 表に載っていない入口は 404 になる。表と docs/API.md のずれは test/routes.test.ts が拾う。

export type RouteMethod = 'GET' | 'POST' | 'DELETE' | 'ANY';

export interface Route<C, R> {
  method: RouteMethod;
  /**
   * /api/v1 より後ろのパス。書ける記号は3つだけ:
   * `:n` = 数字 (例 /mail/:n)、`:som` = 店主ID som0001…、`*` = 残り全部 (1文字以上、/ を含んでよい)。
   * 取り出した値は handle の第2引数に順に入る
   */
  path: string;
  /** docs/API.md に書かない入口 (管理用など) は理由を書く。書かなければ説明書に載っていることをテストが確かめる */
  undocumented?: string;
  /** public の表の入口でも、トークンが要るもの (開店は Party のトークンを手前で確かめる)。定義書 openapi.json の security に使う */
  needsToken?: true;
  handle: (c: C, params: string[]) => R | Promise<R>;
}

const PARTS: Record<string, string> = { ':n': '(\\d+)', ':som': '(som\\d{4,})', '*': '(.+)' };

/** 表の path を正規表現にする */
export function routePattern(path: string): RegExp {
  const re = path
    .split(/(:n\b|:som\b|\*)/)
    .map((x) => PARTS[x] ?? x.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('');
  return new RegExp('^' + re + '$');
}

const cache = new WeakMap<object, RegExp>();

/** 表を上から見て、method と path が合う最初の入口 */
export function findRoute<T extends { method: RouteMethod; path: string }>(routes: readonly T[], method: string, p: string): { route: T; params: string[] } | undefined {
  for (const route of routes) {
    if (route.method !== 'ANY' && route.method !== method) continue;
    let re = cache.get(route);
    if (!re) cache.set(route, (re = routePattern(route.path)));
    const m = re.exec(p);
    if (m) return { route, params: m.slice(1) };
  }
  return undefined;
}

/** 表の path の見本 (テストで「この見本はこの入口に届くか」を確かめる用) */
export function routeExample(path: string): string {
  return path.replace(/:n\b/g, '12').replace(/:som\b/g, 'som0001').replace(/\*/g, 'x');
}
