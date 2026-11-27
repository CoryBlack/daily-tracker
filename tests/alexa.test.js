// Run with: node tests/alexa.test.js   (also run by tests/run.sh when Node is installed)
const { _test: { handle, parseSpokenTask, spokenDue, todayIn } } = require('../alexa/lambda/index.js');

let passed = 0, failed = 0;
function eq(actual, expected, name) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) passed++;
  else { failed++; console.log(`FAIL ${name}\n   expected ${e}\n   actual   ${a}`); }
}

// ---------- parsing (today = Wed 2026-10-21) ----------
const td = '2026-10-21';
const p = s => parseSpokenTask(s, td);
eq(p('buy groceries'), { title: 'Buy groceries', dueDate: null }, 'plain task');
eq(p('call the dentist on friday'), { title: 'Call the dentist', dueDate: '2026-10-23' }, 'on friday');
eq(p('call the dentist friday'), { title: 'Call the dentist', dueDate: '2026-10-23' }, 'bare weekday');
eq(p('gym wednesday').dueDate, td, 'weekday that is today');
eq(p('gym next wednesday').dueDate, '2026-10-28', 'next weekday skips today');
eq(p('pay rent today').dueDate, td, 'today');
eq(p('pay rent tonight').dueDate, td, 'tonight');
eq(p('call shoe factory tomorrow'), { title: 'Call shoe factory', dueDate: '2026-10-22' }, 'tomorrow');
eq(p('call shoe factory tomorrow morning').dueDate, '2026-10-22', 'tomorrow morning');
eq(p('ship order the day after tomorrow').dueDate, '2026-10-23', 'day after tomorrow');
eq(p('plan trip next week').dueDate, '2026-10-26', 'next week = next Monday');
eq(p('clean garage this weekend').dueDate, '2026-10-24', 'this weekend = Saturday');
eq(p('renew passport in two weeks').dueDate, '2026-11-04', 'in two weeks');
eq(p('renew passport in 3 days').dueDate, '2026-10-24', 'in 3 days');
eq(p('cancel united card by december 3rd'), { title: 'Cancel united card', dueDate: '2026-12-03' }, 'month + 3rd');
eq(p('cancel card on december third').dueDate, '2026-12-03', 'month + ordinal word');
eq(p('party on december twenty first').dueDate, '2026-12-21', 'compound ordinal');
eq(p('dinner on the 3rd of november').dueDate, '2026-11-03', 'the 3rd of november');
eq(p('taxes april 15th').dueDate, '2027-04-15', 'past month/day rolls to next year');
eq(p('pay bill on the 15th').dueDate, '2026-11-15', 'the 15th already passed → next month');
eq(p('pay bill on the 25th').dueDate, '2026-10-25', 'the 25th this month');
eq(p('buy milk to my list'), { title: 'Buy milk', dueDate: null }, 'strips "to my list"');
eq(p('buy milk on friday to my to do list'), { title: 'Buy milk', dueDate: '2026-10-23' }, 'date + list suffix');
eq(p('a task to email sam'), { title: 'Email sam', dueDate: null }, 'strips "a task to"');
eq(p('friday'), { title: 'Friday', dueDate: null }, 'a date alone stays the title');
eq(p('watch the may 5th documentary'), { title: 'Watch the may 5th documentary', dueDate: null }, 'date mid-sentence untouched');
eq(p('book flight on february 30th'), { title: 'Book flight on february 30th', dueDate: null }, 'impossible date left in title');
eq(spokenDue(td, td), 'due today', 'spoken today');
eq(spokenDue('2026-10-23', td), 'due Friday', 'spoken weekday');
eq(spokenDue('2026-12-03', td), 'due December 3rd', 'spoken month day');
eq(spokenDue('2026-12-11', td), 'due December 11th', 'spoken 11th');
eq(todayIn('America/Los_Angeles', new Date('2026-10-22T05:30:00Z')), '2026-10-21', 'local date west of UTC');
eq(todayIn('Asia/Tokyo', new Date('2026-10-21T20:00:00Z')), '2026-10-22', 'local date east of UTC');

// ---------- handler with a mock GitHub ----------
const CFG = { GITHUB_USER: 'u', GITHUB_REPO: 'daily-data', GITHUB_TOKEN: 't', SKILL_ID: 'skill-1', TIMEZONE: 'America/Los_Angeles' };
const NOW = new Date('2026-10-21T18:00:00Z');

function mockGitHub(initial, { conflicts = 0, missing = false, tz = 'America/New_York' } = {}) {
  const state = { data: initial, sha: 'sha0', writes: 0, conflictsLeft: conflicts, requests: [] };
  const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64');
  state.request = async (url, opts = {}) => {
    state.requests.push(`${opts.method || 'GET'} ${url}`);
    if (url.includes('/settings/System.timeZone')) return { status: 200, text: JSON.stringify(tz) };
    if (missing) return { status: 404, text: '{}' };
    if ((opts.method || 'GET') === 'GET') return { status: 200, text: JSON.stringify({ sha: state.sha, encoding: 'base64', content: b64(state.data) }) };
    const body = JSON.parse(opts.body);
    if (state.conflictsLeft > 0) {
      // Someone (the app) writes in between: add their record and change the sha.
      state.conflictsLeft--;
      state.data = { ...state.data, tasks: [...state.data.tasks, { id: `app-${state.conflictsLeft}`, title: 'from app', order: 50 }] };
      state.sha = `sha-app-${state.conflictsLeft}`;
      return { status: 409, text: '{}' };
    }
    if (body.sha !== state.sha) return { status: 409, text: '{}' };
    state.data = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
    state.sha = `sha${++state.writes}`;
    state.lastMessage = body.message;
    return { status: 200, text: JSON.stringify({ content: { sha: state.sha } }) };
  };
  return state;
}

const intentEvent = (value, appId = 'skill-1') => ({
  context: { System: { application: { applicationId: appId }, device: { deviceId: 'dev1' }, apiEndpoint: 'https://api.amazonalexa.com', apiAccessToken: 'x' } },
  request: { type: 'IntentRequest', intent: { name: 'AddTaskIntent', slots: { task: { name: 'task', value } } } }
});
const said = r => r.response.outputSpeech && r.response.outputSpeech.text;
const base = () => ({ schemaVersion: 1, tasks: [{ id: 'keep', title: 'Existing', order: 7, notes: 'x' }], routines: [{ id: 'r1' }], logEntries: [] });

(async () => {
  let gh = mockGitHub(base());
  let r = await handle(intentEvent('call the dentist on friday'), { config: CFG, request: gh.request, now: () => NOW });
  eq(said(r), 'Added Call the dentist, due Friday.', 'speaks confirmation');
  eq(r.response.shouldEndSession, true, 'one-shot ends session');
  eq(gh.data.tasks.length, 2, 'one task appended');
  eq(gh.data.tasks[0], { id: 'keep', title: 'Existing', order: 7, notes: 'x' }, 'existing record untouched');
  eq(gh.data.routines, [{ id: 'r1' }], 'other collections untouched');
  const t = gh.data.tasks[1];
  eq([t.title, t.dueDate, t.order, t.completed, t.deletedAt, t.createdAt === t.updatedAt, typeof t.id], ['Call the dentist', '2026-10-23', 8, false, null, true, 'string'], 'new task has the app shape');
  eq(gh.lastMessage, 'Add task from Alexa: Call the dentist', 'commit message');

  // Device time zone decides "today": 2026-10-22 02:00 UTC is still Oct 21 in New York.
  gh = mockGitHub(base(), { tz: 'America/New_York' });
  await handle(intentEvent('pay rent today'), { config: CFG, request: gh.request, now: () => new Date('2026-10-22T02:00:00Z') });
  eq(gh.data.tasks[1].dueDate, '2026-10-21', 'uses the Echo’s time zone');

  gh = mockGitHub(base(), { conflicts: 2 });
  r = await handle(intentEvent('buy milk'), { config: CFG, request: gh.request, now: () => NOW });
  eq(said(r), 'Added Buy milk.', 'succeeds after conflicts');
  eq(gh.data.tasks.map(x => x.id).filter(id => id.startsWith('app-')).length, 2, 'concurrent app writes kept');
  eq(gh.data.tasks.filter(x => x.title === 'Buy milk').length, 1, 'added exactly once despite retries');

  gh = mockGitHub(base(), { conflicts: 10 });
  r = await handle(intentEvent('buy milk'), { config: CFG, request: gh.request, now: () => NOW });
  eq(/try again/.test(said(r)), true, 'gives up politely after repeated conflicts');

  gh = mockGitHub({ ...base(), schemaVersion: 2 });
  r = await handle(intentEvent('buy milk'), { config: CFG, request: gh.request, now: () => NOW });
  eq(gh.writes, 0, 'never writes newer-schema data');
  eq(/needs updating/.test(said(r)), true, 'explains newer schema');

  gh = mockGitHub({ schemaVersion: 1, tasks: [{ title: 'no id' }] });
  r = await handle(intentEvent('buy milk'), { config: CFG, request: gh.request, now: () => NOW });
  eq(gh.writes, 0, 'never writes malformed data');

  gh = mockGitHub(base(), { missing: true });
  r = await handle(intentEvent('buy milk'), { config: CFG, request: gh.request, now: () => NOW });
  eq(/couldn’t find/.test(said(r)), true, 'missing data.json explained');

  gh = mockGitHub(base());
  const quick = intentEvent('buy milk on tuesday'); quick.request.intent = { name: 'QuickTaskIntent', slots: { text: { name: 'text', value: 'buy milk on tuesday' } } };
  r = await handle(quick, { config: CFG, request: gh.request, now: () => NOW });
  eq([said(r), gh.data.tasks[1].dueDate], ['Added Buy milk, due Tuesday.', '2026-10-27'], 'catch-all intent adds with date');
  gh = mockGitHub(base());
  r = await handle(intentEvent('add buy eggs'), { config: CFG, request: gh.request, now: () => NOW });
  eq(gh.data.tasks[1].title, 'Buy eggs', 'leading "add" stripped');

  r = await handle(intentEvent(undefined), { config: CFG, request: gh.request, now: () => NOW });
  eq([r.response.shouldEndSession, r.response.directives[0].type], [false, 'Dialog.ElicitSlot'], 'asks for the task when missing');
  r = await handle({ context: intentEvent('x').context, request: { type: 'LaunchRequest' } }, { config: CFG });
  eq(said(r), 'What should I add?', 'launch asks what to add');

  let threw = false;
  try { await handle(intentEvent('buy milk', 'other-skill'), { config: CFG, request: gh.request, now: () => NOW }); } catch (e) { threw = true; }
  eq(threw, true, 'refuses requests from another skill');

  console.log(`alexa: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
