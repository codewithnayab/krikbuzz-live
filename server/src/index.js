import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';

import { config } from './config.js';
import {
  closeDb,
  getBallsSince,
  getCurrentCycleBalls,
  getDb,
  getInningsSummaries,
  getLeaderboard,
  getMatch,
  getRecentChat,
  listMatches,
} from './db.js';
import {
  hashPassword,
  optionalAuth,
  publicUser,
  requireAuth,
  requireRole,
  signToken,
  verifyPassword,
} from './auth.js';
import { PREDICTION_BUCKETS, computeScorecard } from './scorecard.js';
import { askTheMatch, getAiStatus, moderateChatMessage } from './ai.js';
import { WsHub } from './wsHub.js';
import { MatchSimulator } from './simulator.js';

export async function createAppServer({ startSimulator = config.enableSimulator, ballIntervalMs = config.ballIntervalMs } = {}) {
  getDb(); // Initialize schema + seed admin & demo match

  const app = express();
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  const wsHub = new WsHub();
  await wsHub.attach(server);
  const simulator = new MatchSimulator(wsHub);

  // Sliding-window chat rate limiter: 5 messages per 10 seconds per user per match
  const chatBuckets = new Map();
  const RATE_LIMIT_MAX = 5;
  const RATE_LIMIT_WINDOW_MS = 10000;

  function checkChatRateLimit(userId, matchId) {
    const key = `${userId}:${matchId}`;
    const now = Date.now();
    const history = (chatBuckets.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (history.length >= RATE_LIMIT_MAX) {
      const retryAfterMs = Math.max(250, RATE_LIMIT_WINDOW_MS - (now - history[0]));
      return { allowed: false, retryAfterMs };
    }
    history.push(now);
    chatBuckets.set(key, history);
    return { allowed: true };
  }

  /* ------------------------------------------------------------------------ */
  /* Health & Metadata                                                        */
  /* ------------------------------------------------------------------------ */
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      uptimeSec: Math.round(process.uptime()),
      wsClients: wsHub.getClientCount(),
      redisEnabled: wsHub.redisEnabled,
      ai: getAiStatus(),
    });
  });

  /* ------------------------------------------------------------------------ */
  /* M1: Auth & Roles                                                         */
  /* ------------------------------------------------------------------------ */
  app.post('/api/auth/signup', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim();

    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'A valid email is required.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (!name || name.length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    }

    const db = getDb();
    const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (exists) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    // Always enforce role='fan' on public signup (never trust client-supplied role)
    db.prepare(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, email, hashPassword(password), name, 'fan', now);

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const user = publicUser(row);
    const token = signToken(user);
    return res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const db = getDb();
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = publicUser(row);
    const token = signToken(user);
    return res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    const db = getDb();
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!row) return res.status(404).json({ error: 'User not found.' });
    return res.json({ user: publicUser(row) });
  });

  /* ------------------------------------------------------------------------ */
  /* M2: Matches & Live Ball Feed                                             */
  /* ------------------------------------------------------------------------ */
  app.get('/api/matches', (_req, res) => {
    const matches = listMatches().map((m) => {
      const cycleBalls = getCurrentCycleBalls(m.id);
      const scorecard = computeScorecard(cycleBalls, m);
      return {
        id: m.id,
        title: m.title,
        format: m.format,
        teamA: m.team_a,
        teamB: m.team_b,
        teamAShort: m.team_a_short,
        teamBShort: m.team_b_short,
        venue: m.venue,
        oversLimit: m.overs_limit,
        status: m.status,
        currentSeq: m.current_seq,
        scorecard,
        inningsSummaries: getInningsSummaries(m.id),
      };
    });
    return res.json({ matches });
  });

  app.get('/api/matches/:id', (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    const cycleBalls = getCurrentCycleBalls(match.id);
    const scorecard = computeScorecard(cycleBalls, match);
    return res.json({
      match: {
        id: match.id,
        title: match.title,
        format: match.format,
        teamA: match.team_a,
        teamB: match.team_b,
        teamAShort: match.team_a_short,
        teamBShort: match.team_b_short,
        venue: match.venue,
        oversLimit: match.overs_limit,
        status: match.status,
        currentSeq: match.current_seq,
      },
      scorecard,
      inningsSummaries: getInningsSummaries(match.id),
    });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const since = req.query.since !== undefined ? Number(req.query.since) : 0;
    const rows = getBallsSince(match.id, Number.isFinite(since) ? since : 0);
    const balls = rows.map((b) => ({
      seq: Number(b.seq),
      matchId: b.match_id,
      innings: Number(b.innings),
      over: Number(b.over_number),
      ballInOver: Number(b.ball_in_over),
      isLegal: Boolean(b.is_legal),
      runs: Number(b.runs),
      extras: Number(b.extras || 0),
      extraType: b.extra_type || null,
      isWicket: Boolean(b.is_wicket),
      wicketType: b.wicket_type || null,
      dismissedBatter: b.dismissed_batter || null,
      batter: b.batter,
      nonStriker: b.non_striker,
      bowler: b.bowler,
      commentary: b.commentary || '',
      commentarySource: b.commentary_source || 'grounded',
      eventTime: b.event_time,
    }));

    return res.json({ balls, currentSeq: Number(match.current_seq || 0) });
  });

  /* ------------------------------------------------------------------------ */
  /* Admin-only ball simulation endpoint                                      */
  /* ------------------------------------------------------------------------ */
  app.post('/api/matches/:id/simulate', requireAuth, requireRole('admin'), (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const override = req.body && Object.keys(req.body).length > 0 ? req.body : null;
    const result = simulator.stepMatch(match.id, override);
    return res.status(201).json(result);
  });

  /* ------------------------------------------------------------------------ */
  /* M4: Predictions & Leaderboard                                            */
  /* ------------------------------------------------------------------------ */
  app.post('/api/matches/:id/predictions', requireAuth, (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const innings = Number(req.body?.innings);
    const over = Number(req.body?.over);
    const bucket = String(req.body?.bucket || '').trim();

    if (!Number.isInteger(innings) || innings < 1 || innings > 2) {
      return res.status(400).json({ error: 'innings must be 1 or 2.' });
    }
    if (!Number.isInteger(over) || over < 0 || over >= match.overs_limit) {
      return res.status(400).json({ error: `over must be an integer between 0 and ${match.overs_limit - 1}.` });
    }
    if (!PREDICTION_BUCKETS.includes(bucket)) {
      return res.status(400).json({ error: `bucket must be one of: ${PREDICTION_BUCKETS.join(', ')}.` });
    }

    // Lock check: reject if this over (or a later over/innings) has already started
    const cycleBalls = getCurrentCycleBalls(match.id);
    const sc = computeScorecard(cycleBalls, match);
    if (innings < sc.currentInnings) {
      return res.status(409).json({ error: 'Predictions for that innings are locked.' });
    }
    if (innings === sc.currentInnings) {
      const overStarted = cycleBalls.some(
        (b) => Number(b.innings) === innings && Number(b.over_number) >= over
      );
      if (overStarted) {
        return res.status(409).json({ error: `Predictions for over ${over + 1} are locked (over has already started).` });
      }
    }

    const db = getDb();
    const existing = db
      .prepare(
        'SELECT id FROM predictions WHERE match_id = ? AND user_id = ? AND innings = ? AND over_number = ?'
      )
      .get(match.id, req.user.id, innings, over);
    if (existing) {
      return res.status(409).json({ error: 'You have already submitted a prediction for this over.' });
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO predictions (id, match_id, user_id, innings, over_number, bucket, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, match.id, req.user.id, innings, over, bucket, now);

    return res.status(201).json({
      prediction: {
        id,
        matchId: match.id,
        userId: req.user.id,
        innings,
        over,
        bucket,
        pointsAwarded: 0,
        scored: false,
        createdAt: now,
      },
    });
  });

  app.get('/api/matches/:id/leaderboard', optionalAuth, (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const leaderboard = getLeaderboard(match.id);
    let myPredictions = [];
    if (req.user) {
      const db = getDb();
      myPredictions = db
        .prepare(
          `SELECT id, innings, over_number AS over, bucket, actual_runs AS actualRuns,
                  points_awarded AS pointsAwarded, scored, created_at AS createdAt
           FROM predictions
           WHERE match_id = ? AND user_id = ?
           ORDER BY innings DESC, over_number DESC
           LIMIT 20`
        )
        .all(match.id, req.user.id)
        .map((p) => ({ ...p, scored: Boolean(p.scored) }));
    }

    return res.json({ leaderboard, myPredictions });
  });

  /* ------------------------------------------------------------------------ */
  /* M5: Fan Chat (Rate Limit + AI Moderation HTTP 422)                       */
  /* ------------------------------------------------------------------------ */
  app.get('/api/matches/:id/chat', (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });
    return res.json({ messages: getRecentChat(match.id, 60) });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const text = String(req.body?.text || '').trim();
    if (!text) {
      return res.status(400).json({ error: 'Chat message text is required.' });
    }

    // Rate limit: 5 messages per 10 seconds
    const rl = checkChatRateLimit(req.user.id, match.id);
    if (!rl.allowed) {
      return res.status(429).json({
        error: 'Rate limit exceeded: max 5 messages per 10 seconds.',
        retryAfterMs: rl.retryAfterMs,
      });
    }

    // AI moderation (blocks abuse with HTTP 422)
    const mod = await moderateChatMessage(text);
    if (!mod.allowed) {
      return res.status(422).json({
        error: mod.reason || 'Message blocked by AI moderation.',
        moderated: true,
      });
    }

    const db = getDb();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, match.id, req.user.id, req.user.name, req.user.role, text, now);

    const message = {
      id,
      matchId: match.id,
      userId: req.user.id,
      userName: req.user.name,
      userRole: req.user.role,
      text,
      createdAt: now,
    };

    wsHub.publish(match.id, { type: 'chat', matchId: match.id, message });
    return res.status(201).json({ message });
  });

  /* ------------------------------------------------------------------------ */
  /* M6: "Ask the match" (Grounded AI Q&A)                                    */
  /* ------------------------------------------------------------------------ */
  app.post('/api/matches/:id/ask', async (req, res) => {
    const match = getMatch(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found.' });

    const question = String(req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'A question is required.' });
    }

    const cycleBalls = getCurrentCycleBalls(match.id);
    const scorecard = computeScorecard(cycleBalls, match);
    const result = await askTheMatch(question, scorecard, cycleBalls);
    return res.json(result);
  });

  /* ------------------------------------------------------------------------ */
  /* Serve built React PWA (if present)                                       */
  /* ------------------------------------------------------------------------ */
  const clientDist = path.join(config.rootDir, 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) return next();
      return res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Start always-live demo match simulator
  if (startSimulator) {
    simulator.startMatch('demo', ballIntervalMs);
    simulator.startMatch('ipl-classic', Math.max(3500, ballIntervalMs + 1500));
  }

  async function close() {
    simulator.stopAll();
    await wsHub.close();
    await new Promise((resolve) => server.close(resolve));
    closeDb();
  }

  return { app, server, wsHub, simulator, close };
}

// Direct CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  createAppServer().then(({ server, close }) => {
    server.listen(config.port, () => {
      console.log(`🏏 Krikbuzz Live listening on http://localhost:${config.port}`);
      console.log(`   WebSocket hub: ws://localhost:${config.port}/ws?matchId=demo&since=0`);
      console.log(`   AI engine:     ${getAiStatus().provider}`);
      console.log(`   Demo match id: demo`);
    });

    const shutdown = async () => {
      console.log('\nShutting down Krikbuzz Live...');
      await close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}
