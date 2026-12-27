const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
const WS_BASE = (import.meta.env.VITE_WS_BASE || '').replace(/\/$/, '');

export function getStoredAuth() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const userRaw = localStorage.getItem(USER_KEY);
    const user = userRaw ? JSON.parse(userRaw) : null;
    return { token, user };
  } catch {
    return { token: null, user: null };
  }
}

export function setStoredAuth(token, user) {
  if (token && user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }
}

export function saveOfflineScorecard(matchId, payload) {
  try {
    localStorage.setItem(`krikbuzz_offline_${matchId}`, JSON.stringify({ ...payload, savedAt: Date.now() }));
  } catch {
    // ignore storage quota errors
  }
}

export function loadOfflineScorecard(matchId) {
  try {
    const raw = localStorage.getItem(`krikbuzz_offline_${matchId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const authToken = token || getStoredAuth().token;
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function getWsUrl(matchId, sinceSeq = 0) {
  if (WS_BASE) {
    return `${WS_BASE}/ws?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(sinceSeq)}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(sinceSeq)}`;
}
