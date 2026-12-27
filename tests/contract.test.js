import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import WebSocket from '../server/node_modules/ws/wrapper.mjs';

// Use an isolated temporary DB for contract tests
const tmpDb = path.join(os.tmpdir(), `krikbuzz-test-${Date.now()}.db`);
process.env.DB_PATH = tmpDb;
process.env.ENABLE_SIMULATOR = 'false';
process.env.ADMIN_EMAIL = 'testadmin@krikbuzz.live';
process.env.ADMIN_PASSWORD = 'TestAdminPassword123';

const { createAppServer } = await import('../server/src/index.js');

let ctx;
let baseUrl;
let wsBase;

async function jsonReq(p, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${p}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('setup server', async () => {
  ctx = await createAppServer({ startSimulator: false });
  await new Promise((resolve) => ctx.server.listen(0, resolve));
  const { port } = ctx.server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}`;
});

test('GET /api/health returns { status: "ok" }', async () => {
  const { status, data } = await jsonReq('/api/health');
  assert.equal(status, 200);
  assert.equal(data.status, 'ok');
});

test('M1: auth signup/login, bearer tokens, and server-side role enforcement', async () => {
  // Attempt privilege escalation on signup
  const signup = await jsonReq('/api/auth/signup', {
    method: 'POST',
    body: { email: 'fan1@test.com', password: 'Password123', name: 'Fan One', role: 'admin' },
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.data.token);
  assert.equal(signup.data.user.role, 'fan'); // server ignores client role

  const fanToken = signup.data.token;

  // Login works
  const login = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'fan1@test.com', password: 'Password123' },
  });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);

  // Fan blocked from admin simulate endpoint
  const unauthSim = await jsonReq('/api/matches/demo/simulate', { method: 'POST', body: { runs: 4 } });
  assert.equal(unauthSim.status, 401);

  const fanSim = await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: fanToken,
    body: { runs: 4 },
  });
  assert.equal(fanSim.status, 403);

  // Admin allowed to simulate
  const adminLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'testadmin@krikbuzz.live', password: 'TestAdminPassword123' },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.data.user.role, 'admin');

  const adminSim = await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: adminLogin.data.token,
    body: { runs: 4 },
  });
  assert.equal(adminSim.status, 201);
  assert.equal(adminSim.data.ball.type, 'ball');
  assert.equal(adminSim.data.ball.seq, 1);
});

test('M2 & M4: predictions lock, no doubles, auto-score on over complete, leaderboard', async () => {
  const adminLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'testadmin@krikbuzz.live', password: 'TestAdminPassword123' },
  });
  const fanLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'fan1@test.com', password: 'Password123' },
  });
  const adminToken = adminLogin.data.token;
  const fanToken = fanLogin.data.token;

  // Over 0 already started (seq 1 exists) -> locked (409)
  const locked = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: 1, over: 0, bucket: '6-10' },
  });
  assert.equal(locked.status, 409);

  // Predict over 1 (display over 2) -> succeeds
  const pred = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: 1, over: 1, bucket: '11+' },
  });
  assert.equal(pred.status, 201);

  // Duplicate prediction for same over -> 409
  const dup = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fanToken,
    body: { innings: 1, over: 1, bucket: '0-5' },
  });
  assert.equal(dup.status, 409);

  // Finish over 0 (5 more legal balls)
  for (let i = 0; i < 5; i++) {
    await jsonReq('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { runs: 1 } });
  }

  // Play over 1 with 12 runs (six 2s) -> exact hit for '11+' = 10 pts
  for (let i = 0; i < 6; i++) {
    await jsonReq('/api/matches/demo/simulate', { method: 'POST', token: adminToken, body: { runs: 2 } });
  }

  const lb = await jsonReq('/api/matches/demo/leaderboard', { token: fanToken });
  assert.equal(lb.status, 200);
  assert.equal(lb.data.leaderboard[0].points, 10);
  assert.equal(lb.data.leaderboard[0].exactHits, 1);
});

test('M3: 50 concurrent WS clients receive live ball <1s AND reconnect replays missed balls in order', async () => {
  const adminLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'testadmin@krikbuzz.live', password: 'TestAdminPassword123' },
  });
  const adminToken = adminLogin.data.token;

  const ballsRes = await jsonReq('/api/matches/demo/balls?since=0');
  const currentSeq = ballsRes.data.currentSeq;

  // Open 50 concurrent WebSocket clients
  const clients = [];
  const receivedAt = new Map();

  await Promise.all(
    Array.from({ length: 50 }, (_, idx) => {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${currentSeq}`);
        ws.on('open', () => resolve());
        ws.on('error', reject);
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'ball' && msg.seq === currentSeq + 1) {
            receivedAt.set(idx, Date.now());
          }
        });
        clients.push(ws);
      });
    })
  );

  const sentAt = Date.now();
  await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: adminToken,
    body: { runs: 6 },
  });

  // Wait up to 1s for all 50 clients to receive seq currentSeq + 1
  const deadline = sentAt + 1000;
  while (receivedAt.size < 50 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }

  assert.equal(receivedAt.size, 50, `Expected 50 clients to receive ball, got ${receivedAt.size}`);
  const maxLatencyMs = Math.max(...[...receivedAt.values()].map((t) => t - sentAt));
  assert.ok(maxLatencyMs < 1000, `Max latency ${maxLatencyMs}ms exceeded 1000ms`);

  for (const ws of clients) ws.close();

  // Reconnect replay test: ask for all balls since seq 3
  const replayedSeqs = [];
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=3`);
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ball') replayedSeqs.push(msg.seq);
      if (msg.type === 'replay_complete') {
        ws.close();
        resolve();
      }
    });
  });

  assert.ok(replayedSeqs.length >= 10);
  assert.equal(replayedSeqs[0], 4);
  for (let i = 1; i < replayedSeqs.length; i++) {
    assert.equal(replayedSeqs[i], replayedSeqs[i - 1] + 1);
  }
});

test('M5: chat moderation returns HTTP 422 and rate limiter returns HTTP 429', async () => {
  const fanLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'fan1@test.com', password: 'Password123' },
  });
  const token = fanLogin.data.token;

  // Abusive message -> HTTP 422
  const abuse = await jsonReq('/api/matches/demo/chat', {
    method: 'POST',
    token,
    body: { text: 'you are a total idiot and asshole' },
  });
  assert.equal(abuse.status, 422);

  // Send 5 allowed messages, 6th hits 429
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const r = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      token,
      body: { text: `Great shot #${i}!` },
    });
    statuses.push(r.status);
  }
  assert.equal(statuses.slice(0, 5).filter((s) => s === 201).length, 4); // abuse counted against window
  assert.ok(statuses.includes(429));
});

test('M6: Ask the match returns grounded stats and refuses unanswerable questions', async () => {
  const top = await jsonReq('/api/matches/demo/ask', {
    method: 'POST',
    body: { question: 'Who is the top scorer?' },
  });
  assert.equal(top.status, 200);
  assert.equal(top.data.refused, false);
  assert.ok(top.data.answer.toLowerCase().includes('top scorer'));

  const weather = await jsonReq('/api/matches/demo/ask', {
    method: 'POST',
    body: { question: 'What is the weather forecast tomorrow?' },
  });
  assert.equal(weather.status, 200);
  assert.equal(weather.data.refused, true);
});

test('teardown server', async () => {
  await ctx.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${tmpDb}${suffix}`;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});
