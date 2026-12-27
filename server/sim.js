// Deterministic, clock-driven ball simulator.
// Ball `seq` is a pure function of (seq), and "which seq is due" is a pure function of the clock.
// So every serverless instance produces identical balls with no background process or leader.

export const SIM_VERSION = 'v2';

// Simulated matches: names are for the demo only, no result or figure is real.
// Order matters: index 3 keeps wicket, indexes 6 to 10 bowl.
export const TEAMS = {
  IND: { name: 'IND XI', aliases: ['ind', 'india'], players: ['R. Sharma', 'Y. Jaiswal', 'V. Kohli', 'R. Pant', 'S. Yadav', 'H. Pandya', 'J. Bumrah', 'R. Jadeja', 'A. Patel', 'A. Singh', 'K. Yadav'] },
  AUS: { name: 'AUS XI', aliases: ['aus', 'australia'], players: ['T. Head', 'M. Marsh', 'G. Maxwell', 'J. Inglis', 'M. Stoinis', 'T. David', 'M. Starc', 'P. Cummins', 'A. Zampa', 'J. Hazlewood', 'N. Ellis'] },
};
const FIXTURES = [
  { teams: ['IND', 'AUS'], title: 'IND XI vs AUS XI — 1st T20', venue: 'Wankhede Stadium, Mumbai' },
  { teams: ['AUS', 'IND'], title: 'IND XI vs AUS XI — 2nd T20', venue: 'MA Chidambaram Stadium, Chennai' },
  { teams: ['IND', 'AUS'], title: 'IND XI vs AUS XI — 3rd T20', venue: 'M. Chinnaswamy Stadium, Bengaluru' },
];

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
export const runRate = (runs, legal) => (legal ? Math.round((runs * 600) / legal) / 100 : 0);

function buildInnings(random, innings, batKey, bowlKey, target) {
  const bat = TEAMS[batKey].players;
  const bowlers = TEAMS[bowlKey].players.slice(6);
  const out = [];
  let runs = 0, wickets = 0, legal = 0, striker = bat[0], non = bat[1], next = 2, inOver = 0, done = false;
  while (!done) {
    const over = Math.floor(legal / 6) + 1;
    const bowler = bowlers[(over - 1) % 5];
    const r = random();
    let offBat = 0, extra = null, wicket = null;
    if (r < 0.035) extra = { type: 'wide', runs: 1 };
    else {
      if (r < 0.045) extra = { type: 'noball', runs: 1 };
      const x = random();
      if (!extra && x < 0.048) {
        const k = random();
        const how = k < 0.55 ? 'caught' : k < 0.75 ? 'bowled' : k < 0.87 ? 'lbw' : k < 0.95 ? 'run out' : 'stumped';
        const fielders = TEAMS[bowlKey].players.filter((p) => p !== bowler);
        const fielder = how === 'caught' || how === 'run out' ? fielders[Math.floor(random() * 10)]
          : how === 'stumped' ? TEAMS[bowlKey].players[3] : null;
        wicket = { player: striker, how, fielder: fielder === bowler ? null : fielder };
      } else {
        offBat = x < 0.36 ? 0 : x < 0.71 ? 1 : x < 0.80 ? 2 : x < 0.81 ? 3 : x < 0.93 ? 4 : 6;
      }
    }
    const isLegal = !extra;
    const total = offBat + (extra ? extra.runs : 0);
    runs += total;
    if (isLegal) { legal++; inOver++; }
    if (wicket) wickets++;
    const overEnd = isLegal && inOver === 6;
    done = wickets === 10 || legal === 120 || (target !== null && runs >= target);
    out.push({
      innings, over, ball: isLegal ? inOver : inOver + 1,
      battingTeam: TEAMS[batKey].name, bowlingTeam: TEAMS[bowlKey].name,
      batter: striker, nonStriker: non, bowler,
      runs: offBat, extras: extra, totalRuns: total, legal: isLegal, wicket,
      score: { runs, wickets, legalBalls: legal, overs: oversText(legal), runRate: runRate(runs, legal) },
      target, overEnd: overEnd || done, inningsEnd: done, matchEnd: false, result: null,
    });
    if (wicket && !done) striker = bat[next++];
    else if (offBat % 2 === 1) [striker, non] = [non, striker];
    if (overEnd) { [striker, non] = [non, striker]; inOver = 0; }
    out.at(-1).next = { striker, nonStriker: non };
  }
  return out;
}

function buildMatch(index) {
  const { teams: [first, second], title, venue } = FIXTURES[index];
  const random = rng(20260 + index * 977);
  const one = buildInnings(random, 1, first, second, null);
  const target = one.at(-1).score.runs + 1;
  const two = buildInnings(random, 2, second, first, target);
  const last = two.at(-1);
  last.matchEnd = true;
  last.result = last.score.runs >= target ? `${TEAMS[second].name} won by ${10 - last.score.wickets} wickets`
    : last.score.runs === target - 1 ? 'Match tied'
      : `${TEAMS[first].name} won by ${target - 1 - last.score.runs} runs`;
  return { name: title, venue, deliveries: [...one, ...two] };
}

export const MATCHES = FIXTURES.map((_, i) => buildMatch(i));
const ROTATION = MATCHES.reduce((n, m) => n + m.deliveries.length, 0);

export function locate(seq) {
  const round = Math.floor((seq - 1) / ROTATION);
  const pos = (seq - 1) % ROTATION;
  let index = pos, k = 0;
  while (index >= MATCHES[k].deliveries.length) index -= MATCHES[k++].deliveries.length;
  return { cycle: round * MATCHES.length + k + 1, matchIndex: k, index, pos, firstSeq: seq - index };
}

export function ballAt(seq) {
  const at = locate(seq);
  const match = MATCHES[at.matchIndex];
  return { type: 'ball', seq, matchId: 'demo', cycle: at.cycle, matchName: match.name, venue: match.venue, ...match.deliveries[at.index] };
}

export function ballsBetween(from, to) {
  const out = [];
  for (let s = Math.max(1, from); s <= to; s++) out.push(ballAt(s));
  return out;
}

/** Highest seq that has been bowled at time `now`. */
export function dueSeq(meta, now, intervalMs) {
  return Math.floor(Math.max(0, now - meta.startedAt) / intervalMs) + 1 + meta.offset;
}

/** The next over that has not started yet: the only one open for predictions. */
export function nextOver(due) {
  for (let seq = due + 1; ; seq++) {
    const at = locate(seq);
    const list = MATCHES[at.matchIndex].deliveries;
    const d = list[at.index];
    const prev = list[at.index - 1];
    if (!prev || prev.over !== d.over || prev.innings !== d.innings) {
      return { cycle: at.cycle, innings: d.innings, over: d.over, startSeq: seq };
    }
  }
}

/** Runs in a given over and the seq at which it ends. Null if that over never happens. */
export function overInfo(cycle, innings, over) {
  const k = (cycle - 1) % MATCHES.length;
  const round = Math.floor((cycle - 1) / MATCHES.length);
  let base = round * ROTATION + 1;
  for (let i = 0; i < k; i++) base += MATCHES[i].deliveries.length;
  let runs = 0, endSeq = null;
  MATCHES[k].deliveries.forEach((d, i) => {
    if (d.innings === innings && d.over === over) { runs += d.totalRuns; endSeq = base + i; }
  });
  return endSeq === null ? null : { runs, endSeq };
}
