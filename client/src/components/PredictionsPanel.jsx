import { useState } from 'react';
import { Target, Trophy, Lock, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiRequest } from '../api';

const BUCKETS = [
  { id: '0-5', label: '0–5', desc: 'Tight over' },
  { id: '6-10', label: '6–10', desc: 'Steady flow' },
  { id: '11+', label: '11+', desc: 'Big over' },
];

export default function PredictionsPanel({
  matchId,
  scorecard,
  user,
  leaderboard,
  myPredictions,
  onPredictionSubmitted,
  onOpenAuth,
}) {
  const [selectedBucket, setSelectedBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const nextOver = scorecard?.nextPredictOver;
  const alreadyPredicted = nextOver
    ? myPredictions.some((p) => p.innings === nextOver.innings && p.over === nextOver.over)
    : false;

  async function handleSubmit() {
    if (!user) {
      onOpenAuth();
      return;
    }
    if (!nextOver) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        body: {
          innings: nextOver.innings,
          over: nextOver.over,
          bucket: selectedBucket,
        },
      });
      setFeedback({ type: 'ok', text: `Locked in "${selectedBucket}" for Over ${nextOver.displayOver}!` });
      onPredictionSubmitted?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Predict Next Over Card */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Target className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-bold text-white">Predict Next Over</h3>
          </div>
          {nextOver && (
            <span className="text-[11px] font-mono-score px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
              Inn {nextOver.innings} · Over {nextOver.displayOver}
            </span>
          )}
        </div>

        <p className="text-xs text-slate-400 mb-3">
          Exact bucket: <strong className="text-emerald-400">+10 pts</strong> · Adjacent bucket:{' '}
          <strong className="text-amber-300">+3 pts</strong>. Locks as soon as the over begins.
        </p>

        {alreadyPredicted ? (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            Prediction submitted for Over {nextOver?.displayOver}. Wait for the over to finish to see points!
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 mb-3">
              {BUCKETS.map((b) => {
                const active = selectedBucket === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSelectedBucket(b.id)}
                    className={`rounded-xl border p-2.5 text-center transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                      active
                        ? 'border-emerald-400 bg-emerald-500/15 text-white shadow-inner'
                        : 'border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="font-mono-score text-sm font-bold">{b.label}</div>
                    <div className="text-[10px] text-slate-400">{b.desc}</div>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || !nextOver}
              className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs py-2.5 transition-colors cursor-pointer flex items-center justify-center gap-1.5"
            >
              {user ? (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  {submitting ? 'Submitting…' : `Lock Prediction (${selectedBucket})`}
                </>
              ) : (
                'Sign in to Predict'
              )}
            </button>
          </>
        )}

        {feedback && (
          <div
            className={`mt-3 rounded-lg p-2.5 text-xs flex items-center gap-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30'
                : 'bg-red-500/10 text-red-300 border border-red-500/30'
            }`}
          >
            {feedback.type === 'ok' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
            {feedback.text}
          </div>
        )}
      </div>

      {/* Live Leaderboard */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/75 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-bold text-white">Live Leaderboard</h3>
          </div>
          <span className="text-[11px] text-slate-400">{leaderboard.length} fans</span>
        </div>

        {leaderboard.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No predictions yet. Be the first to call the next over!
          </div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {leaderboard.map((entry) => (
              <div
                key={entry.userId}
                className={`px-4 py-2.5 flex items-center justify-between text-xs ${
                  user?.id === entry.userId ? 'bg-emerald-500/10' : ''
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`w-6 h-6 rounded-full inline-flex items-center justify-center font-mono-score font-bold text-[11px] shrink-0 ${
                      entry.rank === 1
                        ? 'bg-amber-400 text-slate-950'
                        : entry.rank === 2
                          ? 'bg-slate-300 text-slate-950'
                          : entry.rank === 3
                            ? 'bg-amber-700 text-amber-100'
                            : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {entry.rank}
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate">
                      {entry.name} {user?.id === entry.userId && <span className="text-emerald-400">(you)</span>}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {entry.exactHits} exact · {entry.nearHits} close · {entry.totalPredictions} picks
                    </div>
                  </div>
                </div>
                <span className="font-mono-score text-sm font-bold text-amber-300 shrink-0">
                  {entry.points} pts
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* My Recent Predictions */}
      {user && myPredictions.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
            Your Recent Predictions
          </h4>
          <div className="space-y-1.5">
            {myPredictions.slice(0, 6).map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between text-xs rounded-lg bg-slate-950/60 px-3 py-1.5 border border-slate-800/70"
              >
                <span className="text-slate-300 font-mono-score">
                  Inn {p.innings} · Ov {p.over + 1} · <strong>{p.bucket}</strong>
                </span>
                {p.scored ? (
                  <span
                    className={`font-mono-score font-bold ${
                      p.pointsAwarded === 10
                        ? 'text-emerald-400'
                        : p.pointsAwarded === 3
                          ? 'text-amber-300'
                          : 'text-slate-500'
                    }`}
                  >
                    {p.actualRuns} runs (+{p.pointsAwarded})
                  </span>
                ) : (
                  <span className="text-[11px] text-sky-400">Pending</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
