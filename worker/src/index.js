/**
 * Man Lot Dashboard — Cloudflare Worker
 *
 *   Cron, every 10 min    -> pulls the Apps Script sheet, but ONLY between 10:30 AM and 7:00 PM IST
 *                            (the cron itself only fires then, so off-hours there is no invocation at all).
 *                            Rows are hashed; KV is written only when something actually changed:
 *                              - "data" + "meta"  when the rows' hash changes
 *                              - "meta"           when a pull starts/stops failing, plus one hourly heartbeat
 *                            An unchanged pull costs 1 KV read and 0 writes.
 *   GET  /api/meta        -> { hash, rowCount, changedAt, checkedAt, lastError, ... }  (tiny — the dashboard polls this)
 *   GET  /api/data        -> same fields + data: [...]
 *   POST /api/sync-now    -> pull right now, any hour   (header  Authorization: Bearer <SYNC_TOKEN>)
 *   everything else       -> public/index.html
 *
 * Secret: SYNC_TOKEN   (npx wrangler secret put SYNC_TOKEN)
 */

// Sync window in IST (UTC+5:30), minutes since midnight. 19:00 itself is included so the
// last run of the day is at 7:00 PM sharp. Keep in step with "triggers" in wrangler.jsonc.
const IST_OFFSET_MIN = 330;
const WINDOW_START = 10 * 60 + 30;
const WINDOW_END = 19 * 60;
const TICK_MS = 10 * 60 * 1000;       // cron interval

// An unchanged pull writes nothing, so meta.checkedAt is only refreshed by this heartbeat.
// Between heartbeats the API reports the latest cron tick as "checked" — but only while a
// heartbeat vouches for the cron still running, so a stopped cron shows up as stale data
// within ~70 min instead of being hidden. (5 min of slack: ticks never land exactly 60 min apart.)
const HEARTBEAT_MS = 60 * 60 * 1000;
const HEARTBEAT_SLACK_MS = 5 * 60 * 1000;
const SETTLE_MS = 60 * 1000;          // a tick's pull is finished ~40s after it fires

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: CORS });
    }

    if (url.pathname === '/api/meta') {
      if (request.method !== 'GET') return json({ error: 'GET required' }, 405);
      const meta = await env.LOT_KV.get('meta', 'json');
      if (!meta || !meta.hash) return json({ error: 'No sync has run yet', ...windowInfo(), ...(meta || {}) }, 404);
      return json({ ...meta, checkedAt: reportedCheckedAt(meta), ...windowInfo() });
    }

    if (url.pathname === '/api/data') {
      if (request.method !== 'GET') return json({ error: 'GET required' }, 405);
      const [snap, meta] = await Promise.all([env.LOT_KV.get('data', 'json'), env.LOT_KV.get('meta', 'json')]);
      if (!snap) return json({ error: 'No sync has run yet' }, 404);
      // checkedAt lives in meta (it moves on every successful pull, even when nothing changed)
      return json({ ...snap, checkedAt: (meta && reportedCheckedAt(meta)) || snap.changedAt, ...windowInfo() });
    }

    if (url.pathname === '/api/sync-now') {
      if (request.method !== 'POST') return json({ error: 'POST required' }, 405);
      const secret = (env.SYNC_TOKEN || '').trim();
      const auth = (request.headers.get('Authorization') || '').trim();
      if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return json({ error: 'Wrong token' }, 401);
      const result = await syncFromSheet(env, 'manual');
      return json(result, result.ok ? 200 : 502);
    }

    if (url.pathname.startsWith('/api/')) return json({ error: 'Unknown API' }, 404);
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    // The crons already fire only 10:30–19:00 IST; this guard just keeps a cron edit
    // in wrangler.jsonc from ever pulling the sheet off-hours.
    if (!inSyncWindow(new Date(event.scheduledTime))) return;
    ctx.waitUntil(syncFromSheet(env, 'cron'));
  },
};

/** Pull the sheet, and write to KV only what actually changed. */
async function syncFromSheet(env, source) {
  const meta = (await env.LOT_KV.get('meta', 'json')) || {};
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const olderThanHeartbeat = iso => !iso || nowMs - Date.parse(iso) >= HEARTBEAT_MS - HEARTBEAT_SLACK_MS;

  let rows;
  try {
    const res = await fetch(env.APPS_SCRIPT_URL, {
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; man-lot-dashboard/1.0)' },
      signal: AbortSignal.timeout(120000), // the sheet can take 30–40s to answer
    });
    if (!res.ok) throw new Error('Apps Script HTTP ' + res.status);
    let body;
    try { body = await res.json(); } catch { throw new Error('Apps Script did not return JSON'); }
    const all = Array.isArray(body) ? body : body && body.data;
    if (!Array.isArray(all)) throw new Error('No data array in Apps Script response');
    // Same rule the dashboard uses: a row without a lot number is not a lot
    rows = all.filter(r => r && r['Lot No.'] && String(r['Lot No.']).trim() !== '');
    if (!rows.length) throw new Error('0 valid lot rows — previous data kept');
  } catch (err) {
    const error = String((err && err.message) || err);
    // A failure that is still the same failure is only re-stamped hourly
    const wroteMeta = error !== meta.lastError || olderThanHeartbeat(meta.lastErrorAt);
    if (wroteMeta) {
      await env.LOT_KV.put('meta', JSON.stringify({ ...meta, lastError: error, lastErrorAt: now }));
    }
    return { ok: false, source, error, wroteData: false, wroteMeta };
  }

  const rowsJson = JSON.stringify(rows);
  const hash = await sha256(rowsJson);
  const changed = hash !== meta.hash;
  const changedAt = changed ? now : meta.changedAt;

  // Data first, meta second: a dashboard that sees the new hash in meta must find the new rows.
  if (changed) {
    await env.LOT_KV.put('data',
      `{"hash":"${hash}","rowCount":${rows.length},"changedAt":"${changedAt}","data":${rowsJson}}`);
  }
  const wroteMeta = changed || !!meta.lastError || olderThanHeartbeat(meta.checkedAt);
  const next = wroteMeta
    ? { hash, rowCount: rows.length, changedAt, checkedAt: now, source, lastError: null, lastErrorAt: null }
    : meta;
  if (wroteMeta) await env.LOT_KV.put('meta', JSON.stringify(next));
  return { ok: true, changed, wroteData: changed, wroteMeta, ...next, checkedAt: now };
}

/**
 * The checkedAt the API reports. Unchanged pulls are not written, so when the last recorded
 * outcome was a success, the latest cron tick stands in for it — as long as the stored
 * heartbeat is recent enough to vouch that the cron is still running.
 */
function reportedCheckedAt(meta) {
  if (!meta.checkedAt || meta.lastError) return meta.checkedAt;
  const stored = Date.parse(meta.checkedAt);
  const tick = lastTick(Date.now());
  if (tick > stored && tick - stored <= HEARTBEAT_MS + TICK_MS) return new Date(tick).toISOString();
  return meta.checkedAt;
}

/** The most recent in-window cron tick whose pull has had time to finish (epoch ms). */
function lastTick(nowMs) {
  // IST is UTC+5:30, so UTC 10-minute boundaries are IST 10-minute boundaries too
  let t = Math.floor((nowMs - SETTLE_MS) / TICK_MS) * TICK_MS;
  const m = istMinutes(new Date(t));
  if (m > WINDOW_END) t -= (m - WINDOW_END) * 60000;               // evening: today's 19:00
  else if (m < WINDOW_START) t -= (m + 1440 - WINDOW_END) * 60000; // night/morning: yesterday's 19:00
  return t;
}

function istMinutes(date) {
  return (date.getUTCHours() * 60 + date.getUTCMinutes() + IST_OFFSET_MIN) % 1440;
}
function inSyncWindow(date) {
  const m = istMinutes(date);
  return m >= WINDOW_START && m <= WINDOW_END;
}
function windowInfo() {
  return { syncWindow: { start: '10:30', end: '19:00', tz: 'IST', open: inSyncWindow(new Date()) } };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type',
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
