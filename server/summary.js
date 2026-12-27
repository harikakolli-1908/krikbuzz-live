import { onlyKnownNumbers } from './guard.js';
import { buildScorecard } from './scorecard.js';

const PROMPT = `Rewrite three cricket highlights in a lively style. The user message is JSON {"highlights":[...]}.
Keep every name and number exactly. Add no new facts or numbers.
Reply with JSON only: {"highlights":["...","...","..."]}.`;

export function highlightFacts(card, innings) {
  const i = card.find((c) => c.innings === innings);
  const [bn, bs] = Object.entries(i.batters).sort((a, b) => b[1].runs - a[1].runs)[0];
  const [wn, ws] = Object.entries(i.bowlers).sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
  const [over, runs] = Object.entries(i.overs).sort((a, b) => b[1] - a[1])[0];
  return {
    title: `${i.battingTeam} ${i.runs}/${i.wickets} (${i.oversText} ov)`,
    highlights: [
      `${bn} top-scored with ${bs.runs} off ${bs.balls} balls.`,
      `${wn} led the bowling with ${ws.wickets}/${ws.runs}.`,
      `The biggest over was over ${over}, worth ${runs} runs.`,
    ],
  };
}

export async function makeSummary(balls, innings, llm) {
  const facts = highlightFacts(buildScorecard(balls), innings);
  const out = await llm.json(PROMPT, { highlights: facts.highlights }, { maxTokens: 1000 });
  const ai = out?.highlights;
  const ok = Array.isArray(ai) && ai.length === 3
    && ai.every((t, n) => typeof t === 'string' && t.length < 200 && onlyKnownNumbers(t, facts.highlights[n]));
  return { title: facts.title, highlights: ok ? ai : facts.highlights, source: ok ? 'ai' : 'computed' };
}
