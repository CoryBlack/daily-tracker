// ---------- Morning summary notifications ----------
// The phone subscribes to Web Push and saves the subscription in notify.json in the data
// repo. A scheduled GitHub Action there (.github/workflows/morning-summary.yml) reads
// data.json each morning and sends "Call shoe factory and Return books due today, 3 overdue".
//
// notify.json = { hour, timezone, subscriptions: [{ endpoint, keys: { p256dh, auth }, addedAt }] }
// Only this file is written here; data.json and the sync code are untouched.

// Public half of the VAPID key pair; the private half is the VAPID_PRIVATE_KEY Actions
// secret in the data repo. Public by design: it only identifies who may send pushes.
const VAPID_PUBLIC_KEY = 'BLvqMIDQ_97_M6YpKceDBgHw43gvyKMJNe6jBxzl_RgDfdbjFcxHjerKzeFfATaZmm9Vor4wpuvoETl38N2ulVg';
const NOTIFY_PATH = 'notify.json';
const LS_NOTIFY = 'daily-notify'; // { endpoint, hour } for this device, for the Settings UI
const SUMMARY_HOURS = [5, 6, 7, 8, 9, 10, 11]; // the workflow runs mornings only

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function isInstalled() {
  return !!(navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches));
}

function localNotify() {
  try { return JSON.parse(localStorage.getItem(LS_NOTIFY) || 'null'); } catch (e) { return null; }
}

function vapidKeyBytes() {
  const b64 = VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

async function notifyGh(path, init = {}) {
  const s = settings;
  if (!(s.ghUser && s.ghRepo && s.ghToken)) throw new Error('Connect GitHub sync first (above).');
  const url = `https://api.github.com/repos/${encodeURIComponent(s.ghUser)}/${encodeURIComponent(s.ghRepo)}/contents/${path}`;
  const headers = { Authorization: `Bearer ${s.ghToken}`, Accept: 'application/vnd.github+json' };
  if (init.body) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(url + (init.method ? '' : `?ref=${encodeURIComponent(s.ghBranch || 'main')}&_=${Date.now()}`), { cache: 'no-store', ...init, headers }); }
  catch (e) { throw new Error('Offline — try again when connected.'); }
  if (res.status === 401) throw new Error('GitHub rejected the token — check Settings.');
  return res;
}

// Read-modify-write notify.json; retries if another device wrote it in between.
async function updateNotifyConfig(mutate) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await notifyGh(NOTIFY_PATH);
    let sha = null, cfg = {};
    if (res.ok) {
      const meta = await res.json();
      sha = meta.sha;
      try { cfg = JSON.parse(b64DecodeUtf8(meta.content || '')); } catch (e) { throw new Error('notify.json on GitHub is unreadable — left untouched.'); }
    } else if (res.status !== 404) {
      throw new Error(`GitHub read failed (${res.status})`);
    }
    const next = mutate({ subscriptions: [], ...cfg });
    const body = { message: 'Update notification settings', content: b64EncodeUtf8(JSON.stringify(next, null, 2) + '\n'), branch: settings.ghBranch || 'main' };
    if (sha) body.sha = sha;
    const put = await notifyGh(NOTIFY_PATH, { method: 'PUT', body: JSON.stringify(body) });
    if (put.ok) return next;
    if (put.status !== 409 && put.status !== 422) throw new Error(`GitHub write failed (${put.status})`);
  }
  throw new Error('Couldn’t save — try again.');
}

const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles'; } catch (e) { return 'America/Los_Angeles'; } };

// Must be called straight from a tap: iOS only shows the permission prompt for a user gesture.
async function enableSummary(hour) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications are blocked. Allow them in iPhone Settings → Notifications → Daily.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes() });
  const { endpoint, keys } = sub.toJSON();
  await updateNotifyConfig(cfg => ({
    ...cfg, hour, timezone: timeZone(),
    subscriptions: [...cfg.subscriptions.filter(s => s.endpoint !== endpoint), { endpoint, keys, addedAt: nowIso() }]
  }));
  localStorage.setItem(LS_NOTIFY, JSON.stringify({ endpoint, hour }));
}

async function disableSummary() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  const endpoint = (sub && sub.endpoint) || (localNotify() || {}).endpoint;
  if (endpoint) await updateNotifyConfig(cfg => ({ ...cfg, subscriptions: cfg.subscriptions.filter(s => s.endpoint !== endpoint) }));
  if (sub) await sub.unsubscribe();
  localStorage.removeItem(LS_NOTIFY);
}

async function setSummaryHour(hour) {
  await updateNotifyConfig(cfg => ({ ...cfg, hour, timezone: timeZone() }));
  const n = localNotify();
  if (n) localStorage.setItem(LS_NOTIFY, JSON.stringify({ ...n, hour }));
}

function fmtHour(h) { return `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`; }

function renderNotifySettings() {
  const box = document.getElementById('notifyBody');
  if (!box) return;
  const n = localNotify();
  const hour = n ? n.hour : 8;
  const hourSelect = `<select id="notifyHour" aria-label="Time">${SUMMARY_HOURS.map(h => `<option value="${h}"${h === hour ? ' selected' : ''}>${fmtHour(h)}</option>`).join('')}</select>`;
  if (!pushSupported() || !isInstalled()) {
    box.innerHTML = `<p class="hint">On iPhone, notifications only work in the installed app: open Daily from your Home Screen icon (Safari → Share → Add to Home Screen), then come back here.</p>`;
    return;
  }
  if (n && Notification.permission === 'granted') {
    box.innerHTML = `<p class="hint">On. Each morning you’ll get what’s due today and how many tasks are overdue (nothing is sent on days with neither).</p>
      <div class="field notify-row"><label for="notifyHour">Time</label>${hourSelect}</div>
      <button type="button" class="btn" id="notifyOffBtn">Turn off on this device</button>`;
  } else {
    box.innerHTML = `<p class="hint">Get a notification each morning like “Call shoe factory and Return library books due today, 3 overdue.”</p>
      <div class="field notify-row"><label for="notifyHour">Time</label>${hourSelect}</div>
      <button type="button" class="btn primary" id="notifyOnBtn">Turn on morning summary</button>`;
  }
  const status = text => { const p = document.getElementById('notifyStatus'); p.textContent = text; };
  const run = async (fn, done) => {
    status('Saving…');
    try { await fn(); status(done); } catch (e) { status(e.message || String(e)); }
    renderNotifySettings();
  };
  const sel = document.getElementById('notifyHour');
  const on = document.getElementById('notifyOnBtn');
  const off = document.getElementById('notifyOffBtn');
  if (on) on.addEventListener('click', () => run(() => enableSummary(+sel.value), 'Morning summary is on.'));
  if (off) off.addEventListener('click', () => run(disableSummary, 'Morning summary is off for this device.'));
  if (n) sel.addEventListener('change', () => run(() => setSummaryHour(+sel.value), `Summary time set to ${fmtHour(+sel.value)}.`));
}
