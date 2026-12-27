import { config } from './config.js';
import { buildMatchFacts } from './scorecard.js';

function activeProvider() {
  if (config.geminiApiKey) return 'gemini';
  if (config.groqApiKey) return 'groq';
  if (config.openrouterApiKey) return 'openrouter';
  return 'grounded-local';
}

export function getAiStatus() {
  return {
    provider: activeProvider(),
    llmConfigured: activeProvider() !== 'grounded-local',
  };
}

async function callLLM(systemPrompt, userPrompt, { maxTokens = 180, temperature = 0.2, timeoutMs = 4500 } = {}) {
  const provider = activeProvider();
  if (provider === 'grounded-local') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent?key=${config.geminiApiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ parts: [{ text: userPrompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }

    const endpoint =
      provider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';
    const apiKey = provider === 'groq' ? config.groqApiKey : config.openrouterApiKey;
    const model = provider === 'groq' ? config.groqModel : config.openrouterModel;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------------------------------------------------- */
/* Fast grounded commentary (instant template + optional async LLM upgrade)   */
/* -------------------------------------------------------------------------- */

const FOUR_LINES = [
  (b) => `${b.bowler} to ${b.batter} — FOUR! Timed through the covers with crisp authority.`,
  (b) => `${b.bowler} to ${b.batter} — FOUR! Punched past mid-off and it races to the rope.`,
  (b) => `${b.bowler} to ${b.batter} — FOUR! Pulled hard through square leg, no chance for the fielder.`,
];

const SIX_LINES = [
  (b) => `${b.bowler} to ${b.batter} — SIX! Launched cleanly over long-on, massive hit.`,
  (b) => `${b.bowler} to ${b.batter} — SIX! Right out of the middle, sails into the stands.`,
  (b) => `${b.bowler} to ${b.batter} — SIX! High and handsome over deep mid-wicket.`,
];

const DOT_LINES = [
  (b) => `${b.bowler} to ${b.batter} — Dot ball. Good length, defended solidly back down the pitch.`,
  (b) => `${b.bowler} to ${b.batter} — No run. Tight line outside off, straight to the fielder.`,
  (b) => `${b.bowler} to ${b.batter} — Dot ball. Beats the edge with subtle movement.`,
];

const SINGLE_LINES = [
  (b) => `${b.bowler} to ${b.batter} — 1 run. Worked into the gap at mid-on for a quick single.`,
  (b) => `${b.bowler} to ${b.batter} — 1 run. Guided down to third man to rotate the strike.`,
  (b) => `${b.bowler} to ${b.batter} — 1 run. Nudged off the pads behind square.`,
];

const WICKET_LINES = [
  (b) => `OUT! ${b.bowler} strikes — ${b.dismissedBatter || b.batter} is dismissed (${b.wicketType || 'caught'}). Huge moment!`,
  (b) => `WICKET! ${b.bowler} breaks through! ${b.dismissedBatter || b.batter} departs (${b.wicketType || 'bowled'}).`,
];

function pickVariant(list, seed) {
  return list[Math.abs(seed) % list.length];
}

export function buildTemplateCommentary(ball) {
  const b = {
    seq: Number(ball.seq || 0),
    batter: ball.batter,
    bowler: ball.bowler,
    runs: Number(ball.runs || 0),
    extras: Number(ball.extras || 0),
    extraType: ball.extra_type ?? ball.extraType ?? null,
    isWicket: Boolean(ball.is_wicket ?? ball.isWicket ?? false),
    wicketType: ball.wicket_type ?? ball.wicketType ?? null,
    dismissedBatter: ball.dismissed_batter ?? ball.dismissedBatter ?? ball.batter,
  };

  if (b.isWicket) return pickVariant(WICKET_LINES, b.seq)(b);
  if (b.extraType === 'wide') return `${b.bowler} to ${b.batter} — Wide! ${b.extras} extra run${b.extras > 1 ? 's' : ''} added.`;
  if (b.extraType === 'noball') {
    return `${b.bowler} to ${b.batter} — No-ball! ${b.runs > 0 ? `${b.runs} off the bat plus ` : ''}${b.extras} extra.`;
  }
  if (b.extraType === 'bye') return `${b.bowler} to ${b.batter} — ${b.extras} bye${b.extras > 1 ? 's' : ''} sneaked past the keeper.`;
  if (b.extraType === 'legbye') return `${b.bowler} to ${b.batter} — ${b.extras} leg-bye${b.extras > 1 ? 's' : ''} deflected off the pad.`;
  if (b.runs === 6) return pickVariant(SIX_LINES, b.seq)(b);
  if (b.runs === 4) return pickVariant(FOUR_LINES, b.seq)(b);
  if (b.runs === 0) return pickVariant(DOT_LINES, b.seq)(b);
  if (b.runs === 1) return pickVariant(SINGLE_LINES, b.seq)(b);
  if (b.runs === 2) return `${b.bowler} to ${b.batter} — 2 runs. Driven into the deep, sharp running between the wickets.`;
  if (b.runs === 3) return `${b.bowler} to ${b.batter} — 3 runs. Great placement in the outfield, back for the third.`;
  return `${b.bowler} to ${b.batter} — ${b.runs} runs.`;
}

export async function generateAiCommentary(ball, scorecard) {
  const provider = activeProvider();
  if (provider === 'grounded-local') {
    return { commentary: buildTemplateCommentary(ball), source: 'grounded' };
  }

  const fact = {
    over: `${ball.over_number ?? ball.overNumber}.${ball.ball_in_over ?? ball.ballInOver}`,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: Number(ball.runs || 0),
    extras: Number(ball.extras || 0),
    extraType: ball.extra_type ?? ball.extraType ?? null,
    isWicket: Boolean(ball.is_wicket ?? ball.isWicket ?? false),
    wicketType: ball.wicket_type ?? ball.wicketType ?? null,
    teamScore: `${scorecard.runs}/${scorecard.wickets} (${scorecard.overs} ov)`,
  };

  const sys =
    'You are a crisp cricket commentator. Write EXACTLY ONE energetic sentence of commentary using ONLY the JSON ball facts provided. Never invent shots, fielding positions not implied, player stats, or numbers not in the JSON.';
  const llmText = await callLLM(sys, JSON.stringify(fact), { maxTokens: 70, temperature: 0.4, timeoutMs: 3500 });

  if (llmText && llmText.length > 8 && llmText.length < 240) {
    return { commentary: llmText.replace(/\s+/g, ' ').replace(/^"|"$/g, ''), source: provider };
  }
  return { commentary: buildTemplateCommentary(ball), source: 'grounded' };
}

/* -------------------------------------------------------------------------- */
/* AI Moderation for fan chat (blocks abuse with HTTP 422)                    */
/* -------------------------------------------------------------------------- */

const BLOCKED_PATTERNS = [
  /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|motherfucker|mf|stfu|slut|whore)\b/i,
  /\b(idiot|moron|stupid|dumbass|loser|trash\s+human|kill\s+yourself|kys|die)\b/i,
  /\b(nigger|faggot|retard|rape|terrorist|scammer)\b/i,
  /\b(hate\s+all|go\s+back\s+to|burn\s+them)\b/i,
  /\b(bc|mc|bhenchod|madarchod|chutiya|harami|kutta|kamina|gandu)\b/i,
  /(https?:\/\/\S+){2,}/i,
];

export async function moderateChatMessage(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) {
    return { allowed: false, reason: 'Message cannot be empty.' };
  }
  if (cleaned.length > 400) {
    return { allowed: false, reason: 'Message exceeds 400 character limit.' };
  }

  for (const regex of BLOCKED_PATTERNS) {
    if (regex.test(cleaned)) {
      return {
        allowed: false,
        reason: 'Message flagged by AI moderation for abusive or harmful language.',
        source: 'policy-filter',
      };
    }
  }

  // Excessive shouting / spam repetition check
  if (/(.)\1{9,}/.test(cleaned)) {
    return {
      allowed: false,
      reason: 'Message flagged as spam (repeated characters).',
      source: 'policy-filter',
    };
  }

  // Optional LLM moderation check for subtle toxicity
  const provider = activeProvider();
  if (provider !== 'grounded-local') {
    const sys =
      'You are a sports chat safety moderator. Classify whether the message contains harassment, hate speech, threats, severe profanity, or spam. Reply strictly with ALLOW or BLOCK: <short reason>.';
    const verdict = await callLLM(sys, cleaned, { maxTokens: 30, temperature: 0, timeoutMs: 2500 });
    if (verdict && /^BLOCK/i.test(verdict)) {
      return {
        allowed: false,
        reason: verdict.replace(/^BLOCK:?\s*/i, '').trim() || 'Blocked by AI moderation.',
        source: provider,
      };
    }
  }

  return { allowed: true };
}

/* -------------------------------------------------------------------------- */
/* Grounded "Ask the match" Q&A (refuses what data cannot answer)             */
/* -------------------------------------------------------------------------- */

const UNANSWERABLE_PATTERNS = [
  /\b(weather|rain|temperature|humidity|wind|forecast|cloud)\b/i,
  /\b(pitch report|dew|toss|umpire|referee|commentator|crowd attendance|stadium capacity|ticket)\b/i,
  /\b(who will win|predict|prediction for the match|odds|bet|betting|fantasy|dream11|win probability)\b/i,
  /\b(girlfriend|wife|age|salary|net worth|birthday|height|instagram|twitter|personal life|injury history)\b/i,
  /\b(world cup 20\d\d|last year|career|ipl 20\d\d|head to head|all[- ]time|history|ranking)\b/i,
  /\b(prime minister|president|stock|crypto|bitcoin|recipe|capital of)\b/i,
];

export function isUnanswerableQuestion(question) {
  return UNANSWERABLE_PATTERNS.some((rx) => rx.test(question));
}

function answerFromFacts(question, facts) {
  const q = question.toLowerCase();

  if (facts.totalBallsRecorded === 0) {
    return {
      answer: "No deliveries have been bowled yet, so I don't have match data to answer that yet.",
      grounded: true,
      refused: true,
      source: 'grounded-db',
    };
  }

  if (isUnanswerableQuestion(q)) {
    return {
      answer:
        "I can only answer questions backed by the live match data stored in Krikbuzz Live (scores, overs, run rate, batters, bowlers, wickets, boundaries, extras, and completed overs). I don't have reliable data for that question.",
      grounded: true,
      refused: true,
      source: 'guardrail',
    };
  }

  // Top scorer
  if (/top scorer|highest scorer|most runs|leading run|best batter|best batsman|who scored the most/.test(q)) {
    if (!facts.topScorer) {
      return { answer: 'No batter stats are available yet.', grounded: true, refused: true, source: 'grounded-db' };
    }
    const b = facts.topScorer;
    return {
      answer: `${b.name} (${b.team}) is the top scorer with ${b.runs} runs off ${b.balls} balls (${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate}).`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Top wicket taker
  if (/top wicket|most wickets|best bowler|leading wicket|who took the most/.test(q)) {
    if (!facts.topWicketTaker) {
      return { answer: 'No wickets have fallen yet in the recorded match data.', grounded: true, refused: false, source: 'grounded-db' };
    }
    const bw = facts.topWicketTaker;
    return {
      answer: `${bw.name} (${bw.team}) is the leading wicket-taker with ${bw.wickets} wicket${bw.wickets > 1 ? 's' : ''} for ${bw.runs} runs in ${bw.overs} overs (ECON ${bw.economy}).`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Last wicket
  if (/last wicket|latest wicket|who got out|recent wicket/.test(q)) {
    if (!facts.lastWicket) {
      return { answer: 'No wickets have fallen so far in this match.', grounded: true, refused: false, source: 'grounded-db' };
    }
    const w = facts.lastWicket;
    return {
      answer: `The last wicket was ${w.batter}, dismissed (${w.type}) by ${w.bowler} at ${w.score}/${w.wicketNumber} (${w.overs} overs).`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Last over
  if (/last over|previous over|recent over/.test(q)) {
    const ov = facts.lastCompletedOver || facts.currentOver;
    if (!ov) {
      return { answer: 'No over data is available yet.', grounded: true, refused: true, source: 'grounded-db' };
    }
    return {
      answer: `Over ${ov.over + 1} (${ov.bowler}) went for ${ov.runs} run${ov.runs === 1 ? '' : 's'} with ${ov.wickets} wicket${ov.wickets === 1 ? '' : 's'} across ${ov.legalBalls} legal balls.`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Run rate / required rate
  if (/required|rrr|need|target/.test(q)) {
    if (facts.target !== null) {
      return {
        answer: `${facts.battingTeam} need ${facts.runsNeeded} runs from ${facts.ballsRemaining} balls to reach the target of ${facts.target} (RRR: ${facts.requiredRunRate}, CRR: ${facts.runRate}).`,
        grounded: true,
        refused: false,
        source: 'grounded-db',
      };
    }
    return {
      answer: `This is the 1st innings, so no target has been set yet. ${facts.battingTeam} are ${facts.score} in ${facts.overs} overs at a run rate of ${facts.runRate}.`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  if (/run rate|crr/.test(q)) {
    return {
      answer: `${facts.battingTeam}'s current run rate is ${facts.runRate} (${facts.score} in ${facts.overs} overs).`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Boundaries / sixes / fours
  if (/six|6s|four|4s|boundar/.test(q)) {
    return {
      answer: `In the current innings, ${facts.battingTeam} have hit ${facts.fours} four${facts.fours === 1 ? '' : 's'} and ${facts.sixes} six${facts.sixes === 1 ? '' : 'es'}.`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Extras
  if (/extra|wide|no.?ball|bye/.test(q)) {
    const e = facts.extras;
    return {
      answer: `Extras in the current innings total ${e.total} (wides: ${e.wides}, no-balls: ${e.noBalls}, byes: ${e.byes}, leg-byes: ${e.legByes}).`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Specific player lookup (batter or bowler)
  const matchedBatter = facts.batters.find((b) => q.includes(b.name.toLowerCase()) || q.includes(b.name.split(' ').pop().toLowerCase()));
  if (matchedBatter) {
    return {
      answer: `${matchedBatter.name} (${matchedBatter.team}) has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate}) and is ${matchedBatter.out ? `out (${matchedBatter.dismissal})` : 'not out'}.`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  const matchedBowler = facts.bowlers.find((b) => q.includes(b.name.toLowerCase()) || q.includes(b.name.split(' ').pop().toLowerCase()));
  if (matchedBowler) {
    return {
      answer: `${matchedBowler.name} (${matchedBowler.team}) has figures of ${matchedBowler.wickets}/${matchedBowler.runs} in ${matchedBowler.overs} overs (ECON ${matchedBowler.economy}).`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Current score / summary / wickets
  if (/score|wicket|over|status|who is batting|who is winning|summary|update/.test(q)) {
    const inn1Line = facts.innings2Summary
      ? ` Innings 1: ${facts.innings1Summary.team} ${facts.innings1Summary.score} (${facts.innings1Summary.overs} ov).`
      : '';
    return {
      answer: `${facts.battingTeam} are ${facts.score} in ${facts.overs} overs (CRR ${facts.runRate}). ${facts.statusText}.${inn1Line}`,
      grounded: true,
      refused: false,
      source: 'grounded-db',
    };
  }

  // Safe refusal for anything unrecognized that might require external knowledge
  return {
    answer:
      "I can't verify that from the stored match data. Try asking about the current score, run rate, top scorer, top wicket-taker, last wicket, last over, boundaries, extras, or a specific player's stats.",
    grounded: true,
    refused: true,
    source: 'guardrail',
  };
}

export async function askTheMatch(question, scorecard, balls) {
  const cleaned = String(question || '').trim();
  if (!cleaned) {
    return { answer: 'Please enter a question about the match.', grounded: true, refused: true, source: 'validation' };
  }

  const facts = buildMatchFacts(scorecard, balls);

  // Hard guardrail check runs BEFORE any LLM call
  if (isUnanswerableQuestion(cleaned)) {
    return answerFromFacts(cleaned, facts);
  }

  const provider = activeProvider();
  if (provider !== 'grounded-local' && facts.totalBallsRecorded > 0) {
    const sys = [
      'You are Krikbuzz AI, a strictly grounded cricket match analyst.',
      'RULES:',
      '1. Answer using ONLY the JSON match data provided below.',
      '2. NEVER invent any number, player, stat, or external fact.',
      '3. If the JSON data cannot answer the question, reply with: "I cannot answer that from the stored match data."',
      '4. Keep the answer concise (1-2 sentences).',
    ].join('\n');

    const llmAnswer = await callLLM(
      sys,
      `Question: ${cleaned}\n\nMatch JSON:\n${JSON.stringify(facts)}`,
      { maxTokens: 140, temperature: 0, timeoutMs: 4500 }
    );

    if (llmAnswer) {
      const refused = /cannot answer|don't have|not available|no data/i.test(llmAnswer);
      return { answer: llmAnswer, grounded: true, refused, source: provider };
    }
  }

  return answerFromFacts(cleaned, facts);
}

/* -------------------------------------------------------------------------- */
/* G2: Innings summary with 3 grounded highlights                             */
/* -------------------------------------------------------------------------- */

export async function generateInningsSummary(inningsData) {
  const topBatter = [...inningsData.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBowler = [...inningsData.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const biggestOver = [...inningsData.oversList].sort((a, b) => b.runs - a.runs)[0];

  const fallbackHighlights = [
    topBatter
      ? `${topBatter.name} led the batting with ${topBatter.runs} off ${topBatter.balls} balls (SR ${topBatter.strikeRate}).`
      : `${inningsData.battingTeam} posted ${inningsData.runs}/${inningsData.wickets} in ${inningsData.overs} overs.`,
    topBowler && topBowler.wickets > 0
      ? `${topBowler.name} topped the bowling chart with ${topBowler.wickets}/${topBowler.runs} (${topBowler.overs} ov, ECON ${topBowler.economy}).`
      : `Team boundary count: ${inningsData.fours} fours and ${inningsData.sixes} sixes.`,
    biggestOver
      ? `Most productive over: Over ${biggestOver.over + 1} (${biggestOver.bowler}) yielded ${biggestOver.runs} runs.`
      : `Run rate finished at ${inningsData.runRate} with ${inningsData.extras.total} extras.`,
  ];

  const fallbackSummary = `${inningsData.battingTeam} finished innings ${inningsData.innings} at ${inningsData.runs}/${inningsData.wickets} in ${inningsData.overs} overs (RR ${inningsData.runRate}).`;

  const provider = activeProvider();
  if (provider === 'grounded-local') {
    return { summary: fallbackSummary, highlights: fallbackHighlights, source: 'grounded-db' };
  }

  const sys =
    'Summarize this cricket innings in 1 sentence followed by EXACTLY 3 bullet highlights starting with "- ". Use ONLY numbers in the provided JSON.';
  const llm = await callLLM(
    sys,
    JSON.stringify({
      innings: inningsData.innings,
      team: inningsData.battingTeam,
      score: `${inningsData.runs}/${inningsData.wickets}`,
      overs: inningsData.overs,
      runRate: inningsData.runRate,
      fours: inningsData.fours,
      sixes: inningsData.sixes,
      topBatter,
      topBowler,
      biggestOver,
    }),
    { maxTokens: 180, temperature: 0.1, timeoutMs: 4500 }
  );

  if (llm) {
    const lines = llm.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const bullets = lines.filter((l) => /^[-*•]/.test(l)).map((l) => l.replace(/^[-*•]\s*/, '')).slice(0, 3);
    const summaryLine = lines.find((l) => !/^[-*•]/.test(l)) || fallbackSummary;
    if (bullets.length === 3) {
      return { summary: summaryLine, highlights: bullets, source: provider };
    }
  }

  return { summary: fallbackSummary, highlights: fallbackHighlights, source: 'grounded-db' };
}
