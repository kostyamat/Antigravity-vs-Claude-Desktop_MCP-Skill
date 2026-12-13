const fs = require('fs');
const path = require('path');
const antigravity = require('./antigravity-api');
const { RULE: OWNER_RULE } = require('./owner-waiting');

const SCRIPTS_DIR = path.resolve(__dirname);
let lastWokenId = 0;
// How long a delivery on a chosen model may wait for a busy helper (antigravity-api sendAs).
// A short-lived process (a hook) sets 0: it cannot wait, so a busy helper gets it the plain way.
let waitMs;
function setWaitLimit(ms) { waitMs = ms; }

// What a message to this conversation is to be answered on: the sender's pick for this one message
// (rec.modelWant: { model?, effort?, kind? }), else, for a helper with a recorded model, that model
// named outright on every message. A helper is never left on "whatever it is on now": the picker in
// the application, or a window paired as it was, put helpers on Claude Sonnet, for which Antigravity
// gives very little quota (owner, 24.11.2026). A recorded model not of Google's own → Flash medium.
// null = a conversation that is nobody's helper, or one whose model was never recorded.
function modelFor(convId, rec) {
  const w = rec.modelWant;
  if (w && (w.model || w.effort || w.kind)) return w;
  // The board supervisor: Flash, at the effort set on the Settings tab (owner, 24.11.2026).
  try {
    const sup = (JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, 'bridge_config.json'), 'utf8')).supervisor || {}).conversation;
    if (sup && sup === convId) return { model: 'flash', effort: require('./settings').get('supervisorEffort') };
  } catch (_) {}
  try {
    const h = require('./bridge-db').readHelpers().find(x => x.helper === convId);
    const standing = h && (h.model || h.own_model);
    if (standing && standing.startsWith('gemini-')) return { model: standing };
    if (standing) return { model: 'flash', effort: 'medium' };
  } catch (_) {}
  return null;
}

// A helper that Antigravity does not know: the sender is told (helper-missing.js), the sweep ends a deleted one's pair.
function missing(convId, rec) {
  return why => {
    try {
      const m = require('./helper-missing');
      m.report(convId, rec, why, { bridgeDb: require('./bridge-db'), gone: id => require('./antigravity-gone').gone(id) });
    } catch (_) {}
  };
}

function deliver(convId, prompt, where, rec) {
  const want = modelFor(convId, rec);
  const onMissing = missing(convId, rec);
  if (!want) return antigravity.send(convId, prompt, where, onMissing);
  const models = require('./helper-models');
  models.catalogue().then(list => {
    // An effort alone keeps the helper's family: its standing model, else the one it began on.
    let w = want;
    if (!w.model && !w.kind) {
      const h = require('./bridge-db').readHelpers().find(x => x.helper === convId) || {};
      w = Object.assign({ model: h.model || h.own_model || 'flash' }, w);
    }
    const r = models.resolve(list, w);
    if (r.error) throw new Error(r.error);
    return antigravity.sendAs(convId, prompt, r.model.name, { where, waitMs, onMissing });
  }).catch(e => {
    try { fs.appendFileSync(path.join(SCRIPTS_DIR, 'bridge_mcp.log'), `${new Date().toISOString()} wakeAntigravity: #${rec.id} on ${JSON.stringify(want)} - ${e.message}; delivered on its own model\n`); } catch (_) {}
    antigravity.send(convId, prompt, where, onMissing);
  });
}

// A word to a room, addressed to nobody in particular: which Antigravity conversations of the room it is given to.
// The one rule of mailbox.js, the same as for a Claude window: it must be room mail for that member (the owner, the
// room's lead, or a member who is waiting), and the member must be at work now - it spoke on the board or read it
// within activeWindowMinutes - unless the message may wake a sleeper (the owner's Wake).
function roomTargets(rec, deps) {
  const out = [];
  try {
    const bridgeDb = (deps && deps.bridgeDb) || require('./bridge-db');
    const router = (deps && deps.router) || require('./room-routing').createRouter(bridgeDb, require('./cards'));
    const mailbox = require('./mailbox').createMailbox(bridgeDb, router);
    const activeMs = require('./settings').get('activeWindowMinutes') * 60e3;
    const isUuid = s => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(s || '');
    const room = bridgeDb.getRoom(String(rec.room).trim());
    const m = Object.assign({ ts: new Date().toISOString(), to: 'all', toSession: '' }, rec);
    const since = new Date(Date.now() - activeMs).toISOString();
    const db = bridgeDb.getDb();
    // A helper waits for its lead's work, so its long silence is not sleep: in its own room it is woken whatever its last activity.
    const ownHelper = new Set((bridgeDb.readHelpers ? bridgeDb.readHelpers() : []).filter(h => String(h.room || '') === String(rec.room).trim()).map(h => h.helper));
    for (const mem of (room && room.members) || []) {
      if (!isUuid(mem.card) || mem.card === String(rec.fromSession || '').trim()) continue;
      const box = mailbox.open('Gemini', mem.card, mem.card);
      if (!box.isUrgent(m) || !box.isRoomMail(m)) continue;
      let active = false;
      try {
        active = !!db.prepare('SELECT 1 x FROM messages WHERE from_session = ? AND ts > ? LIMIT 1').get(mem.card, since) ||
          !!db.prepare('SELECT 1 x FROM sessions WHERE (session_id = ?1 OR canonical_id = ?1) AND last_seen > ?2 LIMIT 1').get(mem.card, since);
      } catch (_) {}
      if (active || ownHelper.has(mem.card) || box.wakesDormant(m)) out.push(mem.card);
    }
  } catch (_) {}
  return out;
}
function wakeAntigravity(rec) {
  // A test run posts to windows that do not exist; it must not reach into the real client.
  if (process.env.AGENT_BRIDGE_NO_WAKE) return;
  try { if (require('./bridge-db').boardPaused()) return; } catch (_) {}   // the owner stopped the work
  try {
    const id = Number(rec.id || 0);
    if (id && id <= lastWokenId) return;
    const to = (rec.to || 'all').toLowerCase();
    const from = (rec.from || '').toLowerCase();
    if (to !== 'gemini' && to !== 'all') return;
    if (String(rec.priority || '').toLowerCase() === 'fyi' || rec.status === 'ack') return;   // read whenever, never injected


    // Resolve target conversation IDs
    const targetConvIds = new Set();
    const isUuid = s => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(s || '');

    const toSess = (rec.toSession || '').trim();

    if (toSess && toSess !== 'all') {
      // Direct addressing to a specific session or alias
      if (isUuid(toSess)) {
        targetConvIds.add(toSess);
      }
      try {
        const bridgeDb = require('./bridge-db');
        const aliases = bridgeDb.resolveSessionAliases(toSess);
        for (const a of aliases) {
          if (isUuid(a)) targetConvIds.add(a);
        }
      } catch (_) {}

      const convsFile = path.join(SCRIPTS_DIR, 'gemini_convs.json');
      if (fs.existsSync(convsFile)) {
        try {
          const convs = JSON.parse(fs.readFileSync(convsFile, 'utf8'));
          if (convs[toSess] && isUuid(convs[toSess])) {
            targetConvIds.add(convs[toSess]);
          }
        } catch (_) {}
      }
    }
    else if ((rec.room || '').trim()) {
      for (const c of roomTargets(rec)) targetConvIds.add(c);
    }
    // Nothing else reaches a conversation (owner, 06.12.2026): a P0 to everyone on the Square used to be injected
    // into every conversation there is, each of which then read the board to find it was not for it.

    // Do not wake sender session if sender is Gemini
    if (from.startsWith('gemini')) {
      const fromSess = (rec.fromSession || '').trim();
      if (isUuid(fromSess)) targetConvIds.delete(fromSess);
      try {
        const bridgeDb = require('./bridge-db');
        const aliases = bridgeDb.resolveSessionAliases(fromSess);
        for (const a of aliases) {
          if (isUuid(a)) targetConvIds.delete(a);
        }
      } catch (_) {}
    }

    // The owner's word in the supervisor's room, while Haiku reads for the supervisor: its Antigravity conversation stays
    // asleep, whoever asked for the wake (the board, the MCP server, a hook): one answer, not two (owner, 06.12.2026).
    try {
      const sup = JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, 'bridge_config.json'), 'utf8')).supervisor || {};
      if (sup.conversation && require('./supervisor-haiku').takes(sup, rec)) targetConvIds.delete(sup.conversation);
    } catch (_) {}

    if (!targetConvIds.size) return;

    // Every way this can fail used to return quietly, so a waker that had
    // stopped working looked exactly like a board with nothing to say. The
    // owner had to open the window and tell the session to read the board,
    // with no hint anywhere that delivery had failed. Leave a trace.
    const giveUp = (why) => {
      try {
        fs.appendFileSync(path.join(SCRIPTS_DIR, 'bridge_mcp.log'),
          `${new Date().toISOString()} wakeAntigravity: #${rec.id} not delivered - ${why}` + "\n");
      } catch (_) {}
    };

    // Where the running Antigravity listens, and with which token (antigravity-api.js).
    let where;
    try { where = antigravity.locate(); } catch (e) { return giveUp(e.message); }
    // Marked only now. Marked before, a message posted while Antigravity was closed
    // failed here, counted as woken anyway, and when the board had started
    // Antigravity for it the queued delivery was refused as a repeat: the owner
    // watched the application open and heard nothing.
    if (id) lastWokenId = id;

    const bodyText = rec.text || rec.message || '';
    // The old wording ended with "Give immediate ACK with status: working or
    // reply" — so every woken session dutifully posted a receipt, and one
    // remark from the human drew seven of them in a couple of minutes. The
    // waker was ordering the very noise the board was drowning in.
    // The owner is the exception to "no receipts": he gives tasks on the board
    // and reads the results there, and silence from every window reads as being
    // ignored.
    const fromOwner = /^human/i.test(String(rec.fromSession || ''));
    const prompt = `🔔 Board message #${rec.id} from ${rec.from}` +
      `${rec.topic ? ' (topic: ' + rec.topic + ')' : ''}${rec.room ? ' in room ' + rec.room : ''}\n` +
      `"${bodyText.slice(0, 300)}"\n` +
      `Read it with get_messages. Act on it if it is yours. ` +
      (fromOwner
        ? `This is from the owner. If it is for you: post_message with replyTo #${rec.id}` +
          `${rec.room ? ', room "' + rec.room + '"' : ''} is your FIRST action, before you read files or run anything. ` +
          OWNER_RULE + ` He watches the board, not this chat. ` +
          `Quote the point you answer with a "> " line and answer that point, not the whole message.`
        : `Do not reply to acknowledge - a receipt wakes the sender for nothing.`);
    for (const convId of targetConvIds) deliver(convId, prompt, where, rec);
  } catch (e) {
    try {
      fs.appendFileSync(path.join(SCRIPTS_DIR, 'bridge_mcp.log'), `${new Date().toISOString()} wakeAntigravity error: ${e.message}\n`);
    } catch (_) {}
  }
}

// A message the board itself sends to a conversation, on the model modelFor names for it.
function deliverTo(convId, text) {
  let where;
  try { where = antigravity.locate(); } catch (e) { return; }
  deliver(convId, text, where, { id: 0 });
}

module.exports = { wakeAntigravity, roomTargets, setWaitLimit, modelFor, deliverTo };
