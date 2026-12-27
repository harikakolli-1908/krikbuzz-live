// npm run load -- https://your-app.vercel.app 50 30
import WebSocket from 'ws';

const [url = 'http://localhost:3000', count = '50', seconds = '30'] = process.argv.slice(2);
const http = url.replace(/\/$/, '');
const { matches } = await (await fetch(`${http}/api/matches`)).json();
const since = matches[0].latestSeq;
const arrivals = new Map(); // seq -> arrival times
const clients = Array.from({ length: Number(count) }, () => {
  const seen = [];
  const ws = new WebSocket(`${http.replace(/^http/, 'ws')}/ws?matchId=demo&since=${since}`);
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type !== 'ball') return;
    seen.push(m.seq);
    if (!arrivals.has(m.seq)) arrivals.set(m.seq, []);
    arrivals.get(m.seq).push(Date.now());
  });
  ws.on('error', (e) => console.error(e.message));
  return { ws, seen };
});

await new Promise((r) => setTimeout(r, Number(seconds) * 1000));
clients.forEach((c) => c.ws.close());

const full = [...arrivals.entries()].filter(([, t]) => t.length === clients.length).slice(1);
const spread = full.map(([, t]) => Math.max(...t) - Math.min(...t));
const gaps = clients.filter((c) => c.seen.some((s, i) => i && s !== c.seen[i - 1] + 1)).length;
const silent = clients.filter((c) => !c.seen.length).length;
console.log(`clients: ${clients.length}, balls seen by all: ${full.length}`);
console.log(`worst spread between first and last client: ${spread.length ? Math.max(...spread) : 'n/a'} ms`);
console.log(`clients with gaps or duplicates: ${gaps}, clients with no balls: ${silent}`);
process.exit(gaps || silent || !full.length ? 1 : 0);
