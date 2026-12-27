import {
  bumpMatchCycle,
  getCurrentCycleBalls,
  getDb,
  getLeaderboard,
  getMatch,
  insertBall,
  saveInningsSummary,
  updateBallCommentary,
} from './db.js';
import { calculatePredictionPoints, computeScorecard, getPredictionBucket } from './scorecard.js';
import { buildTemplateCommentary, generateAiCommentary, generateInningsSummary } from './ai.js';
import { formatBallMessage } from './wsHub.js';

const TEAMS = {
  India: {
    batters: [
      'Rohit Sharma',
      'Yashasvi Jaiswal',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Hardik Pandya',
      'Rinku Singh',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Arshdeep Singh',
    ],
    bowlers: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
  },
  Australia: {
    batters: [
      'Travis Head',
      'David Warner',
      'Mitchell Marsh',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Matthew Wade',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlers: ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Marcus Stoinis'],
  },
  'Royal Challengers': {
    batters: [
      'Virat Kohli',
      'Faf du Plessis',
      'Rajat Patidar',
      'Glenn Maxwell',
      'Dinesh Karthik',
      'Mahipal Lomror',
      'Cameron Green',
      'Swapnil Singh',
      'Mohammed Siraj',
      'Yash Dayal',
      'Lockie Ferguson',
    ],
    bowlers: ['Mohammed Siraj', 'Yash Dayal', 'Lockie Ferguson', 'Cameron Green', 'Glenn Maxwell'],
  },
  'Chennai Super Kings': {
    batters: [
      'Ruturaj Gaikwad',
      'Rachin Ravindra',
      'Ajinkya Rahane',
      'Shivam Dube',
      'Ravindra Jadeja',
      'MS Dhoni',
      'Moeen Ali',
      'Mitchell Santner',
      'Shardul Thakur',
      'Deepak Chahar',
      'Matheesha Pathirana',
    ],
    bowlers: ['Deepak Chahar', 'Matheesha Pathirana', 'Shardul Thakur', 'Ravindra Jadeja', 'Mitchell Santner'],
  },
};

function getSquad(teamName) {
  return TEAMS[teamName] || TEAMS.India;
}

function pickRandomOutcome() {
  const r = Math.random();
  if (r < 0.04) return { runs: 0, extras: 1, extraType: 'wide', isLegal: false, isWicket: false };
  if (r < 0.06) return { runs: 0, extras: 1, extraType: 'noball', isLegal: false, isWicket: false };
  if (r < 0.07) return { runs: 4, extras: 1, extraType: 'noball', isLegal: false, isWicket: false };
  if (r < 0.13) {
    const types = ['caught', 'bowled', 'lbw', 'caught behind'];
    return {
      runs: 0,
      extras: 0,
      extraType: null,
      isLegal: true,
      isWicket: true,
      wicketType: types[Math.floor(Math.random() * types.length)],
    };
  }
  if (r < 0.36) return { runs: 0, extras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.66) return { runs: 1, extras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.77) return { runs: 2, extras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.79) return { runs: 3, extras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.92) return { runs: 4, extras: 0, extraType: null, isLegal: true, isWicket: false };
  return { runs: 6, extras: 0, extraType: null, isLegal: true, isWicket: false };
}

export function scorePredictionsForOver(matchId, innings, overNumber, actualRuns) {
  const db = getDb();
  const pending = db
    .prepare(
      'SELECT id, bucket FROM predictions WHERE match_id = ? AND innings = ? AND over_number = ? AND scored = 0'
    )
    .all(matchId, innings, overNumber);

  if (pending.length === 0) return false;

  const updateStmt = db.prepare(
    'UPDATE predictions SET actual_runs = ?, points_awarded = ?, scored = 1 WHERE id = ?'
  );
  for (const row of pending) {
    const pts = calculatePredictionPoints(row.bucket, actualRuns);
    updateStmt.run(actualRuns, pts, row.id);
  }
  return true;
}

export class MatchSimulator {
  constructor(wsHub) {
    this.wsHub = wsHub;
    this.timers = new Map();
    this.states = new Map();
  }

  _deriveStateFromDb(match) {
    const cycleBalls = getCurrentCycleBalls(match.id);
    const sc = computeScorecard(cycleBalls, match);
    const oversLimit = Number(match.overs_limit || 20);
    const maxLegal = oversLimit * 6;

    let innings = sc.currentInnings;
    if (innings === 1 && (sc.innings1.wickets >= 10 || sc.innings1.legalBalls >= maxLegal)) {
      innings = 2;
    }

    const active = innings === 2 ? sc.innings2 : sc.innings1;
    const batSquad = getSquad(active.battingTeam);
    const bowlSquad = getSquad(active.bowlingTeam);

    const outSet = new Set(active.batters.filter((b) => b.out).map((b) => b.name));
    let striker = active.currentBatter;
    let nonStriker = active.currentNonStriker;

    if (!striker || outSet.has(striker)) {
      striker = batSquad.batters.find((n) => !outSet.has(n) && n !== nonStriker) || batSquad.batters[0];
    }
    if (!nonStriker || outSet.has(nonStriker) || nonStriker === striker) {
      nonStriker = batSquad.batters.find((n) => !outSet.has(n) && n !== striker) || batSquad.batters[1];
    }

    // Rotate strike if last ball in DB had odd bat runs or completed an over
    const lastInInnings = [...cycleBalls].reverse().find((b) => Number(b.innings) === innings);
    if (lastInInnings && active.legalBalls > 0) {
      const overJustCompleted = Boolean(lastInInnings.is_legal) && active.legalBalls % 6 === 0;
      const oddRuns = Number(lastInInnings.runs || 0) % 2 === 1;
      if (oddRuns) [striker, nonStriker] = [nonStriker, striker];
      if (overJustCompleted) [striker, nonStriker] = [nonStriker, striker];
    }

    const overNumber = Math.floor(active.legalBalls / 6);
    const bowler = bowlSquad.bowlers[overNumber % bowlSquad.bowlers.length];
    const nextBatterIdx = Math.max(2, active.batters.length);

    return {
      innings,
      striker,
      nonStriker,
      bowler,
      nextBatterIdx,
    };
  }

  /**
   * Generates & persists ONE delivery, broadcasts immediately over WS,
   * scores completed over predictions, and dispatches async non-blocking AI commentary.
   */
  stepMatch(matchId, override = null) {
    let match = getMatch(matchId);
    if (!match) return null;

    const cycleBallsBefore = getCurrentCycleBalls(matchId);
    const scBefore = computeScorecard(cycleBallsBefore, match);
    const maxLegal = Number(match.overs_limit || 20) * 6;

    // Loop seamlessly if the match has concluded
    const inn2Won = scBefore.currentInnings === 2 && scBefore.target !== null && scBefore.innings2.runs >= scBefore.target;
    const inn2Done =
      scBefore.currentInnings === 2 && (scBefore.innings2.wickets >= 10 || scBefore.innings2.legalBalls >= maxLegal);

    if ((inn2Won || inn2Done) && !override) {
      match = bumpMatchCycle(matchId);
      this.states.delete(matchId);
    }

    const state = this._deriveStateFromDb(match);
    const latestCycleBalls = getCurrentCycleBalls(matchId);
    const scNow = computeScorecard(latestCycleBalls, match);
    const active = state.innings === 2 ? scNow.innings2 : scNow.innings1;
    const batSquad = getSquad(active.battingTeam);

    const overNumber = Math.floor(active.legalBalls / 6);
    const outcome = override
      ? {
          runs: Number(override.runs ?? 0),
          extras: Number(override.extras ?? 0),
          extraType: override.extraType || null,
          isLegal: override.isLegal !== undefined ? Boolean(override.isLegal) : !['wide', 'noball'].includes(override.extraType),
          isWicket: Boolean(override.isWicket),
          wicketType: override.wicketType || (override.isWicket ? 'caught' : null),
        }
      : pickRandomOutcome();

    const legalSoFarInOver = active.legalBalls % 6;
    const ballInOver = outcome.isLegal ? legalSoFarInOver + 1 : legalSoFarInOver;

    const batter = override?.batter || state.striker;
    const nonStriker = override?.nonStriker || state.nonStriker;
    const bowler = override?.bowler || state.bowler;
    const dismissedBatter = outcome.isWicket ? override?.dismissedBatter || batter : null;

    // Instant template commentary so live feed is NEVER blocked waiting for LLM
    const instantComment = buildTemplateCommentary({
      seq: Number(match.current_seq || 0) + 1,
      batter,
      bowler,
      runs: outcome.runs,
      extras: outcome.extras,
      extraType: outcome.extraType,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
      dismissedBatter,
    });

    const savedBall = insertBall({
      matchId,
      innings: state.innings,
      overNumber,
      ballInOver,
      isLegal: outcome.isLegal,
      runs: outcome.runs,
      extras: outcome.extras,
      extraType: outcome.extraType,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
      dismissedBatter,
      batter,
      nonStriker,
      bowler,
      commentary: instantComment,
      commentarySource: 'grounded',
      eventTime: new Date().toISOString(),
    });

    // Recompute exact scorecard from DB rows
    const updatedCycleBalls = getCurrentCycleBalls(matchId);
    const updatedScorecard = computeScorecard(updatedCycleBalls, match);

    // Notify connected clients immediately (<10ms!)
    const ballMsg = formatBallMessage(savedBall);
    this.wsHub.publish(matchId, {
      ...ballMsg,
      scorecard: updatedScorecard,
    });

    // Notify when a new over begins (locks predictions for that over)
    if (outcome.isLegal && legalSoFarInOver === 0) {
      this.wsHub.publish(matchId, {
        type: 'prediction_locked',
        matchId,
        innings: state.innings,
        over: overNumber,
      });
    }

    // Score predictions if this ball completed an over
    if (outcome.isLegal && ballInOver === 6) {
      const completedOverData =
        updatedScorecard.activeInnings.oversList.find((o) => o.over === overNumber) || null;
      if (completedOverData) {
        const updated = scorePredictionsForOver(matchId, state.innings, overNumber, completedOverData.runs);
        this.wsHub.publish(matchId, {
          type: 'over_complete',
          matchId,
          innings: state.innings,
          over: overNumber,
          runs: completedOverData.runs,
          bucket: getPredictionBucket(completedOverData.runs),
        });
        if (updated) {
          this.wsHub.publish(matchId, {
            type: 'leaderboard',
            matchId,
            leaderboard: getLeaderboard(matchId),
          });
        }
      }
    }

    // Trigger G2 innings summary if an innings just concluded
    const newActive = state.innings === 2 ? updatedScorecard.innings2 : updatedScorecard.innings1;
    const inningsEnded =
      newActive.wickets >= 10 ||
      newActive.legalBalls >= maxLegal ||
      (state.innings === 2 && updatedScorecard.target !== null && newActive.runs >= updatedScorecard.target);

    if (inningsEnded) {
      const currentCycle = match.cycle_number;
      generateInningsSummary(newActive)
        .then((res) => {
          const saved = saveInningsSummary(matchId, state.innings, currentCycle, res.summary, res.highlights, res.source);
          this.wsHub.publish(matchId, {
            type: 'innings_summary',
            matchId,
            summary: saved,
          });
        })
        .catch(() => {});
    }

    // Non-blocking async LLM commentary upgrade (if LLM API key is configured)
    generateAiCommentary(savedBall, updatedScorecard)
      .then((res) => {
        if (res && res.commentary && res.source !== 'grounded') {
          updateBallCommentary(matchId, savedBall.seq, res.commentary, res.source);
          this.wsHub.publish(matchId, {
            type: 'commentary',
            matchId,
            seq: Number(savedBall.seq),
            commentary: res.commentary,
            source: res.source,
          });
        }
      })
      .catch(() => {});

    // Keep unused reference clean for next batter logic
    void batSquad;

    return { ball: ballMsg, scorecard: updatedScorecard };
  }

  startMatch(matchId, intervalMs = 2500) {
    if (this.timers.has(matchId)) return;

    // Seed a quick opening burst if brand new so first screen immediately feels alive
    const existing = getCurrentCycleBalls(matchId);
    if (existing.length === 0) {
      for (let i = 0; i < 6; i++) {
        this.stepMatch(matchId);
      }
    }

    const timer = setInterval(() => {
      try {
        this.stepMatch(matchId);
      } catch (err) {
        console.error(`[Simulator] Error stepping ${matchId}:`, err.message);
      }
    }, intervalMs);

    if (timer.unref) timer.unref();
    this.timers.set(matchId, timer);
    console.log(`[Simulator] Live simulator started for match "${matchId}" (${intervalMs}ms cadence).`);
  }

  stopAll() {
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
  }
}
