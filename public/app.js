const $ = (s) => document.querySelector(s);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text; // textContent only: no HTML injection
  if (className) node.className = className;
  return node;
};
const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

let session = read('kb-session', null);
let balls = [];            // balls of the current match cycle, ordered
let lastSeq = 0;
let retry = 500;
let open = null;

async function api(path, body) {
  const res = await fetch(`/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(session && { authorization: `Bearer ${session.token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session && !path.startsWith('/auth')) setSession(null);
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const banner = (text) => { $('#banner').hidden = !text; $('#banner').textContent = text || ''; };

/* ---------- scoreboard and feed ---------- */
const symbol = (b) => b.wicket ? 'W' : b.extras ? `${b.extras.type === 'wide' ? 'Wd' : 'Nb'}${b.runs ? `+${b.runs}` : ''}` : String(b.runs);
const kind = (b) => b.wicket ? 'wkt' : b.runs === 6 ? 'six' : b.runs === 4 ? 'four' : '';
const overs = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;

function pline(name, figures, dim) {
  const row = el('div', undefined, `pline${dim ? ' dim' : ''}`);
  row.append(el('span', name), el('span', figures));
  return row;
}

function renderPlayers(b) {
  const inning = balls.filter((x) => x.innings === b.innings);
  const bat = (name) => {
    const faced = inning.filter((x) => x.batter === name);
    const runs = faced.reduce((n, x) => n + x.runs, 0);
    const count = faced.filter((x) => x.extras?.type !== 'wide').length;
    return `${runs} (${count}) · ${faced.filter((x) => x.runs === 4).length}×4 ${faced.filter((x) => x.runs === 6).length}×6`;
  };
  const crease = b.inningsEnd ? { striker: b.batter, nonStriker: b.nonStriker } : b.next;
  $('#batters').replaceChildren(pline(`${crease.striker} *`, bat(crease.striker)), pline(crease.nonStriker, bat(crease.nonStriker)));
  const bowled = inning.filter((x) => x.bowler === b.bowler);
  const conceded = bowled.reduce((n, x) => n + x.totalRuns, 0);
  const legal = bowled.filter((x) => x.legal).length;
  const taken = bowled.filter((x) => x.wicket && x.wicket.how !== 'run out').length;
  $('#bowler').replaceChildren(
    pline(b.bowler, `${taken}/${conceded} (${overs(legal)})`),
    pline('Economy', legal ? (conceded * 6 / legal).toFixed(2) : '0.00', true),
  );
}

function renderBoard() {
  const b = balls.at(-1);
  if (!b) return;
  $('#teams').textContent = b.matchName;
  $('#venue').textContent = b.venue;
  $('#innings').textContent = `${b.innings === 1 ? '1st' : '2nd'} innings · ${b.battingTeam}`;
  $('#score').textContent = `${b.score.runs}/${b.score.wickets}`;
  $('#overs').textContent = `(${b.score.overs} ov)`;
  $('#crr').textContent = Number(b.score.runRate).toFixed(2);
  $('#seq').textContent = `#${b.seq}`;
  $('#chase').textContent = b.result ?? (b.target ? `Need ${Math.max(0, b.target - b.score.runs)} from ${120 - b.score.legalBalls} balls` : '');
  renderPlayers(b);
  $('#thisover').replaceChildren(...balls.filter((x) => x.innings === b.innings && x.over === b.over).map((x) => el('li', symbol(x), `ball ${kind(x)}`)));
}

function feedItem(b) {
  const li = el('li', undefined, kind(b));
  li.id = `ball-${b.seq}`;
  const body = el('div');
  body.append(el('b', `${b.bowler} to ${b.batter}`), el('p', b.commentary));
  li.append(el('span', `#${b.seq}`, 'num'), el('span', symbol(b), `ball ${kind(b)}`), body);
  return li;
}

function addBall(b, announce = true) {
  if (b.seq <= lastSeq) return;
  const previous = balls.at(-1);
  if (previous && previous.cycle !== b.cycle) { balls = []; $('#feed').replaceChildren(); }
  balls.push(b);
  lastSeq = b.seq;
  $('#feed-empty').hidden = true;
  $('#feed').prepend(feedItem(b));
  while ($('#feed').children.length > 120) $('#feed').lastElementChild.remove();
  $('#count').textContent = `${balls.length} ball${balls.length === 1 ? '' : 's'}`;
  if (!announce) return;
  renderBoard();
  if (b.wicket) notify(b);
  if (b.wicket || b.runs >= 4) $('#live').textContent = `${b.commentary} Score ${b.score.runs} for ${b.score.wickets}.`;
  if (b.overEnd) { $('#live').textContent = `End of over ${b.over}. ${b.score.runs} for ${b.score.wickets}.`; loadPredictions(); }
  updateOpen(b);
}

function updateOpen(b) {
  // When the open over starts, fetch the next one.
  if (open && b.innings === open.innings && b.over === open.over) { open = null; loadPredictions(); }
}

function showOpen(next) {
  if (next && (!open || next.over !== open.over || next.innings !== open.innings)) $('#predict-msg').textContent = '';
  open = next;
  $('#open-over').textContent = next ? `Innings ${next.innings} · Over ${next.over}` : 'Loading…';
  $('#open-until').textContent = next ? `Open until ball ${next.over - 1}.1` : '';
  labelPredict();
}

function labelPredict() {
  const over = open ? ` Over ${open.over}` : '';
  $('#predict').textContent = session ? `Lock in${over}` : `Sign in to predict${over}`;
}

function addSummary(s) {
  const id = `summary-${s.cycle}-${s.innings}`;
  if (document.getElementById(id)) return;
  const card = el('article', undefined, 'card');
  card.id = id;
  const head = el('div', undefined, 'card-head');
  head.append(el('h3', 'Innings Summary'), el('span', s.title));
  const list = el('ul', undefined, 'rows');
  list.append(...s.highlights.map((h) => el('li', h)));
  card.append(head, list);
  $('#summaries').prepend(card);
  while ($('#summaries').children.length > 1) $('#summaries').lastElementChild.remove();
}

function renderScorecard(card) {
  $('#scorecard').replaceChildren(...card.map((i) => {
    const section = el('article', undefined, 'card');
    const table = (head, rows) => {
      const t = el('table'), h = el('tr');
      h.append(...head.map((x) => { const th = el('th', x); th.scope = 'col'; return th; }));
      t.append(h, ...rows.map((r) => { const tr = el('tr'); tr.append(...r.map((x) => el('td', String(x)))); return tr; }));
      return t;
    };
    const head = el('div', undefined, 'card-head');
    head.append(el('h3', i.battingTeam), el('span', `${i.runs}/${i.wickets} (${i.oversText} ov)`));
    section.append(
      head,
      table(['Batter', 'R', 'B', '4s', '6s'], Object.entries(i.batters).map(([n, s]) => [`${n}${s.out ? ` (${s.out})` : ' *'}`, s.runs, s.balls, s.fours, s.sixes])),
      table(['Bowler', 'O', 'R', 'W'], Object.entries(i.bowlers).map(([n, s]) => [n, overs(s.legalBalls), s.runs, s.wickets])),
      el('p', `Extras: ${i.extras}`, 'pad'),
    );
    return section;
  }));
}

async function loadState() {
  const state = await api('/matches/demo');
  write('kb-offline', state);
  applyState(state);
  return state;
}

function applyState(state) {
  renderScorecard(state.scorecard);
  showOpen(state.open);
  state.summaries.forEach(addSummary);
}

async function catchUp() {
  const state = await loadState();
  const firstOfCycle = balls.length && balls.at(-1).cycle === state.cycle ? lastSeq : Math.max(0, state.latestSeq - 320);
  const page = await api(`/matches/demo/balls?since=${firstOfCycle}`);
  for (const b of page.balls.filter((x) => x.cycle === state.cycle)) addBall(b, false);
  renderBoard();
}

/* ---------- WebSocket with resume ---------- */
let ws = null;
function connect() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=demo&since=${lastSeq}`);
  ws.onopen = () => { retry = 500; $('#conn').textContent = 'Live'; $('#conn').classList.add('on'); banner(''); };
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.type === 'ball') addBall(m);
    else if (m.type === 'commentary') {
      const p = document.querySelector(`#ball-${m.seq} p`);
      const stored = balls.find((b) => b.seq === m.seq);
      if (stored) stored.commentary = m.text;
      if (p) p.textContent = m.text;
    } else if (m.type === 'chat') addChat(m);
    else if (m.type === 'summary') addSummary(m);
    else if (m.type === 'leaderboard') renderLeaders(m.leaderboard);
    else if (m.type === 'hello') { showOpen(m.open); if (m.latestSeq < lastSeq) { lastSeq = 0; balls = []; $('#feed').replaceChildren(); } }
  };
  ws.onclose = () => {
    $('#conn').textContent = 'Reconnecting';
    $('#conn').classList.remove('on');
    setTimeout(connect, retry + Math.random() * 300); // jitter avoids a reconnect stampede
    retry = Math.min(retry * 2, 10000);
  };
}
addEventListener('online', () => { retry = 500; if (ws?.readyState === 3) connect(); });
addEventListener('offline', () => { banner('You are offline. Showing the last saved score.'); ws?.close(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadState().catch(() => {}); });
setInterval(() => { if (!document.hidden && !$('#p-card').hidden) loadState().catch(() => {}); }, 5000);

/* ---------- predictions ---------- */
let bucket = '6-10';
function renderLeaders(rows) {
  $('#fans').textContent = `${rows.length} fan${rows.length === 1 ? '' : 's'}`;
  $('#leaders').replaceChildren(...(rows.length
    ? rows.map((r, i) => { const li = el('li'); li.append(el('b', `${i + 1}. ${r.name}`), el('span', `${r.points} pts`, 'mono')); return li; })
    : [el('li', 'No predictions scored yet. Pick the next over to claim #1!', 'empty')]));
}

let loadingPredictions = false;
async function loadPredictions() {
  if (loadingPredictions) return;
  loadingPredictions = true;
  try {
    renderLeaders((await api('/matches/demo/leaderboard')).leaderboard);
    if (!session) return;
    const data = await api('/matches/demo/predictions');
    showOpen(data.open);
    $('#mine-card').hidden = !data.predictions.length;
    $('#mine').replaceChildren(...data.predictions.map((p) => {
      const li = el('li');
      li.append(el('span', `Innings ${p.innings}, over ${p.over}: ${p.bucket}`), el('b', p.points === null ? 'waiting' : `+${p.points}`));
      return li;
    }));
  } catch (e) { $('#predict-msg').textContent = e.message; }
  finally { loadingPredictions = false; }
}

const bucketButtons = [...document.querySelectorAll('[data-bucket]')];
bucketButtons.forEach((button) => button.addEventListener('click', () => {
  bucket = button.dataset.bucket;
  for (const b of bucketButtons) b.setAttribute('aria-pressed', b === button);
}));

$('#predict').addEventListener('click', async () => {
  if (!session) return showAuth();
  if (!open) return;
  const { innings, over } = open;
  $('#predict').disabled = true;
  let message;
  try {
    await api('/matches/demo/predictions', { innings, over, bucket });
    message = `Saved ${bucket} for over ${over}.`;
  } catch (e) { message = e.message; }
  $('#predict').disabled = false;
  await loadPredictions();
  $('#predict-msg').textContent = message;
});

/* ---------- chat ---------- */
const chatIds = new Set();
function addChat(m) {
  if (chatIds.has(m.id)) return;
  chatIds.add(m.id);
  $('#chat-empty').hidden = true;
  const li = el('li');
  li.className = 'stack';
  li.append(el('b', `${m.name}: `), document.createTextNode(m.text));
  $('#messages').append(li);
  while ($('#messages').children.length > 100) $('#messages').firstElementChild.remove();
  if (!$('#p-chat').hidden) li.scrollIntoView({ block: 'nearest' });
}

$('#chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!session) return showAuth();
  const input = $('#chat-input'), button = e.submitter;
  button.disabled = true;
  try {
    addChat((await api('/matches/demo/chat', { text: input.value })).message);
    input.value = '';
    $('#chat-msg').textContent = '';
  } catch (err) { $('#chat-msg').textContent = err.message; }
  button.disabled = false;
});

/* ---------- ask (text and voice) ---------- */
async function submitQuestion(question, speak = false) {
  if (!session) return showAuth();
  const li = el('li', undefined, 'stack');
  const answer = el('p', 'Checking the scorebook…');
  li.append(el('b', question), answer);
  $('#answers').prepend(li);
  try {
    answer.textContent = (await api('/matches/demo/ask', { question })).answer;
    if (speak && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(answer.textContent));
  } catch (e) { answer.textContent = e.message; }
}
$('#ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#ask-input');
  submitQuestion(input.value.trim());
  input.value = '';
});
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $('#voice').hidden = false;
  $('#voice').addEventListener('click', () => {
    const r = new Recognition();
    r.lang = 'en-IN';
    r.onresult = (e) => submitQuestion(e.results[0][0].transcript, true);
    r.onerror = () => { $('#ask-input').placeholder = 'Voice not available. Type instead.'; };
    r.start();
  });
}

/* ---------- auth ---------- */
let signup = false;
function setSession(next) {
  session = next;
  write('kb-session', next);
  $('#account').textContent = next ? 'Sign out' : 'Sign in';
  labelPredict();
}
function showAuth() { $('#auth-msg').textContent = ''; $('#auth').showModal(); }
$('#account').addEventListener('click', () => {
  if (session) { setSession(null); $('#mine-card').hidden = true; $('#predict-msg').textContent = ''; } else showAuth();
});
$('#auth-close').addEventListener('click', () => $('#auth').close());
$('#auth-switch').addEventListener('click', () => {
  signup = !signup;
  $('#name-row').hidden = !signup;
  $('#auth-title').textContent = signup ? 'Create account' : 'Sign in';
  $('#auth-switch').textContent = signup ? 'Have an account? Sign in' : 'New here? Create an account';
});
$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fields = Object.fromEntries(new FormData(e.target));
  try {
    setSession(await api(`/auth/${signup ? 'signup' : 'login'}`, fields));
    $('#auth').close();
    loadPredictions();
  } catch (err) { $('#auth-msg').textContent = err.message; }
});

/* ---------- tabs ---------- */
function setupTabs(list) {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (tab.id === 't-predict') loadPredictions();
    if (tab.id === 't-card') loadState().catch((e) => banner(e.message));
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      next.focus();
      select(next);
    });
  });
}
document.querySelectorAll('[role="tablist"]').forEach(setupTabs);

/* ---------- wicket alerts (while the app is open) ---------- */
let alerts = false;
function setAlerts(on) {
  alerts = on;
  write('kb-alerts', on);
  $('#bell').setAttribute('aria-pressed', on);
  $('#bell').setAttribute('aria-label', `Wicket alerts ${on ? 'on' : 'off'}`);
}
async function notify(b) {
  if (!alerts || window.Notification?.permission !== 'granted') return;
  const options = { body: `${b.wicket.player} ${b.wicket.how}. ${b.score.runs}/${b.score.wickets}`, icon: '/icon.svg', tag: `w${b.seq}` };
  try { (await navigator.serviceWorker.ready).showNotification('Wicket!', options); } catch { /* not supported */ }
}
$('#bell').addEventListener('click', async () => {
  if (alerts) return setAlerts(false);
  if (!window.Notification || await Notification.requestPermission() !== 'granted') {
    return banner('Alerts are blocked or not supported in this browser.');
  }
  setAlerts(true);
});
setAlerts(read('kb-alerts', false) && window.Notification?.permission === 'granted');

/* ---------- start ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
setSession(session);
loadPredictions();
(async () => {
  try {
    await catchUp();
  } catch {
    const saved = read('kb-offline', null);
    if (saved) { applyState(saved); addBall(saved.latest, false); renderBoard(); }
    banner(saved ? 'Offline. Showing the last saved score.' : 'Could not load the match. Retrying…');
  }
  connect();
})();
