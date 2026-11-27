// Alexa skill: "Alexa, tell brain dump to add buy groceries".
//
// Adds one task to data.json in the private daily-data GitHub repo, in exactly the shape the
// app writes (see js/model.js). The app merges records by id, so a task added here simply
// appears the next time the app syncs; nothing on the phone is overwritten.
//
// Safety rules mirror the app's sync:
//   - never writes if data.json is unreadable, malformed, or from a newer schema
//   - only ever appends one record; every existing record is written back untouched
//   - writes carry the file's sha, so a concurrent write from the app is detected (409/422),
//     re-read and retried instead of overwritten
//
// No npm dependencies: runs on the plain Node runtime that Alexa-hosted skills provide.

const KNOWN_SCHEMA = 1; // keep in step with SCHEMA_VERSION in js/model.js
const DATA_PATH = 'data.json';

function loadConfig() {
  // config.js holds the GitHub token and lives only in the Alexa console, never in git.
  // eslint-disable-next-line global-require
  return require('./config');
}

// ---------- Dates (local calendar dates as 'YYYY-MM-DD', like the app) ----------
const pad2 = n => String(n).padStart(2, '0');
const keyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
function parseKey(k) { const [y, m, d] = k.split('-').map(Number); return { y, m, d }; }
function addDays(k, n) {
  const { y, m, d } = parseKey(k);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return keyOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
function isoWeekday(k) { const { y, m, d } = parseKey(k); return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7; }
function validKey(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
function daysBetween(a, b) {
  const A = parseKey(a), B = parseKey(b);
  return Math.round((Date.UTC(B.y, B.m - 1, B.d) - Date.UTC(A.y, A.m - 1, A.d)) / 86400000);
}

function todayIn(timeZone, now) {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch (e) {
    return now.toISOString().slice(0, 10);
  }
}

// ---------- Understanding what was said ----------
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)';
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
const SMALL = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function monthNumber(word) {
  const i = MONTHS.findIndex(m => m.startsWith(word.slice(0, 3)));
  return i < 0 ? null : i + 1;
}

// "3", "3rd", "third", "twenty third", "twenty-first", "thirty first" → 3, 3, 3, 23, 21, 31
function dayNumber(word) {
  const w = word.replace(/-/g, ' ').trim();
  const digits = /^(\d{1,2})(st|nd|rd|th)?$/.exec(w);
  if (digits) return +digits[1];
  const i = ORDINALS.indexOf(w);
  if (i >= 0) return i + 1;
  const compound = /^(twenty|thirty) ?(\w+)?$/.exec(w);
  if (compound) {
    const base = compound[1] === 'twenty' ? 20 : 30;
    if (!compound[2] || compound[2] === 'th' || compound[2] === 'ieth') return base;
    const j = ORDINALS.indexOf(compound[2]);
    if (j >= 0 && j < 9) return base + j + 1;
  }
  if (w === 'thirtieth') return 30;
  return null;
}

const DAY_WORD = '(\\d{1,2}(?:st|nd|rd|th)?|(?:twenty|thirty)[ -]?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)?|twentieth|thirtieth|' + ORDINALS.join('|') + ')';
const LEAD = '(?:\\s+(?:on|by|for|due|before|this|on the|by the|for the))?';

// Each rule: regex anchored at the end of the text → due date or null.
const DATE_RULES = [
  [new RegExp(`${LEAD}\\s+(?:today|tonight|this (?:morning|afternoon|evening))$`), td => td],
  [new RegExp(`${LEAD}\\s+(?:the )?day after tomorrow$`), td => addDays(td, 2)],
  [new RegExp(`${LEAD}\\s+tomorrow(?: (?:morning|afternoon|evening|night))?$`), td => addDays(td, 1)],
  [new RegExp(`${LEAD}\\s+next week$`), td => addDays(td, 8 - isoWeekday(td))],
  [new RegExp(`${LEAD}\\s+(?:this )?weekend$`), td => (isoWeekday(td) >= 6 ? td : addDays(td, 6 - isoWeekday(td)))],
  [new RegExp(`\\s+in (\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten) (day|days|week|weeks)$`), (td, m) => {
    const n = /^\d+$/.test(m[1]) ? +m[1] : SMALL[m[1]];
    return n ? addDays(td, m[2].startsWith('week') ? n * 7 : n) : null;
  }],
  // "next friday" = the first Friday after today
  [new RegExp(`(?:\\s+(?:on|by|for|due|before))?\\s+next (${WEEKDAYS.join('|')})$`), (td, m) => {
    const diff = (WEEKDAYS.indexOf(m[1]) + 1 - isoWeekday(td) + 7) % 7;
    return addDays(td, diff || 7);
  }],
  // "friday" / "on friday" / "this friday" = the next Friday, today included (matches the app's @fri)
  [new RegExp(`${LEAD}\\s+(${WEEKDAYS.join('|')})$`), (td, m) => addDays(td, (WEEKDAYS.indexOf(m[1]) + 1 - isoWeekday(td) + 7) % 7)],
  // "december 3rd", "dec third", "december twenty first"
  [new RegExp(`${LEAD}\\s+${MONTH_RE}\\s+(?:the\\s+)?${DAY_WORD}$`), (td, m) => monthDay(td, monthNumber(m[1]), dayNumber(m[2]))],
  // "the 3rd of december", "3rd december"
  [new RegExp(`${LEAD}\\s+(?:the\\s+)?${DAY_WORD}(?:\\s+of)?\\s+${MONTH_RE}$`), (td, m) => monthDay(td, monthNumber(m[2]), dayNumber(m[1]))],
  // "the 15th" (this month, or next month if already past)
  [new RegExp(`\\s+(?:on|by|for|due|before) the ${DAY_WORD}$`), (td, m) => {
    const day = dayNumber(m[1]);
    if (!day) return null;
    const { y, m: mo } = parseKey(td);
    if (validKey(y, mo, day) && keyOf(y, mo, day) >= td) return keyOf(y, mo, day);
    const ny = mo === 12 ? y + 1 : y, nm = mo === 12 ? 1 : mo + 1;
    return validKey(ny, nm, day) ? keyOf(ny, nm, day) : null;
  }]
];

function monthDay(td, month, day) {
  if (!month || !day) return null;
  const { y } = parseKey(td);
  for (const year of [y, y + 1]) {
    if (validKey(year, month, day) && keyOf(year, month, day) >= td) return keyOf(year, month, day);
  }
  return null;
}

const LIST_SUFFIX = /\s+(?:to|on|onto|in) (?:my|the) (?:daily )?(?:to ?do |to-do |task |tasks )?(?:list|tasks|app|daily)$/;
const LEADING_FILLER = /^(?:(?:please|can you|could you)\s+)?(?:add\s+)?(?:(?:a|an|the)\s+)?(?:new\s+)?(?:task|to ?do|reminder)(?:\s+(?:to|called|that says|for))?\s+/;

// "call the dentist on friday to my list" → { title: 'Call the dentist', dueDate: <friday> }
function parseSpokenTask(text, today) {
  let s = String(text || '').toLowerCase().replace(/[.?!,]+$/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(LEADING_FILLER, '');
  s = s.replace(/^(?:please\s+)?(?:add|put|create|make a note to)\s+(?=\S)/, ''); // the catch-all intent hears these too
  let dueDate = null;
  for (let pass = 0; pass < 2; pass++) {
    s = s.replace(LIST_SUFFIX, '');
    if (dueDate) continue;
    for (const [re, fn] of DATE_RULES) {
      const m = re.exec(s);
      if (!m) continue;
      const due = fn(today, m);
      const rest = s.slice(0, m.index).trim();
      if (due && rest) { dueDate = due; s = rest; }
      break;
    }
  }
  s = s.trim();
  return { title: s ? s[0].toUpperCase() + s.slice(1) : '', dueDate };
}

function spokenDue(due, today) {
  const diff = daysBetween(today, due);
  if (diff === 0) return 'due today';
  if (diff === 1) return 'due tomorrow';
  if (diff > 1 && diff < 7) return `due ${WEEKDAYS[isoWeekday(due) - 1].replace(/^./, c => c.toUpperCase())}`;
  const { m, d } = parseKey(due);
  const month = MONTHS[m - 1].replace(/^./, c => c.toUpperCase());
  const suffix = d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th';
  return `due ${month} ${d}${suffix}`;
}

// ---------- GitHub ----------
class SkillError extends Error {
  constructor(spoken) { super(spoken); this.spoken = spoken; }
}

function httpsRequest(url, { method = 'GET', headers = {}, body } = {}) {
  // eslint-disable-next-line global-require
  const https = require('https');
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, timeout: 5000 }, res => {
      let chunks = '';
      res.setEncoding('utf8');
      res.on('data', c => { chunks += c; });
      res.on('end', () => resolve({ status: res.statusCode, text: chunks }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function makeGitHub(cfg, request) {
  const base = `https://api.github.com/repos/${encodeURIComponent(cfg.GITHUB_USER)}/${encodeURIComponent(cfg.GITHUB_REPO)}`;
  const branch = cfg.GITHUB_BRANCH || 'main';
  const headers = {
    Authorization: `Bearer ${cfg.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'daily-alexa-skill',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  async function call(url, opts = {}) {
    let res;
    try {
      res = await request(url, { ...opts, headers: { ...headers, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
    } catch (e) {
      throw new SkillError('I couldn’t reach GitHub just now. Please try again in a moment.');
    }
    if (res.status === 401 || res.status === 403) throw new SkillError('GitHub rejected the skill’s token. Check the token in the skill’s config file.');
    return res;
  }
  const json = res => { try { return JSON.parse(res.text); } catch (e) { return null; } };

  return {
    async read() {
      const res = await call(`${base}/contents/${DATA_PATH}?ref=${encodeURIComponent(branch)}`);
      if (res.status === 404) throw new SkillError('I couldn’t find your Daily data on GitHub. Open the Daily app and connect GitHub first.');
      if (res.status !== 200) throw new SkillError('GitHub had a problem reading your tasks. Please try again.');
      const meta = json(res);
      if (!meta || !meta.sha) throw new SkillError('GitHub had a problem reading your tasks. Please try again.');
      let b64 = meta.encoding === 'base64' ? meta.content : '';
      if (!b64) {
        // Over 1 MB: content isn't inline. Never treat that as an empty file.
        const blob = json(await call(`${base}/git/blobs/${meta.sha}`));
        b64 = blob && blob.content;
        if (!b64) throw new SkillError('GitHub had a problem reading your tasks. Please try again.');
      }
      let data;
      try {
        data = JSON.parse(Buffer.from(b64.replace(/\s/g, ''), 'base64').toString('utf8'));
      } catch (e) {
        throw new SkillError('Your Daily data file looks damaged, so I left it alone.');
      }
      return { sha: meta.sha, data };
    },
    async write(data, sha, title) {
      const body = JSON.stringify({
        message: `Add task from Alexa: ${title}`,
        content: Buffer.from(JSON.stringify(data, null, 2) + '\n', 'utf8').toString('base64'),
        branch,
        sha
      });
      const res = await call(`${base}/contents/${DATA_PATH}`, { method: 'PUT', body });
      if (res.status === 409 || res.status === 422) return false; // changed since we read it
      if (res.status !== 200 && res.status !== 201) throw new SkillError('GitHub had a problem saving the task. Please try again.');
      return true;
    }
  };
}

// Same checks as migrate() in the app: refuse anything we don't fully understand.
function checkData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SkillError('Your Daily data file looks damaged, so I left it alone.');
  const version = data.schemaVersion == null ? 1 : data.schemaVersion;
  if (typeof version !== 'number') throw new SkillError('Your Daily data file looks damaged, so I left it alone.');
  if (version > KNOWN_SCHEMA) throw new SkillError('Your Daily app has been updated, and this skill needs updating too before it can add tasks.');
  if (data.tasks == null) data.tasks = [];
  if (!Array.isArray(data.tasks) || data.tasks.some(t => !t || typeof t.id !== 'string' || !t.id)) {
    throw new SkillError('Your Daily data file looks damaged, so I left it alone.');
  }
}

function newId() {
  // eslint-disable-next-line global-require
  return require('crypto').randomUUID();
}

async function addTask(gh, { title, dueDate }, now) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { sha, data } = await gh.read();
    checkData(data);
    const iso = now.toISOString();
    const order = data.tasks.reduce((mx, t) => Math.max(mx, t.order ?? 0), 0) + 1;
    const task = {
      id: newId(), title, notes: '', createdAt: iso, updatedAt: iso, dueDate: dueDate || null,
      completed: false, completedAt: null, pinned: false, order, deletedAt: null
    };
    const next = { ...data, tasks: [...data.tasks, task] };
    if (await gh.write(next, sha, title)) return task;
  }
  throw new SkillError('Your tasks were being changed somewhere else at the same moment. Please try again.');
}

// ---------- Alexa plumbing ----------
function speak(text, { endSession = true, reprompt, directives } = {}) {
  const response = { outputSpeech: { type: 'PlainText', text }, shouldEndSession: endSession };
  if (reprompt) response.reprompt = { outputSpeech: { type: 'PlainText', text: reprompt } };
  if (directives) response.directives = directives;
  return { version: '1.0', response };
}

function askForTask(text = 'What should I add?') {
  return speak(text, {
    endSession: false,
    reprompt: 'What task should I add? For example, buy groceries.',
    directives: [{ type: 'Dialog.ElicitSlot', slotToElicit: 'task', updatedIntent: { name: 'AddTaskIntent', confirmationStatus: 'NONE', slots: { task: { name: 'task', confirmationStatus: 'NONE' } } } }]
  });
}

async function deviceTimeZone(event, request) {
  const sys = event.context && event.context.System;
  const deviceId = sys && sys.device && sys.device.deviceId;
  if (!sys || !sys.apiEndpoint || !sys.apiAccessToken || !deviceId) return null;
  try {
    const res = await request(`${sys.apiEndpoint}/v2/devices/${encodeURIComponent(deviceId)}/settings/System.timeZone`,
      { headers: { Authorization: `Bearer ${sys.apiAccessToken}`, Accept: 'application/json' } });
    if (res.status !== 200) return null;
    const tz = JSON.parse(res.text);
    return typeof tz === 'string' && tz ? tz : null;
  } catch (e) {
    return null;
  }
}

async function handle(event, deps = {}) {
  const request = deps.request || httpsRequest;
  const now = deps.now ? deps.now() : new Date();
  const cfg = deps.config || loadConfig();

  // Only answer requests from this skill.
  const appId = (event.context && event.context.System && event.context.System.application && event.context.System.application.applicationId)
    || (event.session && event.session.application && event.session.application.applicationId);
  if (cfg.SKILL_ID && appId !== cfg.SKILL_ID) throw new Error('Request is not from this skill');

  const req = event.request || {};
  if (req.type === 'LaunchRequest') return askForTask();
  if (req.type === 'SessionEndedRequest') return { version: '1.0', response: {} };
  if (req.type !== 'IntentRequest') return speak('Sorry, I didn’t catch that.');

  const intent = req.intent || {};
  switch (intent.name) {
    // QuickTaskIntent is the catch-all ("tell brain dump buy milk", no "add"); same handling.
    case 'QuickTaskIntent':
    case 'AddTaskIntent': {
      const slots = intent.slots || {};
      const raw = (slots.task && slots.task.value) || (slots.text && slots.text.value); // AddTaskIntent / QuickTaskIntent
      if (!raw) return askForTask();
      const tz = (await deviceTimeZone(event, request)) || cfg.TIMEZONE || 'America/Los_Angeles';
      const today = todayIn(tz, now);
      const parsed = parseSpokenTask(raw, today);
      if (!parsed.title) return askForTask('Sorry, what’s the task?');
      try {
        await addTask(makeGitHub(cfg, request), parsed, now);
      } catch (e) {
        if (e instanceof SkillError) return speak(e.spoken);
        throw e;
      }
      return speak(`Added ${parsed.title}${parsed.dueDate ? `, ${spokenDue(parsed.dueDate, today)}` : ''}.`);
    }
    case 'AMAZON.HelpIntent':
      return askForTask('Tell me a task and I’ll add it to your Daily app. You can add a day too, like: call the dentist on Friday. What should I add?');
    case 'AMAZON.CancelIntent':
    case 'AMAZON.StopIntent':
    case 'AMAZON.NavigateHomeIntent':
      return speak('Okay.');
    default:
      return askForTask('You can say a task to add, like: buy groceries. What should I add?');
  }
}

exports.handler = async event => {
  try {
    return await handle(event);
  } catch (e) {
    console.error(e);
    return speak('Sorry, something went wrong and the task wasn’t added.');
  }
};

// For tests.
exports._test = { handle, parseSpokenTask, spokenDue, todayIn, checkData };
