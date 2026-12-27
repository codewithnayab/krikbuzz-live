import { Radio, WifiOff, RefreshCw, Flame, Trophy } from 'lucide-react';

function badgeStyle(ball) {
  if (ball.isWicket) return 'bg-red-500 text-white ring-2 ring-red-400/50';
  if (ball.label === '6') return 'bg-amber-400 text-slate-950 font-extrabold';
  if (ball.label === '4') return 'bg-emerald-500 text-slate-950 font-extrabold';
  if (ball.extraType) return 'bg-sky-500/25 text-sky-300 border border-sky-400/40';
  if (ball.runs === 0) return 'bg-slate-800 text-slate-400 border border-slate-700';
  return 'bg-slate-700/90 text-slate-100';
}

export default function ScoreboardHero({ match, scorecard, connectionState, replayedNotice, isOffline }) {
  if (!scorecard) {
    return (
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 animate-pulse">
        <div className="h-5 w-40 rounded bg-slate-800 mb-4" />
        <div className="h-12 w-56 rounded bg-slate-800 mb-2" />
        <div className="h-4 w-72 rounded bg-slate-800" />
      </section>
    );
  }

  const active = scorecard.activeInnings;
  const currentBatter = active?.batters?.find((b) => b.name === active.currentBatter);
  const nonStriker = active?.batters?.find((b) => b.name === active.currentNonStriker);
  const currentBowler = active?.bowlers?.find((b) => b.name === active.currentBowler);
  const recentBalls = active?.recentBalls?.slice(-10) || [];

  return (
    <section
      aria-label="Live Match Scoreboard"
      className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0F172A] via-[#0B1220] to-[#0A101D] shadow-2xl shadow-black/40"
    >
      {/* Top accent strip */}
      <div className="h-1 w-full bg-gradient-to-r from-emerald-500 via-amber-400 to-emerald-500" />

      <div className="p-4 sm:p-6">
        {/* Status header */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            {isOffline ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-400/30 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                <WifiOff className="w-3.5 h-3.5" /> OFFLINE CACHE
              </span>
            ) : connectionState === 'live' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400 live-dot" /> LIVE
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-400/30 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                <RefreshCw className="w-3 h-3 animate-spin" /> RECONNECTING
              </span>
            )}
            <span className="text-xs font-medium text-slate-400">
              {match?.format || 'T20I'} · {match?.venue}
            </span>
          </div>

          {replayedNotice && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 border border-sky-400/30 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
              <Radio className="w-3 h-3" /> {replayedNotice}
            </span>
          )}
        </div>

        {/* Main Score Row */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-1">
              <span>Innings {scorecard.currentInnings}</span>
              <span className="text-slate-600">•</span>
              <span className="text-slate-300">{scorecard.battingTeam}</span>
              {scorecard.target && (
                <>
                  <span className="text-slate-600">•</span>
                  <span className="text-amber-300 inline-flex items-center gap-1">
                    <Trophy className="w-3 h-3" /> Target {scorecard.target}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-baseline gap-3" aria-live="polite" aria-atomic="true">
              <h1 className="font-mono-score text-4xl sm:text-5xl font-bold tracking-tight text-white">
                {scorecard.runs}/{scorecard.wickets}
              </h1>
              <span className="font-mono-score text-lg sm:text-xl font-semibold text-slate-400">
                ({scorecard.overs} ov)
              </span>
            </div>

            <p className="mt-1.5 text-sm font-medium text-amber-300/95 flex items-center gap-1.5">
              <Flame className="w-4 h-4 text-amber-400 shrink-0" />
              {scorecard.statusText}
            </p>
          </div>

          {/* Rates */}
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2 text-center min-w-[78px]">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">CRR</div>
              <div className="font-mono-score text-lg font-bold text-white">{scorecard.runRate.toFixed(2)}</div>
            </div>
            {scorecard.target !== null && (
              <div className="rounded-xl bg-slate-900/90 border border-amber-500/30 px-3.5 py-2 text-center min-w-[78px]">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">RRR</div>
                <div className="font-mono-score text-lg font-bold text-amber-300">
                  {scorecard.requiredRunRate.toFixed(2)}
                </div>
              </div>
            )}
            <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2 text-center min-w-[78px]">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Seq</div>
              <div className="font-mono-score text-lg font-bold text-emerald-400">#{scorecard.lastSeq}</div>
            </div>
          </div>
        </div>

        {/* Batters & Bowler strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-5">
          <div className="rounded-xl bg-slate-900/60 border border-slate-800/80 px-3.5 py-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white truncate">
                {currentBatter?.name || '—'} <span className="text-emerald-400">*</span>
              </span>
              <span className="font-mono-score text-sm font-bold text-white">
                {currentBatter?.runs ?? 0}
                <span className="text-xs text-slate-400 font-normal"> ({currentBatter?.balls ?? 0})</span>
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
              {currentBatter?.fours ?? 0}×4 · {currentBatter?.sixes ?? 0}×6 · SR {currentBatter?.strikeRate ?? 0}
            </div>
          </div>

          <div className="rounded-xl bg-slate-900/60 border border-slate-800/80 px-3.5 py-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-200 truncate">{nonStriker?.name || '—'}</span>
              <span className="font-mono-score text-sm font-semibold text-slate-200">
                {nonStriker?.runs ?? 0}
                <span className="text-xs text-slate-400 font-normal"> ({nonStriker?.balls ?? 0})</span>
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
              {nonStriker?.fours ?? 0}×4 · {nonStriker?.sixes ?? 0}×6 · SR {nonStriker?.strikeRate ?? 0}
            </div>
          </div>

          <div className="rounded-xl bg-slate-900/60 border border-slate-800/80 px-3.5 py-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-sky-300 truncate">{currentBowler?.name || '—'}</span>
              <span className="font-mono-score text-sm font-bold text-sky-200">
                {currentBowler?.wickets ?? 0}/{currentBowler?.runs ?? 0}
                <span className="text-xs text-slate-400 font-normal"> ({currentBowler?.overs ?? '0.0'})</span>
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
              ECON {currentBowler?.economy ?? 0} · Bowling
            </div>
          </div>
        </div>

        {/* Recent deliveries strip */}
        {recentBalls.length > 0 && (
          <div className="mt-4 pt-3.5 border-t border-slate-800/80 flex items-center gap-2 overflow-x-auto pb-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 shrink-0 mr-1">
              Recent
            </span>
            {recentBalls.map((b) => (
              <span
                key={b.seq}
                title={`Seq #${b.seq} · Over ${b.over + 1}.${b.ballInOver}`}
                className={`inline-flex items-center justify-center min-w-[30px] h-[30px] px-1.5 rounded-full text-xs font-mono-score shrink-0 transition-transform ${badgeStyle(b)}`}
              >
                {b.label}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
