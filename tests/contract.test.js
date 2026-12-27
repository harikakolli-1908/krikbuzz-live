import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';

let server, base;
const ADMIN = `admin${Date.now()}@test.in`; // unique, so reruns do not hit the login limit
const env = { BALL_INTERVAL_MS: '200', ADMIN_EMAIL: ADMIN, ADMIN_PASSWORD: 'adminpass', LLM_DISABLED: '1',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? '', REDIS_URL: process.env.TEST_REDIS_URL ?? '' };

before(async () => {
  server = createApp({ env });
  await new Promise((r) => server.listen(0, r));
  base = `127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const call = async (path, { body, token, method } = {}) => {
  const res = await fetch(`http://${base}${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const stamp = Date.now();
const signup = async (tag) => (await call('/api/auth/signup', { body: { email: `${tag}${stamp}@t.in`, password: 'secret1', name: tag } })).body.token;

function listen(since, count) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}/ws?matchId=demo&since=${since}`);
    const balls = [];
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('timeout')); }, 10000);
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'ball') balls.push(m);
      if (balls.length === count) { clearTimeout(timer); ws.close(); resolve(balls); }
    });
    ws.on('error', reject);
  });
}

test('health', async () => assert.deepEqual((await call('/api/health')).body, { status: 'ok' }));

test('auth, and roles cannot be chosen by the client', async () => {
  const body = { email: `x${stamp}@t.in`, password: 'secret1', name: 'X', role: 'admin' };
  const made = await call('/api/auth/signup', { body });
  assert.equal(made.body.user.role, 'fan');
  assert.ok((await call('/api/auth/login', { body })).body.token);
  assert.equal((await call('/api/auth/signup', { body })).status, 409);
  assert.equal((await call('/api/auth/login', { body: { ...body, password: 'wrong!!' } })).status, 401);
  assert.equal((await call('/api/matches/demo/simulate', { body: {}, token: made.body.token })).status, 403);
  assert.equal((await call('/api/matches/demo/simulate', { body: {} })).status, 401);
});

test('admin can simulate', async () => {
  const { body } = await call('/api/auth/login', { body: { email: ADMIN, password: 'adminpass' } });
  const before = (await call('/api/matches')).body.matches[0].latestSeq;
  const res = await call('/api/matches/demo/simulate', { body: { balls: 30 }, token: body.token });
  assert.equal(res.status, 200);
  assert.ok(res.body.latestSeq >= before + 30);
});

test('balls since, and replay-then-live over WebSocket with no gaps', async () => {
  const { balls } = (await call('/api/matches/demo/balls?since=5')).body;
  assert.equal(balls[0].seq, 6);
  const got = await listen(3, balls.at(-1).seq);
  got.forEach((b, i) => assert.equal(b.seq, 4 + i));
});

test('predictions: one per over, locked overs refused', async () => {
  const token = await signup('pred');
  // The open over can start between reading and posting (fast test clock), so retry.
  let body, status;
  for (let attempt = 0; attempt < 5 && status !== 201; attempt++) {
    const { open } = (await call('/api/matches/demo')).body;
    body = { innings: open.innings, over: open.over, bucket: '6-10' };
    status = (await call('/api/matches/demo/predictions', { body, token })).status;
  }
  assert.equal(status, 201);
  assert.equal((await call('/api/matches/demo/predictions', { body, token })).status, 409);
  const admin = (await call('/api/auth/login', { body: { email: ADMIN, password: 'adminpass' } })).body.token;
  await call('/api/matches/demo/simulate', { body: { balls: 20 }, token: admin });
  assert.equal((await call('/api/matches/demo/predictions', { body, token })).status, 409);
  const board = (await call('/api/matches/demo/leaderboard')).body.leaderboard;
  assert.ok(board.some((r) => r.name === 'pred' && [0, 3, 10].includes(r.points)));
});

test('chat: moderation 422, then rate limit 429', async () => {
  const token = await signup('chat');
  const post = (text) => call('/api/matches/demo/chat', { body: { text }, token });
  assert.equal((await post('you are a chutiya')).status, 422);
  for (let i = 0; i < 4; i++) assert.equal((await post(`hello ${i}`)).status, 201);
  assert.equal((await post('one too many')).status, 429);
});

test('rate limit holds under concurrency', async () => {
  const token = await signup('burst');
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => call('/api/matches/demo/chat', { body: { text: `b${i}` }, token })));
  assert.equal(results.filter((r) => r.status === 201).length, 5);
});

test('ask', async () => {
  const token = await signup('ask');
  const res = await call('/api/matches/demo/ask', { body: { question: 'What is the score?' }, token });
  assert.match(res.body.answer, /\d+\/\d+/);
});
