import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { config } from './config.js';
import { hashPassword } from './auth.js';

let dbInstance = null;

export function getDb() {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  const db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  seedDatabase(db);
  dbInstance = db;
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK(role IN ('fan', 'admin')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'T20',
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      team_a_short TEXT NOT NULL,
      team_b_short TEXT NOT NULL,
      venue TEXT NOT NULL,
      overs_limit INTEGER NOT NULL DEFAULT 20,
      status TEXT NOT NULL DEFAULT 'live',
      current_seq INTEGER NOT NULL DEFAULT 0,
      cycle_number INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL DEFAULT 1,
      over_number INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      is_legal INTEGER NOT NULL DEFAULT 1,
      runs INTEGER NOT NULL DEFAULT 0,
      extras INTEGER NOT NULL DEFAULT 0,
      extra_type TEXT,
      is_wicket INTEGER NOT NULL DEFAULT 0,
      wicket_type TEXT,
      dismissed_batter TEXT,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      commentary TEXT,
      commentary_source TEXT DEFAULT 'template',
      cycle_number INTEGER NOT NULL DEFAULT 1,
      event_time TEXT NOT NULL,
      UNIQUE(match_id, seq),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle ON balls(match_id, cycle_number, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      innings INTEGER NOT NULL,
      over_number INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER,
      points_awarded INTEGER NOT NULL DEFAULT 0,
      scored INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(match_id, user_id, innings, over_number),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions(match_id, innings, over_number);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL DEFAULT 'fan',
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages(match_id, created_at);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      innings INTEGER NOT NULL,
      cycle_number INTEGER NOT NULL DEFAULT 1,
      summary TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'grounded',
      created_at TEXT NOT NULL,
      UNIQUE(match_id, innings, cycle_number),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL UNIQUE,
      keys_json TEXT NOT NULL,
      user_id TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

function seedDatabase(db) {
  const now = new Date().toISOString();

  const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(config.adminEmail);
  if (!existingAdmin) {
    db.prepare(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(crypto.randomUUID(), config.adminEmail, hashPassword(config.adminPassword), config.adminName, 'admin', now);
  }

  const existingDemo = db.prepare('SELECT id FROM matches WHERE id = ?').get('demo');
  if (!existingDemo) {
    db.prepare(
      `INSERT INTO matches (id, title, format, team_a, team_b, team_a_short, team_b_short, venue, overs_limit, status, current_seq, cycle_number, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'demo',
      'India vs Australia — 3rd T20I',
      'T20I',
      'India',
      'Australia',
      'IND',
      'AUS',
      'Wankhede Stadium, Mumbai',
      20,
      'live',
      0,
      1,
      now
    );
  }

  const existingIpl = db.prepare('SELECT id FROM matches WHERE id = ?').get('ipl-classic');
  if (!existingIpl) {
    db.prepare(
      `INSERT INTO matches (id, title, format, team_a, team_b, team_a_short, team_b_short, venue, overs_limit, status, current_seq, cycle_number, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'ipl-classic',
      'RCB vs CSK — Southern Derby',
      'T20',
      'Royal Challengers',
      'Chennai Super Kings',
      'RCB',
      'CSK',
      'M. Chinnaswamy Stadium, Bengaluru',
      20,
      'live',
      0,
      1,
      now
    );
  }
}

export function getMatch(matchId) {
  const db = getDb();
  return db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
}

export function listMatches() {
  const db = getDb();
  return db
    .prepare("SELECT * FROM matches ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at ASC")
    .all();
}

export function getBallsSince(matchId, sinceSeq = 0) {
  const db = getDb();
  const safeSince = Number.isFinite(Number(sinceSeq)) ? Math.floor(Number(sinceSeq)) : 0;
  return db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
    .all(matchId, safeSince);
}

export function getCurrentCycleBalls(matchId) {
  const db = getDb();
  const match = getMatch(matchId);
  if (!match) return [];
  return db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle_number = ? ORDER BY seq ASC')
    .all(matchId, match.cycle_number);
}

export function insertBall(ballData) {
  const db = getDb();
  const match = getMatch(ballData.matchId);
  if (!match) throw new Error(`Match not found: ${ballData.matchId}`);

  const nextSeq = Number(match.current_seq || 0) + 1;
  const id = crypto.randomUUID();
  const eventTime = ballData.eventTime || new Date().toISOString();

  db.prepare(
    `INSERT INTO balls (
      id, match_id, seq, innings, over_number, ball_in_over, is_legal,
      runs, extras, extra_type, is_wicket, wicket_type, dismissed_batter,
      batter, non_striker, bowler, commentary, commentary_source, cycle_number, event_time
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    ballData.matchId,
    nextSeq,
    ballData.innings,
    ballData.overNumber,
    ballData.ballInOver,
    ballData.isLegal ? 1 : 0,
    ballData.runs,
    ballData.extras || 0,
    ballData.extraType || null,
    ballData.isWicket ? 1 : 0,
    ballData.wicketType || null,
    ballData.dismissedBatter || null,
    ballData.batter,
    ballData.nonStriker,
    ballData.bowler,
    ballData.commentary || '',
    ballData.commentarySource || 'template',
    match.cycle_number,
    eventTime
  );

  db.prepare('UPDATE matches SET current_seq = ? WHERE id = ?').run(nextSeq, ballData.matchId);

  return db.prepare('SELECT * FROM balls WHERE id = ?').get(id);
}

export function updateBallCommentary(matchId, seq, commentary, source) {
  const db = getDb();
  db.prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?').run(
    commentary,
    source,
    matchId,
    seq
  );
}

export function bumpMatchCycle(matchId) {
  const db = getDb();
  db.prepare('UPDATE matches SET cycle_number = cycle_number + 1 WHERE id = ?').run(matchId);
  return getMatch(matchId);
}

export function getLeaderboard(matchId, limit = 25) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
        u.id AS user_id,
        u.name AS name,
        u.role AS role,
        COALESCE(SUM(p.points_awarded), 0) AS points,
        COUNT(p.id) AS total_predictions,
        SUM(CASE WHEN p.scored = 1 AND p.points_awarded = 10 THEN 1 ELSE 0 END) AS exact_hits,
        SUM(CASE WHEN p.scored = 1 AND p.points_awarded = 3 THEN 1 ELSE 0 END) AS near_hits
      FROM predictions p
      JOIN users u ON u.id = p.user_id
      WHERE p.match_id = ?
      GROUP BY u.id
      ORDER BY points DESC, exact_hits DESC, total_predictions ASC, u.name ASC
      LIMIT ?`
    )
    .all(matchId, limit);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.user_id,
    name: row.name,
    role: row.role,
    points: Number(row.points || 0),
    totalPredictions: Number(row.total_predictions || 0),
    exactHits: Number(row.exact_hits || 0),
    nearHits: Number(row.near_hits || 0),
  }));
}

export function getRecentChat(matchId, limit = 50) {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, match_id AS matchId, user_id AS userId, user_name AS userName, user_role AS userRole, text, created_at AS createdAt
       FROM chat_messages
       WHERE match_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(matchId, limit)
    .reverse();
}

export function saveInningsSummary(matchId, innings, cycleNumber, summary, highlights, source) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO innings_summaries
      (id, match_id, innings, cycle_number, summary, highlights_json, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    matchId,
    innings,
    cycleNumber,
    summary,
    JSON.stringify(highlights),
    source,
    now
  );
  return {
    matchId,
    innings,
    cycleNumber,
    summary,
    highlights,
    source,
    createdAt: now,
  };
}

export function getInningsSummaries(matchId) {
  const db = getDb();
  const match = getMatch(matchId);
  if (!match) return [];
  const rows = db
    .prepare(
      `SELECT * FROM innings_summaries
       WHERE match_id = ? AND cycle_number = ?
       ORDER BY innings ASC`
    )
    .all(matchId, match.cycle_number);
  return rows.map((r) => ({
    matchId: r.match_id,
    innings: r.innings,
    cycleNumber: r.cycle_number,
    summary: r.summary,
    highlights: JSON.parse(r.highlights_json || '[]'),
    source: r.source,
    createdAt: r.created_at,
  }));
}

export function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
