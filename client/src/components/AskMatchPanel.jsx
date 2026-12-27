import { useState, useRef } from 'react';
import { Sparkles, Send, Mic, MicOff, ShieldCheck, AlertTriangle, Volume2 } from 'lucide-react';
import { apiRequest } from '../api';

const QUICK_PROMPTS = [
  'Who is the top scorer?',
  'Who is the top wicket taker?',
  'What is the current run rate?',
  'Summary of the last over?',
  'What is the weather tomorrow?',
];

export default function AskMatchPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const recRef = useRef(null);

  async function submitQuestion(qText) {
    const cleaned = String(qText ?? question).trim();
    if (!cleaned) return;
    setLoading(true);
    setQuestion('');
    try {
      const res = await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
        method: 'POST',
        body: { question: cleaned },
      });
      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random()}`,
          question: cleaned,
          answer: res.answer,
          refused: Boolean(res.refused),
          source: res.source || 'grounded-db',
        },
        ...prev,
      ]);
    } catch (err) {
      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random()}`,
          question: cleaned,
          answer: err.message,
          refused: true,
          source: 'error',
        },
        ...prev,
      ]);
    } finally {
      setLoading(false);
    }
  }

  function toggleVoice() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setHistory((prev) => [
        {
          id: String(Date.now()),
          question: 'Voice Input',
          answer: 'Voice recognition is not supported in this browser. Try Chrome or Edge!',
          refused: true,
          source: 'browser',
        },
        ...prev,
      ]);
      return;
    }

    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }

    const rec = new SpeechRecognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setQuestion(transcript);
      submitQuestion(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  }

  function speakAnswer(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-emerald-400" />
          <h3 className="text-sm font-bold text-white">Ask the Match AI</h3>
        </div>
        <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
          <ShieldCheck className="w-3 h-3" /> Grounded
        </span>
      </div>

      <p className="text-xs text-slate-400">
        Answers strictly from stored ball-by-ball data. Never invents numbers and refuses questions the match data can’t answer.
      </p>

      {/* Quick prompt chips */}
      <div className="flex flex-wrap gap-1.5">
        {QUICK_PROMPTS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => submitQuestion(p)}
            disabled={loading}
            className="text-[11px] rounded-full border border-slate-700 bg-slate-950/60 hover:border-emerald-400/50 hover:text-emerald-300 px-2.5 py-1 text-slate-300 transition-colors cursor-pointer"
          >
            {p}
          </button>
        ))}
      </div>

      {/* Input with Voice Mic */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitQuestion();
        }}
        className="flex items-center gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about score, top scorer, last wicket…"
          aria-label="Ask the match question"
          className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
        />
        <button
          type="button"
          onClick={toggleVoice}
          aria-label={listening ? 'Stop voice input' : 'Ask by voice'}
          title="Voice Ask the Match"
          className={`rounded-xl p-2.5 border transition-colors cursor-pointer ${
            listening
              ? 'bg-red-500/20 border-red-400 text-red-300 animate-pulse'
              : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
          }`}
        >
          {listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
        </button>
        <button
          type="submit"
          disabled={loading}
          aria-label="Ask question"
          className="rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 p-2.5 transition-colors cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>

      {/* Answer feed */}
      <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-0.5">
        {loading && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400 animate-pulse">
            Checking stored match data…
          </div>
        )}
        {history.map((item) => (
          <div
            key={item.id}
            className={`rounded-xl border p-3 ${
              item.refused
                ? 'border-amber-500/30 bg-amber-500/10'
                : 'border-emerald-500/25 bg-emerald-500/5'
            }`}
          >
            <div className="text-[11px] font-semibold text-slate-300 mb-1">Q: {item.question}</div>
            <p className="text-xs text-white leading-relaxed">{item.answer}</p>
            <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
              <span className="inline-flex items-center gap-1">
                {item.refused ? (
                  <>
                    <AlertTriangle className="w-3 h-3 text-amber-400" /> Guardrail refusal
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3 h-3 text-emerald-400" /> Verified · {item.source}
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={() => speakAnswer(item.answer)}
                className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                aria-label="Read answer aloud"
              >
                <Volume2 className="w-3 h-3" /> Read
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
