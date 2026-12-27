import { Sparkles, CircleDot } from 'lucide-react';

function ballPill(ball) {
  if (ball.isWicket) return { text: 'W', cls: 'bg-red-500 text-white' };
  if (ball.extraType === 'wide') return { text: ball.extras > 1 ? `${ball.extras}WD` : 'WD', cls: 'bg-sky-500/20 text-sky-300 border border-sky-400/40' };
  if (ball.extraType === 'noball') return { text: ball.runs > 0 ? `${ball.runs + ball.extras}NB` : 'NB', cls: 'bg-sky-500/20 text-sky-300 border border-sky-400/40' };
  if (ball.runs === 6) return { text: '6', cls: 'bg-amber-400 text-slate-950' };
  if (ball.runs === 4) return { text: '4', cls: 'bg-emerald-500 text-slate-950' };
  if (ball.runs === 0) return { text: '•', cls: 'bg-slate-800 text-slate-400' };
  return { text: String(ball.runs), cls: 'bg-slate-700 text-slate-100' };
}

export default function CommentaryFeed({ balls, inningsSummaries = [] }) {
  const ordered = [...balls].sort((a, b) => b.seq - a.seq);

  return (
    <div className="space-y-3">
      {/* G2 Innings summaries banner */}
      {inningsSummaries.map((sum) => (
        <div
          key={`${sum.innings}-${sum.cycleNumber}`}
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4"
        >
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300 mb-1.5">
            <Sparkles className="w-3.5 h-3.5" /> AI Innings {sum.innings} Summary
          </div>
          <p className="text-sm text-slate-100 font-medium mb-2">{sum.summary}</p>
          <ul className="space-y-1">
            {(sum.highlights || []).map((h, i) => (
              <li key={i} className="text-xs text-slate-300 flex items-start gap-2">
                <span className="text-amber-400 mt-0.5">•</span>
                <span>{h}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {ordered.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-10 text-center">
          <CircleDot className="w-8 h-8 text-slate-600 mx-auto mb-2" />
          <p className="text-sm text-slate-400">Waiting for the next delivery…</p>
        </div>
      ) : (
        <div className="space-y-2" role="feed" aria-label="Ball by ball commentary">
          {ordered.map((ball, idx) => {
            const pill = ballPill(ball);
            return (
              <article
                key={ball.seq}
                className={`rounded-xl border border-slate-800/80 bg-slate-900/70 p-3.5 flex items-start gap-3 hover:border-slate-700 transition-colors ${
                  idx === 0 ? 'animate-ball-in ring-1 ring-emerald-500/20' : ''
                }`}
              >
                <div className="flex flex-col items-center shrink-0 w-12">
                  <span
                    className={`inline-flex items-center justify-center w-9 h-9 rounded-full text-xs font-bold font-mono-score ${pill.cls}`}
                  >
                    {pill.text}
                  </span>
                  <span className="mt-1 text-[10px] font-mono-score text-slate-500">
                    {ball.over}.{ball.ballInOver}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <span className="text-xs font-semibold text-slate-200">
                      {ball.bowler} to {ball.batter}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                      <Sparkles className="w-2.5 h-2.5 text-emerald-400" />
                      {ball.commentarySource || 'grounded'}
                    </span>
                  </div>
                  <p className="text-sm text-slate-300 leading-relaxed">{ball.commentary}</p>
                  <div className="mt-1.5 flex items-center gap-3 text-[10px] text-slate-500 font-mono-score">
                    <span>SEQ #{ball.seq}</span>
                    <span>Inn {ball.innings}</span>
                    {!ball.isLegal && <span className="text-sky-400 uppercase">{ball.extraType}</span>}
                    {ball.isWicket && <span className="text-red-400 uppercase font-semibold">WICKET</span>}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
