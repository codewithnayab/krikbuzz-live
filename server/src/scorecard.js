export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'];

export function getPredictionBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function calculatePredictionPoints(predictedBucket, actualRuns) {
  const actualBucket = getPredictionBucket(actualRuns);
  if (predictedBucket === actualBucket) return 10;
  const pIdx = PREDICTION_BUCKETS.indexOf(predictedBucket);
  const aIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (pIdx === -1 || aIdx === -1) return 0;
  return Math.abs(pIdx - aIdx) === 1 ? 3 : 0;
}

export function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function calcRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

function emptyInnings(inningsNumber, battingTeam, bowlingTeam) {
  return {
    innings: inningsNumber,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
    fours: 0,
    sixes: 0,
    batters: {},
    bowlers: {},
    oversSummary: {},
    fallOfWickets: [],
    currentBatter: null,
    currentNonStriker: null,
    currentBowler: null,
    recentBalls: [],
  };
}

function ensureBatter(inn, name) {
  if (!name) return null;
  if (!inn.batters[name]) {
    inn.batters[name] = {
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      out: false,
      dismissal: 'not out',
      order: Object.keys(inn.batters).length + 1,
    };
  }
  return inn.batters[name];
}

function ensureBowler(inn, name) {
  if (!name) return null;
  if (!inn.bowlers[name]) {
    inn.bowlers[name] = {
      name,
      legalBalls: 0,
      overs: '0.0',
      runs: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
      economy: 0,
    };
  }
  return inn.bowlers[name];
}

/**
 * Pure deterministic scorecard aggregator.
 * Computes exact match state strictly from persisted delivery rows.
 */
export function computeScorecard(balls, match) {
  const teamA = match?.team_a || match?.teamA || 'India';
  const teamB = match?.team_b || match?.teamB || 'Australia';
  const oversLimit = Number(match?.overs_limit || match?.oversLimit || 20);

  const inningsMap = {
    1: emptyInnings(1, teamA, teamB),
    2: emptyInnings(2, teamB, teamA),
  };

  let currentInningsNum = 1;
  let lastBall = null;
  let latestOverCompleted = null;

  for (const ball of balls) {
    const innNum = Number(ball.innings || 1);
    if (!inningsMap[innNum]) {
      inningsMap[innNum] = emptyInnings(
        innNum,
        innNum % 2 === 1 ? teamA : teamB,
        innNum % 2 === 1 ? teamB : teamA
      );
    }
    const inn = inningsMap[innNum];
    if (innNum > currentInningsNum) currentInningsNum = innNum;

    const batRuns = Number(ball.runs || 0);
    const extras = Number(ball.extras || 0);
    const totalBallRuns = batRuns + extras;
    const isLegal = Boolean(ball.is_legal ?? ball.isLegal ?? true);
    const isWicket = Boolean(ball.is_wicket ?? ball.isWicket ?? false);
    const extraType = ball.extra_type ?? ball.extraType ?? null;
    const overNum = Number(ball.over_number ?? ball.overNumber ?? Math.floor(inn.legalBalls / 6));

    inn.runs += totalBallRuns;
    if (isLegal) {
      inn.legalBalls += 1;
    }
    if (extras > 0) {
      inn.extras.total += extras;
      if (extraType === 'wide') inn.extras.wides += extras;
      else if (extraType === 'noball') inn.extras.noBalls += extras;
      else if (extraType === 'bye') inn.extras.byes += extras;
      else if (extraType === 'legbye') inn.extras.legByes += extras;
    }
    if (batRuns === 4) inn.fours += 1;
    if (batRuns === 6) inn.sixes += 1;

    const batter = ensureBatter(inn, ball.batter);
    ensureBatter(inn, ball.non_striker ?? ball.nonStriker);
    if (batter) {
      batter.runs += batRuns;
      if (extraType !== 'wide') batter.balls += 1;
      if (batRuns === 4) batter.fours += 1;
      if (batRuns === 6) batter.sixes += 1;
      batter.strikeRate = batter.balls > 0 ? Number(((batter.runs / batter.balls) * 100).toFixed(1)) : 0;
    }

    const bowler = ensureBowler(inn, ball.bowler);
    if (bowler) {
      if (isLegal) bowler.legalBalls += 1;
      const bowlerConceded = extraType === 'bye' || extraType === 'legbye' ? 0 : totalBallRuns;
      bowler.runs += bowlerConceded;
      if (extraType === 'wide') bowler.wides += extras;
      if (extraType === 'noball') bowler.noBalls += extras;
      if (isWicket && ball.wicket_type !== 'run out' && ball.wicketType !== 'run out') {
        bowler.wickets += 1;
      }
      bowler.overs = formatOvers(bowler.legalBalls);
      bowler.economy = calcRunRate(bowler.runs, bowler.legalBalls);
    }

    if (isWicket) {
      inn.wickets += 1;
      const dismissedName = ball.dismissed_batter ?? ball.dismissedBatter ?? ball.batter;
      const dismissed = ensureBatter(inn, dismissedName);
      if (dismissed) {
        dismissed.out = true;
        dismissed.dismissal = `${ball.wicket_type || ball.wicketType || 'caught'} b ${ball.bowler}`;
      }
      inn.fallOfWickets.push({
        wicketNumber: inn.wickets,
        score: inn.runs,
        overs: formatOvers(inn.legalBalls),
        batter: dismissedName,
        bowler: ball.bowler,
        type: ball.wicket_type || ball.wicketType || 'caught',
      });
    }

    if (!inn.oversSummary[overNum]) {
      inn.oversSummary[overNum] = {
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        bowler: ball.bowler,
        balls: [],
      };
    }
    const ov = inn.oversSummary[overNum];
    ov.runs += totalBallRuns;
    if (isWicket) ov.wickets += 1;
    if (isLegal) ov.legalBalls += 1;
    ov.balls.push({
      seq: ball.seq,
      runs: totalBallRuns,
      batRuns,
      extras,
      extraType,
      isWicket,
      isLegal,
      label: formatBallBadge(ball),
    });

    if (isLegal && ov.legalBalls === 6) {
      latestOverCompleted = {
        innings: innNum,
        over: overNum,
        runs: ov.runs,
        wickets: ov.wickets,
        bucket: getPredictionBucket(ov.runs),
      };
    }

    inn.overs = formatOvers(inn.legalBalls);
    inn.runRate = calcRunRate(inn.runs, inn.legalBalls);
    inn.currentBatter = ball.batter;
    inn.currentNonStriker = ball.non_striker ?? ball.nonStriker;
    inn.currentBowler = ball.bowler;
    inn.recentBalls.push({
      seq: ball.seq,
      innings: innNum,
      over: overNum,
      ballInOver: Number(ball.ball_in_over ?? ball.ballInOver ?? 0),
      runs: totalBallRuns,
      isWicket,
      isLegal,
      extraType,
      label: formatBallBadge(ball),
    });
    if (inn.recentBalls.length > 18) inn.recentBalls.shift();

    lastBall = ball;
  }

  const formatInnings = (inn) => {
    const battersList = Object.values(inn.batters).sort((a, b) => a.order - b.order);
    const bowlersList = Object.values(inn.bowlers);
    const oversList = Object.values(inn.oversSummary).sort((a, b) => a.over - b.over);
    const currentOver = oversList.length > 0 ? oversList[oversList.length - 1] : null;
    const completedOvers = oversList.filter((o) => o.legalBalls >= 6);
    const lastCompletedOver = completedOvers.length > 0 ? completedOvers[completedOvers.length - 1] : null;

    return {
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: inn.overs,
      runRate: inn.runRate,
      extras: inn.extras,
      fours: inn.fours,
      sixes: inn.sixes,
      batters: battersList,
      bowlers: bowlersList,
      oversList,
      currentOver,
      lastCompletedOver,
      fallOfWickets: inn.fallOfWickets,
      currentBatter: inn.currentBatter,
      currentNonStriker: inn.currentNonStriker,
      currentBowler: inn.currentBowler,
      recentBalls: inn.recentBalls,
    };
  };

  const inn1 = formatInnings(inningsMap[1]);
  const inn2 = formatInnings(inningsMap[2]);
  const active = currentInningsNum === 2 ? inn2 : inn1;

  const target = currentInningsNum === 2 ? inn1.runs + 1 : null;
  const maxLegalBalls = oversLimit * 6;
  const ballsRemaining = Math.max(0, maxLegalBalls - active.legalBalls);
  const runsNeeded = target !== null ? Math.max(0, target - active.runs) : null;
  const requiredRunRate =
    target !== null && ballsRemaining > 0 && runsNeeded > 0
      ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2))
      : 0;

  let statusText = `${active.battingTeam} batting`;
  if (balls.length === 0) {
    statusText = 'Waiting for first ball';
  } else if (currentInningsNum === 2) {
    if (inn2.runs >= target) {
      statusText = `${inn2.battingTeam} won by ${10 - inn2.wickets} wickets`;
    } else if (inn2.wickets >= 10 || inn2.legalBalls >= maxLegalBalls) {
      if (inn2.runs === inn1.runs) statusText = 'Match Tied';
      else statusText = `${inn1.battingTeam} won by ${inn1.runs - inn2.runs} runs`;
    } else {
      statusText = `${inn2.battingTeam} need ${runsNeeded} off ${ballsRemaining} balls`;
    }
  } else if (inn1.wickets >= 10 || inn1.legalBalls >= maxLegalBalls) {
    statusText = `Innings break — Target ${inn1.runs + 1}`;
  }

  // Determine next predictable over (must NOT have started yet)
  const currentOverIndex = Math.floor(active.legalBalls / 6);
  const nextPredictOver =
    active.legalBalls % 6 === 0 && active.legalBalls === 0 && balls.filter((b) => Number(b.innings) === currentInningsNum).length === 0
      ? 0
      : currentOverIndex + 1;

  return {
    matchId: match?.id || 'demo',
    oversLimit,
    currentInnings: currentInningsNum,
    battingTeam: active.battingTeam,
    bowlingTeam: active.bowlingTeam,
    runs: active.runs,
    wickets: active.wickets,
    legalBalls: active.legalBalls,
    overs: active.overs,
    runRate: active.runRate,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    statusText,
    lastSeq: lastBall ? Number(lastBall.seq) : 0,
    lastBall: lastBall || null,
    latestOverCompleted,
    nextPredictOver: {
      innings: currentInningsNum,
      over: nextPredictOver,
      displayOver: nextPredictOver + 1,
      locked: false,
    },
    innings1: inn1,
    innings2: inn2,
    activeInnings: active,
  };
}

export function formatBallBadge(ball) {
  const isWicket = Boolean(ball.is_wicket ?? ball.isWicket ?? false);
  const extraType = ball.extra_type ?? ball.extraType ?? null;
  const runs = Number(ball.runs || 0);
  const extras = Number(ball.extras || 0);
  if (isWicket) return 'W';
  if (extraType === 'wide') return extras > 1 ? `${extras}WD` : 'WD';
  if (extraType === 'noball') return runs > 0 ? `${runs + extras}NB` : 'NB';
  if (extraType === 'bye') return `${extras}B`;
  if (extraType === 'legbye') return `${extras}LB`;
  return String(runs);
}

/**
 * Builds a strictly grounded facts snapshot for AI commentary & Q&A.
 */
export function buildMatchFacts(scorecard, balls) {
  const active = scorecard.activeInnings;
  const allBatters = [
    ...scorecard.innings1.batters.map((b) => ({ ...b, innings: 1, team: scorecard.innings1.battingTeam })),
    ...scorecard.innings2.batters.map((b) => ({ ...b, innings: 2, team: scorecard.innings2.battingTeam })),
  ];
  const allBowlers = [
    ...scorecard.innings1.bowlers.map((b) => ({ ...b, innings: 1, team: scorecard.innings1.bowlingTeam })),
    ...scorecard.innings2.bowlers.map((b) => ({ ...b, innings: 2, team: scorecard.innings2.bowlingTeam })),
  ];

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topWicketTaker =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
  const lastWicket =
    active.fallOfWickets.length > 0
      ? active.fallOfWickets[active.fallOfWickets.length - 1]
      : scorecard.innings1.fallOfWickets[scorecard.innings1.fallOfWickets.length - 1] || null;

  return {
    totalBallsRecorded: balls.length,
    currentInnings: scorecard.currentInnings,
    battingTeam: scorecard.battingTeam,
    bowlingTeam: scorecard.bowlingTeam,
    score: `${scorecard.runs}/${scorecard.wickets}`,
    runs: scorecard.runs,
    wickets: scorecard.wickets,
    overs: scorecard.overs,
    runRate: scorecard.runRate,
    target: scorecard.target,
    runsNeeded: scorecard.runsNeeded,
    ballsRemaining: scorecard.ballsRemaining,
    requiredRunRate: scorecard.requiredRunRate,
    statusText: scorecard.statusText,
    fours: active.fours,
    sixes: active.sixes,
    extras: active.extras,
    topScorer,
    topWicketTaker: topWicketTaker && topWicketTaker.wickets > 0 ? topWicketTaker : null,
    lastWicket,
    lastCompletedOver: active.lastCompletedOver,
    currentOver: active.currentOver,
    batters: allBatters,
    bowlers: allBowlers,
    innings1Summary: {
      team: scorecard.innings1.battingTeam,
      score: `${scorecard.innings1.runs}/${scorecard.innings1.wickets}`,
      overs: scorecard.innings1.overs,
      runRate: scorecard.innings1.runRate,
    },
    innings2Summary:
      scorecard.innings2.legalBalls > 0 || scorecard.innings2.runs > 0
        ? {
            team: scorecard.innings2.battingTeam,
            score: `${scorecard.innings2.runs}/${scorecard.innings2.wickets}`,
            overs: scorecard.innings2.overs,
            runRate: scorecard.innings2.runRate,
          }
        : null,
  };
}
