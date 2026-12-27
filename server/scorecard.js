import { oversText, runRate } from './sim.js';

/** Builds a full scorecard from stored balls of ONE match cycle (in seq order). */
export function buildScorecard(balls) {
  const innings = [];
  for (const b of balls) {
    let inn = innings[b.innings - 1];
    if (!inn) {
      inn = innings[b.innings - 1] = {
        innings: b.innings, battingTeam: b.battingTeam, bowlingTeam: b.bowlingTeam,
        runs: 0, wickets: 0, legalBalls: 0, extras: 0, batters: {}, bowlers: {}, target: b.target, overs: {},
      };
    }
    const batter = (inn.batters[b.batter] ??= { runs: 0, balls: 0, fours: 0, sixes: 0, out: null });
    inn.batters[b.nonStriker] ??= { runs: 0, balls: 0, fours: 0, sixes: 0, out: null };
    const bowler = (inn.bowlers[b.bowler] ??= { legalBalls: 0, runs: 0, wickets: 0 });
    inn.runs += b.totalRuns;
    inn.extras += b.extras?.runs ?? 0;
    batter.runs += b.runs;
    if (b.extras?.type !== 'wide') batter.balls++;
    if (b.runs === 4) batter.fours++;
    if (b.runs === 6) batter.sixes++;
    bowler.runs += b.totalRuns;
    if (b.legal) { inn.legalBalls++; bowler.legalBalls++; }
    if (b.wicket) {
      inn.wickets++;
      (inn.batters[b.wicket.player] ??= { runs: 0, balls: 0, fours: 0, sixes: 0, out: null }).out = b.wicket.how;
      if (b.wicket.how !== 'run out') bowler.wickets++;
    }
    inn.overs[b.over] = (inn.overs[b.over] ?? 0) + b.totalRuns;
  }
  for (const inn of innings.filter(Boolean)) {
    inn.oversText = oversText(inn.legalBalls);
    inn.runRate = runRate(inn.runs, inn.legalBalls);
  }
  return innings.filter(Boolean);
}
