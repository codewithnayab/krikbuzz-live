function InningsTable({ inn }) {
  if (!inn || (inn.batters.length === 0 && inn.legalBalls === 0)) return null;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
      <div className="px-4 py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-white">
            Innings {inn.innings}: {inn.battingTeam}
          </h3>
          <p className="text-[11px] text-slate-400">
            Extras: {inn.extras.total} (wd {inn.extras.wides}, nb {inn.extras.noBalls}, b {inn.extras.byes}, lb {inn.extras.legByes})
          </p>
        </div>
        <div className="text-right font-mono-score">
          <div className="text-base font-bold text-emerald-400">
            {inn.runs}/{inn.wickets}
          </div>
          <div className="text-[11px] text-slate-400">
            {inn.overs} ov · RR {inn.runRate.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Batting */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-slate-400 border-b border-slate-800/80 bg-slate-950/40">
              <th className="text-left py-2 px-3 font-semibold">Batter</th>
              <th className="text-right py-2 px-2 font-semibold">R</th>
              <th className="text-right py-2 px-2 font-semibold">B</th>
              <th className="text-right py-2 px-2 font-semibold">4s</th>
              <th className="text-right py-2 px-2 font-semibold">6s</th>
              <th className="text-right py-2 px-3 font-semibold">SR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60 tabular-nums">
            {inn.batters.map((b) => (
              <tr key={b.name} className="hover:bg-slate-800/30">
                <td className="py-2 px-3">
                  <div className="font-medium text-slate-100">
                    {b.name} {!b.out && <span className="text-emerald-400">*</span>}
                  </div>
                  <div className="text-[10px] text-slate-500">{b.dismissal}</div>
                </td>
                <td className="py-2 px-2 text-right font-mono-score font-bold text-white">{b.runs}</td>
                <td className="py-2 px-2 text-right font-mono-score text-slate-400">{b.balls}</td>
                <td className="py-2 px-2 text-right font-mono-score text-slate-300">{b.fours}</td>
                <td className="py-2 px-2 text-right font-mono-score text-slate-300">{b.sixes}</td>
                <td className="py-2 px-3 text-right font-mono-score text-slate-300">{b.strikeRate.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Bowling */}
      {inn.bowlers.length > 0 && (
        <div className="overflow-x-auto border-t border-slate-800">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800/80 bg-slate-950/40">
                <th className="text-left py-2 px-3 font-semibold">Bowler</th>
                <th className="text-right py-2 px-2 font-semibold">O</th>
                <th className="text-right py-2 px-2 font-semibold">R</th>
                <th className="text-right py-2 px-2 font-semibold">W</th>
                <th className="text-right py-2 px-3 font-semibold">ECON</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 tabular-nums">
              {inn.bowlers.map((bw) => (
                <tr key={bw.name} className="hover:bg-slate-800/30">
                  <td className="py-2 px-3 font-medium text-sky-200">{bw.name}</td>
                  <td className="py-2 px-2 text-right font-mono-score text-slate-300">{bw.overs}</td>
                  <td className="py-2 px-2 text-right font-mono-score text-slate-300">{bw.runs}</td>
                  <td className="py-2 px-2 text-right font-mono-score font-bold text-white">{bw.wickets}</td>
                  <td className="py-2 px-3 text-right font-mono-score text-slate-300">{bw.economy.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Fall of wickets */}
      {inn.fallOfWickets.length > 0 && (
        <div className="px-3.5 py-2.5 border-t border-slate-800 bg-slate-950/30">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 mb-1">
            Fall of Wickets
          </div>
          <div className="flex flex-wrap gap-1.5">
            {inn.fallOfWickets.map((f) => (
              <span
                key={f.wicketNumber}
                className="text-[11px] rounded bg-slate-800/90 border border-slate-700/70 px-2 py-0.5 text-slate-300 font-mono-score"
              >
                {f.wicketNumber}-{f.score} ({f.batter.split(' ').pop()}, {f.overs})
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function ScorecardTab({ scorecard }) {
  if (!scorecard) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-8 text-center text-sm text-slate-400">
        Loading scorecard…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <InningsTable inn={scorecard.currentInnings === 2 ? scorecard.innings2 : scorecard.innings1} />
      {scorecard.currentInnings === 2 && <InningsTable inn={scorecard.innings1} />}
    </div>
  );
}
