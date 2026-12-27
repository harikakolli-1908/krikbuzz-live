import { SIM_VERSION } from '../sim.js';

// Rows from an older simulator version are never mixed with the current one.
const MATCH = `demo:${SIM_VERSION}`;

const SCHEMA = `
BEGIN;
SELECT pg_advisory_xact_lock(727274);
CREATE TABLE IF NOT EXISTS meta (id int PRIMARY KEY, started_at bigint NOT NULL, ball_offset int NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS users (id serial PRIMARY KEY, email text UNIQUE NOT NULL, name text NOT NULL,
  password_hash text NOT NULL, role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')));
CREATE TABLE IF NOT EXISTS balls (match_id text NOT NULL, seq bigint NOT NULL, data jsonb NOT NULL, PRIMARY KEY (match_id, seq));
CREATE TABLE IF NOT EXISTS commentary (key text PRIMARY KEY, body text, claimed_at bigint NOT NULL);
CREATE TABLE IF NOT EXISTS predictions (id serial PRIMARY KEY, user_id int NOT NULL REFERENCES users(id),
  cycle int NOT NULL, innings int NOT NULL, over_no int NOT NULL, bucket text NOT NULL, end_seq bigint NOT NULL, points int,
  UNIQUE (user_id, cycle, innings, over_no));
CREATE INDEX IF NOT EXISTS predictions_pending ON predictions (end_seq) WHERE points IS NULL;
CREATE TABLE IF NOT EXISTS rate_limits (key text PRIMARY KEY, hits bigint[] NOT NULL);
CREATE TABLE IF NOT EXISTS chat (id serial PRIMARY KEY, user_id int NOT NULL, name text NOT NULL, body text NOT NULL, ts bigint NOT NULL);
CREATE TABLE IF NOT EXISTS summaries (key text PRIMARY KEY, data jsonb NOT NULL, ts bigint NOT NULL);
COMMIT;`;

const user = (r) => r && { id: r.id, email: r.email, name: r.name, role: r.role, passwordHash: r.password_hash };
const prediction = (r) => ({ id: r.id, userId: r.user_id, cycle: r.cycle, innings: r.innings, over: r.over_no,
  bucket: r.bucket, endSeq: Number(r.end_seq), points: r.points });
const message = (r) => ({ id: r.id, userId: r.user_id, name: r.name, text: r.body, ts: Number(r.ts) });

export async function createPostgresStore(connectionString) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString, max: 5, idleTimeoutMillis: 10000 });
  pool.on?.('error', (e) => console.error('pg pool', e.message));
  const q = async (text, params) => (await pool.query(text, params)).rows;

  return {
    kind: 'postgres',
    async init() {
      await pool.query(SCHEMA);
      await q('INSERT INTO meta (id, started_at) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [Date.now()]);
    },
    async getMeta() {
      const [r] = await q('SELECT started_at, ball_offset FROM meta WHERE id = 1');
      return { startedAt: Number(r.started_at), offset: r.ball_offset };
    },
    async addOffset(n) {
      await q('UPDATE meta SET ball_offset = ball_offset + $1 WHERE id = 1', [n]);
      return this.getMeta();
    },

    async createUser({ email, name, passwordHash, role }) {
      const [r] = await q('INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING RETURNING *',
        [email, name, passwordHash, role]);
      return user(r) ?? null;
    },
    async findUserByEmail(email) { return user((await q('SELECT * FROM users WHERE email = $1', [email]))[0]) ?? null; },
    async findUserById(id) { return user((await q('SELECT * FROM users WHERE id = $1', [id]))[0]) ?? null; },
    async upsertAdmin({ email, name, passwordHash }) {
      await q(`INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'admin')
        ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'`, [email, name, passwordHash]);
    },

    async saveBalls(list) {
      if (!list.length) return;
      await q(`INSERT INTO balls (match_id, seq, data)
        SELECT '${MATCH}', (x->>'seq')::bigint, x FROM jsonb_array_elements($1::jsonb) AS x
        ON CONFLICT DO NOTHING`, [JSON.stringify(list)]);
      const max = list[list.length - 1].seq;
      if (max % 500 < list.length) await q(`DELETE FROM balls WHERE match_id = '${MATCH}' AND seq < $1`, [max - 20000]);
    },
    async lastBallSeq() {
      const [r] = await q(`SELECT COALESCE(MAX(seq), 0) AS seq FROM balls WHERE match_id = '${MATCH}'`);
      return Number(r.seq);
    },
    async getBalls(from, to) {
      return (await q(`SELECT data FROM balls WHERE match_id = '${MATCH}' AND seq BETWEEN $1 AND $2 ORDER BY seq`, [from, to])).map((r) => r.data);
    },

    async getCommentary(keys) {
      if (!keys.length) return new Map();
      const rows = await q('SELECT key, body FROM commentary WHERE key = ANY($1::text[]) AND body IS NOT NULL', [keys]);
      return new Map(rows.map((r) => [r.key, r.body]));
    },
    async claimCommentary(keys) {
      if (!keys.length) return [];
      const now = Date.now();
      const rows = await q(`INSERT INTO commentary (key, claimed_at) SELECT k, $2 FROM unnest($1::text[]) AS k
        ON CONFLICT (key) DO UPDATE SET claimed_at = EXCLUDED.claimed_at
        WHERE commentary.body IS NULL AND commentary.claimed_at < $3
        RETURNING key`, [keys, now, now - 60000]);
      return rows.map((r) => r.key);
    },
    async setCommentary(key, text) { await q('UPDATE commentary SET body = $2 WHERE key = $1', [key, text]); },
    async releaseCommentary(keys) { await q('DELETE FROM commentary WHERE key = ANY($1::text[]) AND body IS NULL', [keys]); },

    async addPrediction(p) {
      const rows = await q(`INSERT INTO predictions (user_id, cycle, innings, over_no, bucket, end_seq)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id, cycle, innings, over_no) DO NOTHING RETURNING id`,
      [p.userId, p.cycle, p.innings, p.over, p.bucket, p.endSeq]);
      return rows.length === 1;
    },
    async pendingOvers(due) {
      const rows = await q('SELECT DISTINCT cycle, innings, over_no FROM predictions WHERE points IS NULL AND end_seq <= $1 LIMIT 100', [due]);
      return rows.map((r) => ({ cycle: r.cycle, innings: r.innings, over: r.over_no }));
    },
    // One statement scores every fan's pick for an over, however many there are.
    async settleOver({ cycle, innings, over }, points) {
      await q(`UPDATE predictions SET points = CASE bucket WHEN '0-5' THEN $4::int WHEN '6-10' THEN $5::int ELSE $6::int END
        WHERE cycle = $1 AND innings = $2 AND over_no = $3 AND points IS NULL`,
      [cycle, innings, over, points['0-5'], points['6-10'], points['11+']]);
    },
    async userPredictions(uid) {
      return (await q('SELECT * FROM predictions WHERE user_id = $1 ORDER BY id DESC LIMIT 10', [uid])).map(prediction);
    },
    async leaderboard() {
      const rows = await q(`SELECT u.id, u.name, SUM(p.points) AS points, COUNT(*) AS played
        FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.points IS NOT NULL
        GROUP BY u.id, u.name ORDER BY points DESC, u.id LIMIT 20`);
      return rows.map((r) => ({ userId: r.id, name: r.name, points: Number(r.points), played: Number(r.played) }));
    },

    // Atomic sliding window: the row lock serialises concurrent requests for the same key.
    async hitRate(key, limit, windowMs) {
      const now = Date.now();
      const rows = await q(`INSERT INTO rate_limits AS r (key, hits) VALUES ($1, ARRAY[$2::bigint])
        ON CONFLICT (key) DO UPDATE
          SET hits = ARRAY(SELECT h FROM unnest(r.hits) AS h WHERE h > $3::bigint) || $2::bigint
          WHERE (SELECT COUNT(*) FROM unnest(r.hits) AS h WHERE h > $3::bigint) < $4::int
        RETURNING key`, [key, now, now - windowMs, limit]);
      return rows.length === 1;
    },

    async addChat(m) {
      const [r] = await q('INSERT INTO chat (user_id, name, body, ts) VALUES ($1,$2,$3,$4) RETURNING *', [m.userId, m.name, m.text, m.ts]);
      return message(r);
    },
    async recentChat(n = 30) { return (await q('SELECT * FROM chat ORDER BY id DESC LIMIT $1', [n])).map(message).reverse(); },

    async getSummaries() {
      return (await q('SELECT data FROM summaries ORDER BY ts DESC LIMIT 4')).map((r) => r.data).reverse();
    },
    async saveSummary(key, summary) {
      await q('INSERT INTO summaries (key, data, ts) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [key, JSON.stringify(summary), Date.now()]);
    },
  };
}
