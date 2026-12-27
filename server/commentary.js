import { MATCHES, SIM_VERSION, ballAt, locate } from './sim.js';
import { ballFacts, validCommentary } from './guard.js';

const PROMPT = `You write one-line live cricket commentary. The user message is JSON {"balls":[{"id",...facts}]}.
Use ONLY the facts of that ball. Never add statistics, numbers, history, shot placement or player names that are not given.
Reply with JSON only: {"lines":[{"id":1,"text":"..."}]} with one line per ball, each under 120 characters.`;

export function templateLine(b) {
  const who = `${b.bowler} to ${b.batter}`;
  if (b.wicket) return `${who}: OUT! ${b.wicket.player} ${b.wicket.how}${b.wicket.fielder ? ` (${b.wicket.fielder})` : ''}.`;
  if (b.extras?.type === 'wide') return `${who}: wide, one extra.`;
  if (b.extras) return `${who}: no-ball, ${b.totalRuns} to the total.`;
  if (b.runs === 6) return `${who}: SIX! Clean over the rope.`;
  if (b.runs === 4) return `${who}: FOUR! Races to the boundary.`;
  if (b.runs === 0) return `${who}: dot ball.`;
  return `${who}: ${b.runs} run${b.runs > 1 ? 's' : ''}.`;
}

const keyFor = (seq) => `${SIM_VERSION}:${locate(seq).pos}`;

/** Generates commentary ahead of time, in batches. Never awaited by the live feed. */
export function createCommentary(store, llm) {
  const cache = new Map();
  let busy = false, lastRefresh = 0;
  const remember = (k, v) => { cache.set(k, v); if (cache.size > 2000) cache.delete(cache.keys().next().value); };

  return {
    get(seq) {
      const text = cache.get(keyFor(seq));
      return text ? { text, source: 'ai' } : null;
    },
    decorate(ball) {
      const ai = this.get(ball.seq);
      return { ...ball, commentary: ai?.text ?? templateLine(ball), commentarySource: ai ? 'ai' : 'template' };
    },
    async load(seqs) {
      const missing = [...new Set(seqs.map(keyFor))].filter((k) => !cache.has(k));
      if (missing.length) for (const [k, v] of await store.getCommentary(missing)) remember(k, v);
    },
    async prefetch(due) {
      if (busy) return;
      const seqs = Array.from({ length: 12 }, (_, i) => due + i);
      if (Date.now() - lastRefresh > 1000) { lastRefresh = Date.now(); busy = true; } else return;
      try {
        await this.load(seqs);
        const missing = seqs.filter((s) => !cache.has(keyFor(s)));
        // Batch: wait until a few are missing, unless an imminent ball has none.
        if (!llm.available() || !missing.length || (missing.length < 6 && missing[0] > due + 2)) return;
        const claimed = await store.claimCommentary(missing.map(keyFor));
        const todo = missing.filter((s) => claimed.includes(keyFor(s)));
        if (!todo.length) return;
        const balls = todo.map((s) => ballAt(s));
        const out = await llm.json(PROMPT, { balls: balls.map((b, i) => ({ id: i + 1, ...ballFacts(b) })) }, { maxTokens: 2500, timeoutMs: 20000 });
        for (const line of out?.lines ?? []) {
          const ball = balls[line.id - 1];
          if (!ball) continue;
          // A line that fails the guard is replaced by the template, permanently.
          const text = validCommentary(line.text, ball) ? line.text.trim() : templateLine(ball);
          await store.setCommentary(keyFor(ball.seq), text);
          remember(keyFor(ball.seq), text);
        }
        await store.releaseCommentary(claimed);
      } catch (e) {
        console.warn('commentary:', e.message);
      } finally { busy = false; }
    },
    matchName: (seq) => MATCHES[locate(seq).matchIndex].name,
  };
}
