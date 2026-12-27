// WebSocket hub. One ordered "pump" per socket sends every seq from its cursor to the latest,
// so replay and live delivery are the same code path: no gaps, no duplicates, no reordering.
import { SIM_VERSION, ballAt, locate } from './sim.js';
import { makeSummary } from './summary.js';
import { createRedisBus } from './redis.js';

export function createHub({ store, match, commentary, llm, config }) {
  const clients = new Set();
  const pendingAi = new Set();
  let timer = null, lastDue = 0, lastSlow = 0, ticking = false, again = false;

  const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
  const broadcast = (message) => { const data = JSON.stringify(message); for (const c of clients) if (c.ws.readyState === 1) c.ws.send(data); };

  // Each socket remembers which chat ids it has, so DB polling can never duplicate or skip one.
  function sendChat(client, m) {
    if (client.chat.has(m.id)) return;
    client.chat.add(m.id);
    if (client.chat.size > 100) client.chat.delete(client.chat.values().next().value);
    send(client.ws, { type: 'chat', id: m.id, name: m.name, text: m.text, ts: m.ts });
  }
  const deliverChat = (m) => { for (const c of clients) sendChat(c, m); };
  const bus = config.redisUrl
    ? createRedisBus(config.redisUrl, 'krikbuzz:events', (raw) => {
      try {
        const event = JSON.parse(raw);
        if (event.chat) deliverChat(event.chat);
        if (event.clock && clients.size) match.refresh().then(tick).catch(() => {});
      } catch { /* ignore malformed events */ }
    })
    : null;

  function pump(client, due) {
    if (client.ws.readyState !== 1 || client.ws.bufferedAmount > 1e6) return;
    const to = Math.min(due, client.next + 499);
    while (client.next <= to) {
      const ball = commentary.decorate(ballAt(client.next++));
      if (ball.commentarySource !== 'ai' && ball.seq > due - 3) pendingAi.add(ball.seq);
      send(client.ws, ball);
    }
  }

  async function summarise(seq) {
    const ball = ballAt(seq);
    if (!ball.inningsEnd) return;
    const key = `${SIM_VERSION}:${ball.cycle}:${ball.innings}`;
    const { firstSeq } = locate(seq);
    const balls = [];
    for (let s = firstSeq; s <= seq; s++) balls.push(ballAt(s));
    const summary = { type: 'summary', sim: SIM_VERSION, cycle: ball.cycle, innings: ball.innings, ...(await makeSummary(balls, ball.innings, llm)) };
    await store.saveSummary(key, summary);
    broadcast(summary);
  }

  async function slowWork(due) {
    await match.persist(due);
    if (await match.settle()) broadcast({ type: 'leaderboard', leaderboard: await store.leaderboard() });
    // Without Redis, chat from other instances is picked up from the database.
    if (!bus) for (const m of await store.recentChat(20)) deliverChat(m);
  }

  async function tick() {
    if (ticking) { again = true; return; }
    ticking = true;
    clearTimeout(timer);
    try {
      // Send first, using cached clock data, so a slow database never delays a ball.
      const due = match.due();
      for (const c of clients) pump(c, due);
      for (const seq of pendingAi) {
        const ai = commentary.get(seq);
        if (ai) { broadcast({ type: 'commentary', seq, text: ai.text }); pendingAi.delete(seq); }
        else if (seq < due - 6) pendingAi.delete(seq);
      }
      if (lastDue && due > lastDue) {
        for (let s = Math.max(lastDue + 1, due - 130); s <= due; s++) summarise(s).catch((e) => console.warn('summary:', e.message));
      }
      lastDue = due;
      commentary.prefetch(due);
      if (Date.now() - lastSlow > 400) {
        lastSlow = Date.now();
        match.refresh().then(() => {
          if (match.due() > due) tick(); // the clock was advanced on another instance
          return slowWork(match.due());
        }).catch((e) => console.warn('tick:', e.message));
      }
    } finally {
      ticking = false;
      if (clients.size) timer = setTimeout(tick, again ? 0 : Math.min(match.msToNextBall() + 5, 250));
      again = false;
    }
  }

  return {
    async connect(ws, since) {
      await match.refresh();
      const due = match.due();
      // since omitted: live balls only. since ahead of us (database reset): start at latest.
      const cursor = since === null ? due : Math.min(Math.max(since, due - 20000), due);
      const client = { ws, next: cursor + 1, alive: true, chat: new Set() };
      ws.on('close', () => { clients.delete(client); if (!clients.size) { clearTimeout(timer); lastDue = 0; } });
      ws.on('error', () => ws.terminate());
      ws.on('pong', () => { client.alive = true; });
      send(ws, { type: 'hello', latestSeq: due, open: match.openOver() });
      const history = await store.recentChat(30);
      for (const m of history) sendChat(client, m);
      await commentary.load(Array.from({ length: Math.min(due - cursor, 100) }, (_, i) => due - i)).catch(() => {});
      if (ws.readyState !== 1) return;
      clients.add(client);
      tick();
    },
    async publishChat(message) {
      deliverChat(message);
      bus?.publish(JSON.stringify({ chat: message }));
    },
    kick() {
      bus?.publish(JSON.stringify({ clock: true }));
      tick();
    },
    heartbeat() {
      for (const c of clients) {
        if (!c.alive) { c.ws.terminate(); continue; }
        c.alive = false;
        c.ws.ping();
      }
    },
    size: () => clients.size,
    close() { clearTimeout(timer); for (const c of clients) c.ws.terminate(); clients.clear(); bus?.close(); },
  };
}
