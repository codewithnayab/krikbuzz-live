import { WebSocketServer, WebSocket } from 'ws';
import Redis from 'ioredis';
import { config } from './config.js';
import { getBallsSince, getCurrentCycleBalls, getInningsSummaries, getMatch } from './db.js';
import { computeScorecard } from './scorecard.js';

const REDIS_CHANNEL = 'krikbuzz:events:v1';

/**
 * Formats a DB ball row into the required WebSocket contract payload.
 */
export function formatBallMessage(ball) {
  return {
    type: 'ball',
    seq: Number(ball.seq),
    matchId: ball.match_id,
    innings: Number(ball.innings),
    over: Number(ball.over_number),
    ballInOver: Number(ball.ball_in_over),
    isLegal: Boolean(ball.is_legal),
    runs: Number(ball.runs),
    extras: Number(ball.extras || 0),
    extraType: ball.extra_type || null,
    isWicket: Boolean(ball.is_wicket),
    wicketType: ball.wicket_type || null,
    dismissedBatter: ball.dismissed_batter || null,
    batter: ball.batter,
    nonStriker: ball.non_striker,
    bowler: ball.bowler,
    commentary: ball.commentary || '',
    commentarySource: ball.commentary_source || 'grounded',
    eventTime: ball.event_time,
  };
}

export class WsHub {
  constructor() {
    this.wss = null;
    this.rooms = new Map(); // matchId -> Set<ws>
    this.pub = null;
    this.sub = null;
    this.redisEnabled = false;
    this.heartbeatTimer = null;
  }

  async attach(server) {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    if (config.redisUrl) {
      try {
        this.pub = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
        this.sub = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
        await Promise.all([this.pub.connect(), this.sub.connect()]);
        await this.sub.subscribe(REDIS_CHANNEL);
        this.sub.on('message', (_channel, raw) => {
          try {
            const event = JSON.parse(raw);
            if (event && event.matchId && event.payload) {
              this._localFanOut(event.matchId, event.payload);
            }
          } catch {
            // ignore malformed pub/sub message
          }
        });
        this.redisEnabled = true;
        console.log('[WsHub] Redis pub/sub enabled for multi-instance scaling.');
      } catch (err) {
        console.warn('[WsHub] Redis unavailable, falling back to in-process fan-out:', err.message);
        this.redisEnabled = false;
      }
    }

    this.wss.on('connection', (ws, req) => this._handleConnection(ws, req));

    // Heartbeat to prune dead sockets cleanly
    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.rooms.values()) {
        for (const ws of clients) {
          if (ws.isAlive === false) {
            ws.terminate();
            clients.delete(ws);
            continue;
          }
          ws.isAlive = false;
          ws.ping();
        }
      }
    }, 30000);
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref();
  }

  _handleConnection(ws, req) {
    let url;
    try {
      url = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
    } catch {
      ws.close(1008, 'Invalid URL');
      return;
    }

    const matchId = url.searchParams.get('matchId') || 'demo';
    const rawSince = url.searchParams.get('since');
    const hasSince = rawSince !== null && rawSince !== '';
    const sinceSeq = hasSince ? Math.max(0, Math.floor(Number(rawSince) || 0)) : 0;

    ws.isAlive = true;
    ws.matchId = matchId;
    ws.lastSentSeq = sinceSeq;
    ws.replaying = true;
    ws.replayBuffer = [];

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    if (!this.rooms.has(matchId)) {
      this.rooms.set(matchId, new Set());
    }
    this.rooms.get(matchId).add(ws);

    // Send snapshot immediately so UI paints in one frame
    try {
      const match = getMatch(matchId);
      if (match) {
        const cycleBalls = getCurrentCycleBalls(matchId);
        const scorecard = computeScorecard(cycleBalls, match);
        const summaries = getInningsSummaries(matchId);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'snapshot',
              matchId,
              match,
              scorecard,
              inningsSummaries: summaries,
              currentSeq: Number(match.current_seq || 0),
              replaying: hasSince,
            })
          );
        }

        // Catch-up replay: every missed ball strictly in seq order BEFORE live balls
        if (hasSince) {
          const missed = getBallsSince(matchId, sinceSeq);
          for (const ball of missed) {
            const msg = formatBallMessage(ball);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify(msg));
            }
            if (msg.seq > ws.lastSentSeq) ws.lastSentSeq = msg.seq;
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'replay_complete',
                matchId,
                replayedCount: missed.length,
                lastSeq: ws.lastSentSeq,
              })
            );
          }
        }
      }
    } catch (err) {
      console.error('[WsHub] Error during snapshot/replay:', err.message);
    }

    // Flush any live events buffered during replay, deduplicating by seq
    ws.replaying = false;
    while (ws.replayBuffer.length > 0) {
      const buffered = ws.replayBuffer.shift();
      if (buffered.type === 'ball') {
        if (buffered.seq <= ws.lastSentSeq) continue;
        ws.lastSentSeq = buffered.seq;
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(buffered));
      }
    }

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // ignore non-JSON client frames
      }
    });

    ws.on('close', () => {
      const set = this.rooms.get(matchId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) this.rooms.delete(matchId);
      }
    });
  }

  publish(matchId, payload) {
    if (this.redisEnabled && this.pub) {
      this.pub.publish(REDIS_CHANNEL, JSON.stringify({ matchId, payload })).catch(() => {
        this._localFanOut(matchId, payload);
      });
    } else {
      this._localFanOut(matchId, payload);
    }
  }

  _localFanOut(matchId, payload) {
    const clients = this.rooms.get(matchId);
    if (!clients || clients.size === 0) return;

    // Pre-serialize once for maximum fan-out throughput (<10ms for 50+ clients)
    const serialized = JSON.stringify(payload);
    for (const ws of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (ws.replaying) {
        ws.replayBuffer.push(payload);
        continue;
      }
      if (payload.type === 'ball') {
        if (payload.seq <= ws.lastSentSeq) continue;
        ws.lastSentSeq = payload.seq;
      }
      ws.send(serialized);
    }
  }

  getClientCount(matchId) {
    if (matchId) return this.rooms.get(matchId)?.size || 0;
    let total = 0;
    for (const set of this.rooms.values()) total += set.size;
    return total;
  }

  async close() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.wss) {
      await new Promise((resolve) => this.wss.close(resolve));
    }
    if (this.sub) await this.sub.quit().catch(() => {});
    if (this.pub) await this.pub.quit().catch(() => {});
  }
}
