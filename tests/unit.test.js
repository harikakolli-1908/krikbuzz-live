import test from 'node:test';
import assert from 'node:assert/strict';
import { MATCHES, ballAt, ballsBetween, locate, nextOver, overInfo, dueSeq } from '../server/sim.js';
import { buildScorecard } from '../server/scorecard.js';
import { bucketOf, pointsFor } from '../server/match.js';
import { localVerdict } from '../server/moderation.js';
import { ask, REFUSAL } from '../server/ask.js';
import { validCommentary } from '../server/guard.js';
import { createToken, hashPassword, verifyPassword, verifyToken } from '../server/auth.js';
import { parseResp } from '../server/redis.js';

const noLlm = { json: async () => null };
const firstMatch = ballsBetween(1, MATCHES[0].deliveries.length);

test('scorecard recomputed from balls equals the snapshot on every ball', () => {
  for (let n = 1; n <= firstMatch.length; n += 7) {
    const card = buildScorecard(firstMatch.slice(0, n)).at(-1);
    const { score } = firstMatch[n - 1];
    assert.deepEqual([card.runs, card.wickets, card.legalBalls], [score.runs, score.wickets, score.legalBalls]);
  }
});

test('wides and no-balls do not count towards overs', () => {
  const extra = firstMatch.find((b) => b.extras);
  const before = firstMatch[extra.seq - 2];
  if (before && before.innings === extra.innings) assert.equal(extra.score.legalBalls, before.score.legalBalls);
});

test('innings end at 10 wickets, 20 overs or a successful chase', () => {
  for (const match of MATCHES) {
    for (const d of match.deliveries.filter((x) => x.inningsEnd)) {
      assert.ok(d.score.wickets === 10 || d.score.legalBalls === 120 || d.score.runs >= d.target);
    }
  }
});

test('the simulator is deterministic and loops with a new cycle number', () => {
  assert.deepEqual(ballAt(50), ballAt(50));
  const total = MATCHES.reduce((n, m) => n + m.deliveries.length, 0);
  assert.equal(locate(total + 1).cycle, MATCHES.length + 1);
  assert.equal(dueSeq({ startedAt: 0, offset: 0 }, 5000, 2500), 3);
});

test('only an over that has not started is open', () => {
  const open = nextOver(1);
  assert.equal(open.over, 2);
  assert.ok(open.startSeq > 1);
  const info = overInfo(open.cycle, open.innings, open.over);
  assert.equal(info.runs, firstMatch.filter((b) => b.innings === 1 && b.over === 2).reduce((n, b) => n + b.totalRuns, 0));
});

test('prediction scoring', () => {
  assert.deepEqual([0, 5, 6, 10, 11].map(bucketOf), ['0-5', '0-5', '6-10', '6-10', '11+']);
  assert.deepEqual([pointsFor('6-10', '6-10'), pointsFor('0-5', '6-10'), pointsFor('0-5', '11+')], [10, 3, 0]);
});

test('word filter blocks abuse and allows cricket talk', () => {
  for (const bad of ['you are a b1tch', 'f u c k this', 'chutiya umpire', 'go die']) assert.ok(localVerdict(bad), bad);
  for (const ok of ['What a shot!', 'Great assist by the class act', 'That was a terrible over']) assert.ok(!localVerdict(ok), ok);
});

test('ask answers from data and refuses the rest', async () => {
  const balls = firstMatch.slice(0, 60);
  const card = buildScorecard(balls);
  const top = Object.entries(card[0].batters).sort((a, b) => b[1].runs - a[1].runs)[0];
  const answer = (await ask('Who is the top scorer?', card, balls, noLlm)).answer;
  assert.ok(answer.includes(top[0]) && answer.includes(String(top[1].runs)));
  for (const q of ['Who will win?', 'What was the score yesterday?', 'What happened in over 3?', 'Tell me a joke']) {
    assert.equal((await ask(q, card, balls, noLlm)).answer, REFUSAL, q);
  }
});

test('a lying LLM cannot inject numbers into an answer', async () => {
  const balls = firstMatch.slice(0, 30);
  const liar = { json: async () => ({ intent: 'score', answer: '999 runs' }) };
  const out = await ask('How are things looking out there?', buildScorecard(balls), balls, liar);
  assert.ok(!out.answer.includes('999'));
});

test('commentary guard rejects invented facts', () => {
  const dot = firstMatch.find((b) => b.runs === 0 && !b.wicket && !b.extras);
  assert.ok(validCommentary(`${dot.batter} defends calmly.`, dot));
  assert.ok(!validCommentary(`${dot.batter} moves to 87.`, dot));
  assert.ok(!validCommentary('SIX! Into the stands.', dot));
  assert.ok(!validCommentary('Another fifty partnership.', dot));
});

test('a shared surname is refused rather than guessed, and team names are understood', async () => {
  const balls = firstMatch.slice(0, 40);
  const card = buildScorecard(balls);
  assert.equal((await ask('How many runs has Yadav scored?', card, balls, noLlm)).answer, REFUSAL);
  assert.match((await ask('What is the India score?', card, balls, noLlm)).answer, /^IND XI \d+\/\d+/);
});

test('passwords and tokens', async () => {
  const hash = await hashPassword('secret1');
  assert.ok(await verifyPassword('secret1', hash));
  assert.ok(!await verifyPassword('secret2', hash));
  const token = createToken({ id: 7 }, 'k');
  assert.equal(verifyToken(token, 'k').sub, 7);
  assert.equal(verifyToken(token, 'other'), null);
  assert.equal(verifyToken(createToken({ id: 7 }, 'k', -1), 'k'), null);
});

test('redis protocol parser', () => {
  assert.deepEqual(parseResp(Buffer.from('*3\r\n$7\r\nmessage\r\n$1\r\nc\r\n$2\r\nhi\r\n'))[0], ['message', 'c', 'hi']);
  assert.equal(parseResp(Buffer.from('$5\r\nab')), null);
});
