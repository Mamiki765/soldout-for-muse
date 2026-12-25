// SOLD OUT for Muse — 店主アンケートに答える入口 (POST /surveys/…)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { GameError } from '../engine/game.js';
import { addItemSub } from '../engine/scripts.js';
import { findSurvey, normalizeAnswers, rewardText, SurveyInputError } from '../surveys.js';
import type { App } from './app.js';
import { HttpError, type Reply } from './http.js';
import * as sv from './survey-views.js';
import * as v from './views.js';

export function surveyAnswer(app: App, shopId: number, id: string, body: Record<string, unknown>): Reply {
  const s = findSurvey(id);
  if (!s) throw new HttpError(404, 'そのアンケートはありません (一覧は GET /api/v1/surveys)');
  const { g } = app.game();
  const dt = app.me(g, shopId);
  const ow = app.owners.ownerOf(dt.id);
  if (!sv.surveyWindow(app.store, s, g.now).open) throw new GameError('このアンケートは受付していません (締め切りました)');
  let answers;
  try {
    answers = normalizeAnswers(s, body.answers ?? body);
  } catch (e) {
    if (e instanceof SurveyInputError) throw new HttpError(400, e.message);
    throw e;
  }
  const row = { shop_id: dt.id, shopname: dt.shopname, job: v.jobName(dt), answers: JSON.stringify(answers) };
  if (app.store.surveyAnswer(s.id, ow.som)) {
    app.store.updateSurveyAnswer(s.id, ow.som, row, g.now);
    return { status: 200, text: `OK 答えを直しました (お礼は初めて答えたときにお渡し済みです)\n`, json: { ok: true, updated: true, reward: [] } };
  }
  // 初めての答え: お礼を持ち物に入れ、答えと同じトランザクションで確定する
  const got: { item: number; name: string; count: number }[] = [];
  for (const [no, count] of s.reward) {
    const n = addItemSub(g, dt, no, count);
    if (n > 0) got.push({ item: no, name: g.items[no].name, count: n });
  }
  const gotText = got.map((x) => `${x.name}${x.count}${g.items[x.item].scale}`).join('・');
  g.writeLog(0, dt.id, 0, `アンケート「${s.title}」のお礼に${gotText || rewardText(s) + ' (持てる上限で受け取れませんでした)'}をお届けしました`);
  g.pendingWrites.push(() => app.store.addSurveyAnswer({ survey_id: s.id, som: ow.som, ...row, first_at: g.now }));
  app.save(g);
  return {
    status: 201,
    text: `OK アンケートに答えました。ありがとうございます。お礼に${gotText || '(持てる上限で受け取れませんでした)'}をお届けしました。締切までは送り直すと答えを直せます\n`,
    json: { ok: true, updated: false, reward: got },
  };
}
