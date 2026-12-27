# 🏏 Krikbuzz Live — Real-Time Cricket Match Centre with AI

A production-ready, mobile-first real-time cricket match centre engineered to deliver ball-by-ball updates in under a second, replay every missed delivery on reconnect, power live over predictions & leaderboards, moderate fan chat, and run grounded AI commentary & Q&A.

**Live Link:** https://krikbuzz-live-ci5u.onrender.com

---

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full design, data model, replay protocol, and scaling notes.

```text
Mobile/Desktop React PWA (Vite + Tailwind + Service Worker)
          │   REST (/api/*) + WebSocket (/ws?matchId=<id>&since=<seq>)
          ▼
Node.js + Express + ws Server (server/src/index.js)
   ├── Auth & RBAC (scrypt + HMAC-SHA256 Bearer tokens, fan/admin)
   ├── Ball Simulator (always-live "demo" match, loops forever)
   ├── Pure Scorecard Engine (legal balls only, exact CRR/RRR)
   ├── Prediction Engine (over-start locking, 10/3/0 scoring)
   ├── Chat Moderation + Sliding-Window Rate Limiter (5 msg / 10 s)
   ├── Grounded AI Engine (Gemini / Groq / OpenRouter + local fallback)
   ├── WebSocket Hub (snapshot + seq replay + live fan-out)
   │      └── Optional Redis Pub/Sub (multi-instance scaling via REDIS_URL)
   └── SQLite Persistence (node:sqlite, WAL mode, zero native build)
```

---

## Quick Start

### 1. Install dependencies
```bash
npm run install:all
```

### 2. Configure environment (optional)
```bash
cp .env.example .env
```
By default, Krikbuzz Live runs with **zero external services required** using SQLite (`node:sqlite`) and its grounded deterministic AI engine.  
Add `GEMINI_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY` to enable live LLM commentary, moderation, Q&A, and innings summaries.  
Add `REDIS_URL` to enable Redis pub/sub fan-out across multiple server instances (see `docker-compose.yml`).

### 3. Build client & start server
```bash
npm run build
npm start
```
Open **http://localhost:3001** (live simulator starts automatically on match id `demo`).

### Development (hot reload)
```bash
# Terminal 1: API + WebSocket + Simulator
npm run dev

# Terminal 2: Vite frontend with /api & /ws proxy
npm run dev:client
```

### Seeded Admin Account
- **Email**: `admin@krikbuzz.live`
- **Password**: configured via `ADMIN_PASSWORD` in `.env`

---

## Required API & WebSocket Contract

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ "status": "ok", ... }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` (always assigns role `fan`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET /api/matches` | Public | Lists matches with live computed scorecards |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ balls: [...] }` strictly after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams `{ type: "ball", seq: ... }` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`). Locked once over starts; 1 per fan/over |
| `GET /api/matches/:id/leaderboard` | Optional | Live ranked fan leaderboard & caller's recent predictions |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`. 5 msgs / 10 s (`429`), AI abuse moderation (`422`), WS broadcast |
| `POST /api/matches/:id/ask` | Public | `{ question }` → `{ answer, grounded, refused, source }` |
| `POST /api/matches/:id/simulate` | Admin | Simulates a ball (random or custom override). `401`/`403` for non-admins |

---

## Requirements Checklist

- **M1 Auth & Roles**: `scrypt` hashed passwords + `timingSafeEqual`, HMAC-SHA256 Bearer tokens, server-enforced `fan`/`admin` RBAC.
- **M2 Live Feed & Scorecard**: Monotonic `seq` per match in SQLite; legal balls only for overs & run rate; extras, wickets, batting/bowling tables.
- **M3 Realtime (<1s) & Replay**: Pre-serialized JSON fan-out; reconnect sends `since=<lastSeq>`, server buffers live events during DB replay and deduplicates by `seq`.
- **M4 Predictions & Leaderboard**: Locked once over starts (`409`), UNIQUE constraint prevents double predictions (`409`), exact bucket = `10 pts`, adjacent = `3 pts`, live WS leaderboard updates.
- **M5 Fan Chat**: Realtime WebSocket broadcast, sliding-window `5 msg / 10 s` rate limit (`429`), AI moderation blocks abuse (`422`).
- **M6 AI Features**: Non-blocking per-ball commentary (instant grounded line + async LLM upgrade), "Ask the match" strictly grounded in DB stats with hard guardrails refusing unanswerable questions.
- **M7 Product Quality**: Mobile-first dark stadium UI, responsive desktop 2-column view, loading/empty/error states, `aria-live` score updates, keyboard-accessible controls.
- **G1 Redis Scaling**: `docker-compose.yml` spins up 2 Node instances connected over Redis pub/sub (`REDIS_URL`).
- **G2 Innings Summary**: Automatic 3-highlight AI summary persisted and broadcast when an innings concludes.
- **Bonus**: PWA manifest + service worker offline scorecard cache, opt-in browser wicket push notifications, and Voice "Ask the match" (Web Speech API + Read Aloud).

---

## Testing

Run unit tests, full API contract tests, moderation/rate-limit tests, and the **50-concurrent-client WebSocket load & reconnect-replay test**:
```bash
npm test
```

---

## Walkthrough Notes

### 1. How does a reconnecting fan get missed balls without gaps or duplicates?
1. The client tracks `lastSeqRef` (highest `seq` received).
2. On disconnect, exponential backoff reconnects to `/ws?matchId=demo&since=<lastSeq>`.
3. On the server (`server/src/wsHub.js`), the new socket is placed into `replaying = true` mode with a `replayBuffer`.
4. The server sends a `snapshot`, queries `SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`, streams every missed ball in order, updates `ws.lastSentSeq`, emits `replay_complete`, then flushes `replayBuffer` dropping any ball with `seq <= ws.lastSentSeq`.

### 2. How do you stop the AI from inventing stats?
1. **Deterministic facts builder**: `buildMatchFacts()` computes every single number (runs, wickets, overs, SR, economy, top scorer, extras, fall of wickets) strictly from persisted SQLite ball rows.
2. **Pre-LLM hard guardrail**: `isUnanswerableQuestion()` immediately refuses weather, pitch reports, future match outcomes, personal trivia, and off-match queries before any LLM is called.
3. **Zero-temperature grounded prompt**: When an LLM key is configured, it receives only the verified JSON facts with strict instructions not to invent any number or claim.
4. **Deterministic fallback**: Without an LLM key (or on timeout/error), all Q&A answers are templated directly from the verified facts object.

### 3. What breaks first at scale (millions of concurrent fans)?
1. **Single-process SQLite write lock & memory**: Move persistent storage to Postgres (with read replicas) and keep hot ball sequences in Redis Streams.
2. **Single-node WebSocket fan-out**: Enable `REDIS_URL` pub/sub (already built into `WsHub`) behind a load balancer (ALB / Envoy / NGINX) to horizontally scale WS gateway pods; add edge fan-out for read-only spectators.
3. **Broadcast amplification**: At 1M viewers, coalesce commentary/score updates or shard match rooms across regional pub/sub workers.
4. **In-memory chat rate limiter**: Move the sliding-window rate limiter from `Map` to Redis (`INCR` + `EXPIRE` / Lua script) so limits stay consistent across instances.
