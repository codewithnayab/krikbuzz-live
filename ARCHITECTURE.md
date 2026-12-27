# Krikbuzz Live — Architecture

This document describes the system design, data flow, reliability guarantees, AI guardrails, and scaling path for **Krikbuzz Live**.

---

## 1. High-Level Architecture

```text
┌──────────────────────────────────────────────────────────┐
│  React 19 + Vite + Tailwind PWA (Mobile & Desktop)       │
│  • Live Scoreboard  • Ball Feed  • Predictions  • Chat   │
│  • Ask the Match (Voice)  • Offline Scorecard Cache (SW) │
└───────────────┬──────────────────────────┬───────────────┘
                │ REST (/api/*)            │ WebSocket (/ws?matchId=&since=)
                ▼                          ▼
┌──────────────────────────────────────────────────────────┐
│  Node.js + Express + ws Server (server/src/index.js)     │
│                                                          │
│  ├── Auth & RBAC (auth.js)                               │
│  │     scrypt + timingSafeEqual, HMAC-SHA256 Bearer JWT  │
│  │     roles: 'fan' (forced on signup), 'admin'          │
│  ├── Ball Simulator (simulator.js)                       │
│  │     Always-live match id="demo" (+ "ipl-classic")     │
│  │     Loops forever, persists monotonic seq per match   │
│  ├── Scorecard Engine (scorecard.js)                     │
│  │     Pure aggregator: legal balls only, exact CRR/RRR  │
│  ├── Prediction Engine                                   │
│  │     Over-start lock, UNIQUE constraint, 10/3/0 score  │
│  ├── Chat Moderation & Rate Limiter                      │
│  │     Sliding window (5 msg / 10s -> 429)               │
│  │     Policy + optional LLM moderation (422)            │
│  ├── Grounded AI Engine (ai.js)                          │
│  │     Gemini / Groq / OpenRouter + grounded local       │
│  │     Non-blocking commentary, Ask AI, innings summary  │
│  └── WebSocket Hub (wsHub.js)                            │
│        Snapshot + ordered replay + pre-serialized fanout │
│        Optional Redis Pub/Sub (REDIS_URL)                │
└───────────────┬──────────────────────────────────────────┘
                │
                ▼
┌──────────────────────────────────────────────────────────┐
│  SQLite (node:sqlite, WAL mode, Foreign Keys ON)         │
│  users · matches · balls · predictions · chat_messages   │
│  innings_summaries · push_subscriptions                  │
└──────────────────────────────────────────────────────────┘
```

---

## 2. Data Model

All state is persisted in SQLite (`server/data/krikbuzz.db`) with `PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON`.

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `users` | `id`, `email UNIQUE`, `password_hash`, `name`, `role CHECK('fan','admin')` | Authenticated fans & admins |
| `matches` | `id`, `overs_limit`, `current_seq`, `cycle_number` | Match metadata & monotonic sequence head |
| `balls` | `match_id`, `seq`, `innings`, `over_number`, `is_legal`, `runs`, `extras`, `is_wicket`, `commentary`, `UNIQUE(match_id, seq)` | Immutable delivery log for exact replay & scorecard aggregation |
| `predictions` | `match_id`, `user_id`, `innings`, `over_number`, `bucket`, `points_awarded`, `scored`, `UNIQUE(match_id, user_id, innings, over_number)` | Enforces one prediction per fan per over |
| `chat_messages` | `match_id`, `user_id`, `user_name`, `user_role`, `text`, `created_at` | Persisted match-room fan chat |
| `innings_summaries` | `match_id`, `innings`, `cycle_number`, `summary`, `highlights_json`, `UNIQUE(match_id, innings, cycle_number)` | G2 AI innings summaries with 3 highlights |
| `push_subscriptions` | `endpoint UNIQUE`, `keys_json`, `user_id` | Bonus notification subscription storage |

---

## 3. Sub-Second Realtime & Ordered Reconnect Replay

### Problem
On mobile networks, fans frequently drop offline mid-over. When they reconnect, they must receive **every missed ball in strict sequence order** before live deliveries resume—with **zero gaps and zero duplicates**.

### Protocol (`server/src/wsHub.js`)
1. Client tracks `lastSeqRef` (highest `seq` processed).
2. On disconnect, client reconnects with exponential backoff to:
   ```text
   /ws?matchId=<id>&since=<lastSeq>
   ```
3. Server attaches the socket in `replaying = true` mode with a per-socket `replayBuffer`.
4. Server sends a `snapshot` frame containing the current match state and scorecard.
5. Server queries SQLite:
   ```sql
   SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC
   ```
   and streams each missed ball, advancing `ws.lastSentSeq`.
6. Server sends `{ "type": "replay_complete", "replayedCount": N, "lastSeq": M }`.
7. Server drains `replayBuffer`, skipping any ball where `seq <= ws.lastSentSeq`, then flips `replaying = false`.
8. Live fan-out **pre-serializes JSON once per event** and broadcasts to all open sockets in the match room (`<1s` across 50+ concurrent clients).

---

## 4. Prediction Locking & Scoring

- Fans submit `POST /api/matches/:id/predictions` `{ innings, over, bucket }` where `bucket ∈ { "0-5", "6-10", "11+" }`.
- **Server-side lock**: Rejects with `HTTP 409` if any ball already exists for `(innings, over)` or later.
- **No duplicates**: Enforced by both pre-check and `UNIQUE(match_id, user_id, innings, over_number)` (`HTTP 409`).
- **Auto-scoring**: On the 6th legal ball of an over:
  - Exact bucket match = **+10 points**
  - Adjacent bucket (`0-5 ↔ 6-10`, `6-10 ↔ 11+`) = **+3 points**
  - Opposite bucket (`0-5 ↔ 11+`) = **0 points**
- Leaderboard updates are pushed live over WebSocket (`type: "leaderboard"`).

---

## 5. Grounded AI Engine & Guardrails

The AI layer (`server/src/ai.js`) supports **Gemini**, **Groq**, and **OpenRouter**, with a deterministic grounded fallback when no API key is configured.

### Non-Blocking Commentary
- Deliveries are persisted and broadcast **immediately** with a fast grounded template line so LLM latency never blocks the live ball feed.
- If an LLM key is configured, commentary generation runs asynchronously and patches the UI via `{ type: "commentary", seq, commentary, source }`.

### Stopping Hallucinations in "Ask the Match"
1. **Verified facts snapshot**: `buildMatchFacts()` computes every statistic strictly from persisted SQLite ball rows.
2. **Pre-LLM guardrail**: `isUnanswerableQuestion()` immediately refuses weather, pitch reports, future match outcomes, betting odds, and personal trivia *before* calling any LLM.
3. **Zero-temperature grounding**: When an LLM is invoked, it receives only the verified JSON facts with explicit instructions to never invent numbers and to refuse when data is missing.

### Fan Chat Moderation & Rate Limiting
- Sliding-window rate limit: **5 messages / 10 seconds** per `(userId, matchId)` → `HTTP 429`.
- Fast policy filter + optional LLM moderation blocks abuse, hate speech, harassment, and spam → `HTTP 422`. Blocked messages are neither stored nor broadcast.

---

## 6. Horizontal Scaling & What Breaks First at Scale

### Multi-Instance WebSocket Scaling (G1)
`docker-compose.yml` runs 2 Node instances connected to Redis (`REDIS_URL`). `WsHub` publishes every match event to Redis channel `krikbuzz:events:v1` so a fan connected to `app-2` receives balls simulated by `app-1`.

### Bottlenecks at 1M+ Concurrent Fans
1. **Single-node SQLite writes** → Migrate primary persistence to **PostgreSQL** (with read replicas) and keep hot ball sequences in **Redis Streams**.
2. **In-memory chat rate limiter** → Move the sliding-window counters to **Redis** (`INCR`/`EXPIRE` or Lua) for consistent enforcement across replicas.
3. **WebSocket fan-out** → Scale WS gateway pods behind a load balancer (Envoy/ALB/NGINX) with Redis Pub/Sub or regional fan-out workers.
4. **LLM API rate limits** → Queue/cache commentary and innings summary jobs per `(matchId, seq)` so only one generation runs per delivery regardless of viewer count.
