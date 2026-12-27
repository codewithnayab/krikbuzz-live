import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePredictionPoints,
  computeScorecard,
  formatOvers,
  getPredictionBucket,
} from '../server/src/scorecard.js';
import { isUnanswerableQuestion } from '../server/src/ai.js';

test('formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(1), '0.1');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(13), '2.1');
});

test('computeScorecard ignores wides/no-balls in overs count and computes exact run rate', () => {
  const match = { id: 'test', team_a: 'India', team_b: 'Australia', overs_limit: 20 };
  const balls = [
    { seq: 1, innings: 1, over_number: 0, ball_in_over: 1, is_legal: 1, runs: 4, extras: 0, extra_type: null, is_wicket: 0, batter: 'Rohit', non_striker: 'Kohli', bowler: 'Starc' },
    { seq: 2, innings: 1, over_number: 0, ball_in_over: 1, is_legal: 0, runs: 0, extras: 1, extra_type: 'wide', is_wicket: 0, batter: 'Rohit', non_striker: 'Kohli', bowler: 'Starc' },
    { seq: 3, innings: 1, over_number: 0, ball_in_over: 2, is_legal: 1, runs: 6, extras: 0, extra_type: null, is_wicket: 0, batter: 'Rohit', non_striker: 'Kohli', bowler: 'Starc' },
    { seq: 4, innings: 1, over_number: 0, ball_in_over: 3, is_legal: 1, runs: 0, extras: 0, extra_type: null, is_wicket: 1, wicket_type: 'bowled', dismissed_batter: 'Rohit', batter: 'Rohit', non_striker: 'Kohli', bowler: 'Starc' },
  ];

  const sc = computeScorecard(balls, match);
  assert.equal(sc.runs, 11);
  assert.equal(sc.wickets, 1);
  assert.equal(sc.legalBalls, 3);
  assert.equal(sc.overs, '0.3');
  assert.equal(sc.runRate, 22);
  assert.equal(sc.innings1.extras.wides, 1);
  assert.equal(sc.innings1.batters[0].runs, 10);
  assert.equal(sc.innings1.batters[0].balls, 3); // wide not counted as ball faced
  assert.equal(sc.innings1.bowlers[0].wickets, 1);
});

test('prediction bucket scoring awards 10 exact, 3 adjacent, 0 opposite', () => {
  assert.equal(getPredictionBucket(0), '0-5');
  assert.equal(getPredictionBucket(5), '0-5');
  assert.equal(getPredictionBucket(6), '6-10');
  assert.equal(getPredictionBucket(10), '6-10');
  assert.equal(getPredictionBucket(11), '11+');

  assert.equal(calculatePredictionPoints('0-5', 4), 10);
  assert.equal(calculatePredictionPoints('6-10', 4), 3);
  assert.equal(calculatePredictionPoints('11+', 4), 0);
  assert.equal(calculatePredictionPoints('6-10', 14), 3);
  assert.equal(calculatePredictionPoints('11+', 14), 10);
});

test('Ask the Match guardrails block unanswerable off-data questions', () => {
  assert.equal(isUnanswerableQuestion('What is the weather tomorrow?'), true);
  assert.equal(isUnanswerableQuestion('Who will win the match?'), true);
  assert.equal(isUnanswerableQuestion('What is Virat Kohli salary?'), true);
  assert.equal(isUnanswerableQuestion('Who is the top scorer?'), false);
  assert.equal(isUnanswerableQuestion('What is the current run rate?'), false);
});
