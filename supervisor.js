'use strict';
// The supervisor: what keeps the board working when nobody is looking at it.
//
// It has two halves, and the split is the point.
//
// What can be decided by a rule is decided here, in the board's own process,
// with no model involved: which project is asleep on mail addressed to it, which
// stand has been held too long, which attachment still has no description, which
// project's session went quiet with work its handover slice does not cover.
//
// The supervisor never wakes or pokes a session (owner, 06.12.2026). It used to nudge a
// project asleep on its mail, chase the owner's unanswered messages and have the model
// write catch-up timelines and rescue notes to sleeping projects: every one of those was
// a turn spent by a session to learn that somebody had noticed it was idle. Who sleeps on
// what is shown to the owner on the board, and he decides whom to wake. The one message
// the supervisor addresses to a session is the quota stop (quota-watch.js), once, to the
// lead that owns the line.
//
// What needs reading and judgement goes to one Antigravity conversation on a
// fast, cheap model (Gemini Flash by default), started by the board itself and
// held to a short written rule sheet (SUPERVISOR.md): describe a picture, answer
// the owner in its own room. It hands out no tasks and changes no project.
//
// All of it is the owner's to switch: bridge_config.json → supervisor, and the
// switch on the board. Off means off: no tick, no conversation.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const antigravity = require('./antigravity-api');
// Every message to the supervisor goes on Flash at its set effort (wake-antigravity.js modelFor).
const tellModel = (conv, text) => require('./wake-antigravity').deliverTo(conv, text);
const { createMailbox } = require('./mailbox');
const { projectName } = require('./project-line');
const { STALE_HOURS } = require('./stands');
const { createGuard } = require('./db-guard');
const quota = require('./antigravity-quota');
const claudeQuota = require('./claude-quota');
const alert = require('./alert');
const { createQuotaWatch } = require('./quota-watch');
const rescue = require('./rescue');
const { isHuman } = require('./room-routing');
const imageDescribe = require('./image-describe');
const haikuSupervisor = require('./supervisor-haiku');

const ME = 'supervisor/board';
// who: which model does the supervisor's reading. 'antigravity': its Antigravity conversation (Gemini). 'haiku': Claude Haiku
// on the owner's API credits; Antigravity is not started or asked for it. 'auto': Antigravity while it has quota, Haiku when
// it has none. What needs no model (quotas, the database, cut-off sessions' slices) is the board's own work in every case.
const WHO = ['antigravity', 'haiku', 'auto'];
const DEFAULTS = { enabled: false, who: 'antigravity', model: 'flash', everyMinutes: 10, nudgeAfterMinutes: 10, catchUpAfterMinutes: 30,
                   conversation: '', room: '', rulesSeen: '', guard: null, handled: {} };
const RESCUE_QUIET_MIN = 30;   // no commit, no slice, no changed file younger than this: the project is really quiet
const DAY = 24 * 3600e3;
const DESCRIBE_WAIT_MIN = 4;   // the supervisor's model was asked for a description and has not written it in this long

function createSupervisor({ bridgeDb, cardsLib, router, home, wake, launch }) {
  const configFile = path.join(home, 'bridge_config.json');
  const mailbox = createMailbox(bridgeDb, router);
  const guard = createGuard({ bridgeDb, home });
  let lastAlarm = '';
  let status = { lastTick: '', sleepers: [], stands: [], describing: 0, rescues: [], catchups: [], lastError: '', sent: '' };
  let timer = null;

  const readAll = () => { try { return JSON.parse(fs.readFileSync(configFile, 'utf8')) || {}; } catch (_) { return {}; } };
  // What it has handled is marked by message number: marks of another database are no marks (bridge-db.js boardId).
  const boardNow = () => { try { return bridgeDb.boardId(); } catch (_) { return ''; } };
  const config = () => {
    const c = Object.assign({}, DEFAULTS, readAll().supervisor || {});
    if (c.board && c.board !== boardNow()) c.handled = {};
    return c;
  };
  function save(patch) {
    return require('./config-file').patch(configFile, now => {
      const mine = Object.assign({}, DEFAULTS, now.supervisor || {});
      if (mine.board && mine.board !== boardNow()) mine.handled = {};
      return { supervisor: Object.assign(mine, patch, { board: boardNow() }) };
    }).supervisor;
  }

  // A line on the board from the supervisor itself (the rule half, not the model).
  function say({ to, toSession, room, text, status: st, replyTo, priority, topic, from }) {
    const rec = {
      ts: new Date().toISOString(), from: from || 'Supervisor', fromSession: ME, room: room || '', to: to || 'all',
      toSession: toSession || '', replyTo: replyTo || null, topic: topic || 'supervisor', priority: priority || 'normal', status: st || 'info',
      progress: '', message: text, file: null, readBy: []
    };
    rec.id = bridgeDb.addMessage(rec).id;
    if (rec.room) bridgeDb.touchRoom(rec.room);
    try { if (wake) wake(rec); } catch (_) {}
    return rec.id;
  }

  // ── what a rule can see ────────────────────────────────────────────────────────────────

  function digest() {
    const cfg = config();
    const now = Date.now();
    const cards = new Map();
    try { for (const c of cardsLib.claudeCardsEverywhere()) cards.set(c.id, c); } catch (_) {}
    let floor = 0;
    try {
      const r = bridgeDb.getDb().prepare('SELECT COALESCE(MIN(id), 0) n FROM messages WHERE ts > ?').get(new Date(now - DAY).toISOString());
      floor = Math.max(0, (r.n || 1) - 1);
    } catch (_) {}

    // What the supervisor itself wrote (its reminders, its timelines) is never a reason to
    // call a project asleep: it would otherwise feed on its own mail.
    const own = m => m.fromSession === ME || (cfg.conversation && m.fromSession === cfg.conversation);
    const sleepers = [], rescues = [], catchups = [];
    let lines = new Map();
    try { lines = bridgeDb.readLines(); } catch (_) {}
    for (const [line, members] of lines) {
      const windows = members.map(m => m.member).filter(w => /^local_/.test(w) && cards.has(w));
      if (!windows.length) continue;
      const lastActive = Math.max(...windows.map(w => Date.parse(cards.get(w).activeAt || 0) || 0));
      const live = windows.filter(w => now - (Date.parse(cards.get(w).activeAt || 0) || 0) < 14 * DAY);
      if (!live.length) continue;

      // Unread by the project: unread by every one of its windows. A broadcast on
      // the Square (no room, no addressee window) is nobody's task in particular:
      // one old urgent notice there would otherwise make every project a sleeper.
      let unread = null;
      for (const w of live) {
        const box = mailbox.open('Claude', w, w);
        const ids = new Map(mailbox.urgentFor('Claude', w, w, Math.max(box.cursor, floor))
          .filter(m => !own(m) && (m.room || m.toSession)).map(m => [m.id, m]));
        if (unread === null) unread = ids;
        else for (const id of [...unread.keys()]) if (!ids.has(id)) unread.delete(id);
        if (!unread.size) break;
      }
      if (unread && unread.size) {
        const list = [...unread.values()].sort((a, b) => a.id - b.id);
        const minutes = Math.round((now - Date.parse(list[0].ts)) / 60000);
        if (minutes >= cfg.nudgeAfterMinutes) {
          const s = { line, name: projectName(line) || line, ids: list.map(m => m.id), minutes,
                      rooms: [...new Set(list.map(m => m.room).filter(Boolean))] };
          sleepers.push(s);
          // Asleep long enough that a reminder is not going to do it: the project gets a
          // timeline of what it missed, once per batch of new mail.
          const top = s.ids[s.ids.length - 1];
          if (minutes >= cfg.catchUpAfterMinutes && !(Number(cfg.handled['catchup:' + line]) >= top)) {
            catchups.push({ line, name: s.name, ids: s.ids, minutes, rooms: s.rooms, top,
                            into: list[list.length - 1].room || s.rooms[s.rooms.length - 1] || '' });
          }
        }
      }

      // Work the slice does not cover, in a project whose session went quiet.
      const idle = now - lastActive;
      if (idle > RESCUE_QUIET_MIN * 60000 && idle < DAY && fs.existsSync(path.join(line, '.git'))) {
        const r = rescueState(line);
        if (r && cfg.handled['rescue:' + line] !== r.key) rescues.push(Object.assign({ line, name: projectName(line) || line,
          idleMinutes: Math.round(idle / 60000) }, r));
      }
    }

    const stands = bridgeDb.readStands()
      .filter(s => now - Date.parse(s.since) > STALE_HOURS * 3600e3)
      .map(s => ({ stand: s.stand, holder: router.nameOf(s.holder), hours: Math.round((now - Date.parse(s.since)) / 3600e3) }));
    // A description that was asked for and has been written is done.
    for (const q of bridgeDb.readDescriptions('asked')) {
      let written = true;
      try { written = !fs.readFileSync(q.md, 'utf8').includes('_Not described yet.'); } catch (_) {}
      if (written) bridgeDb.setDescriptionState(q.md, 'done');
    }
    const describing = bridgeDb.readDescriptions('pending');
    return { sleepers, rescues, catchups, stands, describing };
  }

  // The rule sheet as the conversation last read it: a changed sheet is read again
  // before anything else is asked of it.
  const rulesFile = path.join(home, 'skill', 'agent-bridge', 'references', 'SUPERVISOR.md');
  function rulesPrint() {
    try { return require('crypto').createHash('sha1').update(fs.readFileSync(rulesFile)).digest('hex').slice(0, 12); }
    catch (_) { return ''; }
  }

  // Dirty files, or commits made after the handover slice was last written — in a project
  // nobody is working in. A project's windows can all look idle while it is being worked on
  // from a window opened in another folder (the parent folder, another account's copy), so
  // the files are asked too: a commit, a slice or a changed file younger than the quiet
  // period means somebody is there, and there is nothing to rescue yet.
  function rescueState(folder) {
    const git = (...args) => {
      const r = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      return r.status === 0 ? String(r.stdout || '').trim() : null;
    };
    const dirty = git('status', '--porcelain');
    const head = git('log', '-1', '--format=%H %ct');
    if (dirty === null || !head) return null;
    const [sha, when] = head.split(' ');
    let sliceAt = 0;
    try { sliceAt = fs.statSync(path.join(folder, '.agents', 'HANDOFF.md')).mtimeMs; } catch (_) {}
    // Untracked files are not work a session left unwritten: strays and build output sit there for weeks.
    const changed = dirty ? dirty.split('\n').filter(l => l && !l.startsWith('??')) : [];
    const files = changed.length;
    const lagging = sliceAt > 0 && Number(when) * 1000 > sliceAt + 60000;
    if (!files && !lagging) return null;
    const quietSince = Date.now() - RESCUE_QUIET_MIN * 60000;
    if (Number(when) * 1000 > quietSince || sliceAt > quietSince) return null;
    for (const l of changed) {
      // The status letters and then the name; the first line has lost its leading space to trim().
      const name = l.replace(/^\s*\S+\s+/, '').split(' -> ').pop().replace(/^"|"$/g, '');
      try { if (fs.statSync(path.join(folder, name)).mtimeMs > quietSince) return null; } catch (_) {}
    }
    return { key: sha.slice(0, 12) + ':' + files, dirty: files, slice: sliceAt ? (lagging ? 'older than the last commit' : 'current') : 'none' };
  }

  // ── what a rule can do ─────────────────────────────────────────────────────────────────

  // The database first, before anything is read from it: see db-guard.js. A loss or a
  // damaged file is told to the owner once, in the supervisor's room; a large loss is
  // already put back by the time he reads it.
  function watchDatabase(room) {
    const g = guard.check(config().guard);
    if (g.seen) save({ guard: g.seen });
    if (g.problem && g.problem !== lastAlarm) {
      const r = g.repaired;
      say({ to: 'all', toSession: 'human/web', room, status: r && !r.error ? 'done' : 'blocked',
        text: 'Supervisor, database guard: ' + g.problem + '.' +
          (r ? (r.error ? ' Repair failed: ' + r.error : ` Restored ${r.restored} message(s), #${r.first}–#${r.last}, from that snapshot.`)
             : (g.lost ? ' Too few to restore unasked: POST /api/supervisor {"repair":true} puts them back.' : '')) });
    }
    lastAlarm = g.problem;
    return { ok: g.ok, problem: g.problem, lost: g.lost, repaired: g.repaired, snapshot: g.snapshot };
  }

  // Quotas have a ticker of their own (quota-watch.js): Antigravity's and Claude's, the
  // warning window, stopping the helpers and the leads, and starting them again on the
  // owner's word. Every minute it listens for that word; every second minute it measures.
  const quotaWatch = createQuotaWatch({ bridgeDb, cardsLib, router, say, alert, gemini: quota, claude: claudeQuota,
                                        config, save, isHuman });
  let quotaTimer = null, quotaRound = 0, quotaBusy = false;
  async function quotaTick(force) {
    if (quotaBusy || (!config().enabled && !force)) return status.quota;
    if (bridgeDb.boardPaused && bridgeDb.boardPaused()) return status.quota;
    quotaBusy = true;
    try {
      const r = await quotaWatch.tick(config().room || '', { wordsOnly: !force && (quotaRound++ % 2 === 1) });
      if (r.gemini || r.claude) status.quota = r;
      else if (r.resumed) status.quota = Object.assign({}, status.quota || {}, { resumed: r.resumed, paused: [] });
    } catch (e) { status.quota = { error: e.message }; }
    quotaBusy = false;
    return status.quota;
  }

  // A session cut off in the middle of its work — the usage limit, a crash, a closed
  // window — left nothing but its transcript. What it was doing is read from there and
  // written into the project's slice, so the next window starts from it (rescue.js).
  // The StopFailure hook does the same the moment a turn fails; this round catches the
  // sessions that died without a word. Once per ending of a transcript.
  function rescueCutOff(room) {
    const out = [];
    const handled = Object.assign({}, config().handled || {});
    let cards = [];
    try { cards = cardsLib.claudeCardsEverywhere(); } catch (_) {}
    const folders = new Map();
    for (const c of cards) {
      if (c.archived || !c.project) continue;
      const idle = Date.now() - (Date.parse(c.activeAt || 0) || 0);
      if (idle < rescue.QUIET_MIN * 60000 || idle > DAY) continue;
      folders.set(String(c.project).toLowerCase(), c.project);
    }
    for (const folder of folders.values()) {
      let r = null;
      try { r = rescue.rescueProject(folder, { seen: handled['cut:' + folder.toLowerCase()] }); } catch (_) {}
      if (!r || !r.written) continue;
      handled['cut:' + folder.toLowerCase()] = r.key;
      const name = projectName(folder.split(String.fromCharCode(92)).join('/')) || folder;
      say({ to: 'all', toSession: 'human/web', room, status: 'info',
        text: `Supervisor: the session of project "${name}" was cut off (${r.why}). What it was doing is saved in its slice: ${r.file}.` });
      const no = alert.show(alert.t('headCut'), [alert.t('cut', { project: name, why: r.why })]);
      out.push({ project: name, why: r.why, alertError: no || undefined });
    }
    if (out.length) save({ handled });
    return out;
  }

  function repairDatabase() {
    const r = guard.repair((config().guard || {}).since);
    if (!r.error) save({ guard: Object.assign({}, config().guard || {}, guard.live()) });
    return r;
  }

  // ── the model half ─────────────────────────────────────────────────────────────────────

  async function ensureConversation() {
    let cfg = config();
    const known = id => { try { return cardsLib.geminiCards().some(c => c.id === id); } catch (_) { return false; } };
    if (!cfg.conversation || !known(cfg.conversation)) {
      const print = rulesPrint();
      let model = 'flash';
      try {
        const models = require('./helper-models');
        const r = models.resolve(await models.catalogue(), { model: 'flash', effort: require('./settings').get('supervisorEffort') });
        if (!r.error) model = r.model.id;
      } catch (_) {}
      const id = await antigravity.create({
        model, title: 'Board supervisor',
        prompt: 'You are the supervisor of the agent-bridge board on this machine. Read the file ' + rulesFile +
          ' now, completely, and follow it exactly from here on. Do nothing else yet: the board will send you your ' +
          'conversation id, your room and your first tasks in the next message. Reply with the single word READY.'
      });
      cfg = save({ conversation: id, room: '', rulesSeen: print });
    }
    if (!cfg.room || !bridgeDb.getRoom(cfg.room)) {
      const room = bridgeDb.createRoom('Supervisor', [{ card: cfg.conversation, agent: 'Gemini' }], '');
      cfg = save({ room: room.id });
    }
    return cfg;
  }

  // A picture the supervisor's model will not describe is described by Haiku on the owner's API credits instead
  // (image-describe.js), so that no working session looks at it on its own quota. "Will not": the supervisor is
  // off, Gemini's quota ran out, or it was asked and did not write. Without an API key nothing happens here. Runs
  // at every round, and by itself shortly after a file is attached (sweepSoon), also with the supervisor off.
  const describingNow = new Set();
  async function sweepDescriptions() {
    const cfg = config(), now = Date.now(), done = [];
    if (bridgeDb.boardPaused && bridgeDb.boardPaused()) return done;
    const age = t => (now - (Date.parse(t || 0) || now)) / 60000;
    for (const q of bridgeDb.readDescriptions('pending').concat(bridgeDb.readDescriptions('asked'))) {
      if (describingNow.has(q.md) || !imageDescribe.waiting(q.md)) continue;
      const reason = !cfg.enabled ? 'the supervisor is off'
        : cfg.who === 'haiku' ? 'the supervisor runs on Haiku'
        : (cfg.paused || {}).gemini ? 'the supervisor\'s model is out of quota'
        : q.state === 'asked' && age(q.asked_at) >= DESCRIBE_WAIT_MIN ? 'the supervisor did not write it'
        : q.state === 'pending' && age(q.created) >= Math.max(2, Number(cfg.everyMinutes) || 10) + DESCRIBE_WAIT_MIN ? 'the supervisor was not reached'
        : '';
      if (!reason || imageDescribe.cannot(q.source)) continue;
      describingNow.add(q.md);
      try {
        const r = await imageDescribe.describe(q.source, q.md, { reason });
        if (r.written || r.why === 'already described') bridgeDb.setDescriptionState(q.md, 'done');
        if (r.written) done.push(q.md);
      } catch (e) { status.lastError = 'Picture description on API credits: ' + e.message; }
      describingNow.delete(q.md);
    }
    return done;
  }
  // After a file was attached: at once (the supervisor may be off or out of quota), and once more when its model has had its time.
  function sweepSoon() {
    for (const ms of [1500, (DESCRIBE_WAIT_MIN * 60 + 20) * 1000]) {
      const t = setTimeout(() => { sweepDescriptions().catch(() => {}); }, ms);
      if (t.unref) t.unref();
    }
  }

  // The owner's order in the supervisor's room, when Haiku reads for the supervisor (the switch says so, or it is on
  // "auto" and Antigravity has no quota): a one-off Claude Code run on Haiku does it (supervisor-haiku.js) and the board
  // posts what it answered, as the supervisor. One run at a time, in the order the orders came; each message once.
  // -> true when the message is taken here, so the caller does not wake the Antigravity conversation for it.
  const takesOrder = rec => haikuSupervisor.takes(config(), rec);
  const ordersSeen = new Set();
  let orderChain = Promise.resolve();
  function order(rec) {
    if (!takesOrder(rec)) return false;
    if (ordersSeen.has(rec.id)) return true;
    ordersSeen.add(rec.id);
    const text = String(rec.message || '').trim();
    if (!text) return true;
    const room = config().room;
    // Seen at once under his message ("read by Supervisor (Haiku)"), while the run that answers it is still starting.
    try { bridgeDb.updateMessage(rec.id, { readBy: (rec.readBy || []).concat(['Supervisor (Haiku)/' + ME]) }); } catch (_) {}
    orderChain = orderChain.then(async () => {
      try {
        const history = bridgeDb.readAllMessages({ room, limit: 16 }).filter(m => m.id < rec.id);
        const r = await haikuSupervisor.run({ home, rulesFile, room, order: { id: rec.id, text }, history });
        // Signed so that the owner sees who answered: the Antigravity conversation signs as Gemini, this one as Haiku.
        if (r.text) say({ from: 'Supervisor (Haiku)', topic: 'supervisor-answer', to: 'all', toSession: 'human/web', room, replyTo: rec.id, text: r.text });
        status.sent = `an order of the owner (#${rec.id}) was done by Haiku on ${r.paidBy === 'credits' ? 'API credits' : 'the Claude quota'}`;
      } catch (e) {
        status.lastError = 'Haiku: ' + e.message;
        say({ to: 'all', toSession: 'human/web', room, replyTo: rec.id,
          text: `Supervisor: Haiku could not take your order #${rec.id} (${e.message}). Nothing was changed. Write it again, or switch the supervisor model on the board.` });
      }
    });
    return true;
  }

  function tasksFor(d) {
    const tasks = [];
    for (const q of d.describing.slice(0, 3)) {
      tasks.push({ kind: 'describe', key: q.md, text: `DESCRIBE — source: ${q.source} — write into: ${q.md}` });
    }
    return tasks;
  }

  async function tick(force) {
    const cfg0 = config();
    try { await sweepDescriptions(); } catch (_) {}
    if (!cfg0.enabled && !force) return status;
    if (bridgeDb.boardPaused && bridgeDb.boardPaused()) return status;      // the owner stopped the work: nobody is chased or woken
    const next = { lastTick: new Date().toISOString(), sleepers: [], stands: [], describing: 0, rescues: [], catchups: [], lastError: '', sent: '' };
    try {
      next.database = watchDatabase(cfg0.room || '');
      next.quota = status.quota || null;
      next.cut = rescueCutOff(cfg0.room || '');
      const d = digest();
      next.sleepers = d.sleepers; next.stands = d.stands; next.describing = d.describing.length;
      next.rescues = d.rescues.map(r => ({ name: r.name, dirty: r.dirty, slice: r.slice, idleMinutes: r.idleMinutes }));
      // On Haiku the supervisor has no Antigravity conversation to keep: pictures are described by sweepDescriptions above,
      // and only its room is needed, for the board's own warnings and the owner's words.
      const haiku = cfg0.who === 'haiku';
      const tasks = haiku ? [] : tasksFor(d);
      let cfg = cfg0;
      if (haiku && cfg0.enabled && (!cfg0.room || !bridgeDb.getRoom(cfg0.room))) {
        try { cfg = save({ room: bridgeDb.createRoom('Supervisor', [{ card: ME, agent: 'Supervisor' }], '').id }); next.sent = 'the supervisor room was created'; }
        catch (e) { next.lastError = 'The supervisor room: ' + e.message; }
      }
      // Switched on means it is there: its conversation and its room exist from the first
      // round, work or no work. They used to be made only when the first task turned up,
      // so on a quiet machine the owner switched the supervisor on and found nothing in
      // Antigravity and no room to write to it in (16.11.2026, the second machine).
      const first = !cfg0.conversation || !cfg0.room;
      if (!haiku && (cfg0.enabled || tasks.length)) {
        try {
          cfg = await ensureConversation();
          if (first && cfg.conversation && cfg.room) {
            // It was promised its id and its room "in the next message"; with no task to
            // carry them it would never learn either, and could not answer the owner.
            if (!tasks.length) {
              tellModel(cfg.conversation, `Board supervisor: you are set up. Your sessionId: ${cfg.conversation}. ` +
                `Your room: ${cfg.room}. There is no task yet. The owner writes to you in that room; answer him there, ` +
                'as SUPERVISOR.md says. Reply with nothing now.');
            }
            next.sent = 'the supervisor conversation and its room were created';
          }
        } catch (e) {
          next.lastError = 'Antigravity: ' + e.message;
          // There is work for the model, or the supervisor has never been started, and its
          // application is closed: start it; the next round delivers.
          const need = tasks.length || first;
          try { if (need && launch && launch('antigravity').length) next.lastError += ' — Antigravity was started, the supervisor follows next round'; } catch (_) {}
        }
      }
      next.catchups = d.catchups.map(c => ({ name: c.name, into: c.into, unread: c.ids.length, minutes: c.minutes }));
      // A conversation that read an older rule sheet reads the new one first — also when
      // there is no task, because the owner may write to it at any moment.
      const print = rulesPrint();
      const reread = !haiku && cfg.conversation && print && cfg.rulesSeen !== print && !next.lastError
        ? `Your rules changed. Read ${rulesFile} again now, completely; it replaces what you read before. ` : '';
      if (reread && !tasks.length) {
        tellModel(cfg.conversation, reread + 'Then stop; reply with nothing.');
        save({ rulesSeen: print });
      }
      if (tasks.length && cfg.conversation && !next.lastError) {
        tellModel(cfg.conversation, reread +
          `Board supervisor tasks. Your sessionId: ${cfg.conversation}. Your room: ${cfg.room}. ` +
          'Do these in order, exactly as SUPERVISOR.md says, then stop.\n' +
          tasks.map((t, i) => `${i + 1}. ${t.text}`).join('\n'));
        const handled = Object.assign({}, cfg.handled || {});
        for (const t of tasks) {
          if (t.kind === 'describe') bridgeDb.setDescriptionState(t.key, 'asked');
        }
        save(reread ? { handled, rulesSeen: print } : { handled });
        next.sent = `${tasks.length} task(s) to the supervisor conversation`;
      }
    } catch (e) {
      next.lastError = e.message;
    }
    status = next;
    return status;
  }

  function schedule() {
    if (timer) { clearInterval(timer); timer = null; }
    if (quotaTimer) { clearInterval(quotaTimer); quotaTimer = null; }
    const cfg = config();
    if (!cfg.enabled) return;
    const every = Math.max(2, Number(cfg.everyMinutes) || 10) * 60000;
    timer = setInterval(() => { tick(false).catch(() => {}); }, every);
    if (timer.unref) timer.unref();
    setTimeout(() => { tick(false).catch(() => {}); }, 45000).unref();
    quotaTimer = setInterval(() => { quotaTick(false).catch(() => {}); }, 60000);
    if (quotaTimer.unref) quotaTimer.unref();
    setTimeout(() => { quotaTick(false).catch(() => {}); }, 20000).unref();
  }

  // The owner's switch. Only these keys are his to set from the board.
  function configure(patch) {
    const clean = {};
    if (typeof patch.enabled === 'boolean') clean.enabled = patch.enabled;
    if (WHO.includes(patch.who)) clean.who = patch.who;
    if (typeof patch.model === 'string' && /^[A-Za-z0-9_.-]{2,60}$/.test(patch.model)) clean.model = patch.model;
    if (Number(patch.everyMinutes) >= 2) clean.everyMinutes = Math.round(Number(patch.everyMinutes));
    if (Number(patch.nudgeAfterMinutes) >= 1) clean.nudgeAfterMinutes = Math.round(Number(patch.nudgeAfterMinutes));
    if (Number(patch.catchUpAfterMinutes) >= 5) clean.catchUpAfterMinutes = Math.round(Number(patch.catchUpAfterMinutes));
    if (patch.newConversation === true) { clean.conversation = ''; clean.room = ''; }
    const was = config();
    const cfg = save(clean);
    schedule();
    // The switch moved: the Antigravity conversation is told whether it is on duty (supervisor-haiku.js STAND_DOWN).
    const haikuNow = cfg.who === 'haiku', haikuWas = was.who === 'haiku';
    if (cfg.enabled && cfg.conversation && haikuNow !== haikuWas) {
      try { tellModel(cfg.conversation, haikuNow ? haikuSupervisor.STAND_DOWN : haikuSupervisor.STAND_UP); } catch (_) {}
    }
    // Just switched on, or asked for a new conversation: do the first round now, not in
    // 45 seconds — the owner is looking at Antigravity, waiting for it to appear.
    if (cfg.enabled && (!was.enabled || !cfg.conversation)) tick(false).catch(() => {});
    return cfg;
  }

  function view() {
    const cfg = config();
    return { enabled: cfg.enabled, who: WHO.includes(cfg.who) ? cfg.who : 'antigravity', haikuKey: Boolean(imageDescribe.apiKey()), model: cfg.model, everyMinutes: cfg.everyMinutes, nudgeAfterMinutes: cfg.nudgeAfterMinutes,
             conversation: cfg.conversation, room: cfg.room, paused: Object.keys(cfg.paused || {}), status };
  }

  const checkDatabase = () => Object.assign({ sound: guard.sound() || 'ok' }, guard.live());

  const resume = only => quotaWatch.resume(only === 'gemini' || only === 'claude' ? only : '', config().room || '');

  return { start: schedule, tick, quotaTick, resume, digest, configure, view, repairDatabase, checkDatabase, sweepDescriptions, sweepSoon, order, takesOrder, ordersDone: () => orderChain, ME };
}

module.exports = { createSupervisor, ME };
