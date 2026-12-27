# Krikbuzz Live

Real-time cricket match centre: live score, ball-by-ball feed, AI commentary, over predictions,
leaderboard, moderated fan chat and "Ask the match". Runs entirely on Vercel.

## Run in VS Code

1. Install Node.js 22 or newer (nodejs.org) and VS Code.
2. Unzip, then **File > Open Folder** and pick `krikbuzz-live`.
3. Open the terminal (Ctrl + `) and run:

```bash
npm install
npm run dev
```

4. Open http://localhost:3000. No database or API key is needed for this (data is kept in memory).

Local admin: `admin@krikbuzz.local` / `admin12345`. Press **F5** to run with the debugger.
To set your own values, copy `.env.example` to `.env` (delete the lines you do not want to change).

## Deploy on Vercel

1. Push the folder to a new GitHub repository:

```bash
git init
git add .
git commit -m "Krikbuzz Live"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/krikbuzz-live.git
git push -u origin main
```

2. On vercel.com choose **Add New > Project**, import the repository and keep the preset **Other**.
   No build command is needed. Click **Deploy**.
3. In the project, open **Storage** and add **Postgres (Neon)**, region **Singapore**. This sets `DATABASE_URL`.
4. Optional: add **Redis** (Upstash or Redis from the Marketplace). This sets `REDIS_URL`.
5. In **AI Gateway**, create an API key.
6. In **Settings > Environment Variables** add `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`
   and `AI_GATEWAY_API_KEY`. Generate a secret with:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
7. **Deployments > Redeploy**.

Without GitHub: `npx vercel`, add the same variables in the dashboard, then `npx vercel --prod`.

Check the live app:

- `https://YOUR-APP.vercel.app/api/health` returns `{"status":"ok"}`
- `GET /api/matches/demo` shows `"storage":"postgres"` and `"llm":true`
- `npm run load -- https://YOUR-APP.vercel.app 50 30` (50 WebSocket clients for 30 s)

Share the **production** URL. Preview URLs are protected by Vercel login, which blocks tests.

## API

| Method | Path | Auth |
|---|---|---|
| GET | `/api/health` | |
| POST | `/api/auth/signup` `{email,password,name}` | |
| POST | `/api/auth/login` `{email,password}` | |
| GET | `/api/auth/me` | Bearer |
| GET | `/api/matches`, `/api/matches/demo` | |
| GET | `/api/matches/demo/balls?since=<seq>` | |
| WS | `/ws?matchId=demo&since=<seq>` | |
| GET / POST | `/api/matches/demo/predictions` `{innings,over,bucket}` | Bearer |
| GET | `/api/matches/demo/leaderboard` | |
| GET | `/api/matches/demo/chat` | |
| POST | `/api/matches/demo/chat` `{text}` | Bearer |
| POST | `/api/matches/demo/ask` `{question}` | Bearer |
| POST | `/api/matches/demo/simulate` `{balls}` (1 to 120) | Admin |

Conventions: `over` is 1-based (1 to 20). Only the next over that has not started is open; anything
else returns 409. `balls` returns up to 2000 per call with `hasMore` for paging.
WebSocket message types: `ball`, `commentary`, `chat`, `summary`, `leaderboard`, `hello`.
Omit `since` to receive live balls only.

## Tests

```bash
npm test
```

Unit tests plus contract tests. To run them on a real database set `TEST_DATABASE_URL`
(use a throwaway database) and optionally `TEST_REDIS_URL`.

## Layout

```
api/index.js      Vercel entry point
server/           API, WebSocket hub, simulator, storage, AI
public/           Mobile-first web client (no build step), PWA files
tests/  scripts/  Tests and the 50-client load test
docs/             Architecture and walkthrough answers
```

## Scope

Done: M1 to M7, G1 (Redis pub/sub for chat and clock changes; balls need none), G2 innings summary.
Bonus: offline scorecard (PWA) and voice "Ask the match" (browsers with speech recognition, e.g. Chrome).
Wicket alerts (bell icon) work while the app is open. Server push to a closed app is not built.

Matches are simulated. Player and team names are demo labels; no score or figure is real.
