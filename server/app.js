import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { loadConfig } from './config.js';
import { createStore } from './store/index.js';
import { createMatchService, BUCKETS } from './match.js';
import { createCommentary } from './commentary.js';
import { createLlm } from './llm.js';
import { createHub } from './hub.js';
import { createToken, hashPassword, publicUser, verifyPassword, verifyToken } from './auth.js';
import { isAbusive, localVerdict as localCheck } from './moderation.js';
import { ask } from './ask.js';
import { buildScorecard } from './scorecard.js';
import { locate, MATCHES, overInfo, SIM_VERSION } from './sim.js';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// vercel.json rewrites pass the original path as ?__path=
function parseUrl(req) {
  const url = new URL(req.url, 'http://internal');
  const rewritten = url.searchParams.get('__path');
  return { path: rewritten ? `/${rewritten}` : url.pathname, query: url.searchParams };
}

async function readBody(req) {
  if (req.body !== undefined) { // already parsed by the platform
    try { return typeof req.body === 'object' ? req.body ?? {} : JSON.parse(req.body || '{}'); } catch { fail(400, 'Invalid JSON'); }
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10000) fail(413, 'Request body too large');
  }
  try { return JSON.parse(raw || '{}'); } catch { return fail(400, 'Invalid JSON'); }
}

export function createApp({ env = process.env, serveStatic } = {}) {
  const config = loadConfig(env);
  const llm = createLlm(config.llm);
  let booted = null;

  const boot = () => (booted ??= (async () => {
    if (!config.jwtSecret) fail(500, 'JWT_SECRET is not set');
    const store = await createStore(config);
    await store.init();
    if (config.adminEmail && config.adminPassword) {
      await store.upsertAdmin({ email: config.adminEmail, name: 'Admin', passwordHash: await hashPassword(config.adminPassword) });
    }
    const match = createMatchService(store, config);
    await match.refresh();
    const commentary = createCommentary(store, llm);
    const hub = createHub({ store, match, commentary, llm, config });
    return { store, match, commentary, hub };
  })().catch((e) => { booted = null; throw e; }));

  async function currentUser(req, store) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const claims = verifyToken(token, config.jwtSecret);
    // The role is read from the database on every request, never trusted from the client.
    return (claims && await store.findUserById(claims.sub)) || fail(401, 'Please log in');
  }

  const clientIp = (req) => String(req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown');

  async function route(req, path, query) {
    const { store, match, commentary, hub } = await boot();
    const method = req.method;

    if (method === 'POST' && (path === '/api/auth/signup' || path === '/api/auth/login')) {
      const body = await readBody(req);
      const email = String(body.email ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) fail(400, 'Enter a valid email');
      if (path.endsWith('signup')) {
        const name = String(body.name ?? '').trim();
        if (password.length < 6 || password.length > 100) fail(400, 'Password must be 6 to 100 characters');
        if (!name || name.length > 40) fail(400, 'Name must be 1 to 40 characters');
        if (localCheck(name)) fail(422, 'Please choose another name');
        // Any "role" sent by the client is ignored.
        const user = await store.createUser({ email, name, passwordHash: await hashPassword(password), role: 'fan' });
        if (!user) fail(409, 'That email is already registered');
        return [201, { token: createToken(user, config.jwtSecret), user: publicUser(user) }];
      }
      if (!await store.hitRate(`login:${email}:${clientIp(req)}`, 30, 60000)) fail(429, 'Too many attempts. Wait a minute.');
      const user = await store.findUserByEmail(email);
      if (!user || !await verifyPassword(password, user.passwordHash)) fail(401, 'Wrong email or password');
      return [200, { token: createToken(user, config.jwtSecret), user: publicUser(user) }];
    }
    if (method === 'GET' && path === '/api/auth/me') return [200, { user: publicUser(await currentUser(req, store)) }];

    await match.refresh();

    if (method === 'GET' && path === '/api/matches') {
      const due = match.due();
      return [200, { matches: [{ id: 'demo', name: commentary.matchName(due), status: 'live', latestSeq: due }] }];
    }

    const found = path.match(/^\/api\/matches\/([^/]+)(?:\/([a-z]+))?$/);
    if (!found) fail(404, 'Not found');
    const [, matchId, action = ''] = found;
    if (matchId !== 'demo') fail(404, 'No such match');

    const currentCycle = async () => {
      const due = match.due();
      const { firstSeq } = locate(due);
      const { balls } = await match.ballsSince(firstSeq - 1, due - firstSeq + 1);
      return { balls, card: buildScorecard(balls) };
    };

    switch (`${method} ${action}`) {
      case 'GET ': {
        const { balls, card } = await currentCycle();
        const last = balls.at(-1);
        await commentary.load([last.seq]);
        return [200, {
          id: 'demo', name: MATCHES[locate(last.seq).matchIndex].name, cycle: last.cycle, latestSeq: last.seq,
          latest: commentary.decorate(last), scorecard: card, open: match.openOver(),
          summaries: (await store.getSummaries()).filter((s) => s.sim === SIM_VERSION), llm: llm.configured(), storage: store.kind,
        }];
      }
      case 'GET balls': {
        const since = Number(query.get('since') ?? 0);
        if (!Number.isInteger(since) || since < 0) fail(400, 'since must be a non-negative integer');
        const page = await match.ballsSince(since);
        await commentary.load(page.balls.slice(-100).map((b) => b.seq));
        return [200, { ...page, balls: page.balls.map((b) => commentary.decorate(b)) }];
      }
      case 'GET leaderboard': {
        await match.settle();
        return [200, { leaderboard: await store.leaderboard() }];
      }
      case 'GET predictions': {
        const user = await currentUser(req, store);
        await match.settle();
        return [200, { predictions: await store.userPredictions(user.id), open: match.openOver() }];
      }
      case 'POST predictions': {
        const user = await currentUser(req, store);
        const body = await readBody(req);
        const innings = Number(body.innings), over = Number(body.over), bucket = String(body.bucket);
        if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > 20) fail(400, 'innings must be 1-2 and over 1-20');
        if (!BUCKETS.includes(bucket)) fail(400, `bucket must be one of ${BUCKETS.join(', ')}`);
        const open = match.openOver();
        if (innings !== open.innings || over !== open.over) {
          fail(409, `Locked. Predictions are open for innings ${open.innings}, over ${open.over} only.`);
        }
        const { endSeq } = overInfo(open.cycle, innings, over);
        const ok = await store.addPrediction({ userId: user.id, cycle: open.cycle, innings, over, bucket, endSeq });
        if (!ok) fail(409, 'You already predicted this over');
        return [201, { prediction: { cycle: open.cycle, innings, over, bucket } }];
      }
      case 'GET chat':
        return [200, { messages: (await store.recentChat(30)).map(({ id, name, text, ts }) => ({ id, name, text, ts })) }];
      case 'POST chat': {
        const user = await currentUser(req, store);
        const text = String((await readBody(req)).text ?? '').trim();
        if (!text || text.length > 300) fail(400, 'Message must be 1 to 300 characters');
        if (!await store.hitRate(`chat:${user.id}`, 5, 10000)) fail(429, 'Slow down: 5 messages per 10 seconds');
        if (await isAbusive(text, llm)) fail(422, 'Message blocked: keep the chat respectful');
        const message = await store.addChat({ userId: user.id, name: user.name, text, ts: Date.now() });
        await hub.publishChat(message);
        return [201, { message: { id: message.id, name: message.name, text: message.text, ts: message.ts } }];
      }
      case 'POST ask': {
        const user = await currentUser(req, store);
        const question = String((await readBody(req)).question ?? '').trim();
        if (!question || question.length > 200) fail(400, 'Question must be 1 to 200 characters');
        if (!await store.hitRate(`ask:${user.id}`, 20, 60000)) fail(429, 'Too many questions. Wait a minute.');
        const { balls, card } = await currentCycle();
        return [200, { ...await ask(question, card, balls, llm), asOfSeq: balls.at(-1).seq }];
      }
      case 'POST simulate': {
        const user = await currentUser(req, store);
        if (user.role !== 'admin') fail(403, 'Admins only');
        const body = await readBody(req);
        const balls = Math.min(Math.max(Math.trunc(Number(body.balls)) || 1, 1), 120);
        await store.addOffset(balls);
        await match.refresh();
        await match.persist();
        hub.kick();
        return [200, { ok: true, advanced: balls, latestSeq: match.due() }];
      }
      default:
        return fail(404, 'Not found');
    }
  }

  const reply = (res, status, body) => {
    res.writeHead(status, {
      'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    });
    res.end(status === 204 ? undefined : JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    try {
      llm.captureRequest(req);
      const { path, query } = parseUrl(req);
      if (req.method === 'OPTIONS') return reply(res, 204);
      if (req.method === 'GET' && path === '/api/health') return reply(res, 200, { status: 'ok' });
      if (!path.startsWith('/api/')) {
        if (serveStatic && await serveStatic(req, res)) return;
        return reply(res, 404, { error: 'Not found' });
      }
      const [status, body] = await route(req, path, query);
      reply(res, status, body);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      reply(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', async (req, socket, head) => {
    try {
      llm.captureRequest(req);
      const { path, query } = parseUrl(req);
      // On Vercel the function itself may be the visible path (/api/index).
      if (!['/ws', '/api/ws', '/api/index'].includes(path) || query.get('matchId') !== 'demo') {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      const { hub } = await boot();
      const raw = query.get('since');
      const since = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.connect(ws, since).catch((e) => { console.error('connect:', e.message); ws.close(1011); });
      });
    } catch (e) {
      console.error(e);
      socket.destroy();
    }
  });

  const heartbeat = setInterval(() => booted?.then((s) => s.hub.heartbeat()).catch(() => {}), 25000);
  heartbeat.unref();
  server.on('close', () => { clearInterval(heartbeat); booted?.then((s) => s.hub.close()).catch(() => {}); });
  return server;
}

