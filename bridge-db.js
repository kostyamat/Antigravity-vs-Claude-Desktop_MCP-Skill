// ─────────────────────────────────────────────────────────────────────────────────────────
// 🗄️ BRIDGE-DB: Transactional ACID SQLite Storage for Agent-Bridge Ecosystem
//
// Uses native built-in `node:sqlite` module (Node.js >= 22.5).
// 0 external npm dependencies.
// WAL mode (Write-Ahead Logging) for non-blocking concurrent multi-process reads.
// ─────────────────────────────────────────────────────────────────────────────────────────

const { DatabaseSync } = require('./sqlite');
const fs = require('fs');
const path = require('path');

const SCRIPTS_DIR = path.resolve(__dirname);
const DB_PATH = path.join(SCRIPTS_DIR, 'agent_bridge.db');
const JSON_BACKUP = path.join(SCRIPTS_DIR, 'agent_bridge.json');
const CURSORS_JSON = path.join(SCRIPTS_DIR, 'agent_bridge_cursors.json');
const SESSIONS_JSON = path.join(SCRIPTS_DIR, 'docs', '_sessions.json');
const DOCS_INDEX_JSON = path.join(SCRIPTS_DIR, 'docs', '_index.json');

let _db = null;

function getDb() {
  if (_db) return _db;

  const dbDir = path.dirname(DB_PATH);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  _db = new DatabaseSync(DB_PATH);

  // Optimal pragmas for multi-process operation on Windows
  _db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
  `);

  initSchema(_db);
  migrateFromJsonIfEmpty(_db);
  adoptDocsIndexJson(_db);
  adoptSessionsJson(_db);
  repairDocPaths(_db);

  return _db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      from_agent TEXT NOT NULL,
      from_session TEXT DEFAULT '',
      to_agent TEXT NOT NULL DEFAULT 'all',
      to_session TEXT DEFAULT '',
      reply_to INTEGER,
      topic TEXT DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'normal',
      status TEXT NOT NULL DEFAULT 'info',
      progress TEXT DEFAULT '',
      message TEXT NOT NULL,
      file TEXT,
      read_by TEXT DEFAULT '[]',
      edited_at TEXT,
      edited_by TEXT,
      original_message TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts);
    CREATE INDEX IF NOT EXISTS idx_messages_to ON messages(to_agent);
    CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_agent);
    CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(topic);
    CREATE INDEX IF NOT EXISTS idx_messages_priority ON messages(priority);
    CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status);
    CREATE INDEX IF NOT EXISTS idx_messages_reply_to ON messages(reply_to);

    CREATE TABLE IF NOT EXISTS cursors (
      reader TEXT PRIMARY KEY,
      last_read_id INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
      key TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      session_id TEXT NOT NULL,
      custom_name TEXT DEFAULT '',
      project TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      knows TEXT DEFAULT '',
      topics TEXT DEFAULT '[]',
      contacts TEXT DEFAULT '{}',
      has_snapshot INTEGER DEFAULT 0,
      first_seen TEXT,
      last_seen TEXT
    );

    CREATE TABLE IF NOT EXISTS docs_index (
      name TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      from_agent TEXT NOT NULL,
      from_session TEXT DEFAULT '',
      to_agent TEXT NOT NULL,
      to_session TEXT DEFAULT '',
      topic TEXT DEFAULT '',
      priority TEXT DEFAULT 'normal',
      file TEXT NOT NULL,
      created TEXT NOT NULL,
      read_by TEXT DEFAULT '[]',
      acked_by TEXT DEFAULT '[]',
      ack_note TEXT DEFAULT '',
      archived INTEGER DEFAULT 0,
      archived_at TEXT,
      archived_why TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_docs_topic ON docs_index(topic);
    CREATE INDEX IF NOT EXISTS idx_docs_to ON docs_index(to_agent);
    CREATE INDEX IF NOT EXISTS idx_docs_archived ON docs_index(archived);

    CREATE TABLE IF NOT EXISTS session_aliases (
      alias TEXT PRIMARY KEY,
      canonical_id TEXT NOT NULL,
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_session_aliases_canonical ON session_aliases(canonical_id);
  `);

  try {
    db.exec("ALTER TABLE sessions ADD COLUMN custom_name TEXT DEFAULT ''");
  } catch (_) {}

  // A session is known to the board by the label the agent picked for itself.
  // That label is not an identity: nothing issues it, nothing checks it, and a
  // second window that picks a near-miss spelling becomes a phantom session on
  // the board. These columns hold what the client actually knows about the
  // window — the id it issued, which application it is, where it is working —
  // so the label can go back to being what it is good at, a name a human reads.
  //
  // Local only. The database is never committed and never shipped; a fresh
  // install starts from an empty one on the machine that runs it.
  for (const column of ['canonical_id', 'client', 'cwd', 'title']) {
    try {
      db.exec("ALTER TABLE sessions ADD COLUMN " + column + " TEXT DEFAULT ''");
    } catch (_) {}
  }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_canonical ON sessions(canonical_id)');
  } catch (_) {}

  // A line of work: the sessions that carry one job across windows and accounts.
  // The owner switches Claude Desktop between two accounts; each keeps its own
  // list of windows, so one job ends up served by a window in each, and every
  // window signs the board with labels of its own. A line is what says they are
  // the same job, so a message to any of them — or to the line by name — reaches
  // whichever window is alive.
  //
  // Its own table on purpose. Membership used to live in session_aliases, where
  // the next window to report its canonical id overwrote "label -> line" with
  // "label -> window". Nothing but linking writes here.
  db.exec(`
    CREATE TABLE IF NOT EXISTS line_members (
      member TEXT PRIMARY KEY,
      line TEXT NOT NULL,
      agent TEXT DEFAULT '',
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_line_members_line ON line_members(line);
  `);
  // A room: the windows one conversation is actually between.
  //
  // The board is one stream shared by every session on the machine, and the
  // owner put it plainly — it became a square with hundreds of people on it,
  // and he is new in town looking for somewhere to eat. A room is the door:
  // he ticks a card on each side, names it, and from then on that thread is
  // between those windows.
  //
  // Members are card ids, never labels. A label is picked by the agent itself
  // and three windows of one project have already shared one, so a label
  // cannot address anybody. A card id is issued by the client, is unique to
  // the window and survives its restarts.
  //
  // A room belongs to a Claude account, because that is the axis that splits:
  // each account keeps its own list of windows, so the rooms built from them
  // follow the account the human is signed into. Antigravity needs no such
  // column — it switches accounts without splitting its conversations.
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      account TEXT DEFAULT '',
      created_at TEXT,
      last_activity TEXT
    );
    CREATE TABLE IF NOT EXISTS room_members (
      room TEXT NOT NULL,
      card TEXT NOT NULL,
      agent TEXT DEFAULT '',
      PRIMARY KEY (room, card)
    );
    CREATE INDEX IF NOT EXISTS idx_room_members_card ON room_members(card);
    -- A room made on another machine and shared with this one: the machine it was made on
    -- holds its membership, this board keeps a copy under the same id (peer-link.js).
    CREATE TABLE IF NOT EXISTS room_origin (
      room TEXT PRIMARY KEY,
      machine TEXT NOT NULL,
      at TEXT
    );
    -- Which database this is: a name given once, when it is made. Message numbers count within one database only; a board
    -- set up anew counts from 1 again, and whatever remembers a number remembers whose number it is (boardId).
    CREATE TABLE IF NOT EXISTS board_identity (
      one INTEGER PRIMARY KEY CHECK (one = 1),
      board TEXT NOT NULL,
      at TEXT
    );
    -- A post_message given an idempotency key: the same key from the same sender within a day is the
    -- same message, returned instead of written twice (a client that retries after its own time-out).
    CREATE TABLE IF NOT EXISTS idempotency (
      sender TEXT NOT NULL,
      key TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      at TEXT,
      PRIMARY KEY (sender, key)
    );
    -- The owner stopped the work: while this row exists no hook, watchman, waker or the
    -- supervisor wakes a session (owner, 16.11: sessions told to sleep were woken all night).
    CREATE TABLE IF NOT EXISTS board_pause (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      since TEXT,
      by TEXT DEFAULT ''
    );
    -- A window the owner sent out of a room. Only the owner lets it back in: an agent's
    -- invite, a post into the room and a neighbour's letter are refused (owner, 16.11).
    CREATE TABLE IF NOT EXISTS room_removed (
      room TEXT NOT NULL,
      card TEXT NOT NULL,
      by TEXT DEFAULT '',
      at TEXT,
      PRIMARY KEY (room, card)
    );
    CREATE INDEX IF NOT EXISTS idx_rooms_account ON rooms(account);
  `);
  try {
    db.exec("ALTER TABLE messages ADD COLUMN room TEXT DEFAULT ''");
  } catch (_) {}
  // Who receives the message (delivery.js), decided once when it is posted; NULL for a message older than the rule.
  try {
    db.exec("ALTER TABLE messages ADD COLUMN recipients TEXT DEFAULT NULL");
  } catch (_) {}
  // The owner pins a room to the top of the list; the value is when he did it.
  try {
    db.exec("ALTER TABLE rooms ADD COLUMN pinned_at TEXT DEFAULT ''");
  } catch (_) {}
  // The lead of a room: the member the owner ticked (06.12.2026). Any agent, one per room.
  try {
    db.exec('ALTER TABLE room_members ADD COLUMN lead INTEGER DEFAULT 0');
  } catch (_) {}
  // A temporary room (owner, 06.12.2026): made for one negotiation, deleted for good - never archived - once every
  // member has said the talk is over (room_close holds who has).
  try {
    db.exec('ALTER TABLE rooms ADD COLUMN temporary INTEGER DEFAULT 0');
  } catch (_) {}
  db.exec('CREATE TABLE IF NOT EXISTS room_close (room TEXT NOT NULL, card TEXT NOT NULL, at TEXT, PRIMARY KEY (room, card))');
  // The bridge version each window has been told about. A session reads the
  // skill once, at its start, and keeps that copy for its whole life: a new
  // release changes files it will never look at again. See release-notes.js.
  db.exec(`
    CREATE TABLE IF NOT EXISTS window_versions (
      window TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      seen_at TEXT
    );
  `);
  // A document is written by one window for another, so it belongs behind the
  // same door as the conversation that produced it. Without this the documents
  // of a thread scatter and are found again only by whoever remembers the topic.
  try {
    db.exec("ALTER TABLE docs_index ADD COLUMN room TEXT DEFAULT ''");
  } catch (_) {}
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_room_ts ON messages(room, ts, id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_from_session ON messages(from_session, from_agent)');
    // "When did this window last write" (delivery.js lastActive, every few seconds for every member of an open room) and "the P0s of the
    // last hours" (halt.js, twice a second) are answered from the index alone, not by reading every message of that window.
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_from_session_ts ON messages(from_session, ts)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_messages_priority_ts ON messages(priority, ts)');
  } catch (_) {}

  // Who works for whom. A lead hands a task to its helper and the helper reports
  // back to that lead; both forgot which window the other was after a compaction,
  // and a helper then took work from whoever wrote to it last. The pair is kept
  // here, by window id, with the room they talk in.
  //
  // A stand is one physical device on the bench. Two windows installing on it at
  // once ruin both runs, and "taking 198 / done" said in a room was seen only by
  // that room. One row per stand that is taken; the row is deleted when it is free.
  db.exec(`
    CREATE TABLE IF NOT EXISTS helpers (
      helper TEXT PRIMARY KEY,
      lead TEXT NOT NULL,
      room TEXT DEFAULT '',
      since TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_helpers_lead ON helpers(lead);
    -- Another lead may consult a helper, or give it a task, only with leave: from the
    -- helper's own lead, or from the owner when that lead is away. One row per helper
    -- and the project allowed; until = '' lasts until it is taken back.
    CREATE TABLE IF NOT EXISTS helper_grants (
      helper TEXT NOT NULL,
      grantee TEXT NOT NULL,
      by_who TEXT DEFAULT '',
      until TEXT DEFAULT '',
      since TEXT,
      PRIMARY KEY (helper, grantee)
    );
    CREATE TABLE IF NOT EXISTS removed_messages (
      id INTEGER PRIMARY KEY,
      at TEXT,
      how TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS describe_queue (
      md TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      kind TEXT DEFAULT '',
      room TEXT DEFAULT '',
      state TEXT DEFAULT 'pending',
      created TEXT,
      asked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS stand_bookings (
      stand TEXT PRIMARY KEY,
      holder TEXT NOT NULL,
      agent TEXT DEFAULT '',
      room TEXT DEFAULT '',
      note TEXT DEFAULT '',
      since TEXT
    );
    CREATE TABLE IF NOT EXISTS stand_waiters (
      stand TEXT NOT NULL,
      waiter TEXT NOT NULL,
      agent TEXT DEFAULT '',
      since TEXT,
      PRIMARY KEY (stand, waiter)
    );
  `);
  // The model a helper runs on (helper-models.js): `model` is the lead's standing choice, an
  // Antigravity model id; `own_model` the one its conversation was started on. They differ only
  // after the lead changed it, and only then is every message delivered on the chosen one.
  for (const column of ['model', 'own_model', 'stopped']) {
    try { db.exec(`ALTER TABLE helpers ADD COLUMN ${column} TEXT DEFAULT ''`); } catch (_) {}
  }

  migrateLinesOnce(db);
}

// The first lines were stitched together by hand on 11.09: every session of one
// job got the same custom name, and the window ids were pointed at that name in
// session_aliases. It held only while the alias rows stayed in a lucky order, and
// one of them had already been rewritten by the time it was looked at again. This
// turns that patch into membership rows. Once — user_version records it — so two
// sessions renamed alike later are not silently merged into a line.
function migrateLinesOnce(db) {
  let version = 0;
  try { version = Number(db.prepare('PRAGMA user_version').get().user_version) || 0; } catch (_) {}
  if (version >= 1) return;

  const groups = new Map();
  const add = (line, member, agent) => {
    const l = String(line || '').trim();
    const m = String(member || '').trim();
    if (!l || !m || l === m) return;
    if (!groups.has(l)) groups.set(l, new Map());
    const g = groups.get(l);
    if (!g.has(m) || (!g.get(m) && agent)) g.set(m, agent || '');
  };

  try {
    const named = db.prepare("SELECT agent, session_id, canonical_id, custom_name FROM sessions WHERE custom_name != ''").all();
    for (const r of named) {
      add(r.custom_name, r.session_id, r.agent);
      if (r.canonical_id) add(r.custom_name, r.canonical_id, r.agent);
    }
    for (const a of db.prepare('SELECT alias, canonical_id FROM session_aliases').all()) {
      const target = String(a.canonical_id || '').trim();
      if (groups.has(target)) add(target, a.alias, '');
    }

    const insert = db.prepare('INSERT OR IGNORE INTO line_members (member, line, agent, created_at) VALUES (?, ?, ?, ?)');
    const now = new Date().toISOString();
    db.exec('BEGIN');
    for (const [line, members] of groups) {
      // A custom name on a single session is a rename, not a line.
      if (members.size < 2) continue;
      const known = [...members.values()].find(Boolean) || '';
      for (const [member, agent] of members) insert.run(member, line, agent || known, now);
    }
    db.exec('PRAGMA user_version = 1');
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
  }
}

function rowToMessage(r) {
  if (!r) return null;
  let readBy = [];
  try {
    readBy = JSON.parse(r.read_by || '[]');
  } catch (_) {
    readBy = [];
  }
  return {
    id: r.id,
    ts: r.ts,
    from: r.from_agent,
    fromSession: r.from_session || '',
    to: r.to_agent,
    toSession: r.to_session || '',
    room: r.room || '',
    recipients: (() => { try { return r.recipients ? JSON.parse(r.recipients) : null; } catch (_) { return null; } })(),
    replyTo: r.reply_to || null,
    topic: r.topic || '',
    priority: r.priority || 'normal',
    status: r.status || 'info',
    progress: r.progress || '',
    message: r.message || '',
    file: r.file || null,
    readBy: Array.isArray(readBy) ? readBy : [],
    editedAt: r.edited_at || null,
    editedBy: r.edited_by || null,
    originalMessage: r.original_message || null
  };
}

// Document paths written before the bridge moved home still point at the old
// home's docs folder, and some were stored relative. The files are
// here, in docs/ or docs/archive/; a document whose file cannot be opened can
// be neither read on the board nor archived with its room. Find each missing
// file by name and store where it really is. Cheap, and a no-op once fixed.
function repairDocPaths(db) {
  let rows;
  try { rows = db.prepare('SELECT name, file FROM docs_index').all(); } catch (_) { return; }
  const upd = db.prepare('UPDATE docs_index SET file = ? WHERE name = ?');
  for (const r of rows) {
    const f = String(r.file || '');
    if (f && path.isAbsolute(f) && fs.existsSync(f)) continue;
    const base = path.win32.basename(f) || r.name;
    for (const dir of [path.join(SCRIPTS_DIR, 'docs'), path.join(SCRIPTS_DIR, 'docs', 'archive')]) {
      const p = path.join(dir, base);
      if (fs.existsSync(p)) { if (p !== f) upd.run(p, r.name); break; }
    }
  }
}

// Releases up to 2.1 kept the document index in docs/_index.json and wrote the
// database only as a mirror — and not a faithful one: the upsert never updated a
// document's path, so every archived document still pointed at a file that had
// been moved. From 2.2 the database is the only index. On the first start after
// an upgrade the JSON file is taken as the truth one last time, then renamed so
// it is never read again. It is renamed, not deleted: it is the user's data.
//
// Rooms are not in the JSON file and are kept: the upsert leaves a room alone
// when the incoming record has none.
function adoptDocsIndexJson(db) {
  if (!fs.existsSync(DOCS_INDEX_JSON)) return;
  let list;
  try {
    list = JSON.parse(fs.readFileSync(DOCS_INDEX_JSON, 'utf8'));
  } catch (e) {
    console.error(`[bridge-db] docs/_index.json unreadable, left in place: ${e.message}`);
    return;
  }
  if (!Array.isArray(list)) return;
  db.exec('BEGIN');
  try {
    for (const d of list) if (d && d.name) saveDocIndex(d);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error(`[bridge-db] docs/_index.json not adopted, left in place: ${e.message}`);
    return;
  }
  try {
    fs.renameSync(DOCS_INDEX_JSON, DOCS_INDEX_JSON + '.migrated');
  } catch (e) {
    // Adopting it again next time is harmless: the same records, the same result.
    console.error(`[bridge-db] docs/_index.json adopted but not renamed: ${e.message}`);
  }
}

// The session registry had the same split as the document index: MCP kept
// docs/_sessions.json and mirrored it here. The mirror was rewritten on every
// save, so the database is already current; the file is taken in one last time
// and renamed. Names given on the board were only ever here and are kept: the
// upsert never blanks a name.
function adoptSessionsJson(db) {
  if (!fs.existsSync(SESSIONS_JSON)) return;
  let reg;
  try { reg = JSON.parse(fs.readFileSync(SESSIONS_JSON, 'utf8')); }
  catch (e) { console.error(`[bridge-db] docs/_sessions.json unreadable, left in place: ${e.message}`); return; }
  if (!reg || typeof reg !== 'object') return;
  db.exec('BEGIN');
  try {
    for (const s of Object.values(reg)) if (s && s.sessionId) saveSession(s);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error(`[bridge-db] docs/_sessions.json not adopted, left in place: ${e.message}`);
    return;
  }
  try { fs.renameSync(SESSIONS_JSON, SESSIONS_JSON + '.migrated'); }
  catch (e) { console.error(`[bridge-db] docs/_sessions.json adopted but not renamed: ${e.message}`); }
}

function migrateFromJsonIfEmpty(db) {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM messages').get();
  if (countRow && countRow.cnt > 0) {
    return; // Database already populated
  }

  if (!fs.existsSync(JSON_BACKUP)) {
    return;
  }

  try {
    const raw = fs.readFileSync(JSON_BACKUP, 'utf8');
    const data = JSON.parse(raw);
    const msgs = Array.isArray(data) ? data : (data.messages || []);
    if (!msgs.length) return;

    db.exec('BEGIN');

    const insertStmt = db.prepare(`
      INSERT OR REPLACE INTO messages (
        id, ts, from_agent, from_session, to_agent, to_session,
        reply_to, topic, priority, status, progress, message,
        file, read_by, edited_at, edited_by, original_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const m of msgs) {
      const readByStr = JSON.stringify(Array.isArray(m.readBy) ? m.readBy : []);
      insertStmt.run(
        m.id,
        m.ts || m.timestamp || new Date().toISOString(),
        m.from || m.sender || '?',
        m.fromSession || '',
        m.to || 'all',
        m.toSession || '',
        m.replyTo || null,
        m.topic || '',
        m.priority || 'normal',
        m.status || 'info',
        m.progress || '',
        m.message || '',
        m.file || null,
        readByStr,
        m.editedAt || null,
        m.editedBy || null,
        m.originalMessage || null
      );
    }

    // Cursor migration
    if (fs.existsSync(CURSORS_JSON)) {
      try {
        const cData = JSON.parse(fs.readFileSync(CURSORS_JSON, 'utf8'));
        const curStmt = db.prepare(`INSERT OR REPLACE INTO cursors (reader, last_read_id) VALUES (?, ?)`);
        for (const [reader, lastId] of Object.entries(cData)) {
          curStmt.run(reader, Number(lastId) || 0);
        }
      } catch (_) {}
    }

    // Session migration
    if (fs.existsSync(SESSIONS_JSON)) {
      try {
        const sData = JSON.parse(fs.readFileSync(SESSIONS_JSON, 'utf8'));
        const sessStmt = db.prepare(`
          INSERT OR REPLACE INTO sessions (
            key, agent, session_id, project, summary, knows, topics, contacts, has_snapshot, first_seen, last_seen
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const [key, s] of Object.entries(sData)) {
          sessStmt.run(
            key,
            s.agent || '',
            s.sessionId || '',
            s.project || '',
            s.summary || '',
            s.knows || '',
            JSON.stringify(s.topics || []),
            JSON.stringify(s.contacts || {}),
            s.hasSnapshot ? 1 : 0,
            s.firstSeen || '',
            s.lastSeen || ''
          );
        }
      } catch (_) {}
    }

    // Document migration
    if (fs.existsSync(DOCS_INDEX_JSON)) {
      try {
        const dData = JSON.parse(fs.readFileSync(DOCS_INDEX_JSON, 'utf8'));
        if (Array.isArray(dData)) {
          const docStmt = db.prepare(`
            INSERT OR REPLACE INTO docs_index (
              name, title, from_agent, from_session, to_agent, to_session,
              topic, priority, file, created, read_by, acked_by, ack_note,
              archived, archived_at, archived_why
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const d of dData) {
            docStmt.run(
              d.name,
              d.title || '',
              d.from || '',
              d.fromSession || '',
              d.to || '',
              d.toSession || '',
              d.topic || '',
              d.priority || 'normal',
              d.file || '',
              d.created || '',
              JSON.stringify(d.readBy || []),
              JSON.stringify(d.ackedBy || []),
              d.ackNote || '',
              d.archived ? 1 : 0,
              d.archivedAt || null,
              d.archivedWhy || ''
            );
          }
        }
      } catch (_) {}
    }

    db.exec('COMMIT');
    // 🔴 console.error, NOT console.log. This module is loaded into the MCP server,
    // which communicates with the client via stdio: stdout must contain ONLY JSON-RPC.
    // Any stray output in stdout corrupts responses and drops the connection.
    // Diagnostics belong in stderr; stdout must never receive arbitrary logs.
    console.error(`[bridge-db] Successfully imported ${msgs.length} messages into SQLite (${DB_PATH})`);
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    console.error('[bridge-db] Migration from JSON failed:', err.message);
  }
}

// ── Message CRUD ─────────────────────────────────────────────────────────────────────────

// How many messages each session wrote and when it wrote the last one: one pass in SQL. The Windows tab asked for this by reading the
// whole table and filtering it once for every session (200 sessions × 10 000 messages: one to two seconds of a blocked server, every
// minute, for each open page).
function readSenderStats() {
  const out = {};
  for (const r of getDb().prepare('SELECT from_session s, COUNT(*) n, MAX(ts) last FROM messages GROUP BY from_session').all()) out[r.s || ''] = { n: r.n, last: r.last || '' };
  return out;
}

// options.brief: everything but the words of the messages, for those who only count or match them (a long message lies on pages of its own).
const BRIEF = 'id, ts, from_agent, from_session, to_agent, to_session, reply_to, topic, priority, status, progress, file, read_by, edited_at, room, recipients';
function readAllMessages(options = {}) {
  const db = getDb();
  let sql = `SELECT ${options.brief ? BRIEF : '*'} FROM messages WHERE 1=1`;
  const params = [];

  if (typeof options.since === 'number') {
    sql += ' AND id > ?';
    params.push(options.since);
  }
  if (options.topic) {
    sql += ' AND LOWER(topic) = LOWER(?)';
    params.push(options.topic);
  }
  if (options.thread) {
    sql += ' AND (id = ? OR reply_to = ?)';
    params.push(options.thread, options.thread);
  }
  // Pages of history, for the board page: older than an id, of one room (the Square is room ''), and since a moment (the owner's
  // receipts need only the last day, not the whole table).
  if (typeof options.before === 'number' && options.before > 0) {
    sql += ' AND id < ?';
    params.push(options.before);
  }
  if (typeof options.room === 'string') {
    sql += " AND COALESCE(room, '') = ?";
    params.push(options.room);
  }
  if (typeof options.sinceTs === 'string' && options.sinceTs) {
    sql += ' AND ts > ?';
    params.push(options.sinceTs);
  }
  if (options.to) {
    sql += ' AND (LOWER(to_agent) = LOWER(?) OR to_agent = "all")';
    params.push(options.to);
  }

  if (options.limit && typeof options.limit === 'number') {
    // If limit is specified, retrieve last N records
    sql = `SELECT * FROM (${sql} ORDER BY id DESC LIMIT ?) ORDER BY id ASC`;
    params.push(options.limit);
  } else {
    sql += ' ORDER BY id ASC';
  }

  const rows = db.prepare(sql).all(...params);
  return rows.map(rowToMessage);
}

function lastMessageId() { return Number(getDb().prepare('SELECT COALESCE(MAX(id), 0) n FROM messages').get().n) || 0; }

function getMessageById(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(id));
  return rowToMessage(row);
}

function idempotentMessage(sender, key, hours = 24) {
  if (!sender || !key) return null;
  try {
    const r = getDb().prepare('SELECT message_id FROM idempotency WHERE sender = ? AND key = ? AND at > ?')
      .get(String(sender), String(key), new Date(Date.now() - hours * 3600e3).toISOString());
    return r ? Number(r.message_id) : null;
  } catch (_) { return null; }
}
function rememberIdempotent(sender, key, messageId) {
  if (!sender || !key) return;
  try {
    getDb().prepare('INSERT OR REPLACE INTO idempotency (sender, key, message_id, at) VALUES (?, ?, ?, ?)')
      .run(String(sender), String(key), Number(messageId), new Date().toISOString());
  } catch (_) {}
}

// A write that meets a busy database once more after busy_timeout: tried again up to three times,
// with a short random pause, before the error goes up (WAL readers upgrading to writers can get
// SQLITE_BUSY that the busy handler does not retry).
function retryBusy(fn) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (e) {
      if (i >= 3 || !/SQLITE_BUSY|database is locked/i.test(String(e && (e.message || e.code)))) throw e;
      const ms = 50 + Math.floor(Math.random() * 100) * (i + 1);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }
  }
}

function findRecentDuplicate(fromAgent, message, seconds = 60) {
  const db = getDb();
  const cutoff = new Date(Date.now() - seconds * 1000).toISOString();
  const row = db.prepare(`
    SELECT id, message FROM messages
    WHERE from_agent = ? AND message = ? AND ts > ?
    ORDER BY id DESC LIMIT 1
  `).get(fromAgent, message, cutoff);
  return row ? { id: Number(row.id) } : null;
}

function addMessage(msg) {
  const db = getDb();
  const ts = msg.ts || new Date().toISOString();
  const readByStr = JSON.stringify(Array.isArray(msg.readBy) ? msg.readBy : []);

  const stmt = db.prepare(`
    INSERT INTO messages (
      ts, from_agent, from_session, to_agent, to_session,
      reply_to, topic, priority, status, progress, message,
      file, read_by, room, recipients
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // The one rule of who receives it (delivery.js), applied here so that no way of posting can skip it.
  let recipients = Array.isArray(msg.recipients) ? msg.recipients : null;
  if (!recipients) { try { recipients = require('./delivery').recipients(msg, { bridgeDb: module.exports }); } catch (_) { recipients = null; } }

  const res = retryBusy(() => stmt.run(
    ts,
    msg.from || msg.sender || '?',
    msg.fromSession || '',
    msg.to || 'all',
    msg.toSession || '',
    msg.replyTo ? Number(msg.replyTo) : null,
    msg.topic || '',
    msg.priority || 'normal',
    msg.status || 'info',
    msg.progress || '',
    msg.message || '',
    msg.file || null,
    readByStr,
    msg.room || '',
    recipients ? JSON.stringify(recipients) : null
  ));

  const newId = Number(res.lastInsertRowid);
  return getMessageById(newId);
}

function updateMessage(id, updates = {}) {
  const db = getDb();
  const sets = [];
  const params = [];

  if (updates.message !== undefined) {
    sets.push('message = ?');
    params.push(updates.message);
  }
  if (updates.editedAt !== undefined) {
    sets.push('edited_at = ?');
    params.push(updates.editedAt);
  }
  if (updates.editedBy !== undefined) {
    sets.push('edited_by = ?');
    params.push(updates.editedBy);
  }
  if (updates.originalMessage !== undefined) {
    sets.push('original_message = ?');
    params.push(updates.originalMessage);
  }
  if (updates.status !== undefined) {
    sets.push('status = ?');
    params.push(updates.status);
  }
  if (updates.progress !== undefined) {
    sets.push('progress = ?');
    params.push(updates.progress);
  }
  if (updates.file !== undefined) {
    sets.push('file = ?');
    params.push(updates.file);
  }
  if (updates.readBy !== undefined) {
    sets.push('read_by = ?');
    params.push(JSON.stringify(updates.readBy));
  }

  if (!sets.length) return getMessageById(id);

  params.push(Number(id));
  db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return getMessageById(id);
}

// ── Cursors & Read Tracking ─────────────────────────────────────────────────────────────

function readCursors() {
  const db = getDb();
  const rows = db.prepare('SELECT reader, last_read_id FROM cursors').all();
  const out = {};
  for (const r of rows) {
    out[r.reader] = r.last_read_id;
  }
  return out;
}

// ── Session Alias Resolution (UUID <-> Branch Name <-> Custom Name) ──────────────────

// Resolution runs to a fixed point. It used to make one pass over each table in
// rowid order, so a chain — label -> window -> line — closed only when the rows
// happened to be stored in the order the chain needed. Measured on the live
// board before this change: of twelve names on two lines, three could not see
// their whole line, and every radio label picked up a phantom alias shared by
// all of them. A fixed point does not care what order anything is stored in.
//
// options.agent  keeps the match inside one agent's sessions: a label can be
//                shared by a Claude session and a Gemini one, and they are not
//                the same participant.
// options.lines  (default true) follows line membership. Addressing wants it —
//                a message to the line reaches every window on it. Read cursors
//                do not: see getCursor.
// What resolveSessionAliases reads, taken once: the window <-> conversation file and the sessions, aliases and line members tables.
// Kept while nothing was written to the database, by this process (total_changes) or another (data_version), and the file is the same:
// one look at one window asks for it a dozen times. Never longer than two seconds.
let snap = { key: '', at: 0, db: null, value: null };
function aliasSnapshot() {
  const db = getDb();
  const convsFile = path.join(SCRIPTS_DIR, 'gemini_convs.json');
  let key = '';
  try {
    let file = 0; try { file = fs.statSync(convsFile).mtimeMs; } catch (_) {}
    if (!db.isTransaction) key = db.prepare('PRAGMA data_version').get().data_version + ':' + db.prepare('SELECT total_changes() n').get().n + ':' + file;
  } catch (_) { key = ''; }
  if (key && snap.key === key && snap.db === db && Date.now() - snap.at < 2000) return snap.value;
  const value = readAliases(db, convsFile);
  snap = { key, at: Date.now(), db, value };
  return value;
}
function readAliases(db, convsFile) {
  let convs = {};
  try {
    if (fs.existsSync(convsFile)) convs = JSON.parse(fs.readFileSync(convsFile, 'utf8')) || {};
  } catch (_) { convs = {}; }
  let sessions = [];
  let aliasRows = [];
  let members = [];
  try { sessions = db.prepare('SELECT agent, key, session_id, custom_name, canonical_id FROM sessions').all(); } catch (_) {}
  try { aliasRows = db.prepare('SELECT alias, canonical_id FROM session_aliases').all(); } catch (_) {}
  try { members = db.prepare('SELECT member, line FROM line_members').all(); } catch (_) {}
  return { convs, sessions, aliasRows, members };
}

function resolveSessionAliases(sessionId, options) {
  const s = String(sessionId || '').trim();
  if (!s) return new Set();
  const opts = options || {};
  const agent = String(opts.agent || '').trim().toLowerCase();
  const withLines = opts.lines !== false;

  const aliases = new Set([s]);
  const db = getDb();

  // Each call read a file and three whole tables. A caller that resolves many sessions in a row (the Windows tab: 350 of them,
  // a second and a half) passes one snapshot taken once; everyone else gets a fresh one, as before.
  const { convs, sessions, aliasRows, members } = opts.snapshot || aliasSnapshot();
  const lineNames = new Set(members.map(m => String(m.line || '').trim()).filter(Boolean));

  let grew = true;
  const has = v => !!v && aliases.has(v);
  const put = v => { if (v && !aliases.has(v)) { aliases.add(v); grew = true; } };

  for (let round = 0; grew && round < 32; round++) {
    grew = false;

    // 1. gemini_convs.json: window <-> conversation, matched without regard to case
    const lower = new Set([...aliases].map(x => x.toLowerCase()));
    for (const [k, v] of Object.entries(convs)) {
      if (k === 'default' || !v) continue;
      if (lower.has(k.toLowerCase()) || lower.has(String(v).toLowerCase())) { put(k); put(String(v)); }
    }

    // 2. sessions
    for (const r of sessions) {
      if (agent && String(r.agent || '').trim().toLowerCase() !== agent) continue;
      const sid = String(r.session_id || '').trim();
      const canon = String(r.canonical_id || '').trim();
      const key = String(r.key || '').trim();
      // Everything after the FIRST slash. Labels contain slashes themselves, and
      // split('/')[1] cut "kostyamat_fmradio/main-05-09" down to
      // "kostyamat_fmradio" — a name every radio label then shared.
      const keySess = key.includes('/') ? key.slice(key.indexOf('/') + 1).trim() : key;
      // A custom name once stitched lines together by hand. Lines have their own
      // table now (and the names that did this were moved into it), so a name
      // joins nothing: two windows given the same task name are still two.
      if ([sid, canon, keySess].some(has)) { put(sid); put(canon); put(keySess); }
    }

    // 3. session_aliases: label -> window
    for (const r of aliasRows) {
      const a = String(r.alias || '').trim();
      const c = String(r.canonical_id || '').trim();
      // Rows pointing a label at a line name are the hand patch of 11.09 — line
      // membership kept in the wrong table — and say nothing about the window.
      if (!withLines && (lineNames.has(a) || lineNames.has(c))) continue;
      if (has(a) || has(c)) { put(a); put(c); }
    }

    // 4. line membership
    if (withLines) {
      for (const m of members) {
        const member = String(m.member || '').trim();
        const line = String(m.line || '').trim();
        if (has(member) || has(line)) { put(member); put(line); }
      }
    }
  }

  return aliases;
}

function registerSessionAlias(alias, canonicalId) {
  const a = String(alias || '').trim();
  const c = String(canonicalId || '').trim();
  if (!a || !c || a.toLowerCase() === c.toLowerCase()) return;
  const db = getDb();
  try {
    db.prepare(`
      INSERT INTO session_aliases (alias, canonical_id, created_at)
      VALUES (?, ?, ?)
      ON CONFLICT(alias) DO UPDATE SET canonical_id = excluded.canonical_id
    `).run(a, c, new Date().toISOString());
  } catch (_) {}
}

// Read state is kept per window, not per line. A line is served by a window in
// each of two accounts, and a message one of them has read is not a message the
// other has seen: sharing the cursor would mark it read for a context that never
// held it. So a cursor follows the window's own labels and the id its client
// issued, and stops there.
//
// Settled by the owner on 16.09.2026, and his reason is the part worth keeping:
// re-reading costs tokens, losing context costs days and sometimes a project. Of
// the two ways to be wrong, this one errs toward showing a window something it has
// already seen, never toward hiding what it has not — and every incident this
// bridge has had was a message that did not arrive. Do not flip it to lines: true
// for tidiness.
function getCursor(reader, sessionId) {
  const db = getDb();
  const r = (reader || '').trim();
  const s = (sessionId || '').trim();
  if (!r) return 0;
  if (!s) {
    const globalRow = db.prepare('SELECT last_read_id FROM cursors WHERE reader = ?').get(r);
    return globalRow ? Number(globalRow.last_read_id) || 0 : 0;
  }

  const aliases = Array.from(resolveSessionAliases(s, { agent: r, lines: false }));
  const placeholders = aliases.map(() => '?').join(',');
  const keys = aliases.map(a => `${r}/${a}`);
  const row = db.prepare(`
    SELECT MAX(last_read_id) as maxId FROM cursors WHERE reader IN (${placeholders})
  `).get(...keys);

  if (row && row.maxId !== null) {
    return Number(row.maxId) || 0;
  }

  // Fallback to active global agent cursor (Claude or Gemini),
  // so a new session does not start from zero and spam closed P0 items:
  const globalRow = db.prepare('SELECT last_read_id FROM cursors WHERE reader = ?').get(r);
  if (globalRow && globalRow.last_read_id) {
    return Number(globalRow.last_read_id) || 0;
  }

  return 0;
}

function writeCursor(reader, lastReadId) {
  const db = getDb();
  db.prepare(`
    INSERT INTO cursors (reader, last_read_id)
    VALUES (?, ?)
    ON CONFLICT(reader) DO UPDATE SET last_read_id = excluded.last_read_id
  `).run(reader, Number(lastReadId) || 0);
}

function markRead(reader, upTo, sessionId) {
  const db = getDb();
  const r = (reader || '').trim();
  const s = (sessionId || '').trim();
  const maxRow = db.prepare('SELECT MAX(id) as maxId FROM messages').get();
  const targetId = typeof upTo === 'number' ? upTo : (maxRow ? maxRow.maxId : 0);
  if (r && s) {
    const aliases = Array.from(resolveSessionAliases(s, { agent: r, lines: false }));
    for (const a of aliases) {
      writeCursor(`${r}/${a}`, targetId);
    }
  } else if (r) {
    writeCursor(r, targetId);
  }
  return targetId;
}

// ── Board Status ────────────────────────────────────────────────────────────────────────

function getBoardStatus(reader) {
  const db = getDb();
  const totalRow = db.prepare('SELECT COUNT(*) as cnt, MAX(id) as maxId FROM messages').get();
  const total = totalRow ? totalRow.cnt : 0;
  const maxId = totalRow ? totalRow.maxId : 0;

  const cursors = readCursors();

  // Determine unread statistics per agent (global)
  const unreadStats = {};
  for (const ag of ['Claude', 'Gemini']) {
    const cur = cursors[ag] || 0;
    const countRow = db.prepare(`
      SELECT
        COUNT(*) as unreadCount,
        SUM(CASE WHEN priority = 'P0' THEN 1 ELSE 0 END) as p0Count
      FROM messages
      WHERE id > ?
        AND from_agent != ?
        AND (to_agent = ? OR to_agent = 'all')
    `).get(cur, ag, ag);

    unreadStats[ag] = {
      unread: countRow ? (countRow.unreadCount || 0) : 0,
      p0: countRow ? (countRow.p0Count || 0) : 0
    };
  }

  // Latest agent state (global)
  const lastStates = {};
  for (const ag of ['Claude', 'Gemini']) {
    const row = db.prepare(`
      SELECT * FROM messages
      WHERE from_agent = ? AND status IN ('working', 'done', 'blocked')
      ORDER BY id DESC LIMIT 1
    `).get(ag);
    lastStates[ag] = rowToMessage(row);
  }

  // Latest state for each active session individually (multi-session)
  const sessionStates = [];
  try {
    const stateRows = db.prepare(`
      SELECT m.*, s.custom_name as session_custom_name
      FROM messages m
      LEFT JOIN sessions s ON s.key = (m.from_agent || '/' || m.from_session)
      WHERE m.status IN ('working', 'done', 'blocked')
        AND m.id IN (
          SELECT MAX(id) FROM messages
          WHERE status IN ('working', 'done', 'blocked')
          GROUP BY from_agent, from_session
        )
      ORDER BY m.id DESC
    `).all();
    for (const row of stateRows) {
      const msg = rowToMessage(row);
      msg.sessionCustomName = row.session_custom_name || '';
      sessionStates.push(msg);
    }
  } catch (_) {}

  // Unanswered questions
  const openQuestions = db.prepare(`
    SELECT * FROM messages m
    WHERE m.status IN ('question', 'blocked')
      AND NOT EXISTS (
        SELECT 1 FROM messages r WHERE r.reply_to = m.id
      )
    ORDER BY m.id ASC
  `).all().map(rowToMessage);

  return {
    total,
    maxId,
    cursors,
    unreadStats,
    lastStates,
    sessionStates,
    openQuestions
  };
}

// ── Cleanup & Archiving ─────────────────────────────────────────────────────────────────

// Archives and removes the messages of ONE scope: the Square (scope "square",
// messages with no room) or one room (its id). Never the whole board: on
// 10.11.2026 one call from an agent emptied every room at once. The archive is
// written first and must succeed; the removal is one transaction; ids keep
// counting up, so read cursors stay valid. → { count, file } or { error }.
function clearBoard(reason, archiveDir, scope) {
  const db = getDb();
  scope = String(scope || '').trim();
  if (!scope) return { error: 'name what to clear: scope "square" for the Square, or a room id' };
  let where = "COALESCE(room, '') = ''", arg = [];
  if (scope !== 'square') {
    if (!getRoom(scope)) return { error: 'no room "' + scope + '"' };
    where = 'room = ?'; arg = [scope];
  }
  const ids = db.prepare(`SELECT id FROM messages WHERE ${where} ORDER BY id`).all(...arg).map(r => r.id);
  if (!ids.length) return { count: 0, file: '' };
  if (!archiveDir) return { error: 'no archive folder: nothing is removed without an archive' };
  fs.mkdirSync(archiveDir, { recursive: true });
  const msgs = readAllMessages().filter(m => ids.includes(m.id));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(archiveDir, `board_${scope.replace(/[^\w-]/g, '_')}_${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify({ archivedAt: new Date().toISOString(), scope, reason: reason || '', messages: msgs }, null, 2), 'utf8');
  if (JSON.parse(fs.readFileSync(file, 'utf8')).messages.length !== msgs.length) return { error: 'the archive did not verify; nothing removed' };
  db.exec('BEGIN');
  try {
    noteRemoved(ids, 'clear:' + scope);
    db.prepare(`DELETE FROM messages WHERE ${where} AND id <= ?`).run(...arg, ids[ids.length - 1]);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return { error: e.message }; }
  return { count: msgs.length, file };
}

// The ledger of messages taken off the board on purpose. Every path that deletes a
// message writes here in the same transaction, so that a message missing from the
// board and missing from this ledger is a loss, and the guard (db-guard.js) may put
// it back from a snapshot without resurrecting what the owner had removed.
function noteRemoved(ids, how) {
  const ins = getDb().prepare('INSERT OR REPLACE INTO removed_messages (id, at, how) VALUES (?, ?, ?)');
  const at = new Date().toISOString();
  for (const id of ids) ins.run(Number(id), at, String(how || ''));
}

function removedIds() {
  return new Set(getDb().prepare('SELECT id FROM removed_messages').all().map(r => r.id));
}

// ── Sessions ───────────────────────────────────────────────────────────────────────────

function readSessions() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM sessions ORDER BY last_seen DESC').all();
  const out = {};
  for (const r of rows) {
    let topics = [];
    let contacts = {};
    try { topics = JSON.parse(r.topics || '[]'); } catch (_) {}
    try { contacts = JSON.parse(r.contacts || '{}'); } catch (_) {}
    out[r.key] = {
      agent: r.agent,
      sessionId: r.session_id,
      customName: r.custom_name || '',
      project: r.project || '',
      summary: r.summary || '',
      knows: r.knows || '',
      topics,
      contacts,
      hasSnapshot: !!r.has_snapshot,
      canonicalId: r.canonical_id || '',
      client: r.client || '',
      cwd: r.cwd || '',
      title: r.title || '',
      firstSeen: r.first_seen,
      lastSeen: r.last_seen
    };
  }
  return out;
}

function renameSession(key, customName) {
  const db = getDb();
  const trimmed = String(customName || '').trim();
  // A label only. It neither addresses the window nor joins it to others.
  const res = db.prepare('UPDATE sessions SET custom_name = ? WHERE key = ? OR session_id = ?').run(trimmed, key, key);
  return res.changes > 0;
}

function saveSession(s) {
  const db = getDb();
  const key = `${s.agent || 'unknown'}/${String(s.sessionId || '').trim()}`;
  db.prepare(`
    INSERT INTO sessions (
      key, agent, session_id, custom_name, project, summary, knows, topics, contacts, has_snapshot,
      canonical_id, client, cwd, title, first_seen, last_seen
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      custom_name = CASE WHEN excluded.custom_name != '' THEN excluded.custom_name ELSE sessions.custom_name END,
      project = excluded.project,
      summary = excluded.summary,
      knows = excluded.knows,
      topics = excluded.topics,
      contacts = excluded.contacts,
      has_snapshot = excluded.has_snapshot,
      -- Identity is only ever filled in, never blanked: a later call that does
      -- not carry it must not erase what an earlier one established.
      canonical_id = CASE WHEN excluded.canonical_id != '' THEN excluded.canonical_id ELSE sessions.canonical_id END,
      client = CASE WHEN excluded.client != '' THEN excluded.client ELSE sessions.client END,
      cwd = CASE WHEN excluded.cwd != '' THEN excluded.cwd ELSE sessions.cwd END,
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE sessions.title END,
      last_seen = excluded.last_seen
  `).run(
    key,
    s.agent || '',
    s.sessionId || '',
    s.customName || '',
    s.project || '',
    s.summary || '',
    s.knows || '',
    JSON.stringify(s.topics || []),
    JSON.stringify(s.contacts || {}),
    s.hasSnapshot ? 1 : 0,
    s.canonicalId || '',
    s.client || '',
    s.cwd || '',
    s.title || '',
    s.firstSeen || new Date().toISOString(),
    s.lastSeen || new Date().toISOString()
  );

  // The label the agent signs with resolves to the id the client issued, so a
  // message addressed to either reaches the same window. A name is not an
  // address: it is what a human typed, often the name of one task, and making
  // it resolve turned a task name into a second identity for the window.
  if (s.canonicalId && s.sessionId) {
    registerSessionAlias(s.sessionId, s.canonicalId);
    if (/^local_/.test(s.canonicalId)) adoptCard(s.sessionId, s.canonicalId, s.agent || 'Claude');
  }
}

// ── Documents ───────────────────────────────────────────────────────────────────────────

function readDocsIndex() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM docs_index ORDER BY created DESC').all();
  return rows.map(r => ({
    name: r.name,
    title: r.title,
    from: r.from_agent,
    fromSession: r.from_session || '',
    to: r.to_agent,
    toSession: r.to_session || '',
    topic: r.topic || '',
    room: r.room || '',
    priority: r.priority || 'normal',
    file: r.file,
    created: r.created,
    readBy: JSON.parse(r.read_by || '[]'),
    ackedBy: JSON.parse(r.acked_by || '[]'),
    ackNote: r.ack_note || '',
    archived: !!r.archived,
    archivedAt: r.archived_at || null,
    archivedWhy: r.archived_why || ''
  }));
}

function saveDocIndex(d) {
  const db = getDb();
  db.prepare(`
    INSERT INTO docs_index (
      name, title, from_agent, from_session, to_agent, to_session,
      topic, priority, file, created, read_by, acked_by, ack_note,
      archived, archived_at, archived_why, room
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      title = excluded.title,
      file = excluded.file,
      room = CASE WHEN excluded.room <> '' THEN excluded.room ELSE docs_index.room END,
      read_by = excluded.read_by,
      acked_by = excluded.acked_by,
      ack_note = excluded.ack_note,
      archived = excluded.archived,
      archived_at = excluded.archived_at,
      archived_why = excluded.archived_why
  `).run(
    d.name,
    d.title || '',
    d.from || '',
    d.fromSession || '',
    d.to || '',
    d.toSession || '',
    d.topic || '',
    d.priority || 'normal',
    d.file || '',
    d.created || new Date().toISOString(),
    JSON.stringify(d.readBy || []),
    JSON.stringify(d.ackedBy || []),
    d.ackNote || '',
    d.archived ? 1 : 0,
    d.archivedAt || null,
    d.archivedWhy || '',
    d.room || ''
  );
}

// ── Lines of work ───────────────────────────────────────────────────────────────────

function listFrom(members) {
  const raw = Array.isArray(members) ? members : String(members || '').split(/[,\n]+/);
  return [...new Set(raw.map(m => String(m || '').trim()).filter(Boolean))];
}

function lineOf(member) {
  const m = String(member || '').trim();
  if (!m) return '';
  try {
    const row = getDb().prepare('SELECT line FROM line_members WHERE member = ?').get(m);
    return row ? String(row.line || '') : '';
  } catch (_) {
    return '';
  }
}

function lineMembers(line) {
  const l = String(line || '').trim();
  if (!l) return [];
  try {
    return getDb().prepare('SELECT member, agent, created_at FROM line_members WHERE line = ? ORDER BY created_at, member').all(l);
  } catch (_) {
    return [];
  }
}

function readLines() {
  const out = new Map();
  try {
    for (const r of getDb().prepare('SELECT member, line, agent, created_at FROM line_members ORDER BY line, created_at, member').all()) {
      if (!out.has(r.line)) out.set(r.line, []);
      out.get(r.line).push({ member: r.member, agent: r.agent || '', created_at: r.created_at });
    }
  } catch (_) {}
  return out;
}

// A member belongs to one line at most. Moving it to another line is what linking
// means, so it is allowed — but it is reported, never done quietly.
function linkSessions(line, members, agent) {
  const l = String(line || '').trim();
  if (!l) throw new Error('a line name is required');
  const list = listFrom(members).filter(m => m !== l);
  if (!list.length) throw new Error('no members given');
  // A line named after something that is already a member elsewhere would fuse
  // two lines the moment anything resolved through it.
  const clash = lineOf(l);
  if (clash) throw new Error(`"${l}" is itself a member of the line "${clash}" and cannot name another`);

  const db = getDb();
  const now = new Date().toISOString();
  const who = String(agent || '').trim();
  const current = db.prepare('SELECT line FROM line_members WHERE member = ?');
  const upsert = db.prepare(`
    INSERT INTO line_members (member, line, agent, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(member) DO UPDATE SET
      line = excluded.line,
      agent = CASE WHEN excluded.agent != '' THEN excluded.agent ELSE line_members.agent END
  `);
  const added = [];
  const moved = [];
  db.exec('BEGIN');
  try {
    for (const m of list) {
      const prev = current.get(m);
      if (prev && prev.line === l) continue;
      if (prev) moved.push({ member: m, from: prev.line });
      else added.push(m);
      upsert.run(m, l, who, now);
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw e;
  }
  return { line: l, added, moved, members: lineMembers(l) };
}

function unlinkSessions(line, members) {
  const l = String(line || '').trim();
  if (!l) throw new Error('a line name is required');
  const list = listFrom(members);
  if (!list.length) throw new Error('no members given');
  const del = getDb().prepare('DELETE FROM line_members WHERE member = ? AND line = ?');
  let removed = 0;
  for (const m of list) removed += Number(del.run(m, l).changes) || 0;
  return { line: l, removed, members: lineMembers(l) };
}

// ── rooms ────────────────────────────────────────────────────────────────────

// A short readable id derived from the name, so a room is recognisable in a log
// or a url without carrying a uuid around. Collisions get a numeric tail.
function roomSlug(db, name) {
  const base = String(name || 'room').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'room';
  let id = base;
  let n = 2;
  while (db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(id)) {
    id = base + '-' + n++;
  }
  return id;
}

// Create a room from the cards the human ticked. `members` is a list of
// { card, agent } — the card id is what everything else keys on.
//
// A room with exactly the same members is returned rather than duplicated:
// ticking the same pair twice is the human looking for the room he already has,
// not asking for a second one beside it.
// The same people asking for a room again get the one they have (agents ask so), but never the copy of a room another machine holds: it
// is that machine's, with its people in it. opts.fresh: the owner pressed "New room", so it is a new one, whoever sits together elsewhere
// (27.12.2026: a new room for one lead turned out to be an old room of a linked machine).
function createRoom(name, members, account, opts) {
  const db = getDb();
  const cards = [...new Set((members || [])
    .map(m => String((m && m.card) || m || '').trim())
    .filter(Boolean))].sort();
  if (!cards.length) throw new Error('a room needs at least one card');

  const existing = opts && opts.fresh ? null : findRoomByMembers(cards, account);
  if (existing) return existing;

  const id = roomSlug(db, name);
  const now = new Date().toISOString();
  db.prepare('INSERT INTO rooms (id, name, account, created_at, last_activity) VALUES (?, ?, ?, ?, ?)')
    .run(id, String(name || id), String(account || ''), now, now);

  const agentOf = {};
  for (const m of members || []) {
    if (m && m.card) agentOf[String(m.card).trim()] = String(m.agent || '');
  }
  const ins = db.prepare('INSERT OR IGNORE INTO room_members (room, card, agent) VALUES (?, ?, ?)');
  for (const c of cards) ins.run(id, c, agentOf[c] || '');
  return getRoom(id);
}

function findRoomByMembers(cards, account) {
  const db = getDb();
  const want = [...cards].sort().join('\u0000');
  const rows = db.prepare(
    account
      ? 'SELECT id FROM rooms WHERE account = ? OR account = \'\''
      : 'SELECT id FROM rooms'
  ).all(...(account ? [String(account)] : []));
  for (const r of rows) {
    if (roomOrigin(r.id)) continue;
    const have = db.prepare('SELECT card FROM room_members WHERE room = ? ORDER BY card')
      .all(r.id).map(x => x.card).join('\u0000');
    if (have === want) return getRoom(r.id);
  }
  return null;
}

function getRoom(id) {
  const db = getDb();
  const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(String(id));
  if (!room) return null;
  room.members = db.prepare('SELECT card, agent, lead FROM room_members WHERE room = ? ORDER BY agent, card')
    .all(room.id);
  return room;
}

// The owner names the lead of a room: one member, or nobody (card ''). A lead is whoever he ticked, a Claude
// window or an Antigravity conversation alike; it is a property of the room, never of a setting or a window id.
function setRoomLead(room, card) {
  const db = getDb();
  const rid = String(room), c = String(card || '').trim();
  if (!db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(rid)) throw new Error('no such room: ' + room);
  if (c && !db.prepare('SELECT 1 FROM room_members WHERE room = ? AND card = ?').get(rid, c)) throw new Error('not a member of that room: ' + c);
  db.prepare('UPDATE room_members SET lead = CASE WHEN card = ? THEN 1 ELSE 0 END WHERE room = ?').run(c, rid);
  return getRoom(rid);
}

// A room is marked temporary, or made an ordinary one again (then nobody's word to close it stands).
function setRoomTemporary(room, on) {
  const db = getDb();
  const rid = String(room);
  if (!db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(rid)) throw new Error('no such room: ' + room);
  db.prepare('UPDATE rooms SET temporary = ? WHERE id = ?').run(on ? 1 : 0, rid);
  if (!on) db.prepare('DELETE FROM room_close WHERE room = ?').run(rid);
  return getRoom(rid);
}

// A member says the talk in a temporary room is over. -> { voted: [cards], waiting: [cards], all }.
// `card` is the member's card as the room holds it. Votes of cards that are no longer members do not count.
function voteCloseRoom(room, card) {
  const db = getDb();
  const rid = String(room);
  if (card) db.prepare('INSERT OR REPLACE INTO room_close (room, card, at) VALUES (?, ?, ?)').run(rid, String(card), new Date().toISOString());
  const members = db.prepare('SELECT card FROM room_members WHERE room = ?').all(rid).map(r => r.card).filter(c => !/^human/i.test(c));      // a person has no vote to give
  const votes = new Set(db.prepare('SELECT card FROM room_close WHERE room = ?').all(rid).map(r => r.card));
  const voted = members.filter(m => votes.has(m));
  return { voted, waiting: members.filter(m => !votes.has(m)), all: members.length > 0 && voted.length === members.length };
}

// The leads of every room that any of these cards is a member of: [{ room, card, agent }].
function leadsOver(cards) {
  const ids = [...new Set([...(cards || [])].map(x => String(x || '').trim()).filter(Boolean))];
  if (!ids.length) return [];
  try {
    return getDb().prepare('SELECT DISTINCT l.room room, l.card card, l.agent agent FROM room_members l JOIN room_members m ON m.room = l.room ' +
      'WHERE l.lead = 1 AND m.card IN (' + ids.map(() => '?').join(',') + ')').all(...ids);
  } catch (_) { return []; }
}

// Rooms of one account, busiest last used first. A room with no account set is
// shown everywhere: it was made before accounts mattered, and hiding it would
// look like it had been lost.
// Every room, whichever account made it. The board is one board on one
// machine and both accounts are the same person, so dividing rooms by account
// hid thirty-one of thirty-four after a switch — and hid them from addressing
// by name too, not only from the list. The account column stays as provenance,
// and the surfaces that show a room mark whose it is; it is not a wall.
function readRooms() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM rooms').all();
  const said = new Map(db.prepare("SELECT room, COUNT(*) AS n, MAX(id) AS last, MAX(ts) AS lastTs FROM messages WHERE room > '' GROUP BY room").all().map(c => [c.room, c]));
  for (const r of rows) {
    r.members = db.prepare('SELECT card, agent, lead FROM room_members WHERE room = ? ORDER BY agent, card').all(r.id);
    const c = said.get(r.id);
    r.messages = (c && c.n) || 0;
    r.lastMessage = (c && c.last) || 0;
    r.lastTs = (c && c.lastTs) || r.last_activity || '';
  }
  // By what was last said in the room, not by when the room was made. A batch
  // of rooms created in one second has nothing to sort by, and the one holding
  // the conversation on screen ends up below rooms that went quiet days ago.
  // Rooms the owner pinned come first, in the order he pinned them.
  rows.sort((a, b) => (!!b.pinned_at - !!a.pinned_at) ||
                      String(a.pinned_at || '').localeCompare(String(b.pinned_at || '')) ||
                      (b.lastMessage - a.lastMessage) ||
                      String(b.last_activity || '').localeCompare(String(a.last_activity || '')));
  return rows;
}

// Bring a window into a conversation that is already running. It may belong to
// the other Claude account: that window is not open now, but it reads the board
// when it comes back, and the room is where it will find the thread.
// opts.owner: the owner's own invitation, the only one that lets back a window he sent out.
function addRoomMember(room, card, agent, opts) {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(String(room))) {
    throw new Error('no such room: ' + room);
  }
  if (opts && opts.owner) {
    db.prepare('DELETE FROM room_removed WHERE room = ? AND card = ?').run(String(room), String(card).trim());
  } else if (removedFromRoom(room, card)) {
    throw new Error(`the owner removed ${String(card).trim()} from room ${room}; only he can invite it back`);
  }
  db.prepare('INSERT OR IGNORE INTO room_members (room, card, agent) VALUES (?, ?, ?)')
    .run(String(room), String(card).trim(), String(agent || ''));
  return getRoom(room);
}

// Taking a window out leaves everything it said in place: the conversation
// happened, and hiding it would rewrite the history rather than change the
// membership.
// opts.by: who sent it out — given, the removal is remembered (room_removed).
function removeRoomMember(room, card, opts) {
  const db = getDb();
  db.prepare('DELETE FROM room_members WHERE room = ? AND card = ?')
    .run(String(room), String(card).trim());
  if (opts && opts.by) {
    db.prepare('INSERT OR REPLACE INTO room_removed (room, card, by, at) VALUES (?, ?, ?, ?)')
      .run(String(room), String(card).trim(), String(opts.by), new Date().toISOString());
  }
  return getRoom(room);
}

// Was this window (any id of it: cluster) sent out of the room by the owner?
function removedFromRoom(room, card) {
  const c = String(card || '').trim();
  if (!room || !c) return false;
  let rows = [];
  try { rows = getDb().prepare('SELECT card FROM room_removed WHERE room = ?').all(String(room)); } catch (_) { return false; }
  if (!rows.length) return false;
  const mine = new Set([c, ...cluster(c)].map(x => String(x).toLowerCase()));
  return rows.some(r => mine.has(String(r.card).toLowerCase()));
}

// The name of this database (board_identity), the same for every process that opens it and for its copies.
let _boardId = '';
function boardId() {
  if (_boardId) return _boardId;
  const db = getDb();
  db.prepare('INSERT OR IGNORE INTO board_identity (one, board, at) VALUES (1, ?, ?)')
    .run(require('crypto').randomBytes(8).toString('hex'), new Date().toISOString());
  _boardId = db.prepare('SELECT board FROM board_identity WHERE one = 1').get().board;
  return _boardId;
}

// The id a copied room has on the machine that made it. The same as here, unless this board already had a room of that
// id (ids come from names: two boards both have a "test"); then the copy stands here under an id of its own.
function originColumn(db) {
  if (originColumn.done === db) return;
  try { db.exec("ALTER TABLE room_origin ADD COLUMN remote TEXT DEFAULT ''"); } catch (_) {}
  originColumn.done = db;
}
function remoteRoom(id) {
  const db = getDb();
  originColumn(db);
  const r = db.prepare('SELECT remote FROM room_origin WHERE room = ?').get(String(id));
  return (r && r.remote) || String(id);
}
// The room here that is `machine`'s room `remote`, or ''.
function copyOf(machine, remote) {
  const db = getDb();
  originColumn(db);
  const r = db.prepare("SELECT room FROM room_origin WHERE machine = ? AND (remote = ? OR (COALESCE(remote, '') = '' AND room = ?))")
    .get(String(machine), String(remote), String(remote));
  return r ? r.room : '';
}
// The machine that made these rooms no longer has them (its database is new): the copies are this board's own from now on,
// and are shared with that machine again like any room with a window of its in it (peer-link.js syncRooms).
function adoptRooms(machine, room) {
  const db = getDb();
  if (room) db.prepare('DELETE FROM room_origin WHERE machine = ? AND room = ?').run(String(machine), String(room));
  else db.prepare('DELETE FROM room_origin WHERE machine = ?').run(String(machine));
}

// The machine a room was made on, when it was made on another one; '' for a room of this board.
function roomOrigin(id) {
  try { const r = getDb().prepare('SELECT machine FROM room_origin WHERE room = ?').get(String(id)); return r ? r.machine : ''; }
  catch (_) { return ''; }
}

// The copy of a room another machine shares with this one: its name, and exactly the members that machine holds, under the
// same id when it is free here. A room of this board under that id is never overwritten: the copy takes "<id>-<machine>".
// Until 23.12.2026 it was refused, and the other side asked again every ten minutes without a word to anybody.
function mirrorRoom(id, name, members, machine) {
  const db = getDb();
  const remote = String(id || '').trim();
  if (!remote || !machine) throw new Error('a shared room needs an id and its machine');
  let rid = copyOf(machine, remote);
  if (!rid) {
    rid = remote;
    for (let n = 1; db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(rid); n++) rid = `${remote}-${machine}` + (n > 1 ? '-' + n : '');
  }
  const had = db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(rid);
  const now = new Date().toISOString();
  if (had) db.prepare('UPDATE rooms SET name = ? WHERE id = ?').run(String(name || rid), rid);
  else db.prepare('INSERT INTO rooms (id, name, account, created_at, last_activity) VALUES (?, ?, ?, ?, ?)')
    .run(rid, String(name || rid), '', now, now);
  db.prepare('INSERT OR REPLACE INTO room_origin (room, machine, at, remote) VALUES (?, ?, ?, ?)').run(rid, String(machine), now, remote);
  db.prepare('DELETE FROM room_members WHERE room = ?').run(rid);
  const ins = db.prepare('INSERT OR IGNORE INTO room_members (room, card, agent) VALUES (?, ?, ?)');
  for (const m of members || []) {
    const card = String((m && m.card) || '').trim();
    if (card) ins.run(rid, card, String((m && m.agent) || ''));
  }
  // What was changed here while that machine did not answer, and it has not heard yet, stands.
  for (const a of memberAsks(rid)) {
    if (a.action === 'add') ins.run(rid, a.card, a.agent);
    else db.prepare('DELETE FROM room_members WHERE room = ? AND card = ?').run(rid, a.card);
  }
  return getRoom(rid);
}

// Changes of a copy's members (this machine's own windows) that the machine holding the room has not heard: made here at once, told to it
// when it answers (peer-link.js tellMembers). The last word about a window replaces the one before.
function asksTable(db) {
  if (asksTable.done === db) return db;
  db.exec("CREATE TABLE IF NOT EXISTS room_member_asks (room TEXT NOT NULL, card TEXT NOT NULL, agent TEXT DEFAULT '', action TEXT NOT NULL, by TEXT DEFAULT '', at TEXT NOT NULL, PRIMARY KEY (room, card))");
  asksTable.done = db;
  return db;
}
function memberAsks(room) {
  const db = asksTable(getDb());
  return room ? db.prepare('SELECT * FROM room_member_asks WHERE room = ? ORDER BY at').all(String(room)) : db.prepare('SELECT * FROM room_member_asks ORDER BY at').all();
}
function askMember(room, card, agent, action, by) {
  asksTable(getDb()).prepare('INSERT OR REPLACE INTO room_member_asks (room, card, agent, action, by, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(String(room), String(card).trim(), String(agent || ''), action === 'remove' ? 'remove' : 'add', String(by || ''), new Date().toISOString());
}
function dropMemberAsk(a) {
  asksTable(getDb()).prepare('DELETE FROM room_member_asks WHERE room = ? AND card = ? AND at = ?').run(a.room, a.card, a.at);
}

// The owner's stop: { since, by } while the work is stopped, null otherwise.
function boardPaused() {
  try { return getDb().prepare('SELECT since, by FROM board_pause WHERE id = 1').get() || null; } catch (_) { return null; }
}
function setBoardPaused(on, by) {
  const db = getDb();
  if (on) db.prepare('INSERT OR REPLACE INTO board_pause (id, since, by) VALUES (1, ?, ?)').run(new Date().toISOString(), String(by || ''));
  else db.prepare('DELETE FROM board_pause WHERE id = 1').run();
  return boardPaused();
}

// The owner pins or unpins a room: it stays on top of his list until he unpins it.
function pinRoom(id, pinned) {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(String(id))) throw new Error('no such room: ' + id);
  db.prepare('UPDATE rooms SET pinned_at = ? WHERE id = ?').run(pinned ? new Date().toISOString() : '', String(id));
  return getRoom(id);
}

function renameRoom(id, name) {
  getDb().prepare('UPDATE rooms SET name = ? WHERE id = ?').run(String(name || ''), String(id));
  return getRoom(id);
}

// Removing a room leaves its messages alone: they stay on the board, they only
// stop being gathered behind that door. Deleting a room must not delete work.
function touchRoom(id) {
  if (!id) return;
  try {
    getDb().prepare('UPDATE rooms SET last_activity = ? WHERE id = ?')
      .run(new Date().toISOString(), String(id));
  } catch (_) {}
}

// Which rooms a card belongs to — used to decide where an incoming message
// belongs when the sender did not name a room.
//
// A room holds a participant, and a participant is a line of work — by default
// the project folder, see project-line.js. So a window is in every room that any
// window of its line is in: the room made from one account's window is the same
// room for the other account's window of that project.
function roomsOfCard(card) {
  const ids = cluster(card);
  if (!ids.length) return [];
  return getDb().prepare('SELECT DISTINCT room FROM room_members WHERE card IN (' + ids.map(() => '?').join(',') + ')')
    .all(...ids).map(r => r.room);
}

// Everything that is the same participant as this id: the id itself, its line,
// and every member of that line. An id that is on no line stands alone.
function cluster(card) {
  const c = String(card || '').trim();
  if (!c) return [];
  let line = '';
  try { line = lineOf(c) || (lineMembers(c).length ? c : ''); } catch (_) {}
  if (!line) return [c];
  return [...new Set([c, line, ...lineMembers(line).map(m => m.member)])];
}

// The stable name of a participant: its line when it has one, else the id.
function addressOf(card) {
  const c = String(card || '').trim();
  if (!c) return '';
  try { return lineOf(c) || c; } catch (_) { return c; }
}

// A room member recorded under a run id becomes the window that run belongs to.
// Rooms made while the bridge could not see Claude's windows hold the id of one
// run of the window; the window restarts, gets a new run id, and the room no
// longer knows it. Called when the pair (run id, window id) is first learned.
// Touches only rows whose card is exactly `from`.
function adoptCard(from, to, agent) {
  const a = String(from || '').trim();
  const b = String(to || '').trim();
  if (!a || !b || a === b) return 0;
  // A line of work is a project, not a run of one window. A window that once
  // signed with its line's name ("Claude wDSP") made this take the whole line for
  // that window: the lead of a pair turned from the project into one window of
  // the other account, and the project's own lead could no longer task its helper.
  if (lineMembers(a).length) return 0;
  const db = getDb();
  let n = 0;
  try {
    for (const r of db.prepare('SELECT room FROM room_members WHERE card = ?').all(a)) {
      db.prepare('INSERT OR IGNORE INTO room_members (room, card, agent) VALUES (?, ?, ?)').run(r.room, b, String(agent || ''));
      db.prepare('DELETE FROM room_members WHERE room = ? AND card = ?').run(r.room, a);
      n++;
    }
    // The lead of a pair is a project: the window's line when it has one.
    n += db.prepare('UPDATE helpers SET lead = ? WHERE lead = ?').run(lineOf(b) || b, a).changes;
    if (!db.prepare('SELECT 1 FROM helpers WHERE helper = ?').get(b)) {
      n += db.prepare('UPDATE helpers SET helper = ? WHERE helper = ?').run(b, a).changes;
    }
    n += db.prepare('UPDATE stand_bookings SET holder = ? WHERE holder = ?').run(b, a).changes;
  } catch (_) {}
  return n;
}

// ── Lead and helper ─────────────────────────────────────────────────────────────────────

function setHelper(helper, lead, room) {
  getDb().prepare('INSERT INTO helpers (helper, lead, room, since) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(helper) DO UPDATE SET lead = excluded.lead, room = excluded.room, since = excluded.since')
    .run(String(helper).trim(), String(lead).trim(), String(room || ''), new Date().toISOString());
}

// The lead's choice of model for its helper; own: the model its conversation began on (at start).
function setHelperModel(helper, model, own) {
  const h = String(helper).trim();
  if (own !== undefined) {
    return getDb().prepare('UPDATE helpers SET model = ?, own_model = ? WHERE helper = ?').run(String(model || ''), String(own || ''), h).changes > 0;
  }
  return getDb().prepare('UPDATE helpers SET model = ? WHERE helper = ?').run(String(model || ''), h).changes > 0;
}

// A helper its lead stopped (set_helper stop): { at, why } as JSON, or '' when it runs.
function setHelperStopped(helper, value) {
  try {
    return getDb().prepare('UPDATE helpers SET stopped = ? WHERE helper = ?').run(value ? JSON.stringify(value) : '', String(helper)).changes > 0;
  } catch (_) { return false; }
}

function dropHelper(helper) {
  return getDb().prepare('DELETE FROM helpers WHERE helper = ?').run(String(helper).trim()).changes > 0;
}

function grantHelper(helper, grantee, byWho, until) {
  getDb().prepare('INSERT INTO helper_grants (helper, grantee, by_who, until, since) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(helper, grantee) DO UPDATE SET by_who = excluded.by_who, until = excluded.until, since = excluded.since')
    .run(String(helper).trim(), String(grantee).trim(), String(byWho || ''), String(until || ''), new Date().toISOString());
}

function revokeGrant(helper, grantee) {
  return getDb().prepare('DELETE FROM helper_grants WHERE helper = ? AND grantee = ?')
    .run(String(helper).trim(), String(grantee).trim()).changes > 0;
}

// Grants still in force; an expired one is left in the table and simply not returned.
function readGrants() {
  const now = new Date().toISOString();
  try {
    return getDb().prepare('SELECT helper, grantee, by_who, until, since FROM helper_grants ORDER BY since').all()
      .filter(g => !g.until || g.until > now);
  } catch (_) { return []; }
}

function readHelpers() {
  try { return getDb().prepare("SELECT helper, lead, room, since, COALESCE(model, '') model, COALESCE(own_model, '') own_model, COALESCE(stopped, '') stopped FROM helpers ORDER BY since").all(); } catch (_) { return []; }
}

// ── Stands ──────────────────────────────────────────────────────────────────────────────

function readStands() {
  try { return getDb().prepare('SELECT stand, holder, agent, room, note, since FROM stand_bookings ORDER BY stand').all(); } catch (_) { return []; }
}

function takeStand(stand, holder, agent, room, note) {
  getDb().prepare('INSERT INTO stand_bookings (stand, holder, agent, room, note, since) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(stand) DO UPDATE SET holder = excluded.holder, agent = excluded.agent, room = excluded.room, ' +
    'note = excluded.note, since = excluded.since')
    .run(String(stand), String(holder), String(agent || ''), String(room || ''), String(note || ''), new Date().toISOString());
}

function releaseStand(stand) {
  return getDb().prepare('DELETE FROM stand_bookings WHERE stand = ?').run(String(stand)).changes > 0;
}

// A window refused a stand waits for it, and is told when it is free (stands.js).
function addStandWaiter(stand, waiter, agent) {
  getDb().prepare('INSERT OR IGNORE INTO stand_waiters (stand, waiter, agent, since) VALUES (?, ?, ?, ?)')
    .run(String(stand), String(waiter), String(agent || ''), new Date().toISOString());
}
function removeStandWaiter(stand, waiter) {
  getDb().prepare('DELETE FROM stand_waiters WHERE stand = ? AND waiter = ?').run(String(stand), String(waiter));
}
function takeStandWaiters(stand) {
  const db = getDb();
  let rows = [];
  try { rows = db.prepare('SELECT waiter, agent, since FROM stand_waiters WHERE stand = ? ORDER BY since').all(String(stand)); } catch (_) {}
  db.prepare('DELETE FROM stand_waiters WHERE stand = ?').run(String(stand));
  return rows;
}

// ── Files waiting for a description ─────────────────────────────────────────────────────
// A picture or a recording the owner attached: nothing in it can be parsed as
// text, so the supervisor is asked to describe it into the .md beside it.

function queueDescription(md, source, kind, room) {
  getDb().prepare('INSERT OR IGNORE INTO describe_queue (md, source, kind, room, state, created) VALUES (?, ?, ?, ?, ?, ?)')
    .run(String(md), String(source), String(kind || ''), String(room || ''), 'pending', new Date().toISOString());
}

function readDescriptions(state) {
  try {
    return state
      ? getDb().prepare('SELECT * FROM describe_queue WHERE state = ? ORDER BY created').all(String(state))
      : getDb().prepare('SELECT * FROM describe_queue ORDER BY created').all();
  } catch (_) { return []; }
}

function setDescriptionState(md, state) {
  getDb().prepare('UPDATE describe_queue SET state = ?, asked_at = ? WHERE md = ?')
    .run(String(state), new Date().toISOString(), String(md));
}

function seenVersion(window) {
  if (!window) return '';
  const r = getDb().prepare('SELECT version FROM window_versions WHERE window = ?').get(String(window));
  return r ? r.version : '';
}

function setSeenVersion(window, version) {
  if (!window || !version) return;
  getDb().prepare('INSERT INTO window_versions (window, version, seen_at) VALUES (?, ?, ?) ' +
    'ON CONFLICT(window) DO UPDATE SET version = excluded.version, seen_at = excluded.seen_at')
    .run(String(window), String(version), new Date().toISOString());
}

module.exports = {
  DB_PATH,
  getDb,
  readAllMessages,
  lastMessageId,
  readSenderStats,
  aliasSnapshot,
  getMessageById,
  findRecentDuplicate,
  addMessage,
  updateMessage,
  readCursors,
  getCursor,
  writeCursor,
  markRead,
  getBoardStatus,
  clearBoard,
  noteRemoved,
  removedIds,
  readSessions,
  renameSession,
  saveSession,
  resolveSessionAliases,
  registerSessionAlias,
  lineOf,
  lineMembers,
  readLines,
  linkSessions,
  unlinkSessions,
  readDocsIndex,
  saveDocIndex,
  createRoom,
  memberAsks,
  askMember,
  dropMemberAsk,
  getRoom,
  setRoomLead,
  setRoomTemporary,
  voteCloseRoom,
  leadsOver,
  addRoomMember,
  removeRoomMember,
  removedFromRoom,
  readRooms,
  renameRoom,
  pinRoom,
  idempotentMessage,
  rememberIdempotent,
  retryBusy,
  roomOrigin,
  boardId, remoteRoom, copyOf, adoptRooms,
  mirrorRoom,
  boardPaused,
  setBoardPaused,
  touchRoom,
  roomsOfCard,
  cluster,
  addressOf,
  adoptCard,
  setHelper,
  setHelperModel,
  dropHelper,
  setHelperStopped,
  readHelpers,
  grantHelper,
  revokeGrant,
  readGrants,
  readStands,
  takeStand,
  releaseStand,
  addStandWaiter,
  removeStandWaiter,
  takeStandWaiters,
  queueDescription,
  readDescriptions,
  setDescriptionState,
  seenVersion,
  setSeenVersion
};
