import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Bell,
  BellOff,
  LogOut,
  User,
  Zap,
  BarChart3,
  Target,
  MessageSquare,
  Sparkles,
  ListChecks,
  Shield,
} from 'lucide-react';
import {
  apiRequest,
  getStoredAuth,
  getWsUrl,
  loadOfflineScorecard,
  saveOfflineScorecard,
  setStoredAuth,
} from './api';
import ScoreboardHero from './components/ScoreboardHero';
import CommentaryFeed from './components/CommentaryFeed';
import ScorecardTab from './components/ScorecardTab';
import PredictionsPanel from './components/PredictionsPanel';
import FanChatPanel from './components/FanChatPanel';
import AskMatchPanel from './components/AskMatchPanel';
import AuthModal from './components/AuthModal';

const MOBILE_TABS = [
  { id: 'feed', label: 'Live', icon: Zap },
  { id: 'scorecard', label: 'Scorecard', icon: BarChart3 },
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask AI', icon: Sparkles },
];

export default function App() {
  const [matches, setMatches] = useState([]);
  const [matchId, setMatchId] = useState('demo');
  const [activeMatch, setActiveMatch] = useState(null);
  const [scorecard, setScorecard] = useState(null);
  const [balls, setBalls] = useState([]);
  const [inningsSummaries, setInningsSummaries] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);

  const [connectionState, setConnectionState] = useState('connecting');
  const [replayedNotice, setReplayedNotice] = useState(null);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [mobileTab, setMobileTab] = useState('feed');
  const [leftTab, setLeftTab] = useState('feed');
  const [rightTab, setRightTab] = useState('predict');

  const [auth, setAuth] = useState(() => getStoredAuth());
  const [authOpen, setAuthOpen] = useState(false);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [simStatus, setSimStatus] = useState(null);

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const alertsRef = useRef(false);

  useEffect(() => {
    alertsRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const fetchLeaderboard = useCallback(async (id, token) => {
    try {
      const data = await apiRequest(`/api/matches/${encodeURIComponent(id)}/leaderboard`, { token });
      setLeaderboard(data.leaderboard || []);
      setMyPredictions(data.myPredictions || []);
    } catch {
      // ignore offline
    }
  }, []);

  const fetchInitialData = useCallback(
    async (id) => {
      try {
        const [matchesRes, ballsRes, chatRes] = await Promise.all([
          apiRequest('/api/matches'),
          apiRequest(`/api/matches/${encodeURIComponent(id)}/balls?since=0`),
          apiRequest(`/api/matches/${encodeURIComponent(id)}/chat`),
        ]);
        const list = matchesRes.matches || [];
        setMatches(list);
        const current = list.find((m) => m.id === id) || list[0];
        if (current) {
          setActiveMatch(current);
          setScorecard(current.scorecard);
          setInningsSummaries(current.inningsSummaries || []);
          saveOfflineScorecard(id, { match: current, scorecard: current.scorecard });
        }
        const loadedBalls = (ballsRes.balls || []).slice(-80);
        setBalls(loadedBalls);
        const maxSeq = loadedBalls.reduce((acc, b) => Math.max(acc, b.seq), current?.currentSeq || 0);
        lastSeqRef.current = maxSeq;
        setChatMessages(chatRes.messages || []);
        fetchLeaderboard(id, auth.token);
      } catch {
        const cached = loadOfflineScorecard(id);
        if (cached) {
          setActiveMatch(cached.match);
          setScorecard(cached.scorecard);
          setIsOffline(true);
        }
      }
    },
    [auth.token, fetchLeaderboard]
  );

  // WebSocket lifecycle with exact reconnect replay (?matchId=&since=<lastSeq>)
  useEffect(() => {
    let cancelled = false;
    lastSeqRef.current = 0;
    setBalls([]);
    setScorecard(null);
    setChatMessages([]);
    setReplayedNotice(null);

    fetchInitialData(matchId);

    function connect(attempt = 0) {
      if (cancelled) return;
      setConnectionState('connecting');

      const ws = new WebSocket(getWsUrl(matchId, lastSeqRef.current));
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        setConnectionState('live');
        setIsOffline(false);
        attempt = 0;
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'snapshot') {
            if (msg.match) setActiveMatch(msg.match);
            if (msg.scorecard) {
              setScorecard(msg.scorecard);
              saveOfflineScorecard(matchId, { match: msg.match, scorecard: msg.scorecard });
            }
            if (msg.inningsSummaries) setInningsSummaries(msg.inningsSummaries);
          } else if (msg.type === 'ball') {
            if (msg.seq > lastSeqRef.current) lastSeqRef.current = msg.seq;
            setBalls((prev) => {
              if (prev.some((b) => b.seq === msg.seq)) return prev;
              const next = [...prev, msg];
              return next.length > 100 ? next.slice(-100) : next;
            });
            if (msg.scorecard) {
              setScorecard(msg.scorecard);
              saveOfflineScorecard(matchId, { match: activeMatch, scorecard: msg.scorecard });
            }
            // Bonus: Browser push notification on wickets
            if (msg.isWicket && alertsRef.current && 'Notification' in window && Notification.permission === 'granted') {
              try {
                new Notification(`WICKET! ${msg.dismissedBatter || msg.batter} out`, {
                  body: msg.commentary,
                  icon: '/icon.svg',
                });
              } catch {
                // ignore notification failure
              }
            }
          } else if (msg.type === 'replay_complete') {
            if (msg.replayedCount > 0) {
              setReplayedNotice(`Synced ${msg.replayedCount} missed ball${msg.replayedCount > 1 ? 's' : ''}`);
              setTimeout(() => setReplayedNotice(null), 5000);
            }
          } else if (msg.type === 'commentary') {
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === msg.seq ? { ...b, commentary: msg.commentary, commentarySource: msg.source } : b
              )
            );
          } else if (msg.type === 'chat' && msg.message) {
            setChatMessages((prev) => {
              if (prev.some((m) => m.id === msg.message.id)) return prev;
              return [...prev.slice(-79), msg.message];
            });
          } else if (msg.type === 'leaderboard' && msg.leaderboard) {
            setLeaderboard(msg.leaderboard);
            fetchLeaderboard(matchId, auth.token);
          } else if (msg.type === 'innings_summary' && msg.summary) {
            setInningsSummaries((prev) => {
              const filtered = prev.filter(
                (s) => !(s.innings === msg.summary.innings && s.cycleNumber === msg.summary.cycleNumber)
              );
              return [...filtered, msg.summary];
            });
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnectionState('reconnecting');
        const delay = Math.min(8000, 1000 * Math.pow(1.6, attempt));
        reconnectTimerRef.current = setTimeout(() => connect(attempt + 1), delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect(0);

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [matchId, fetchInitialData, fetchLeaderboard, auth.token]);

  async function toggleWicketAlerts() {
    if (!('Notification' in window)) return;
    if (alertsEnabled) {
      setAlertsEnabled(false);
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      setAlertsEnabled(true);
    }
  }

  async function handleAdminSimulate(payload) {
    setSimStatus('Sending…');
    try {
      await apiRequest(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
        method: 'POST',
        body: payload,
      });
      setSimStatus('Simulated!');
      setTimeout(() => setSimStatus(null), 2000);
    } catch (err) {
      setSimStatus(err.message);
    }
  }

  function handleLogout() {
    setStoredAuth(null, null);
    setAuth({ token: null, user: null });
    setMyPredictions([]);
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#070B14]/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img src="/icon.svg" alt="Krikbuzz Live logo" className="w-8 h-8 rounded-lg shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold tracking-tight text-white text-base">
                  Krikbuzz<span className="text-emerald-400">Live</span>
                </span>
              </div>
            </div>
          </div>

          {/* Match Selector */}
          <div className="hidden md:flex items-center gap-1.5 bg-slate-900/90 border border-slate-800 rounded-xl p-1">
            {(matches.length > 0 ? matches : [{ id: 'demo', teamAShort: 'IND', teamBShort: 'AUS' }]).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMatchId(m.id)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  matchId === m.id
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800'
                }`}
              >
                {m.teamAShort || m.team_a_short} vs {m.teamBShort || m.team_b_short}
              </button>
            ))}
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleWicketAlerts}
              title={alertsEnabled ? 'Wicket alerts ON' : 'Enable wicket push notifications'}
              aria-label="Toggle wicket alerts"
              className={`p-2 rounded-xl border text-xs transition-colors cursor-pointer ${
                alertsEnabled
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
              }`}
            >
              {alertsEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
            </button>

            {auth.user ? (
              <div className="flex items-center gap-2">
                <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs">
                  <User className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="font-medium text-slate-100 max-w-[110px] truncate">{auth.user.name}</span>
                  {auth.user.role === 'admin' && (
                    <span className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                      Admin
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  title="Sign out"
                  aria-label="Sign out"
                  className="p-2 rounded-xl border border-slate-800 bg-slate-900 text-slate-400 hover:text-red-300 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-4 py-4 pb-24 lg:pb-8 space-y-4">
        {/* Mobile Match Switcher */}
        {matches.length > 1 && (
          <div className="flex md:hidden items-center gap-2 overflow-x-auto pb-1">
            {matches.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMatchId(m.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border shrink-0 cursor-pointer ${
                  matchId === m.id
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-slate-900 text-slate-300 border-slate-800'
                }`}
              >
                {m.teamAShort} vs {m.teamBShort}
              </button>
            ))}
          </div>
        )}

        {/* Scoreboard Hero */}
        <ScoreboardHero
          match={activeMatch}
          scorecard={scorecard}
          connectionState={connectionState}
          replayedNotice={replayedNotice}
          isOffline={isOffline}
        />

        {/* Admin Simulator Strip */}
        {auth.user?.role === 'admin' && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
              <Shield className="w-4 h-4" /> Admin Controls (Simulate Ball)
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { label: '0', payload: { runs: 0 } },
                { label: '1', payload: { runs: 1 } },
                { label: '4!', payload: { runs: 4 } },
                { label: '6!', payload: { runs: 6 } },
                { label: 'Wide', payload: { runs: 0, extras: 1, extraType: 'wide', isLegal: false } },
                { label: 'WICKET', payload: { runs: 0, isWicket: true, wicketType: 'bowled' } },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onClick={() => handleAdminSimulate(btn.payload)}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-amber-400/30 text-xs font-bold text-amber-200 cursor-pointer"
                >
                  {btn.label}
                </button>
              ))}
              {simStatus && <span className="text-[11px] text-emerald-300 ml-1">{simStatus}</span>}
            </div>
          </div>
        )}

        {/* Desktop 2-Column Layout */}
        <div className="hidden lg:grid lg:grid-cols-12 gap-5 items-start">
          {/* Left 7 cols: Commentary / Scorecard */}
          <div className="lg:col-span-7 space-y-3">
            <div className="inline-flex rounded-xl bg-slate-900 border border-slate-800 p-1">
              <button
                type="button"
                onClick={() => setLeftTab('feed')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                  leftTab === 'feed' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Zap className="w-3.5 h-3.5 text-emerald-400" /> Ball-by-Ball
              </button>
              <button
                type="button"
                onClick={() => setLeftTab('scorecard')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                  leftTab === 'scorecard' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <ListChecks className="w-3.5 h-3.5 text-sky-400" /> Full Scorecard
              </button>
            </div>

            {leftTab === 'feed' ? (
              <CommentaryFeed balls={balls} inningsSummaries={inningsSummaries} />
            ) : (
              <ScorecardTab scorecard={scorecard} />
            )}
          </div>

          {/* Right 5 cols: Predictions / Chat / Ask AI */}
          <div className="lg:col-span-5 space-y-3 lg:sticky lg:top-20">
            <div className="grid grid-cols-3 rounded-xl bg-slate-900 border border-slate-800 p-1">
              {[
                { id: 'predict', label: 'Predict', icon: Target },
                { id: 'chat', label: 'Fan Chat', icon: MessageSquare },
                { id: 'ask', label: 'Ask AI', icon: Sparkles },
              ].map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setRightTab(t.id)}
                    className={`py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      rightTab === t.id ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" /> {t.label}
                  </button>
                );
              })}
            </div>

            {rightTab === 'predict' && (
              <PredictionsPanel
                matchId={matchId}
                scorecard={scorecard}
                user={auth.user}
                leaderboard={leaderboard}
                myPredictions={myPredictions}
                onPredictionSubmitted={() => fetchLeaderboard(matchId, auth.token)}
                onOpenAuth={() => setAuthOpen(true)}
              />
            )}
            {rightTab === 'chat' && (
              <FanChatPanel
                matchId={matchId}
                messages={chatMessages}
                user={auth.user}
                onOpenAuth={() => setAuthOpen(true)}
              />
            )}
            {rightTab === 'ask' && <AskMatchPanel matchId={matchId} />}
          </div>
        </div>

        {/* Mobile Active Tab Content */}
        <div className="lg:hidden">
          {mobileTab === 'feed' && <CommentaryFeed balls={balls} inningsSummaries={inningsSummaries} />}
          {mobileTab === 'scorecard' && <ScorecardTab scorecard={scorecard} />}
          {mobileTab === 'predict' && (
            <PredictionsPanel
              matchId={matchId}
              scorecard={scorecard}
              user={auth.user}
              leaderboard={leaderboard}
              myPredictions={myPredictions}
              onPredictionSubmitted={() => fetchLeaderboard(matchId, auth.token)}
              onOpenAuth={() => setAuthOpen(true)}
            />
          )}
          {mobileTab === 'chat' && (
            <FanChatPanel
              matchId={matchId}
              messages={chatMessages}
              user={auth.user}
              onOpenAuth={() => setAuthOpen(true)}
            />
          )}
          {mobileTab === 'ask' && <AskMatchPanel matchId={matchId} />}
        </div>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Primary mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-800 bg-[#070B14]/95 backdrop-blur-md"
      >
        <div className="grid grid-cols-5 h-16">
          {MOBILE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = mobileTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMobileTab(tab.id)}
                className={`flex flex-col items-center justify-center gap-1 text-[10px] font-semibold cursor-pointer ${
                  active ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Auth Modal */}
      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={(user, token) => {
          setAuth({ user, token });
          fetchLeaderboard(matchId, token);
        }}
      />
    </div>
  );
}
