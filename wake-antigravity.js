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
// gives very little quota (owner, 24.11.2026). A recorded model not of Google's own → the default of helper-models.js.
// null = a conversation that is nobody's helper, or one whose model was never recorded.
function modelFor(convId, rec) {
  const w = rec.modelWant;
  if (w && (w.model || w.effort || w.kind)) return w;
  // The board supervisor: the cheapest family ("flash" and whoever stands in for it), at the effort set on the Settings tab (owner, 24.11.2026).
  try {
    const sup = (JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, 'bridge_config.json'), 'utf8')).supervisor || {}).conversation;
    if (sup && sup === convId) return { model: 'flash', effort: require('./settings').get('supervisorEffort') };
  } catch (_) {}
  try {
    const h = require('./bridge-db').readHelpers().find(x => x.helper === convId);
    const standing = h && (h.model || h.own_model);
    if (standing && standing.startsWith('gemini-')) return { model: standing };
    if (standing) return Object.assign({}, require('./helper-models').DEFAULT);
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
      w = Object.assign({ model: h.model || h.own_model || models.DEFAULT.model }, w);
    }
    const r = models.resolve(list, w);
    if (r.error) throw new Error(r.error);
    return antigravity.sendAs(convId, prompt, r.model.name, { where, waitMs, onMissing });
  }).catch(e => {
    try { fs.appendFileSync(path.join(SCRIPTS_DIR, 'bridge_mcp.log'), `${new Date().toISOString()} wakeAntigravity: #${rec.id} on ${JSON.stringify(want)} - ${e.message}; delivered on its own model\n`); } catch (_) {}
    antigravity.send(convId, prompt, where, onMissing);
  });
}

// The Antigravity conversations a message wakes: its Gemini recipients (delivery.js, the one rule of who receives it), when it
// is mail at all (not fyi / ack / working), and of those the ones that may be woken now: one active within activeWindowMinutes
// (at work: any mail of its own reaches it), or a sleeping one on a COMMAND - the owner's word to it by its id, the word of
// the lead it helps (a helper waits for its lead's work, so its silence is not sleep), or the owner's Wake or a room lead's
// direct word (mailbox wakesDormant). Owner 13.12.2026: no tool wakes a session on its own, only the lead's or the owner's
// command; until then any sender naming a conversation by its id, or writing to any helper, woke it.
function targets(rec, deps) {
  const out = [];
  try {
    const delivery = require('./delivery');
    const bridgeDb = (deps && deps.bridgeDb) || require('./bridge-db');
    const router = (deps && deps.router) || require('./room-routing').createRouter(bridgeDb, require('./cards'));
    const mailbox = require('./mailbox').createMailbox(bridgeDb, router);
    // helper conversation -> every name of the lead it helps
    const leadOfHelper = new Map();
    for (const h of (bridgeDb.readHelpers ? bridgeDb.readHelpers() : [])) {
      if (h.stopped) continue;
      let names = [String(h.lead || '')];
      // The lead is a project (its folder) or a window: every window of that project is its own session and wakes it (owner 13.12).
      try { names = [...bridgeDb.resolveSessionAliases(String(h.lead || ''), {})].concat(names); } catch (_) {}
      try { names = names.concat(bridgeDb.lineMembers(String(h.lead || '')).map(x => String(x.member))); } catch (_) {}
      leadOfHelper.set(String(h.helper).toLowerCase(), new Set(names.map(x => String(x).trim().toLowerCase()).filter(Boolean)));
    }
    const from = String(rec.fromSession || '').trim().toLowerCase();
    const fromOwner = require('./people').hasOwnersWord(rec, bridgeDb);
    const db = bridgeDb.getDb();
    const now = Date.now(), activeMs = delivery.activeMs();
    for (const r of delivery.of(rec, { bridgeDb })) {
      if (!delivery.isUuid(r.card)) continue;
      const m = Object.assign({ ts: new Date().toISOString() }, rec);
      const named = String(rec.toSession || '').trim().toLowerCase() === r.card.toLowerCase();
      if (delivery.quietFor(rec, named)) continue;           // a note (ack, working) wakes only the one it names by id
      const myLead = leadOfHelper.get(r.card.toLowerCase());
      const command = (named && fromOwner) || (myLead && myLead.has(from)) || mailbox.open('Gemini', r.card, r.card).wakesDormant(m);
      if (command || now - delivery.lastActive(db, r.card) < activeMs) out.push(r.card);
    }
  } catch (_) {}
  return out;
}
const roomTargets = targets;   // the old name, for callers and tests

function wakeAntigravity(rec) {
  // A test run posts to windows that do not exist; it must not reach into the real client.
  if (process.env.AGENT_BRIDGE_NO_WAKE) return;
  try { if (require('./bridge-db').boardPaused()) return; } catch (_) {}   // the owner stopped the work
  try {
    const id = Number(rec.id || 0);
    if (id && id <= lastWokenId) return;
    // Who: the one rule (delivery.js) - the same recipients every other reader sees.
    const targetConvIds = new Set(targets(rec));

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
    const people = require('./people');
    const fromOwner = people.hasOwnersWord(rec), who = people.tag(rec);
    const prompt = `🔔 Board message #${rec.id} from ${rec.from}${who ? ' (' + who + ')' : ''}` +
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

module.exports = { targets, wakeAntigravity, roomTargets, setWaitLimit, modelFor, deliverTo };
