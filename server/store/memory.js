// In-memory store: zero-setup local development and tests. Not shared between instances.
export function createMemoryStore() {
  const users = new Map(), balls = new Map(), commentary = new Map(), rates = new Map(), summaries = new Map();
  const predictions = [], chat = [];
  let meta = null, userId = 0;
  return {
    kind: 'memory',
    async init() { meta ??= { startedAt: Date.now(), offset: 0 }; },
    async getMeta() { return { ...meta }; },
    async addOffset(n) { meta.offset += n; return { ...meta }; },

    async createUser({ email, name, passwordHash, role }) {
      if (users.has(email)) return null;
      const u = { id: ++userId, email, name, passwordHash, role };
      users.set(email, u);
      return u;
    },
    async findUserByEmail(email) { return users.get(email) ?? null; },
    async findUserById(id) { return [...users.values()].find((u) => u.id === id) ?? null; },
    async upsertAdmin({ email, name, passwordHash }) {
      const u = users.get(email);
      if (u) Object.assign(u, { passwordHash, role: 'admin' });
      else await this.createUser({ email, name, passwordHash, role: 'admin' });
    },

    async saveBalls(list) {
      for (const b of list) balls.set(b.seq, b);
      while (balls.size > 20000) balls.delete(balls.keys().next().value);
    },
    async lastBallSeq() { let max = 0; for (const s of balls.keys()) if (s > max) max = s; return max; },
    async getBalls(from, to) {
      const out = [];
      for (let s = from; s <= to; s++) if (balls.has(s)) out.push(balls.get(s));
      return out;
    },

    async getCommentary(keys) {
      return new Map(keys.filter((k) => commentary.get(k)?.text).map((k) => [k, commentary.get(k).text]));
    },
    async claimCommentary(keys) {
      const now = Date.now();
      const mine = keys.filter((k) => { const c = commentary.get(k); return !c || (!c.text && now - c.at > 60000); });
      for (const k of mine) commentary.set(k, { text: null, at: now });
      return mine;
    },
    async setCommentary(key, text) { commentary.set(key, { text, at: Date.now() }); },
    async releaseCommentary(keys) { for (const k of keys) if (!commentary.get(k)?.text) commentary.delete(k); },

    async addPrediction(p) {
      const dup = predictions.some((x) => x.userId === p.userId && x.cycle === p.cycle && x.innings === p.innings && x.over === p.over);
      if (dup) return false;
      predictions.push({ id: predictions.length + 1, ...p, points: null });
      return true;
    },
    async pendingOvers(due) {
      const open = predictions.filter((p) => p.points === null && p.endSeq <= due);
      return [...new Map(open.map((p) => [`${p.cycle}:${p.innings}:${p.over}`, { cycle: p.cycle, innings: p.innings, over: p.over }])).values()];
    },
    async settleOver({ cycle, innings, over }, points) {
      for (const p of predictions) {
        if (p.points === null && p.cycle === cycle && p.innings === innings && p.over === over) p.points = points[p.bucket];
      }
    },
    async userPredictions(uid) { return predictions.filter((p) => p.userId === uid).slice(-10).reverse(); },
    async leaderboard() {
      const totals = new Map();
      for (const p of predictions) {
        if (p.points === null) continue;
        const u = [...users.values()].find((x) => x.id === p.userId);
        const row = totals.get(p.userId) ?? { userId: p.userId, name: u.name, points: 0, played: 0 };
        row.points += p.points; row.played++;
        totals.set(p.userId, row);
      }
      return [...totals.values()].sort((a, b) => b.points - a.points || a.userId - b.userId).slice(0, 20);
    },

    async hitRate(key, limit, windowMs) {
      const now = Date.now();
      const hits = (rates.get(key) ?? []).filter((t) => t > now - windowMs);
      const ok = hits.length < limit;
      if (ok) hits.push(now);
      rates.set(key, hits);
      return ok;
    },

    async addChat(m) { const row = { id: chat.length + 1, ...m }; chat.push(row); return row; },
    async recentChat(n = 30) { return chat.slice(-n); },

    async getSummaries() { return [...summaries.values()].slice(-4); },
    async saveSummary(key, summary) { if (!summaries.has(key)) summaries.set(key, summary); },
  };
}
