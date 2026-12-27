// Output guard: LLM text is only accepted if it states nothing the data does not contain.
import { TEAMS } from './sim.js';

const ALL_PLAYERS = Object.values(TEAMS).flatMap((t) => t.players);
const WORD_NUMBERS = /\b(two|three|five|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|hundred|century|half[- ]century|hat[- ]?trick|double|treble)\b/i;

export const numbersIn = (value) => String(value).match(/\d+(\.\d+)?/g) ?? [];

export function onlyKnownNumbers(text, facts) {
  const allowed = new Set(numbersIn(JSON.stringify(facts)));
  return numbersIn(text).every((n) => allowed.has(n)) && !WORD_NUMBERS.test(text);
}

export function validCommentary(text, ball) {
  if (typeof text !== 'string' || !text.trim() || text.length > 180) return false;
  if (!onlyKnownNumbers(text, ballFacts(ball))) return false;
  const involved = [ball.batter, ball.nonStriker, ball.bowler, ball.wicket?.fielder, ball.wicket?.player];
  const surname = (p) => p.split(' ').pop();
  const named = ALL_PLAYERS.filter((p) => new RegExp(`\\b${surname(p)}\\b`).test(text));
  // Two players can share a surname, so compare surnames rather than players.
  const allowed = new Set(involved.filter(Boolean).map(surname));
  if (named.some((p) => !allowed.has(surname(p)))) return false;
  if (/\bsix(es)?\b/i.test(text) && ball.runs !== 6) return false;
  if (/\b(four|boundary)\b/i.test(text) && ball.runs !== 4) return false;
  if (/\b(wicket|bowled him|dismissed|departs|gone|out!)/i.test(text) && !ball.wicket) return false;
  return true;
}

export function ballFacts(b) {
  return {
    over: `${b.over - 1}.${b.ball}`, batter: b.batter, bowler: b.bowler, runsOffBat: b.runs,
    extra: b.extras?.type ?? null, totalRuns: b.totalRuns, wicket: b.wicket,
    teamScore: `${b.score.runs}/${b.score.wickets}`,
  };
}
