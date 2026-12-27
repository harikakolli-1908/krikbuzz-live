# Architecture and walkthrough answers

```
browser ──HTTP──▶ Vercel Function (api/index.js) ──▶ Postgres (users, balls, predictions, chat)
   │                     │            └──▶ LLM (commentary, moderation, intent, summary)
   └──WebSocket /ws──────┘◀── Redis pub/sub (optional)
```

## The simulator has no server

Vercel has no always-on process. So ball `seq` is a pure function of `seq`, and the number of balls
bowled is `floor((now - start) / 2500) + 1 + offset`. `start` and `offset` live in Postgres.
Every instance therefore produces the same ball at the same moment, with no leader and no pub/sub
for balls. `simulate` raises `offset`. Balls are written to Postgres idempotently
(`ON CONFLICT DO NOTHING`). Three scripted T20 matches rotate forever; `seq` never restarts.

Limit: with nobody connected, nothing runs. Missing balls are written on the next request
(at most the latest 5000), and the table keeps about the last 20000.

## How does a reconnecting fan get missed balls?

The client remembers the last `seq` and reconnects with `?since=`. Each socket has a cursor, and one
function sends every ball from the cursor to the latest, then advances it. Replay and live delivery
are the same code, so order is kept with no gap or duplicate. Reconnects use backoff with jitter.
Vercel closes a socket at the function's maximum duration (300 s here), so this path runs routinely.

## How is the AI stopped from inventing stats?

1. **Ask**: the LLM never writes the answer. Rules (or the LLM, as a classifier) pick one of a fixed
   list of intents, and code computes the answer from stored balls. Anything else is refused.
2. **Commentary**: the model receives only that ball's facts. A guard rejects a line with any number
   not in those facts, number words, another player's name, or a false "six", "four" or "wicket".
   A rejected line is replaced by a template.
3. **Summary**: highlights are computed in code; a rewrite is used only if its numbers match.

The guard limits numbers and names, not every adjective. Commentary could still embellish how a shot
looked, although the prompt forbids it.

Commentary is generated 12 balls ahead in batches and cached by script position, so it never delays a
ball and each line is paid for once. If it is not ready, the template goes out first and the AI line
follows in a `commentary` message.

## What breaks first at 100,000 fans?

In likely order:

1. **Chat fan-out.** Every message goes to every socket: 50 messages/s is 5 million sends a second.
   Fix: batch per 500 ms, sample messages or split fans into rooms.
2. **Database load.** Each instance polls Postgres about twice a second, and a reconnect wave reads
   chat history per socket. Fix: cache history and leaderboard in Redis, use a connection pooler,
   publish clock changes and chat only through Redis and stop polling.
3. **Cost and limits on Vercel.** Memory is billed while sockets are open. Check the plan's limits
   and load test; a managed fan-out service or SSE behind a CDN may be cheaper for score-only viewers.
4. **CPU per ball.** Each ball is built and serialised per socket. Fix: serialise once per `seq`.

Only 50 clients have been load tested. The figures above are estimates, not measurements.

## Security notes

scrypt password hashes, HMAC-signed tokens, role read from the database on each request, rate limits
stored in Postgres (atomic across instances), request size limits, and no HTML injection in the client.
