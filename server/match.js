// Match service: clock + persistence + prediction scoring.
import { ballAt, ballsBetween, dueSeq, nextOver, overInfo } from './sim.js';

export const BUCKETS = ['0-5', '6-10', '11+'];
export const bucketOf = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
export const pointsFor = (guess, actual) => {
  const distance = Math.abs(BUCKETS.indexOf(guess) - BUCKETS.indexOf(actual));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
};

export function createMatchService(store, config) {
  let meta = null, stored = null, chain = Promise.resolve();
  const service = {
    async refresh() { meta = await store.getMeta(); return meta; },
    due: (now = Date.now()) => dueSeq(meta, now, config.ballIntervalMs),
    msToNextBall(now = Date.now()) {
      return config.ballIntervalMs - ((now - meta.startedAt) % config.ballIntervalMs);
    },
    openOver: () => nextOver(service.due()),

    /** Stores every delivery up to `due`, once, in order. Safe to call from many instances. */
    persist(due = service.due()) {
      chain = chain.then(async () => {
        stored ??= await store.lastBallSeq();
        if (due <= stored) return;
        // After a long idle period, only the most recent 5000 are written.
        await store.saveBalls(ballsBetween(Math.max(stored + 1, due - 4999), due));
        stored = due;
      }).catch((e) => console.error('persist:', e.message));
      return chain;
    },

    /** Balls after `since`. Stored rows are used; anything pruned is regenerated identically. */
    async ballsSince(since, limit = 2000) {
      const due = service.due();
      await service.persist(due);
      const from = Math.max(1, since + 1);
      const to = Math.min(due, from + limit - 1);
      const found = new Map((await store.getBalls(from, to)).map((b) => [b.seq, b]));
      const balls = [];
      for (let s = from; s <= to; s++) balls.push(found.get(s) ?? ballAt(s));
      return { balls, latestSeq: due, hasMore: to < due };
    },

    async settle() {
      const overs = await store.pendingOvers(service.due());
      for (const o of overs) {
        const info = overInfo(o.cycle, o.innings, o.over);
        // An over that never happened (innings ended first) scores nothing.
        const points = Object.fromEntries(BUCKETS.map((b) => [b, info ? pointsFor(b, bucketOf(info.runs)) : 0]));
        await store.settleOver(o, points);
      }
      return overs.length;
    },
  };
  return service;
}
