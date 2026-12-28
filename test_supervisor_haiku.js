'use strict';
// node test_supervisor_haiku.js - the owner's order in the supervisor's room, taken by Haiku (supervisor-haiku.js,
// supervisor.js order): which messages are taken and when, what the run is started with and told, and what the
// board posts back. Claude Code is faked: no process is started, no key of the person's is read.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-sup-haiku-'));
process.env.ANTHROPIC_KEY_FILE = path.join(home, 'key.txt');
process.env.API_SPEND_DIR = path.join(home, 'spend');      // never the person's own count
const stub = (file, exports) => { require.cache[require.resolve(file)] = { id: file, filename: file, loaded: true, exports }; };
const told = [];
stub('./antigravity-api', { create: async () => 'conv-1', send: (id, text) => { told.push({ id, text }); }, sendAs: async (id, text) => { told.push({ id, text }); }, locate: () => ({}) });
stub('./helper-models', { catalogue: async () => { throw new Error('no catalogue in a test'); }, resolve: () => ({}) });
stub('./antigravity-quota', { read: async () => { throw new Error('not asked here'); }, remember: () => ({}), warning: () => null });
stub('./db-guard', { createGuard: () => ({ check: () => ({ ok: true, problem: '' }), live: () => ({}), sound: () => '', repair: () => ({}) }) });

const haiku = require('./supervisor-haiku');
const { createSupervisor } = require('./supervisor');

// A fake `claude`: remembers how it was started and what it was told, answers what the test set.
const runs = [];
// What Claude Code prints with --output-format json.
const said = (result, usd) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: usd || 0 });
let reply = { code: 0, out: said('Done: 3 rooms.', 0.0123) };
function fakeSpawn(cmd, args, opts) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  const run = { cmd, args, cwd: opts.cwd, env: opts.env, told: '' };
  runs.push(run);
  child.stdin = { end: text => { run.told = text; setImmediate(() => { if (reply.out) child.stdout.emit('data', reply.out); if (reply.err) child.stderr.emit('data', reply.err); child.emit('close', reply.code); }); } };
  child.kill = () => {};
  return child;
}

const posted = [];
const messages = [
  { id: 5, from: 'Supervisor', fromSession: 'supervisor/board', room: 'supervisor', message: 'Supervisor: the Antigravity quota ran out.' },
  { id: 7, from: 'Owner', fromSession: 'human/web', room: 'supervisor', message: 'What   happened in room X?' },
];
function board() {
  return {
    bridgeDb: {
      readLines: () => new Map(), readStands: () => [], readDescriptions: () => [],
      readAllMessages: o => messages.filter(m => !o || o.room === undefined || m.room === o.room),
      getDb: () => ({ prepare: () => ({ get: () => ({ n: 0 }) }) }),
      getRoom: id => (id === 'supervisor' ? { id } : null), createRoom: () => ({ id: 'supervisor' }),
      addMessage: rec => { posted.push(rec); return { id: 100 + posted.length }; }, touchRoom: () => {}
    },
    cardsLib: { claudeCardsEverywhere: () => [], geminiCards: () => [] }, router: { nameOf: s => s }, home
  };
}
const setConfig = sup => fs.writeFileSync(path.join(home, 'bridge_config.json'), JSON.stringify({ supervisor: Object.assign({ room: 'supervisor', conversation: 'conv-1' }, sup) }));
const owner = (id, message, room) => ({ id, from: 'Owner', fromSession: 'human/web', room: room === undefined ? 'supervisor' : room, message });

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  const realSpawn = require('child_process').spawn;
  try {
    // The run itself: only the board's tools and read-only git, the key from its file, the hooks told to keep away.
    fs.writeFileSync(process.env.ANTHROPIC_KEY_FILE, 'sk-ant-test-0000\n');
    const r = await haiku.run({ home, rulesFile: path.join(home, 'SUPERVISOR.md'), room: 'supervisor', order: { id: 7, text: 'Sort the Square' },
      history: [{ id: 5, from: 'Supervisor', message: 'a   line\nof the board' }] }, { spawn: fakeSpawn });
    assert.deepStrictEqual(r, { text: 'Done: 3 rooms.', paidBy: 'credits' });
    const run = runs[0];
    assert.strictEqual(run.cmd, 'claude');
    assert.deepStrictEqual(run.args.slice(0, 7), ['-p', '--model', 'claude-haiku-5-5', '--max-turns', '60', '--output-format', 'json']);
    assert.ok(run.args.includes('--strict-mcp-config') && run.args.includes('--mcp-config') && run.args.includes('--settings'));
    assert.deepStrictEqual([run.env.AGENT_BRIDGE_COURIER, run.env.ANTHROPIC_API_KEY], ['1', 'sk-ant-test-0000']);
    assert.strictEqual(run.cwd, path.join(home, 'run', 'supervisor-haiku'));
    const mcp = JSON.parse(fs.readFileSync(path.join(run.cwd, 'mcp.json'), 'utf8'));
    assert.deepStrictEqual(Object.keys(mcp.mcpServers), ['agent-bridge']);
    assert.strictEqual(mcp.mcpServers['agent-bridge'].args[0], path.join(home, 'agent-bridge-mcp.js'));
    const perm = JSON.parse(fs.readFileSync(path.join(run.cwd, 'settings.json'), 'utf8')).permissions;
    assert.ok(perm.allow.includes('mcp__agent-bridge') && perm.allow.includes('Bash(git log:*)'));
    assert.ok(!perm.allow.some(a => /^(Edit|Write|Bash)$/.test(a)) && perm.deny.includes('Edit') && perm.deny.includes('Write'));
    assert.match(run.told, /Read the file .*SUPERVISOR\.md now, completely/);
    assert.match(run.told, /sender: "Supervisor", sessionId: "supervisor\/board"/);
    assert.match(run.told, /Do NOT post your answer to the owner yourself/);
    assert.match(run.told, /Your room: supervisor\.\n[\s\S]*#5 Supervisor: a line of the board\n[\s\S]*The owner's order now \(#7\):\nSort the Square$/);
    // paid from the credits: counted under its own name, with what Claude Code says it cost; a full day refuses the next one unstarted
    const spend = require('./extras/sidekick/tools/spend');
    const rows = () => fs.readFileSync(spend.FILE, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepStrictEqual(rows().map(x => [x.tool, x.usd, x.note]), [['supervisor-haiku', 0.0123, 'order #7']]);
    fs.writeFileSync(path.join(process.env.API_SPEND_DIR, 'config.json'), JSON.stringify({ perDay: 0.02 }));
    await assert.rejects(haiku.run({ home, rulesFile: 'r', room: 'supervisor', order: { id: 10, text: 'x' } }, { spawn: fakeSpawn }), /daily limit/);
    fs.unlinkSync(path.join(process.env.API_SPEND_DIR, 'config.json'));
    assert.strictEqual(runs.length, 1);
    // without a key the run is on the Claude subscription, and a key of the environment is not passed on by accident
    fs.unlinkSync(process.env.ANTHROPIC_KEY_FILE);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-of-the-shell';
    assert.strictEqual((await haiku.run({ home, rulesFile: 'r', room: 'supervisor', order: { id: 8, text: 'x' } }, { spawn: fakeSpawn })).paidBy, 'quota');
    assert.strictEqual(runs[1].env.ANTHROPIC_API_KEY, undefined);
    assert.strictEqual(rows().length, 1, 'the subscription is not the credits');
    delete process.env.ANTHROPIC_API_KEY;
    reply = { code: 1, out: '', err: 'Credit balance is too low' };
    await assert.rejects(haiku.run({ home, rulesFile: 'r', room: 'supervisor', order: { id: 9, text: 'x' } }, { spawn: fakeSpawn }), /ended with 1: Credit balance is too low/);
    ok('a run has the board\'s tools and read-only git only, is paid from the key file when there is one, and says how it failed');

    // Which messages the supervisor takes for Haiku.
    require('child_process').spawn = fakeSpawn;
    delete require.cache[require.resolve('./supervisor-haiku')];
    delete require.cache[require.resolve('./supervisor')];
    const { createSupervisor: fresh } = require('./supervisor');
    const taken = sup => { setConfig(sup); const sv = fresh(board()); return [owner(1, 'hi'), owner(2, 'hi', 'other'), { id: 3, from: 'Gemini', fromSession: 'conv-1', room: 'supervisor', message: 'hi' }].map(m => sv.takesOrder(m)); };
    assert.deepStrictEqual(taken({ enabled: true, who: 'antigravity' }), [false, false, false]);
    assert.deepStrictEqual(taken({ enabled: true, who: 'haiku' }), [true, false, false], 'the owner, in the supervisor\'s room, only');
    assert.deepStrictEqual(taken({ enabled: false, who: 'haiku' }), [false, false, false], 'off is off');
    assert.deepStrictEqual(taken({ enabled: true, who: 'auto' }), [false, false, false], 'auto: Antigravity while it has quota');
    assert.deepStrictEqual(taken({ enabled: true, who: 'auto', paused: { gemini: { at: 'x' } } }), [true, false, false], 'auto: Haiku when it has none');
    // Moving the switch tells the Antigravity conversation whether it is on duty: it may be keeping itself awake.
    setConfig({ enabled: true, who: 'antigravity' });
    const sw = fresh(board());
    told.length = 0;
    sw.configure({ who: 'haiku' }); sw.configure({ who: 'haiku' });
    await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(told.map(x => [x.id, /^Board supervisor: the owner switched the supervisor's reading to Claude Haiku\./.test(x.text), /end it now and do not start it again/.test(x.text)]), [['conv-1', true, true]], 'told once, not at every save');
    sw.configure({ who: 'auto' });
    await new Promise(r => setTimeout(r, 30));
    assert.match(told[1].text, /^Board supervisor: the owner switched the supervisor's reading back to you\./);
    ok('Haiku takes the owner\'s words in the supervisor\'s room when the switch says Haiku, or auto with Antigravity out of quota');

    // An order: done once, in turn, the answer posted as the supervisor in reply to it; a failure is said, not hidden.
    setConfig({ enabled: true, who: 'haiku' });
    const sv = fresh(board());
    runs.length = 0; posted.length = 0;
    reply = { code: 0, out: said('  Room X: 4 messages, nothing open.\n') };
    assert.strictEqual(sv.order(messages[1]), true);
    assert.strictEqual(sv.order(messages[1]), true, 'seen from the second caller too: still taken, not run twice');
    assert.strictEqual(sv.order(owner(8, '   ')), true);
    assert.strictEqual(sv.order(owner(9, 'hi', 'other')), false);
    await sv.ordersDone();
    assert.strictEqual(runs.length, 1);
    assert.match(runs[0].told, /#5 Supervisor: Supervisor: the Antigravity quota ran out\.\n[\s\S]*order now \(#7\):\nWhat   happened in room X\?$/);
    assert.ok(!/#7 Owner/.test(runs[0].told), 'the order itself is not repeated in the history');
    assert.deepStrictEqual(posted.map(p => [p.from, p.fromSession, p.room, p.toSession, p.replyTo, p.message]),
      [['Supervisor (Haiku)', 'supervisor/board', 'supervisor', 'human/web', 7, 'Room X: 4 messages, nothing open.']], 'signed so that the owner sees who answered');
    // the same rule keeps the supervisor's Antigravity conversation asleep for that message, whoever asks the waker
    const cfgNow = JSON.parse(fs.readFileSync(path.join(home, 'bridge_config.json'), 'utf8')).supervisor;
    assert.deepStrictEqual([haiku.takes(cfgNow, messages[1]), haiku.takes(cfgNow, messages[0]), haiku.takes(Object.assign({}, cfgNow, { who: 'antigravity' }), messages[1]), haiku.takes(null, messages[1])], [true, false, false, false]);
    assert.match(fs.readFileSync(path.join(__dirname, 'wake-antigravity.js'), 'utf8'), /require\('\.\/supervisor-haiku'\)\.takes\(sup, rec\)\) targetConvIds\.delete\(sup\.conversation\)/);
    assert.match(sv.view().status.sent, /#7\) was done by Haiku on the Claude quota/);
    // The owner's receipt: Haiku's answer counts as the reply, the board's own reminder does not; and Haiku is told to obey, not to argue.
    const ow = require('./owner-waiting');
    const asked = { id: 7, ts: new Date().toISOString(), from: 'Owner', fromSession: 'human/web', to: 'Gemini', toSession: 'conv-1', room: 'supervisor', message: 'x', readBy: [] };
    const answered = Object.assign({ id: 101, ts: new Date().toISOString() }, posted[0]);
    assert.strictEqual(posted[0].topic, 'supervisor-answer');
    assert.strictEqual(ow.receipts([asked, answered])[7].first.from, 'Supervisor (Haiku)');
    assert.strictEqual(ow.receipts([asked, Object.assign({}, answered, { topic: 'supervisor' })])[7].first, null);
    assert.match(runs[0].told, /The owner's order is an order\. Carry it out as he said it; do not ask him to confirm/);
    reply = { code: 0, out: said('') };
    sv.order(owner(10, 'resume')); await sv.ordersDone();
    assert.strictEqual(posted.length, 1, 'an empty answer posts nothing');
    reply = { code: 3, out: '', err: 'not signed in' };
    sv.order(owner(11, 'clear the Square')); await sv.ordersDone();
    assert.match(posted[1].message, /^Supervisor: Haiku could not take your order #11 \(Claude Code ended with 3: not signed in\)\. Nothing was changed\./);
    assert.strictEqual(posted[1].replyTo, 11);
    ok('an order is run once and in turn, its answer is posted as the supervisor in reply to it, a failure is told to the owner');
  } finally {
    require('child_process').spawn = realSpawn;
    delete process.env.ANTHROPIC_KEY_FILE; delete process.env.ANTHROPIC_API_KEY;
    try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/3 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
