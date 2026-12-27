'use strict';
// The board page. One conversation on screen at a time: a room, or the square
// for whatever is not in a room. The server is the only source of state; this
// file keeps a copy of it and redraws.

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// A failed request answers like a refused one, with an error the page shows.
// Left to reject, it was swallowed: Send did nothing, and said nothing.
const post = (url, body) => fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {})
}).then(r => r.json()).catch(e => ({ error: 'The board did not answer (' + e.message + '). Is it running?' }));
const store = {
  get(k, d) { try { const v = localStorage.getItem('bridge:' + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem('bridge:' + k, JSON.stringify(v)); } catch (_) {} }
};

const SQUARE = '';
const ME = $('#from').value;

let DATA = [];          // every message, oldest first
let ROOMS = [];
let CARDS = [];
let CARD_ACCOUNT = '';      // the Claude account signed in right now
let CARD_EMAILS = {};       // account id -> address, for those that have one
let CARD_PROBLEM = '';      // why there may be no Claude windows to list
let LINES = [];             // projects: { id, name }
let STANDS = [];            // stands somebody holds right now
let SESSIONS = [];
let DOCS = [];
let ROOM = null;        // null until the first choice; SQUARE ('') is a real place
let DOC_ROOM = null;    // the documents panel filtered to one room
let REPLY = null, EDIT = null, FILE = null;
let BOARD = '';        // the database the numbers in DATA belong to
let SEEN = store.get('seen', null);   // room id -> last message id the human has seen
const OPEN = new Set();

// ── words ───────────────────────────────────────────────────────────────────

function kind(agent) { return agent === 'Claude' ? 'Claude' : agent === 'Gemini' ? 'Gemini' : 'human'; }
function clientName(agent) { return agent === 'Gemini' ? 'Antigravity' : agent === 'Claude' ? 'Claude' : agent; }
function isHuman(m) {
  if (String(m.fromSession || '') === 'supervisor/board') return false;
  return kind(m.from) === 'human' || String(m.fromSession || '').toLowerCase().startsWith('human');
}

function ago(ts) {
  const t = new Date(ts).getTime();
  if (!t) return '';
  const d = (Date.now() - t) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return Math.floor(d / 60) + ' min ago';
  if (d < 86400) return Math.floor(d / 3600) + ' h ago';
  if (d < 86400 * 7) return Math.floor(d / 86400) + ' d ago';
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
function clock(ts) { return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
function fullDate(ts) { return new Date(ts).toLocaleString(); }
function dayOf(ts) {
  const d = new Date(ts), today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

// The name of a window. The id is what messages route on; nobody should have
// to read one, so it only ever appears as a last resort.
function windowName(id, agent) {
  const s = String(id || '').trim();
  if (!s || s === 'all') return '';
  if (/^human/i.test(s)) {
    if (!s.includes('@')) return ME || 'You';
    // The person at another machine's board (people.js).
    for (const r of ROOMS) for (const p of r.people || []) if (p.card === s) return p.name + ' @ ' + p.machine;
    const c = CARDS.find(x => x.id === s);
    return c ? c.name : s.split('@').pop();
  }
  // A participant is a project; the window's own name is secondary and changes.
  const line = LINES.find(x => x.id === s);
  if (line) return '\ud83d\udcc1 ' + line.name;
  const c = CARDS.find(x => x.id === s);
  if (c && c.projectName) return c.projectName + (c.name ? ' \u00b7 ' + c.name : '');
  if (c && c.name) return c.name;
  const r = SESSIONS.find(x => x.sessionId === s || x.canonicalId === s ||
                               (x.aliases || []).some(a => a.sessionId === s));
  // A label is not a window, but the registry knows which window it belongs to.
  // Name it after that window, as its client does: a name given on the board to
  // a label (often the line's name) once called this one "Claude Main (Radio
  // Dev)" while the window itself is "Dashboard editor".
  const own = r && r.canonicalId ? CARDS.find(x => x.id === r.canonicalId) : null;
  if (own && own.name) return own.name;
  if (r && (r.customName || r.title)) return r.customName || r.title;
  if (/^local_|^[0-9a-f]{8}-/i.test(s)) return (clientName(agent) || (/^local_/.test(s) ? 'Claude' : 'Antigravity')) + ' window ' + s.replace(/^local_/, '').slice(0, 4);
  return s;
}
function senderName(m) {
  if (isHuman(m)) return m.from;
  return windowName(m.fromSession, m.from) || clientName(m.from);
}
function addresseeName(m) {
  if (m.toSession && m.toSession !== 'all') return windowName(m.toSession, m.to);
  if (m.to === 'Claude') return 'any Claude window';
  if (m.to === 'Gemini') return 'any Antigravity window';
  return 'everyone';
}
function short(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; }

// Agents write Markdown. Three marks carry most of the meaning — a quote, code
// and bold — and the rest reads fine as plain text. A run of `> ` lines is the
// point of the parent this reply answers, set apart so the answer reads under it.
function richText(s) {
  const out = [];
  let quote = null;
  for (const line of esc(s).split('\n')) {
    const q = /^\s*&gt;\s?(.*)$/.exec(line);
    if (q) { (quote = quote || []).push(q[1]); continue; }
    if (quote) { out.push('<span class="quote">' + quote.join('\n') + '</span>' + line); quote = null; continue; }
    out.push(line);
  }
  if (quote) out.push('<span class="quote">' + quote.join('\n') + '</span>');
  return out.join('\n')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
}

// ── what is on screen ───────────────────────────────────────────────────────

function roomById(id) { return ROOMS.find(r => r.id === id) || null; }
function messagesHere() { return DATA.filter(m => String(m.room || '') === ROOM); }
function lastIdIn(room) {
  if (room === SQUARE) { let n = 0; for (const m of DATA) if (!m.room && m.id > n) n = m.id; return n; }
  const r = roomById(room); return r ? (r.lastMessage || 0) : 0;
}
function markSeen() {
  if (ROOM == null || !SEEN) return;
  SEEN[ROOM] = lastIdIn(ROOM);
  store.set('seen', SEEN);
}
function isUnread(room) { return Boolean(SEEN) && lastIdIn(room) > (SEEN[room] || 0); }

// ── rooms ───────────────────────────────────────────────────────────────────

function renderRooms() {
  const row = (id, name, meta, title) => {
    const on = ROOM === id, unread = !on && isUnread(id);
    return '<div class="row' + (on ? ' on' : '') + (unread ? ' unread' : '') + '" data-room="' + esc(id) + '" title="' + esc(title || name) + '">' +
      '<div class="row-main"><div class="row-name">' + esc(name) + '</div>' +
      '<div class="row-meta">' + esc(meta) + '</div></div>' +
      (unread ? '<i class="dot-new" aria-label="new messages"></i>' : '') +
      (id !== SQUARE ? '<button type="button" class="row-menu" data-menu="' + esc(id) + '" title="Pin, rename, archive or delete without opening the room" aria-label="Room actions">\u22ef</button>' : '') +
      '</div>';
  };
  const loose = DATA.filter(m => !m.room);
  const lastLoose = loose.length ? loose[loose.length - 1].ts : '';
  let html = row(SQUARE, 'Square', 'Messages outside any room' + (lastLoose ? ' · ' + ago(lastLoose) : ''),
                 'Everything that was never put in a room');
  html += '<div class="divider"></div>';
  // Rooms stay sorted by what was last said in them, across both accounts, so
  // the one being talked in is on top wherever it was made. Whose it is goes in
  // the line under the name rather than into a block of its own.
  const whose = r => (r.elsewhere ? ' · ' + (CARD_EMAILS[r.account] || 'other account') : '') +
    (r.origin ? ' · \ud83d\udda7 from ' + r.origin : (r.sharedWith || []).length ? ' · \ud83d\udda7 with ' + r.sharedWith.join(', ') : '');
  // The filter: every word typed must be in the line the server says the room is found by
  // (project, task, agent, machine — room-search.js). The supervisor's room and the room
  // that is open stay in the list whatever is typed.
  const terms = String(($('#roomFilter') || {}).value || '').toLowerCase().split(/\s+/).filter(Boolean);
  const shown = ROOMS.filter(r => r.pinned || r.id === ROOM || terms.every(t => String(r.find || r.name).toLowerCase().includes(t)));
  if (terms.length && shown.length < ROOMS.length) html += '<div class="hint" style="padding:4px 8px">' + shown.length + ' of ' + ROOMS.length + ' rooms</div>';
  html += shown.map(r => row(r.id, (r.pinned ? '\ud83d\udccc ' : '') + r.name,
    r.messages + (r.messages === 1 ? ' message' : ' messages') + (r.lastTs ? ' · ' + ago(r.lastTs) : '') + whose(r),
    r.name + '\n' + r.members.map(m => windowName(m.card, m.agent)).join('\n'))).join('');
  if (!ROOMS.length) html += '<div class="hint" style="padding:8px">No rooms yet. Tick two sessions under Sessions to make one.</div>';
  $('#roomList').innerHTML = html;
}

$('#roomFilter').addEventListener('input', renderRooms);
$('#roomList').addEventListener('click', e => {
  const menu = e.target.closest('[data-menu]');
  if (menu) { e.stopPropagation(); openRoomMenu(menu); return; }
  const r = e.target.closest('[data-room]');
  if (r) enterRoom(r.dataset.room);
});

// A room's actions from the list, without opening it (owner, 18.11): pin, rename, archive, delete.
const ROOMMENU = document.createElement('div');
ROOMMENU.id = 'roommenu'; ROOMMENU.hidden = true;
document.body.appendChild(ROOMMENU);
function closeRoomMenu() { ROOMMENU.hidden = true; ROOMMENU.dataset.room = ''; }
function openRoomMenu(btn) {
  const r = roomById(btn.dataset.menu);
  if (!r) return;
  if (!ROOMMENU.hidden && ROOMMENU.dataset.room === r.id) return closeRoomMenu();
  ROOMMENU.dataset.room = r.id;
  ROOMMENU.innerHTML = (r.fixed ? '' : '<button type="button" data-act="pin">' + (r.ownerPinned ? 'Unpin' : 'Pin') + '</button>') +
    '<button type="button" data-act="rename">Rename</button>' +
    '<button type="button" data-act="archive">Archive</button>' +
    '<button type="button" data-act="delete" class="danger">Delete</button>';
  ROOMMENU.hidden = false;
  const b = btn.getBoundingClientRect(), w = ROOMMENU.offsetWidth, h = ROOMMENU.offsetHeight;
  ROOMMENU.style.left = Math.max(8, Math.min(b.right - w, window.innerWidth - w - 8)) + 'px';
  ROOMMENU.style.top = (b.bottom + h + 8 > window.innerHeight ? Math.max(8, b.top - h - 4) : b.bottom + 4) + 'px';
}
ROOMMENU.addEventListener('click', async e => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  const r = roomById(ROOMMENU.dataset.room); closeRoomMenu();
  if (!r) return;
  if (a.dataset.act === 'pin') {
    const j = await post('/api/room/pin', { id: r.id, pinned: !r.ownerPinned });
    if (j && j.error) alert(j.error);
    await loadRooms(); if (ROOM === r.id) renderHead();
  } else if (a.dataset.act === 'rename') {
    const name = prompt('Room name', r.name);
    if (name == null || !name.trim() || name.trim() === r.name) return;
    await post('/api/room/rename', { id: r.id, name: name.trim() });
    await loadRooms(); if (ROOM === r.id) renderHead();
  } else {
    leaveRoomAfter(a.dataset.act, r);
  }
});
document.addEventListener('click', e => { if (!ROOMMENU.hidden && !e.target.closest('#roommenu,[data-menu]')) closeRoomMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeRoomMenu(); });

async function loadRooms() {
  try {
    const r = await (await fetch('/api/rooms')).json();
    ROOMS = r.rooms || [];
    if (r.account) CARD_ACCOUNT = r.account;
    if (r.emails) CARD_EMAILS = r.emails;
  } catch (_) { return; }
  renderRooms();
  if (ROOM != null) renderHead();
  // The recipient list is built from the room's members: an invited window was missing from it
  // until the page was reloaded. Rebuilt only when the members change, so a poll does not close
  // an open dropdown.
  const r = roomById(ROOM);
  const sig = r ? r.id + ':' + r.members.map(m => m.card + (m.lead ? '*' : '')).join(',') + ':' + (r.people || []).map(p => p.card + p.name).join(',') : '';
  if (sig !== loadRooms.sig) { loadRooms.sig = sig; fillTo($('#to').value); }
}

function enterRoom(id) {
  if (ROOM === id) return;
  ROOM = id;
  store.set('room', id);
  REPLY = null; EDIT = null; STATES = {}; setTimeout(loadStates, 0);
  renderRooms();
  renderHead();
  renderFeed(true);
  fillTo();
  renderChips();
  markSeen();
  CAP = DRAW_FIRST;
  if (!COMPLETE[id] && messagesHere().length < 60) fetchRoomPage(id).then(n => { if (n && ROOM === id) renderFeed(true); });
  if (!$('#panel-windows').hidden) renderWindows();
  if (!$('#panel-docs').hidden && DOC_ROOM != null) { DOC_ROOM = ROOM === SQUARE ? null : ROOM; renderDocs(); }
}

function renderHead() {
  const r = roomById(ROOM);
  $('#roomActions').hidden = !r;
  if (!r) {
    $('#roomName').textContent = 'Square';
    $('#roomSub').innerHTML = '<span>Messages that are not in any room. Start a room to keep a conversation apart.</span>';
    return;
  }
  $('#roomName').textContent = r.name;
  $('#roomName').title = r.name;
  // The supervisor's room is always on top; it has nothing to pin or unpin.
  $('#roomPin').hidden = !!r.fixed;
  $('#roomPin').textContent = r.ownerPinned ? 'Unpin' : 'Pin';
  $('#roomPin').title = r.ownerPinned ? 'Let the room move with the conversation again' : 'Keep the room at the top of the list';
  // A temporary room: for one talk. Its members close it themselves (close_room), all of them, and it is deleted for good.
  $('#roomTemp').hidden = !!r.fixed;
  $('#roomTemp').textContent = r.temporary ? '⏳ Temporary: on' : 'Make temporary';
  $('#roomTemp').title = r.temporary
    ? 'A room for one talk: when every member has said it is over, it is deleted for good, with nothing archived. Click to make it an ordinary room.'
    : 'Mark this room as one for a single talk: its members may then close it together, and it is deleted for good, with nothing archived.';
  $('#roomTemp').onclick = async () => {
    if (!r.temporary && !confirm('Make "' + r.name + '" temporary? When every member has closed it, the room and everything said in it is deleted for good.')) return;
    const j = await post('/api/room/temporary', { id: r.id, on: !r.temporary });
    if (j && j.error) alert(j.error);
    await loadRooms();
  };
  const docs = DOCS.filter(d => d.room === r.id).length;
  // A button that leads to an empty list is noise; it appears with the first document.
  $('#roomDocs').hidden = !docs;
  $('#roomDocs').textContent = T('Documents ({n})', { n: docs });
  $('#roomSub').innerHTML = r.members.filter(m => !/^human/i.test(m.card)).map(m => {
    const n = windowName(m.card, m.agent);
    return '<span class="member" title="' + esc(n + ' · ' + clientName(m.agent)) + '"><i class="c-' + kind(m.agent) + '"></i><span>' + esc(n) + '</span><span data-state-of="' + esc(m.card) + '"></span>' +
      '<label class="member-lead" title="Lead of this room: may wake a sleeping member with a message addressed to it, and is the one the board asks to ring a session that cannot hear">' +
      '<input type="checkbox" data-lead="' + esc(m.card) + '"' + (m.lead ? ' checked' : '') + '> lead</label>' +
      '<button type="button" class="member-x" data-card="' + esc(m.card) + '" title="Remove from this room">×</button></span>';
  }).join('') + (r.people || []).map(p =>
    // A person of another machine: here himself, or because a session of his machine is. What his word weighs is chosen here.
    '<span class="member person" title="' + esc(p.member ? 'The person at machine ' + p.machine : 'The person at machine ' + p.machine + ', here because a session of that machine is in the room') + '">' +
      '<i class="c-human"></i><span>\ud83d\udc64 ' + esc(p.name + ' @ ' + p.machine) + '</span>' +
      '<select class="member-role" data-role="' + esc(p.card) + '" title="Guest: the sessions hear and answer, but this person wakes nobody and gives no orders in your name. As the owner: in this room this person\'s word weighs as yours.">' +
      '<option value="guest"' + (p.role === 'guest' ? ' selected' : '') + '>guest</option><option value="owner"' + (p.role === 'owner' ? ' selected' : '') + '>as the owner</option></select>' +
      (p.member ? '<button type="button" class="member-x" data-card="' + esc(p.card) + '" title="Remove from this room">×</button>' : '') + '</span>').join('') +
    '<button type="button" class="link-btn" id="addWindow">+ Add a session or a person</button>' +
    '<span id="leaveBtns"></span>';
  $('#addWindow').onclick = () => showPanel('windows');
  for (const el of $('#roomSub').querySelectorAll('[data-state-of]')) paintState(el);
  // The owner sends a window out. It is told, and only he can invite it back (+ Add a window).
  for (const b of $('#roomSub').querySelectorAll('button.member-x')) {
    b.onclick = async () => {
      const card = b.dataset.card;
      if (!confirm(/^human/i.test(card)
        ? 'Take ' + windowName(card) + ' out of "' + r.name + '"? What this person writes there is no longer delivered here, until you add them again.'
        : 'Remove ' + windowName(card) + ' from "' + r.name + '"? It is told, and only you can invite it back.')) return;
      const j = await post('/api/room/remove', { id: r.id, card, from: ME });
      if (j && j.error) { alert(j.error); return; }
      await loadRooms();
    };
  }
  for (const s of $('#roomSub').querySelectorAll('select[data-role]')) {
    s.onchange = async () => {
      const p = (r.people || []).find(x => x.card === s.dataset.role);
      if (s.value === 'owner' && !confirm('In "' + r.name + '" the sessions of this machine will take the word of ' + windowName(s.dataset.role) + ' as yours: orders, and waking a sleeping session. Give it?')) { s.value = p ? p.role : 'guest'; return; }
      const j = await post('/api/room/role', { id: r.id, card: s.dataset.role, role: s.value });
      if (j && j.error) alert(j.error);
      await loadRooms();
    };
  }
  // One lead per room: ticking one unticks the other; unticking leaves the room without a lead.
  for (const c of $('#roomSub').querySelectorAll('input[data-lead]')) {
    c.onchange = async () => {
      const j = await post('/api/room/lead', { id: r.id, card: c.checked ? c.dataset.lead : '' });
      if (j && j.error) alert(j.error);
      await loadRooms();
    };
  }
  loadLeave(r);
}

// Another lead's helper in this room: leave to use it is the owner's to give, here.
// Fetched for the open room only, after the header is drawn.
let LEAVE = { room: null, list: [] };
// Worked out on the server in up to a second for a room with a helper, so it is asked when
// the room is opened and after a button is pressed — not on every 45-second refresh.
async function loadLeave(r, force) {
  if (force || LEAVE.room !== r.id) {
    let j = null;
    try { j = await (await fetch('/api/leave?room=' + encodeURIComponent(r.id))).json(); } catch (_) { return; }
    if (!j) return;
    LEAVE = { room: r.id, list: j.leave || [] };
  }
  if (ROOM !== r.id || !$('#leaveBtns')) return;
  $('#leaveBtns').innerHTML = LEAVE.list.map((l, i) => l.granted
      ? '<button type="button" class="link-btn" data-leave="' + i + '" title="' + esc('Leave from ' + l.by + '. Press to take it back.') + '">🔑 ' +
        esc(l.granteeName) + ' may ask ' + esc(l.helperName) + ' · take back</button>'
      : '<button type="button" class="link-btn" data-leave="' + i + '" title="' + esc(l.helperName + ' is the helper of ' + l.leadName +
        '. Without leave it takes no request from ' + l.granteeName + '.') + '">Allow ' + esc(l.granteeName) + ' to ask ' + esc(l.helperName) + '</button>'
    ).join('');
  $('#leaveBtns').querySelectorAll('[data-leave]').forEach(b => b.onclick = async () => {
    const l = LEAVE.list[Number(b.dataset.leave)];
    const q = l.granted
      ? 'Take back the leave: ' + l.granteeName + ' will no longer consult ' + l.helperName + ' or give it tasks?'
      : 'Allow ' + l.granteeName + ' to consult ' + l.helperName + ' (the helper of ' + l.leadName + ') or give it tasks, until you take it back?' +
        '\n\nThe helper still finishes its own lead\'s task first.';
    if (!confirm(q)) return;
    const res = await post('/api/leave', { helper: l.helper, grantee: l.grantee, revoke: l.granted, room: r.id });
    if (res && res.error) alert(res.error);
    loadLeave(r, true);
  });
}

$('#roomPin').onclick = async () => {
  const r = roomById(ROOM); if (!r || r.fixed) return;
  const j = await post('/api/room/pin', { id: r.id, pinned: !r.ownerPinned });
  if (j && j.error) { alert(j.error); return; }
  await loadRooms();
  renderHead();
};
$('#roomRename').onclick = async () => {
  const r = roomById(ROOM); if (!r) return;
  const name = prompt('Room name', r.name);
  if (name == null || !name.trim() || name.trim() === r.name) return;
  await post('/api/room/rename', { id: r.id, name: name.trim() });
  loadRooms();
};
async function leaveRoomAfter(action, r) {
  const what = await post('/api/room/describe', { id: r.id });
  if (what.error) { alert(what.error); return; }
  const docs = what.docs ? ' and ' + what.docs + (what.docs === 1 ? ' document' : ' documents') : '';
  const ask = action === 'archive'
    ? 'Archive the room "' + r.name + '"?\n\nIts ' + what.messages + ' messages' + docs +
      ' go into one zip in the archive folder, and the room leaves the board.'
    : 'Delete the room "' + r.name + '" FOR GOOD?\n\n' + what.messages + ' messages' + docs +
      ' will be deleted. Nothing is kept and this cannot be undone.\n\nTo keep a copy, choose Archive instead.';
  if (!confirm(ask)) return;
  const j = await post('/api/room/' + action, { id: r.id });
  if (j.error) { alert(j.error); return; }
  if (action === 'archive') alert(T('Archived to:') + '\n' + j.file);
  await loadRooms();
  await loadDocs();
  if (ROOM === r.id) { ROOM = null; enterRoom(SQUARE); }
  await load(true);
}
$('#roomArchive').onclick = () => { const r = roomById(ROOM); if (r) leaveRoomAfter('archive', r); };
$('#roomDelete').onclick = () => { const r = roomById(ROOM); if (r) leaveRoomAfter('delete', r); };
$('#roomDocs').onclick = () => { DOC_ROOM = ROOM; showPanel('docs'); };
// The id is what an agent reads a room by. Pasted into another conversation it
// says "discuss it there".
$('#roomCopy').onclick = () => {
  const b = $('#roomCopy');
  navigator.clipboard.writeText('room: ' + ROOM)
    .then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy id'; }, 1200); })
    .catch(() => { b.textContent = ROOM; });
};
$('#newRoom').onclick = () => {
  showPanel('windows');
  $('#winFilter').focus();
};

// ── windows ─────────────────────────────────────────────────────────────────

async function loadCards() {
  // Every account, always: the server marks which window lives where.
  try {
    const r = await (await fetch('/api/cards?hours=720')).json();
    CARDS = r.cards || [];
    CARD_ACCOUNT = r.account || '';
    CARD_EMAILS = r.emails || {};
    CARD_PROBLEM = r.problem || '';
    LINES = r.lines || [];
    STANDS = r.stands || [];
    renderStands();
  } catch (_) {}
}

function renderWindows() {
  const q = $('#winFilter').value.trim().toLowerCase();
  const picked = new Set(pickedWindows());
  const inRoom = new Set((roomById(ROOM) || { members: [] }).members.map(m => m.card));
  const project = c => (c.project || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const match = c => !q || (c.name + ' ' + project(c)).toLowerCase().includes(q);
  const row = c => '<label class="row' + ((inRoom.has(c.id) || (c.line && inRoom.has(c.line))) ? ' here' : '') + (c.parent !== undefined ? ' child' : '') +
    '" title="' + esc(c.name || '') + '">' +
    '<input type="checkbox" value="' + esc(c.id) + '"' + (picked.has(c.id) ? ' checked' : '') + '>' +
    '<div class="row-main"><div class="row-name">' + esc(c.projectName ? c.projectName + ' \u00b7 ' + (c.name || 'window') : (c.name || 'Untitled window')) + '</div>' +
    '<div class="row-meta">' + esc([c.deaf ? '\ud83d\udca4 not listening \u2014 open it or ring it' : '', c.projectName ? '' : project(c), c.helperOf ? 'helper of ' + c.helperOf : '', c.busy ? 'working now' : '',
      c.activeAt ? ago(c.activeAt) : ''].filter(Boolean).join(' · ')) + '</div></div></label>';
  // Every group (Claude by account, Antigravity) folds, and is folded until the owner opens it:
  // the list of windows ran to dozens of rows (owner, 18.11). A filter typed opens them all, and a
  // group holding a window ticked or already in the open room is shown open.
  let sec = 'here';
  const group = (title, list) => {
    if (!list.length) return '';
    const key = sec + ':' + String(title).replace(/<[^>]*>/g, '').toLowerCase();
    const open = q || OPENED.has(key) || list.some(c => picked.has(c.id));
    return '<details class="wgroup" data-sec="' + esc(key) + '"' + (open ? ' open' : '') + '><summary class="group">' + title +
      ' <span class="count">' + list.length + '</span></summary>' + list.map(row).join('') + '</details>';
  };
  const shownAll = CARDS.filter(match);
  // Windows of another machine get a section of their own, below this machine's:
  // mixed into this machine's list they read as windows open here.
  const shown = shownAll.filter(c => !c.machine);
  const claude = shown.filter(c => c.agent === 'Claude');

  // Grouped by account, not ticked window by window. With two accounts open at
  // once the question is nearly always "which of my accounts is this one in",
  // and a heading answers it for a whole block instead of per row. The heading
  // stays plain "Claude" on a machine with one account, where naming it would
  // only raise a question nobody has.
  //
  // An account is named by its address wherever the machine knows one, because
  // that is the name the owner thinks in and a uuid is not. Only the account
  // signed in to Claude Code records an address, so the other heading says
  // which side of the switch it is on instead of inventing a name for it.
  const named = a => esc(CARD_EMAILS[a] || '');
  // Group headings are uppercased by the stylesheet, which suits a word and
  // not an address: an address in capitals reads as shouting, and is harder
  // match against what the owner typed when he signed in.
  const head = (a, fallback) => 'Claude \u00b7 ' +
    (named(a) ? '<span class="plain">' + named(a) + '</span>' : fallback);
  const others = [...new Set(claude.filter(c => c.elsewhere).map(c => c.account || ''))];
  const mine = group(others.length ? head(CARD_ACCOUNT, 'this account') : 'Claude',
    claude.filter(c => !c.elsewhere));
  // Two accounts is today's case and "other account" says it plainly; with more
  // than two that wording would hide exactly what it claims to show, so each
  // account gets its own heading.
  const elsewhere = others.length < 2
    ? group(head(others[0], 'other account'), claude.filter(c => c.elsewhere))
    : others.map(a => group(head(a, 'account ' + String(a).slice(0, 8)),
        claude.filter(c => c.elsewhere && c.account === a))).join('');

  const here = mine + elsewhere + group('Antigravity', shown.filter(c => c.agent !== 'Claude'));
  const machines = [...new Set(shownAll.filter(c => c.machine).map(c => c.machine))].sort();
  // A filter typed in the box opens every section, so a match is never hidden.
  // This machine opens by default; another machine's section is folded until opened.
  const section = (key, title, body) => body ? '<details class="machine" data-sec="' + esc(key) + '"' +
    (q || (key === 'here' ? !CLOSED.has(key) : OPENED.has(key)) ? ' open' : '') + '><summary>' + title + '</summary>' + body + '</details>' : '';
  const theirs = m => {
    sec = 'm:' + m;
    const list = shownAll.filter(c => c.machine === m);
    return list.filter(c => c.agent === 'human').map(c => row(Object.assign({}, c, { name: '\ud83d\udc64 ' + c.name, activeAt: null, projectName: '' }))).join('') +
      group('Claude', list.filter(c => c.agent === 'Claude')) + group('Antigravity', list.filter(c => c.agent !== 'Claude' && c.agent !== 'human'));
  };
  const body = machines.length
    ? section('here', 'This machine', here) + machines.map(m => section('m:' + m, '\ud83d\udda7 ' + esc(m), theirs(m))).join('')
    : here;

  $('#winList').innerHTML =
    (CARD_PROBLEM ? '<div class="hint warn" style="padding:8px">' + esc(CARD_PROBLEM) + '</div>' : '') +
    body ||
    '<div class="hint" style="padding:8px">' + (q ? 'No window matches.' : 'No windows found.') + '</div>';
  updateTray();
}

// Which sections the owner folded (this machine) or opened (the rest: closed by default); kept in this browser only.
const readSet = k => new Set((() => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch (_) { return []; } })());
const CLOSED = readSet('closedSections');
const OPENED = readSet('openedSections');
document.addEventListener('toggle', e => {
  const d = e.target;
  if (!d.matches || !d.matches('details.machine, details.wgroup') || $('#winFilter').value.trim()) return;
  const key = d.dataset.sec;
  if (key === 'here') { if (d.open) CLOSED.delete(key); else CLOSED.add(key); }
  else if (d.open) OPENED.add(key); else OPENED.delete(key);
  try {
    localStorage.setItem('closedSections', JSON.stringify([...CLOSED]));
    localStorage.setItem('openedSections', JSON.stringify([...OPENED]));
  } catch (_) {}
}, true);

// Stands somebody holds: one line above the feed, in every room, because a
// stand is shared by rooms that do not see each other.
function renderStands() {
  let bar = $('#standBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'standBar';
    bar.className = 'stand-bar';
    const feed = $('#feed');
    feed.parentNode.insertBefore(bar, feed);
    bar.addEventListener('click', async e => {
      const b = e.target.closest('button[data-stand]');
      if (!b || !confirm('Free stand ' + b.dataset.stand + '? Its holder is not told.')) return;
      await fetch('/api/stand/release', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stand: b.dataset.stand }) });
      await loadCards();
    });
  }
  bar.hidden = !STANDS.length;
  bar.innerHTML = STANDS.map(s => '<span class="stand">\ud83d\udd27 ' + esc(s.stand) + ' \u2014 ' + esc(s.holderName || s.holder) +
    ', ' + esc(ago(s.since)) + (s.note ? ' \u00b7 ' + esc(s.note) : '') +
    ' <button type="button" class="link-btn" data-stand="' + esc(s.stand) + '">free</button></span>').join('');
}

function pickedWindows() { return [...document.querySelectorAll('#winList input:checked')].map(i => i.value); }

function updateTray() {
  const n = pickedWindows().length;
  $('#winTray').hidden = !n;
  $('#winPicked').textContent = n + (n === 1 ? ' window selected' : ' windows selected');
  $('#winAddHere').hidden = !roomById(ROOM);
}

$('#winList').addEventListener('change', updateTray);
$('#winFilter').addEventListener('input', renderWindows);

$('#winNewRoom').onclick = async () => {
  const cards = pickedWindows(); if (!cards.length) return;
  const suggested = cards.map(c => short(windowName(c), 28)).join(' + ');
  const name = prompt('Name the room', suggested);
  if (name == null) return;
  const j = await post('/api/room/create', { name: name.trim() || suggested, cards, from: ME });
  if (j.error) { alert(j.error); return; }
  await loadRooms();
  showPanel('rooms');
  enterRoom(j.id);
};
$('#winAddHere').onclick = async () => {
  const r = roomById(ROOM); if (!r) return;
  const failed = [];
  for (const card of pickedWindows()) {
    const c = CARDS.find(x => x.id === card);
    const j = await post('/api/room/add', { id: r.id, card, agent: c ? c.agent : '', from: ME }).catch(e => ({ error: e.message }));
    if (j && j.error) failed.push(windowName(card) + ': ' + j.error);
  }
  await loadRooms();
  renderWindows();
  // Until 27.12.2026 a refusal was not shown: the owner pressed the button and nothing happened.
  if (failed.length) alert(T('Not added:') + '\n' + failed.join('\n'));
};

// ── documents ───────────────────────────────────────────────────────────────

async function loadDocs() {
  try { DOCS = (await (await fetch('/api/docs')).json()).docs || []; } catch (_) { return; }
  if (!$('#panel-docs').hidden) renderDocs();
  if (roomById(ROOM)) renderHead();
}

function renderDocs() {
  const r = DOC_ROOM != null ? roomById(DOC_ROOM) : null;
  $('#docScope').hidden = !r;
  if (r) { $('#docScopeText').textContent = 'In ' + r.name; $('#docScopeText').title = r.name; }
  const list = r ? DOCS.filter(d => d.room === r.id) : DOCS;
  $('#docList').innerHTML = list.map(d => {
    const room = d.room ? roomById(d.room) : null;
    const where = r ? '' : (room ? room.name : 'Square');
    return '<div class="row" data-doc="' + esc(d.name) + '" title="' + esc(d.title) + '">' +
      '<div class="row-main"><div class="row-name">' + esc(d.title || d.name) + '</div>' +
      '<div class="row-meta">' + esc([where, ago(d.created)].filter(Boolean).join(' · ')) + '</div></div></div>';
  }).join('') || '<div class="hint" style="padding:8px">' + (r ? 'No documents in this room yet.' : 'No documents yet.') + '</div>';
}

$('#docScopeAll').onclick = () => { DOC_ROOM = null; renderDocs(); };
$('#docList').addEventListener('click', async e => {
  const d = e.target.closest('[data-doc]'); if (!d) return;
  const j = await (await fetch('/api/doc?name=' + encodeURIComponent(d.dataset.doc))).json();
  if (j.error) { alert(j.error); return; }
  const meta = DOCS.find(x => x.name === d.dataset.doc) || {};
  const room = meta.room ? roomById(meta.room) : null;
  $('#readerTitle').textContent = j.title || j.name;
  $('#readerMeta').textContent = [
    'From ' + (windowName(meta.fromSession, j.from) || clientName(j.from)),
    'to ' + (windowName(meta.toSession, j.to) || clientName(j.to)),
    room ? 'in ' + room.name : '', ago(j.created)
  ].filter(Boolean).join(' · ');
  $('#readerText').textContent = j.text;
  $('#reader').hidden = false;
  $('#readerClose').focus();
});
$('#readerClose').onclick = () => { $('#reader').hidden = true; };
$('#reader').addEventListener('click', e => { if (e.target.id === 'reader') $('#reader').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#reader').hidden = true; });

// ── sidebar panels ──────────────────────────────────────────────────────────

function showPanel(name) {
  for (const p of ['rooms', 'windows', 'docs', 'settings']) $('#panel-' + p).hidden = p !== name;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.panel === name));
  if (name === 'windows') loadCards().then(renderWindows);
  if (name === 'docs') renderDocs();
  if (name === 'settings') renderSettings();
}

// ── settings (settings.js on the board's side) ─────────────────────────────────
// One row per setting: what it is, its value, its default; saved the moment it is changed.
async function renderSettings(note) {
  const box = $('#settingsList');
  // The page is drawn again after every change, and it used to jump back to its top each time (owner, 06.12.2026:
  // "very unpleasant to look for the place again"). The place is kept: whatever scrolls is put back where it was, and
  // the list keeps its height while it is redrawn so nothing collapses in between.
  const scrollers = [];
  for (let el = box; el; el = el.parentElement) if (el.scrollTop > 0) scrollers.push([el, el.scrollTop]);
  const pageTop = window.scrollY;
  box.style.minHeight = box.offsetHeight + 'px';
  const back = () => {
    for (const [el, top] of scrollers) el.scrollTop = top;
    if (pageTop) window.scrollTo(0, pageTop);
  };
  let list = [];
  try { list = await (await fetch('/api/settings')).json(); } catch (e) { box.innerHTML = '<div class="muted">Settings could not be read: ' + esc(e.message) + '</div>'; return; }
  box.innerHTML = (note ? '<div class="setting-note">' + esc(note) + '</div>' : '') + list.map(s => {
    const id = 'set-' + s.key;
    const input = s.type === 'bool'
      ? `<input type="checkbox" id="${id}" data-key="${esc(s.key)}" ${s.value ? 'checked' : ''}>`
      : s.type === 'choice'
      ? `<select class="field" id="${id}" data-key="${esc(s.key)}">` + s.options.map(o => `<option${o === s.value ? ' selected' : ''}>${esc(o)}</option>`).join('') + '</select>'
      : s.slider
      ? `<input id="${id}" data-key="${esc(s.key)}" type="range" min="${s.min}" max="${s.max}" step="${s.step || 1}" value="${esc(String(s.value))}" class="setting-range"` +
        ` oninput="this.nextElementSibling.textContent = Number(this.value) ? this.value + ' ${esc(s.unit || '')}' : 'never'">` +
        `<span class="quota-val">${Number(s.value) ? esc(String(s.value)) + ' ' + esc(s.unit || '') : 'never'}</span>`
      : `<input class="field" id="${id}" data-key="${esc(s.key)}" type="${s.type === 'number' ? 'number' : 'text'}" value="${esc(String(s.value))}"` +
        (s.type === 'number' ? ` min="${s.min}" max="${s.max}" step="${s.step || 1}"` : ` maxlength="${s.max}"`) + '>';
    const def = s.type === 'bool' ? (s.def ? 'on' : 'off') : String(s.def) + (s.unit ? ' ' + s.unit : '');
    return `<div class="setting"><label for="${id}"><b>${esc(s.label)}</b></label>` +
      `<div class="setting-row">${input}${s.unit && s.type !== 'bool' && !s.slider ? ' <span class="muted">' + esc(s.unit) + '</span>' : ''}` +
      (s.set ? ` <button type="button" class="link-btn" data-reset="${esc(s.key)}" title="Back to ${esc(def)}">default</button>` : '') + '</div>' +
      `<div class="muted"><span>${esc(s.help)}</span> <span>${esc(T('Default: {value}.', { value: def }))}</span></div></div>`;
  }).join('');
  const save = async (key, value) => {
    let r;
    try { r = await (await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, value }) })).json(); }
    catch (e) { r = { error: e.message }; }
    let note = r.error ? '✖ ' + r.error : '✔ Saved' + (r.restart ? ' — takes effect when the board restarts.' : '.');
    // The local dictation engine was switched on: say what this machine can do with it (its card, or that it is not installed).
    if (!r.error && key === 'dictationEngine' && String(value) === 'whisper') {
      try { const d = await (await fetch('/api/dictate')).json(); if (d.text) note = (d.verdict === 'ok' ? '✔ ' : d.verdict === 'installing' ? '… ' : '⚠ ') + d.text; } catch (_) {}
      // The board installs it in the background: the note follows the install every few seconds until it ends.
      const follow = async () => {
        try {
          const d = await (await fetch('/api/dictate')).json();
          const el = box.querySelector('.setting-note');
          if (el && d.text) el.textContent = (d.verdict === 'ok' ? '✔ ' : d.verdict === 'installing' ? '… ' : '⚠ ') + d.text;
          if (d.verdict === 'installing') setTimeout(follow, 4000);
        } catch (_) {}
      };
      setTimeout(follow, 4000);
    }
    // Another language of the page was chosen: say whether its translation is there or is being made now.
    if (!r.error && key === 'uiLanguage') {
      const said = u => u.lang === 'en' ? '✔ ' + T('English. Reload the page.')
        : u.running && !u.running.error ? '… ' + T('{name}: the page is being translated on this machine ({how}). It takes a minute; then reload the page.', { name: u.name, how: u.how === 'api' ? 'Claude API' : 'Claude Code' })
        : u.missing ? '⚠ ' + T('{name}: {have} of {total} texts are translated. {error}', { name: u.name, have: u.have, total: u.total, error: u.error || (u.running && u.running.error) || '' })
        : '✔ ' + T('{name}: translated. Reload the page.', { name: u.name });
      try { note = said(await (await fetch('/api/ui-language')).json()); } catch (_) {}
      // The translation runs in the background: the note follows it until it is done or has failed (owner, 10.12.2026:
      // he chose Ukrainian, the translation failed, and the page never said so).
      const follow = async () => {
        try {
          const u = await (await fetch('/api/ui-language')).json();
          const el = box.querySelector('.setting-note');
          if (el) el.textContent = said(u);
          if (u.running && !u.running.error) setTimeout(follow, 4000);
        } catch (_) {}
      };
      setTimeout(follow, 4000);
    }
    renderSettings(note);
  };
  box.querySelectorAll('[data-key]').forEach(el => {
    el.onchange = () => save(el.dataset.key, el.type === 'checkbox' ? el.checked : el.value);
  });
  box.querySelectorAll('[data-reset]').forEach(el => { el.onclick = () => save(el.dataset.reset, null); });
  back();
  await renderQuotaPlans(box);
  back();
  await renderFiles(box);
  box.style.minHeight = '';
  back();
}

// Files between machines (file-transfer.js): where the files of each linked machine land, and what was received and
// sent, with who sent it, whom it was for and when. A received file can be deleted here.
async function renderFiles(box) {
  let d;
  try { d = await (await fetch('/api/files')).json(); } catch (e) { return; }
  const wrap = document.createElement('div');
  wrap.className = 'setting';
  const size = n => n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  wrap.innerHTML = '<b>Files from other machines</b>' +
    '<div class="muted">The folder where files sent by each linked machine land. Empty: the default folder beside the board. A full path; it is made if it is not there.</div>' +
    (d.machines.length ? '' : '<div class="muted">No machine is linked.</div>') +
    d.machines.map(m => `<div class="setting-row"><label class="quota-name">${esc(m.machine)}</label>` +
      `<input class="field" data-inbox="${esc(m.machine)}" type="text" value="${m.set ? esc(m.folder) : ''}" placeholder="${esc(m.folder)}"></div>`).join('') +
    '<div class="file-list">' + (d.files.length ? d.files.map(f => {
      const gone = f.state === 'removed';
      const head = f.dir === 'in' ? `← from ${esc(f.from_session)} to ${esc(f.toName || f.target)}` : `→ to ${esc(f.toName)} from ${esc(windowName(f.from_session) || f.from_session)}`;
      return `<div class="file-row${gone ? ' gone' : ''}" title="${esc(f.path)}${f.sha256 ? '\nSHA-256 ' + esc(f.sha256) : ''}${f.note ? '\n' + esc(f.note) : ''}">` +
        `<span>#${f.id} ${esc(f.name)} · ${size(f.size)} · ${head} · ${esc(fullDate(f.created))} · ${esc(gone ? 'deleted: ' + (f.error || '') : f.state + (f.error ? ' (' + f.error + ')' : ''))}</span>` +
        (f.dir === 'in' && !gone ? ` <button type="button" class="link-btn danger" data-delfile="${f.id}">Delete</button>` : '') + '</div>';
    }).join('') : '<div class="muted">No file has been sent or received.</div>') + '</div>';
  box.appendChild(wrap);
  const ask = async body => {
    let r;
    try { r = await (await fetch('/api/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json(); }
    catch (e) { r = { error: e.message }; }
    renderSettings(r.error ? '✖ ' + r.error : '✔ ' + (r.text || 'Saved.'));
  };
  wrap.querySelectorAll('[data-inbox]').forEach(el => { el.onchange = () => ask({ machine: el.dataset.inbox, folder: el.value }); });
  wrap.querySelectorAll('[data-delfile]').forEach(el => {
    el.onclick = () => { if (confirm('Delete this received file from the disk? It cannot be brought back.')) ask({ delete: Number(el.dataset.delfile) }); };
  });
}

// Per account: its plan and the three quota stop thresholds, as sliders (quota-plans.js on the board's side).
// 0 on a slider: that window never stops anybody. Saved the moment a slider is let go or a plan is chosen.
async function renderQuotaPlans(box) {
  let d;
  try { d = await (await fetch('/api/quota-plans')).json(); } catch (e) { return; }
  const names = { session: '5-hour window', weekly: 'Weekly limit', monthly: 'Monthly limit' };
  const wrap = document.createElement('div');
  wrap.className = 'setting';
  wrap.innerHTML = '<b>When work stops on quota, for each account</b>' +
    '<div class="muted">When so little of a limit is left (per cent of that account\'s own limit), the board stops the work on it: Claude leads save and stop, ' +
    'Antigravity helpers are stopped and their lead is told once. You are alerted at twice the figure. 0: that window never stops anybody. ' +
    'Defaults: Pro 5 % everywhere; Max 1 %; Ultra 1 % weekly and monthly, the 5-hour window never.</div>' +
    (d.accounts.length ? '' : '<div class="muted">No account has been measured yet: they appear here once the board has seen their quota.</div>') +
    d.accounts.map((a, i) => {
      const id = 'qp' + i;
      return `<div class="quota-acc" data-kind="${esc(a.kind)}" data-account="${esc(a.account)}">` +
        `<div class="setting-row"><b>${a.kind === 'claude' ? 'Claude' : 'Antigravity'}</b> <span class="muted">${esc(a.account)}</span> ` +
        `<select class="field" data-plan>` + Object.keys(d.plans).map(p => `<option value="${p}"${p === a.plan ? ' selected' : ''}>${esc(d.plans[p].label)}</option>`).join('') + '</select>' +
        (a.set ? ' <button type="button" class="link-btn" data-qreset>default</button>' : '') + '</div>' +
        d.windows.map(w => `<div class="setting-row"><label for="${id + w}" class="quota-name">${names[w]}</label>` +
          `<input type="range" id="${id + w}" data-win="${w}" min="0" max="20" step="0.5" value="${a[w]}"> <span class="quota-val">${a[w] ? a[w] + ' %' : 'never'}</span></div>`).join('') +
        '</div>';
    }).join('');
  box.appendChild(wrap);
  const send = async (el, patch) => {
    const acc = el.closest('.quota-acc');
    let r;
    try { r = await (await fetch('/api/quota-plans', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ kind: acc.dataset.kind, account: acc.dataset.account }, patch)) })).json(); }
    catch (e) { r = { error: e.message }; }
    renderSettings(r.error ? '✖ ' + r.error : '✔ Saved.');
  };
  wrap.querySelectorAll('input[type=range]').forEach(el => {
    el.oninput = () => { el.nextElementSibling.textContent = Number(el.value) ? el.value + ' %' : 'never'; };
    el.onchange = () => send(el, { [el.dataset.win]: Number(el.value) });
  });
  wrap.querySelectorAll('[data-plan]').forEach(el => { el.onchange = () => send(el, { plan: el.value }); });
  wrap.querySelectorAll('[data-qreset]').forEach(el => { el.onclick = () => send(el, { reset: true }); });
}
document.querySelectorAll('#tabs button').forEach(b => {
  b.onclick = () => { if (b.dataset.panel === 'docs') DOC_ROOM = null; showPanel(b.dataset.panel); };
});

// ── feed ────────────────────────────────────────────────────────────────────

function statusTag(m) {
  switch (m.status) {
    case 'question': return '<span class="tag question">asks</span>';
    case 'blocked':  return '<span class="tag blocked">blocked</span>';
    case 'done':     return '<span class="tag">done</span>';
    case 'working':  return '<span class="tag">working' + (m.progress ? ': ' + esc(m.progress) : '') + '</span>';
    default:         return '';
  }
}

// The addressee is worth a word only where it is not obvious: on the square,
// or in a room of more than two windows.
function showsAddressee() {
  const r = roomById(ROOM);
  return !r || r.members.length > 2;
}

// prev: the message above when it belongs to the same run (same day), for
// grouping. prevShown: the message directly above regardless, so a reply to it
// does not quote what the reader has just read.
// Messages are numbered within their room, from 1. The board-wide number is
// what agents reply by, so it stays — in the tooltip.
let seq = {};
function renumber() {
  seq = {};
  messagesHere().forEach((m, i) => { seq[m.id] = i + 1; });
}

function messageHTML(m, prev, prevShown) {
  const k = isHuman(m) ? 'human' : kind(m.from);
  const who = senderName(m);
  const cont = prev && senderName(prev) === who && (m.fromSession || '') === (prev.fromSession || '') &&
               new Date(m.ts) - new Date(prev.ts) < 5 * 60e3 && !m.replyTo && m.priority !== 'P0';
  const parent = m.replyTo ? DATA.find(x => x.id === m.replyTo) : null;
  const long = (m.text || '').length > 900 && !OPEN.has(m.id);
  const img = m.file && /\.(png|jpe?g|webp|gif)$/i.test(m.file)
    ? '<img src="/api/attachment/' + encodeURIComponent(m.file) + '" alt="Attached image" loading="lazy">'
    : m.file && /^att_\d+_[^\\/]+$/.test(m.file)
      ? '<a class="attached" href="/api/attachment/' + encodeURIComponent(m.file) + '" download>' + esc(m.file.replace(/^att_\d+_/, '')) + '</a>' : '';
  return '<article class="msg' + (cont ? ' cont' : '') + (m.priority === 'P0' ? ' urgent' : '') + '" id="m' + m.id + '" data-id="' + m.id + '">' +
    '<div class="avatar c-' + k + '" aria-hidden="true">' + esc((who || '?').trim().charAt(0).toUpperCase()) + '</div>' +
    '<div>' +
      (cont ? '' : '<div class="msg-head">' +
        '<span class="msg-from" title="' + esc(who + (m.fromSession ? '\n' + m.fromSession : '')) + '">' + esc(who) + '</span>' +
        (showsAddressee() ? '<span class="msg-to" title="' + esc(m.toSession || m.to) + '">to ' + esc(addresseeName(m)) + '</span>' : '') +
        '<span class="msg-time" title="' + esc(fullDate(m.ts) + ' · board #' + m.id) + '">' + clock(m.ts) + '</span>' +
        (seq[m.id] ? '<span class="msg-time">#' + seq[m.id] + '</span>' : '') +
        (m.priority === 'P0' ? '<span class="tag urgent">urgent</span>' : m.priority === 'wake' ? '<span class="tag">wake</span>' : '') +
        statusTag(m) +
        (m.editedAt ? '<span class="msg-time" title="' + esc('Edited ' + fullDate(m.editedAt) + (m.editedBy ? ' by ' + m.editedBy : '')) + '">edited</span>' : '') +
      '</div>') +
      (m.replyTo && !(prevShown && prevShown.id === m.replyTo) ? '<div class="msg-reply" data-jump="' + m.replyTo + '">↳ ' +
        (seq[m.replyTo] ? '#' + seq[m.replyTo] + ' ' : '') +
        (parent ? esc(senderName(parent)) + ': ' + esc(short(parent.text.replace(/\s+/g, ' '), 90)) : 'reply to message ' + m.replyTo) + '</div>' : '') +
      '<div class="msg-text' + (long ? ' clip' : '') + '">' + richText(m.text) + '</div>' +
      ((m.text || '').length > 900 ? '<button type="button" class="more" data-more="' + m.id + '">' + (long ? 'Show more' : 'Show less') + '</button>' : '') +
      img +
      receiptHTML(m) +
    p0HTML(m) +
    '</div>' +
    '<div class="msg-tools">' +
      '<button type="button" data-act="reply">Reply</button>' +
      '<button type="button" data-act="quote" title="Put this message (or the text selected in it) into your message as a quote. It goes to whoever you quote, unless you pick another in To. It does not become a reply.">Quote</button>' +
      '<button type="button" data-act="copy">Copy</button>' +
      (isHuman(m) && !String(m.fromSession || '').includes('@') ? '<button type="button" data-act="edit">Edit</button>' : '') +      // his own words, not those of a person at another machine
    '</div>' +
  '</article>';
}

// Under a P0 of the owner: addressee by addressee, what became of it (halt.js status). Asked every three seconds while somebody has not
// read it yet, for half an hour.
const P0 = {};
function p0HTML(m) {
  if (m.priority !== 'P0' || !isHuman(m) || !P0[m.id]) return '';
  const mark = { answered: '\u2713', read: '\u2713', stopped: '\u270b', working: '\u23f3', waking: '\u23f0', ringing: '\u23f0', asleep: '\ud83d\udca4', deaf: '\u26a0', sent: '\u2192' };
  return '<div class="p0list">' + P0[m.id].map(r => '<div class="p0row ' + esc(r.state) + '">' + (mark[r.state] || '') + ' <b>' + esc(short(windowName(r.win, /^local_/.test(r.win) ? 'Claude' : 'Gemini') || r.name, 60)) + '</b> ' + esc(r.text) + '</div>').join('') + '</div>';
}
async function loadP0() {
  for (const m of messagesHere().slice(-60)) {
    if (m.priority !== 'P0' || !isHuman(m)) continue;
    const had = P0[m.id], old = Date.now() - new Date(m.ts) > 30 * 60e3;
    if (had && (old || had.every(r => /^(answered|read|asleep|sent)$/.test(r.state) && r.state === 'answered'))) continue;
    let j; try { j = await (await fetch('/api/p0?id=' + m.id)).json(); } catch (_) { return; }
    if (JSON.stringify(j.list) !== JSON.stringify(had)) { P0[m.id] = j.list || []; redraw(m.id); }
  }
}
// Who in the open room works, waits or sleeps: beside each name above and in the list of addressees.
let STATES = {};
const STATE_WORDS = { working: ['\u25b6', 'working now'], ready: ['\u25cf', 'idle, hears at once'], asleep: ['\ud83d\udca4', 'asleep: only Wake, or a P0 to it, wakes it'],
  deaf: ['\ud83d\udca4', 'asleep, and has not heard the board since its client restarted: Wake or a P0 asks another session to ring it'] };
const stateMark = card => { const s = STATES[card] && STATE_WORDS[STATES[card].state]; return s ? s[0] + ' ' : ''; };
async function loadStates() {
  if (!ROOM || !roomById(ROOM)) { STATES = {}; return; }
  const room = ROOM;
  let j; try { j = await (await fetch('/api/states?room=' + encodeURIComponent(room))).json(); } catch (_) { return; }
  if (room !== ROOM || JSON.stringify(j.states) === JSON.stringify(STATES)) return;
  const only = JSON.stringify(Object.entries(j.states).map(([k, v]) => [k, v.state])) !== JSON.stringify(Object.entries(STATES).map(([k, v]) => [k, v.state]));
  STATES = j.states || {};
  if (!only) return;
  for (const el of document.querySelectorAll('#roomSub [data-state-of]')) paintState(el);
  for (const o of $('#to').options) { const c = o.value.startsWith('card:') ? o.value.slice(5).split('|')[0] : ''; if (c && o.dataset.name) o.textContent = stateMark(c) + o.dataset.name; }
}
function paintState(el) {
  const st = STATES[el.dataset.stateOf], s = st && STATE_WORDS[st.state];
  el.textContent = s ? s[0] : ''; el.className = 'state ' + (st ? st.state : '');
  el.title = s ? s[1] + (st.at ? ' \u00b7 last seen ' + ago(st.at) : '') : '';
}

// Under each message of the owner's: was it read, was it answered, how fast. The rule is the
// server's (owner-waiting.js); this only draws it. Silence past two minutes is shown as such.
let RECEIPTS = {};
function span(sec) { return sec < 90 ? sec + ' s' : sec < 5400 ? Math.round(sec / 60) + ' min' : Math.round(sec / 3600) + ' h'; }
function receiptHTML(m) {
  if (m.priority === 'P0' && P0[m.id] && P0[m.id].length) return '';      // told addressee by addressee instead
  const r = isHuman(m) && RECEIPTS[m.id];
  if (!r) return '';
  const who = r.asked || (r.readBy || []).join(', ') || 'anyone';
  if (r.first) {
    return '<div class="receipt ok" data-jump="' + (r.last || r.first).id + '">✓ ' + esc(r.first.from) + ' replied in ' + span(r.first.afterSec) +
      (r.first.status !== 'info' ? ' · ' + esc(r.first.status) : '') + (r.last ? ' → ' + esc(r.last.status) : '') + '</div>';
  }
  const late = r.waitingMin >= 2;
  return '<div class="receipt' + (late ? ' late' : '') + '">' +
    (r.read ? '👁 read by ' + esc(who) + ', no reply' : '… not read by ' + esc(who) + ' yet') +
    (r.waitingMin ? ' · ' + span(r.waitingMin * 60) : '') + '</div>';
}
async function loadReceipts() {
  let j;
  try { j = await (await fetch('/api/receipts')).json(); } catch (_) { return; }
  if (!j || j.error) return;
  const before = RECEIPTS;
  RECEIPTS = j;
  for (const id of new Set([...Object.keys(before), ...Object.keys(j)])) {
    if (JSON.stringify(before[id]) !== JSON.stringify(j[id])) redraw(Number(id));
  }
}

let SHOWN_LAST = null;   // the last message drawn, for grouping and day breaks

function renderFeed(full) {
  if (ROOM == null) return;
  const feed = $('#feed');
  const items = messagesHere();
  renumber();
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  if (full) {
    SHOWN_LAST = null;
    if (!items.length) {
      feed.innerHTML = '<div class="empty">' + (ROOM === SQUARE ? 'Nothing on the square.' : 'No messages in this room yet. Write the first one below.') + '</div>';
      return;
    }
    feed.innerHTML = (items.length > CAP || !COMPLETE[ROOM]) ? '<button class="older" data-older type="button">Load earlier messages</button>' : '';
  }
  const start = SHOWN_LAST ? items.findIndex(m => m.id > SHOWN_LAST.id) : Math.max(0, items.length - CAP);
  if (start < 0) return;
  if (feed.firstElementChild && feed.firstElementChild.classList.contains('empty')) feed.innerHTML = '';
  let html = '';
  for (let i = start; i < items.length; i++) {
    const m = items[i];
    if (!SHOWN_LAST || dayOf(SHOWN_LAST.ts) !== dayOf(m.ts)) html += '<div class="day">' + esc(dayOf(m.ts)) + '</div>';
    html += messageHTML(m, SHOWN_LAST && dayOf(SHOWN_LAST.ts) === dayOf(m.ts) ? SHOWN_LAST : null, SHOWN_LAST);
    SHOWN_LAST = m;
  }
  feed.insertAdjacentHTML('beforeend', html);
  if (full || nearBottom) feed.scrollTop = feed.scrollHeight;
}

function redraw(id) {
  const m = DATA.find(x => x.id === id), el = document.getElementById('m' + id);
  if (!m || !el) return;
  const i = messagesHere().findIndex(x => x.id === id);
  const prev = i > 0 ? messagesHere()[i - 1] : null;
  el.outerHTML = messageHTML(m, prev && dayOf(prev.ts) === dayOf(m.ts) ? prev : null, prev);
}

$('#feed').addEventListener('click', e => {
  const jump = e.target.closest('[data-jump]');
  if (jump) { focusMessage(Number(jump.dataset.jump)); return; }
  if (e.target.closest('[data-older]')) { loadEarlier(); return; }
  const more = e.target.closest('[data-more]');
  if (more) { const id = Number(more.dataset.more); OPEN.has(id) ? OPEN.delete(id) : OPEN.add(id); redraw(id); return; }
  if (e.target.tagName === 'IMG') { window.open(e.target.src, '_blank'); return; }
  const act = e.target.closest('[data-act]');
  if (!act) return;
  const id = Number(act.closest('.msg').dataset.id);
  const m = DATA.find(x => x.id === id); if (!m) return;
  if (act.dataset.act === 'reply') startReply(m, SELECTED && SELECTED.id === id ? SELECTED.text : '');
  if (act.dataset.act === 'quote') quoteInto(m, SELECTED && SELECTED.id === id ? SELECTED.text : '');
  if (act.dataset.act === 'edit') startEdit(m);
  if (act.dataset.act === 'copy') {
    navigator.clipboard.writeText(m.text).then(() => { act.textContent = 'Copied'; setTimeout(() => { act.textContent = 'Copy'; }, 1200); })
      .catch(() => { act.textContent = 'Not copied'; });
  }
});

// Text selected in a message when Reply is pressed becomes the quote the reply
// starts with: the owner answers one point of a long message, not all of it.
// Taken on mousedown, before the click can clear the selection.
let SELECTED = null;
document.addEventListener('mousedown', e => {
  const b = e.target.closest && e.target.closest('[data-act="reply"], [data-act="quote"]');
  if (!b) return;
  const sel = window.getSelection(), msg = b.closest('.msg');
  const text = sel ? String(sel).trim() : '';
  const inside = text && sel.anchorNode && msg.querySelector('.msg-text').contains(sel.anchorNode);
  SELECTED = inside ? { id: Number(msg.dataset.id), text } : null;
}, true);

function focusMessage(id) {
  const m = DATA.find(x => x.id === id);
  if (m && String(m.room || '') !== ROOM) enterRoom(String(m.room || ''));
  const el = document.getElementById('m' + id);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1400);
}

// History comes in pages (owner, 4.12.2026: 10 000 messages, 14 MB, were fetched, parsed and drawn at every start of the page). The first
// load is the last PAGE_FIRST messages of everything; a room fetches its own last PAGE_ROOM when it is entered with little of it here;
// "Load earlier messages" goes further back. Nothing is removed from the board: older mail is in the database, and a window that wakes
// in a week still gets what was written to it, because delivery never goes through this page.
const PAGE_FIRST = 800, PAGE_ROOM = 300, DRAW_FIRST = 400;
let CAP = DRAW_FIRST;      // how many of the room's newest messages are drawn
const COMPLETE = {};       // rooms whose whole history is already here

async function fetchRoomPage(room, before) {
  const q = (room === SQUARE ? 'square=1' : 'room=' + encodeURIComponent(room)) + '&limit=' + PAGE_ROOM + (before ? '&before=' + before : '');
  let j;
  try { j = await (await fetch('/api/board?' + q)).json(); } catch (_) { return 0; }
  if (j.error) return 0;
  const got = j.messages || [];
  const have = new Set(DATA.map(m => m.id));
  for (const m of got) if (!have.has(m.id)) DATA.push(m);
  DATA.sort((a, b) => a.id - b.id);
  if (got.length < PAGE_ROOM) COMPLETE[room] = true;
  return got.length;
}

async function loadEarlier() {
  const feed = $('#feed');
  const items = messagesHere();
  const before = feed.scrollHeight - feed.scrollTop;
  if (items.length <= CAP && !COMPLETE[ROOM]) await fetchRoomPage(ROOM, items.length ? items[0].id : 0);
  CAP += PAGE_ROOM;
  renderFeed(true);
  feed.scrollTop = feed.scrollHeight - before;
}

async function load(full) {
  const top = !full && DATA.length ? DATA[DATA.length - 1].id : 0;
  let j;
  try { j = await (await fetch(top ? '/api/board?since=' + top : '/api/board?limit=' + PAGE_FIRST)).json(); } catch (_) { return; }
  if (j.error) return;
  const incoming = j.messages || [];
  // Every number the page keeps - what it has drawn, what was seen in each room - belongs to one database. Another one (the
  // board was set up anew, or restored) and all of it is dropped: a page asked for "after 900" while the new messages were 7
  // and 8, and showed nothing, the owner's own words included (23.12.2026).
  const known = store.get('board', '');
  if (j.board && j.board !== known) {
    store.set('board', j.board);
    // The first time the page learns a name: what it kept is of this database unless a number is higher than any there is.
    const newest = incoming.reduce((n, m) => Math.max(n, m.id), top);
    if (known || Object.values(SEEN || {}).some(n => n > newest)) { SEEN = {}; store.set('seen', SEEN); for (const k of Object.keys(COMPLETE)) delete COMPLETE[k]; }
  }
  // The room list is read again first: it carries each room's last number too.
  if (top && j.board && BOARD && j.board !== BOARD) { BOARD = j.board; DATA = []; await loadRooms(); if (ROOM && !roomById(ROOM)) enterRoom(ROOMS[0] ? ROOMS[0].id : SQUARE); await load(true); return loadRooms(); }
  BOARD = j.board || BOARD;
  if (!top) {
    DATA = incoming.sort((a, b) => a.id - b.id);
    renderFeed(true);
    return;
  }
  if (!incoming.length) return;
  for (const m of incoming) {
    const i = DATA.findIndex(x => x.id === m.id);
    if (i >= 0) { DATA[i] = m; redraw(m.id); } else DATA.push(m);
  }
  renderFeed(false);
  if (document.visibilityState === 'visible') markSeen();
  // The room that just spoke moves to the top of the list now, not on the
  // next timer tick.
  loadRooms();
}

// ── compose ─────────────────────────────────────────────────────────────────

// Who a message can go to from here. In a room: its windows. On the square:
// everyone, one client's windows, or any single window.
function fillTo(keep) {
  const sel = $('#to');
  const r = roomById(ROOM);
  const ms = r ? r.members.filter(m => !/^human/i.test(m.card)) : [];
  let html;
  if (r) {
    // A word to the whole room wakes nobody (only a message addressed to a session reaches it), and the list says so.
    html = '<option value="">The room (read on demand, wakes nobody)</option>' +
      ms.map(m => { const n = (m.lead ? '★ ' : '') + short(windowName(m.card, m.agent), 48); return '<option value="card:' + esc(m.card) + '|' + esc(m.agent) + '" data-name="' + esc(n) + '">' + stateMark(m.card) + esc(n) + '</option>'; }).join('') +
      (r.people || []).map(p => '<option value="card:' + esc(p.card) + '|human">\ud83d\udc64 ' + esc(short(p.name + ' @ ' + p.machine, 48)) + '</option>').join('');
  } else {
    const opt = c => '<option value="card:' + esc(c.id) + '|' + esc(c.agent) + '">' + esc(short(c.name || c.id, 48)) + '</option>';
    html = '<option value="">Everyone (read on demand, wakes nobody)</option>' +
      '<option value="agent:Claude">Any Claude window (wakes nobody)</option>' +
      '<option value="agent:Gemini">Any Antigravity window (wakes nobody)</option>' +
      '<optgroup label="Claude">' + CARDS.filter(c => c.agent === 'Claude' && !c.elsewhere && !c.machine).map(opt).join('') + '</optgroup>' +
      '<optgroup label="Antigravity">' + CARDS.filter(c => c.agent !== 'Claude' && !c.machine).map(opt).join('') + '</optgroup>' +
      [...new Set(CARDS.filter(c => c.machine).map(c => c.machine))].sort().map(m =>
        '<optgroup label="Machine ' + esc(m) + '">' + CARDS.filter(c => c.machine === m).map(opt).join('') + '</optgroup>').join('');
  }
  // `keep` is what stands chosen now, '' (the room itself) included; undefined when the room was just entered. The author
  // of a quoted or answered message may be nobody's member here: chosen once, it stays in the list.
  const kept = keep && [...sel.options].find(o => o.value === keep), label = kept ? kept.textContent : '';
  sel.innerHTML = html;
  if (keep && label && ![...sel.options].some(o => o.value === keep)) sel.insertAdjacentHTML('beforeend', '<option value="' + esc(keep) + '">' + esc(label) + '</option>');
  if (keep !== undefined && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  // Nothing chosen yet: the room, whoever leads it. The lead used to be put here by itself, on entering, after sending and
  // even over the room he had picked, so words meant for a line went to the lead (owner, 25.12.2026).
  // One window in the room: there is nobody else to mean.
  else if (r && ms.length === 1 && !(r.people || []).length) sel.selectedIndex = 1;
  $('#text').placeholder = r ? T('Message {room}', { room: short(r.name, 60) }) : T('Write a message');
  sendButtons();
}

// Two ways to send (owner, 06.12.2026). Deliver: to those at work now, nobody is woken. Wake: the chosen session is
// woken even if it sleeps; with the room chosen, every session of the room. Enter does what the choice means:
// a single session chosen is meant to be reached, so Enter wakes it; the room chosen, Enter only delivers.
function sendButtons() {
  const person = /^card:human/i.test($('#to').value), one = $('#to').value.startsWith('card:');
  $('#wake').textContent = one ? 'Wake' : (roomById(ROOM) ? 'Wake everyone' : 'Wake');
  // P0 (owner, 23.12.2026): to the session chosen in the list, woken if it sleeps; to the room, everybody there at work, the sleeping are
  // left alone. Whoever works stops before the next action and reads it (halt.js). For one message: the tick goes when it is sent.
  $('#p0box').hidden = person;
  if (person) $('#p0').checked = false;
  const p0 = $('#p0').checked;
  $('#p0box').title = one ? 'Urgent: this session stops what it is doing and reads this. If it sleeps, it is woken.'
    : 'Urgent: everyone here who is at work stops and reads this. Sleeping sessions are not woken: to wake one, choose it in the list.';
  $('#p0box').classList.toggle('on', p0);
  $('#wake').hidden = p0 || person || (!one && !roomById(ROOM));
  $('#send').textContent = p0 ? 'Send P0' : one ? 'Deliver' : 'Deliver to those at work';
  $('#sendHint').textContent = p0 ? 'Enter sends the P0 \u00b7 Shift+Enter for a new line' : 'Enter ' + (one && !person ? 'wakes and delivers' : 'delivers') + ' · Shift+Enter for a new line';
}
$('#to').addEventListener('change', sendButtons);
$('#wake').addEventListener('click', () => { $('#urgent').checked = true; $('#compose').requestSubmit(); });
$('#send').addEventListener('click', () => { $('#urgent').dataset.asked = 'deliver'; });
$('#p0').addEventListener('change', sendButtons);

function target() {
  const v = $('#to').value;
  if (v.startsWith('card:')) { const [card, agent] = v.slice(5).split('|'); return { to: agent, toSession: card }; }
  if (v.startsWith('agent:')) return { to: v.slice(6), toSession: '' };
  return { to: 'all', toSession: '' };
}

function renderChips() {
  const chips = [];
  if (REPLY) chips.push(['reply', T('Replying to {who}: {text}', { who: senderName(REPLY), text: short(REPLY.text.replace(/\s+/g, ' '), 60) })]);
  if (EDIT) chips.push(['edit', 'Editing your message. The original is kept.']);
  if (FILE) chips.push(['file', FILE.uploading ? 'Uploading ' + FILE.name + '…' : 'File: ' + FILE.name]);
  const many = EDIT ? [] : quotedAuthors($('#text').value);
  if (many.length > 1) chips.push(['many', T('Goes to everyone you quoted: {names}', { names: many.map(a => short(a.name, 28)).join(', ') })]);
  $('#chips').innerHTML = chips.map(([k, t]) =>
    '<span class="chip"><span>' + esc(t) + '</span><button type="button" data-cancel="' + k + '" title="Cancel">✕</button></span>').join('');
}
$('#chips').addEventListener('click', e => {
  const b = e.target.closest('[data-cancel]'); if (!b) return;
  if (b.dataset.cancel === 'reply') REPLY = null;
  if (b.dataset.cancel === 'many') QUOTED.clear();
  if (b.dataset.cancel === 'edit') { EDIT = null; $('#text').value = ''; grow(); }
  if (b.dataset.cancel === 'file') { FILE = null; $('#fileInput').value = ''; }
  renderChips();
});

// The author of a quoted or answered message becomes the addressee; the owner may still pick another in the list.
function addressAuthor(m) {
  if (isHuman(m) || !m.fromSession) return;
  const v = 'card:' + m.fromSession + '|' + m.from, sel = $('#to');
  if (![...sel.options].some(o => o.value === v)) {
    if (/^board\/|\/board$/.test(m.fromSession)) return;   // a notice of the board itself: nobody reads an answer to it
    sel.insertAdjacentHTML('beforeend', '<option value="' + esc(v) + '">' + esc(short(senderName(m), 48)) + '</option>');
  }
  sel.value = v;
  sendButtons();
}

// A quote of one message as the start of a message. It is not a reply — no thread — but it goes to the one quoted
// (owner, 25.12.2026); to carry the words to another agent, pick that one in the list after quoting.
// Whose words are quoted in the message being written. Two agents quoted in one answer:
// the answer goes to both, not to whichever was picked first or last.
const QUOTED = new Map();      // message id → { card, agent, name }
function quotedAuthors(text) {
  const out = new Map();
  const add = m => { if (m && !isHuman(m) && m.fromSession) out.set(m.fromSession, { card: m.fromSession, agent: m.from, name: senderName(m) }); };
  if (REPLY) add(REPLY);
  for (const [id, a] of QUOTED) if (text.includes('> #' + id + ' ')) out.set(a.card, a);
  return [...out.values()];
}

function quoteInto(m, selected, comment) {
  if (!isHuman(m) && m.fromSession) QUOTED.set(m.id, { card: m.fromSession, agent: m.from, name: senderName(m) });
  const t = $('#text');
  const body = (selected || m.text || '').trim().split(/\r?\n/);
  const head = '#' + m.id + ' ' + senderName(m) + ':';
  const block = ['> ' + head].concat(body.map(l => '> ' + l)).join('\n');
  t.value = (t.value.trim() ? t.value.replace(/\s+$/, '') + '\n\n' : '') + block + '\n' +
    (comment ? comment.trim() + '\n\n' : '\n');
  grow();
  t.scrollTop = t.scrollHeight;
  if (!EDIT) addressAuthor(m);
  renderChips();
  // The message box takes the keyboard in every case. After a quote with its answer the keyboard used to be nowhere (the
  // line of the quote had just closed), so the next Enter sent nothing and the message went only by the button
  // (owner, 06.12.2026). Picking the next passage is done with the mouse and loses nothing by it.
  t.focus(); t.setSelectionRange(t.value.length, t.value.length);
}

// Select text in a message and the quote is offered right there, at the selection: no
// reaching for a button elsewhere. Quote opens a line to write the answer to that passage;
// Enter puts the passage and the answer into the message being written below, and the
// next passage can be picked at once. Reply does the same and makes the message a reply.
const SELPOP = document.createElement('div');
SELPOP.id = 'selpop'; SELPOP.hidden = true;
document.body.appendChild(SELPOP);
let PICK = null;      // { m, text }
function closeSelpop() { SELPOP.hidden = true; SELPOP.innerHTML = ''; PICK = null; }
function placeSelpop(rect) {
  SELPOP.hidden = false;
  const w = SELPOP.offsetWidth, h = SELPOP.offsetHeight;
  let x = Math.min(Math.max(8, rect.left + rect.width / 2 - w / 2), window.innerWidth - w - 8);
  let y = rect.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, rect.top - h - 6);
  SELPOP.style.left = x + 'px'; SELPOP.style.top = y + 'px';
}
document.addEventListener('mouseup', e => {
  if (SELPOP.contains(e.target)) return;
  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel ? String(sel).trim() : '';
    const node = text && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    const body = node && node.closest('.msg-text');
    const end = text && sel.focusNode ? (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement) : null;
    if (!body || !end || !body.contains(end)) { if (!SELPOP.querySelector('textarea')) closeSelpop(); return; }
    const m = DATA.find(x => x.id === Number(body.closest('.msg').dataset.id));
    if (!m) return;
    PICK = { m, text, rect: sel.getRangeAt(0).getBoundingClientRect() };
    SELPOP.innerHTML = '<button type="button" data-pick="quote">❝ Quote</button><button type="button" data-pick="reply">↩ Reply</button>' +
      '<button type="button" data-pick="copy">Copy</button>';
    placeSelpop(PICK.rect);
  }, 0);
});
SELPOP.addEventListener('mousedown', e => { if (e.target.tagName !== 'TEXTAREA') e.preventDefault(); });   // keep the selection
SELPOP.addEventListener('click', e => {
  if (e.target.closest('[data-pick-mic]')) { $('#mic').click(); return; }
  const b = e.target.closest('[data-pick]');
  if (!b || !PICK) return;
  if (b.dataset.pick === 'copy') { navigator.clipboard.writeText(PICK.text).catch(() => {}); return closeSelpop(); }
  const how = b.dataset.pick;
  SELPOP.innerHTML = '<div class="selpop-quote">' + esc(short(PICK.text.replace(/\s+/g, ' '), 140)) + '</div>' +
    '<textarea rows="2" placeholder="' + (how === 'reply' ? 'Your reply to this' : 'Your answer to this') + ' — Enter adds it to your message below"></textarea>' +
    ($('#mic').hidden ? '' : '<button type="button" class="icon-btn" data-pick-mic="1" title="' + esc(T('Dictate into this line: click, speak, click again')) + '">' + $('#mic').innerHTML + '</button>');   // the same picture as the microphone below
  SELPOP.dataset.how = how;
  placeSelpop(PICK.rect);
  SELPOP.querySelector('textarea').focus();
});
SELPOP.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeSelpop(); return; }
  if (e.key !== 'Enter' || e.shiftKey || e.target.tagName !== 'TEXTAREA' || !PICK) return;
  e.preventDefault();
  const comment = e.target.value;
  // Dictating into this line: the words are taken as they stand and the microphone goes off with the line.
  if (RECORDING) RECORDING.reset();
  if (DICT) DICT.reset();
  if (SELPOP.dataset.how === 'reply' && (!REPLY || REPLY.id !== PICK.m.id)) startReply(PICK.m, '');
  quoteInto(PICK.m, PICK.text, comment);
  window.getSelection().removeAllRanges();
  closeSelpop();
});
document.addEventListener('mousedown', e => {
  if (!SELPOP.hidden && !SELPOP.contains(e.target) && !e.target.closest('#mic') && SELPOP.querySelector('textarea') && !SELPOP.querySelector('textarea').value.trim()) closeSelpop();
});
$('#feed').addEventListener('scroll', () => { if (!SELPOP.hidden && !SELPOP.querySelector('textarea')) closeSelpop(); });

function startReply(m, quote) {
  EDIT = null; REPLY = m;
  if (quote) {
    const t = $('#text');
    t.value = quote.split(/\r?\n/).map(l => '> ' + l).join('\n') + '\n\n' + t.value.replace(/^\s+/, '');
    grow();
  }
  addressAuthor(m);
  renderChips();
  $('#text').focus();
}
function startEdit(m) {
  REPLY = null; EDIT = m;
  $('#text').value = m.text; grow();
  renderChips();
  $('#text').focus();
}

function grow() { const t = $('#text'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; }
$('#text').addEventListener('input', grow);
$('#text').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    if (e.ctrlKey || e.metaKey) {           // Ctrl+Enter inserts a line break too, as it always has here
      e.preventDefault();
      const t = e.target, a = t.selectionStart;
      t.value = t.value.slice(0, a) + '\n' + t.value.slice(t.selectionEnd);
      t.selectionStart = t.selectionEnd = a + 1; grow();
    }
    return;
  }
  e.preventDefault();
  $('#compose').requestSubmit();
});

// Dictation (owner, 06.12.2026): the microphone button turns speech into text in the message box, for him to correct
// before sending. The browser's own recogniser does it (Chrome: Google's; Edge: Microsoft's), so nothing is installed,
// no model runs here and no agent quota is spent. Click to start, click again to stop; the language is a setting.
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

// The browser's service drops the line in the middle of a long dictation (Edge: "network" after a couple of dozen words;
// Chrome ends a session after a pause). So while the owner has not clicked Stop the page listens again by itself and
// keeps what was said; it gives up only when the service fails three times within ten seconds.
let DICT = null;            // { rec, on } while dictating
// Two engines (setting dictationEngine): the browser's recogniser, or the model on this machine (dictation.js), which
// works in any browser that can record: the page records, the board turns the recording into text.
const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
$('#mic').hidden = !SpeechRec && !canRecord;

// The local engine: click starts recording, the second click stops it and the text arrives a moment later.
let RECORDING = null;       // { rec, stream } while recording for the local model
// Counts the messages sent. Text that the model returns for a recording made before the last send belongs to the
// message already sent and must not land in the box again: he stops the microphone, presses Enter, and the last
// pass, still on its way, used to put the same words back (owner, 06.12.2026, twice).
let SENDS = 0;
// Where the dictated words go: the line of a quote when one is open (owner, 06.12.2026: "no dictation when quoting"),
// else the message box. Decided when the microphone is switched on.
const dictTarget = () => (!SELPOP.hidden && SELPOP.querySelector('textarea')) || $('#text');
async function dictateLocally() {
  const box = dictTarget();
  const mic = $('#mic');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { alert('Dictation: the microphone is not available (' + e.message + '). Allow it for this page.'); return; }
  const rec = new MediaRecorder(stream);
  const parts = [];
  const before = box.value ? box.value.replace(/\s*$/, ' ') : '';
  const me = { rec, stream, discard: false, reset: () => { me.discard = true; try { rec.stop(); } catch (_) {} } };
  const born = SENDS;
  let busy = false, sent = 0, failed = '';
  // The recording so far, turned into text. While he speaks it is asked every few seconds, so the words appear as he
  // dictates (owner, 06.12.2026: "nothing shows in the box until I switch the microphone off"); the whole recording is
  // read again each time, which the model does in well under a second, and the last pass after the stop is the one kept.
  const read = async last => {
    if (busy && !last) return;
    while (busy) await new Promise(r => setTimeout(r, 100));
    if (me.discard || !parts.length || (!last && parts.length === sent)) return;
    busy = true;
    sent = parts.length;
    const blob = new Blob(parts, { type: rec.mimeType || 'audio/webm' });
    try {
      const r = await (await fetch('/api/dictate', { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob })).json();
      if (r.error) failed = r.error;
      else if (!me.discard && born === SENDS && (last || RECORDING === me)) {
        box.value = before + (r.text || '');
        box.dispatchEvent(new Event('input'));
      }
    } catch (e) { failed = e.message; }
    busy = false;
  };
  rec.ondataavailable = e => { if (e.data && e.data.size) parts.push(e.data); };
  const timer = setInterval(() => { if (RECORDING === me) read(false); }, 2500);
  rec.onstop = async () => {
    clearInterval(timer);
    stream.getTracks().forEach(t => t.stop());
    if (RECORDING === me) RECORDING = null;
    mic.classList.remove('on');
    // The message was sent while he was dictating: what was recorded belongs to it, and the microphone is off now.
    if (me.discard) return;
    mic.disabled = true;
    const was = mic.title;
    mic.title = 'Turning your words into text…';
    await read(true);
    mic.disabled = false;
    mic.title = was;
    if (failed) alert('Dictation: ' + failed);
    box.focus();
  };
  RECORDING = me;
  mic.classList.add('on');
  rec.start(1000);
}

$('#mic').onclick = async () => {
  if (RECORDING) { try { RECORDING.rec.stop(); } catch (_) {} return; }
  if (DICT) { DICT.on = false; try { DICT.rec.stop(); } catch (_) {} return; }
  let lang = 'uk-UA', engine = 'browser';
  try {
    const all = await (await fetch('/api/settings')).json();
    const v = String((all.find(s => s.key === 'dictationLanguage') || {}).value || '');
    if (/^[a-z]{2}-[a-z]{2}$/.test(v)) lang = v.slice(0, 3) + v.slice(3).toUpperCase();
    engine = String((all.find(s => s.key === 'dictationEngine') || {}).value || 'browser');
  } catch (_) {}
  // Chosen but not on this machine yet (the board is still installing it, or the install failed): the browser's own
  // recogniser meanwhile, where there is one, instead of an error at every phrase.
  if (engine === 'whisper' && SpeechRec) {
    try { if (!(await (await fetch('/api/dictate')).json()).installed) engine = 'browser'; } catch (_) {}
  }
  // The local model when it is chosen, and also when this browser has no recogniser of its own to fall back on.
  if (canRecord && (engine === 'whisper' || !SpeechRec)) return dictateLocally();
  if (!SpeechRec) { alert('Dictation: this browser can neither recognise speech nor record it.'); return; }
  const box = dictTarget();
  // reset: the message was sent and the box emptied. The words of that message must not come back with a late
  // result, and the microphone is switched off (see the submit handler).
  const state = { rec: null, on: true, old: null, reset: () => { state.on = false; state.old = state.rec; try { state.rec.abort(); } catch (_) {} } };
  const fails = [];
  const stop = why => {
    state.on = false; DICT = null;
    $('#mic').classList.remove('on');
    box.focus();
    if (why) alert(T('Dictation stopped: {why}', { why }));
  };
  const listen = () => {
    const rec = new SpeechRec();
    rec.lang = lang; rec.continuous = true; rec.interimResults = true;
    const before = box.value ? box.value.replace(/\s*$/, ' ') : '';
    let said = '', fatal = '';
    rec.onresult = e => {
      if (state.old === rec) return;                 // a late result of the message already sent
      let now = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) said += e.results[i][0].transcript; else now += e.results[i][0].transcript;
      }
      box.value = before + said + now;
      box.dispatchEvent(new Event('input'));
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') fatal = 'allow the microphone for this page';
      else if (e.error === 'audio-capture') fatal = 'no microphone was found';
      else if (e.error === 'language-not-supported') fatal = 'this browser does not recognise ' + lang;
      else if (e.error !== 'no-speech' && e.error !== 'aborted') fails.push(Date.now());
    };
    rec.onend = () => {
      if (fatal) return stop(fatal);
      if (!state.on) return stop('');
      while (fails.length && Date.now() - fails[0] > 10000) fails.shift();
      if (fails.length >= 3) return stop('the browser\'s speech service keeps dropping the line; what you said so far is kept');
      setTimeout(() => { if (state.on) listen(); }, 250);
    };
    state.rec = rec;
    try { rec.start(); } catch (err) { stop('could not start: ' + err.message); }
  };
  DICT = state;
  $('#mic').classList.add('on');
  listen();
};

$('#compose').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('#text').value.trim();
  if (FILE && FILE.uploading) { alert('The file is still uploading — send again in a moment, or remove it (✕).'); return; }
  if (!text && !FILE) return;
  let j;
  if (EDIT) {
    j = await post('/api/edit', { id: EDIT.id, text, editedBy: ME });
  } else {
    const many = quotedAuthors(text);
    // Enter with one session chosen wakes it; the Deliver button, or the room chosen, does not.
    const asked = $('#urgent').dataset.asked; delete $('#urgent').dataset.asked;
    const p0 = $('#p0').checked;
    if (!$('#urgent').checked && asked !== 'deliver' && $('#to').value.startsWith('card:') && !/^card:human/i.test($('#to').value)) $('#urgent').checked = true;
    // Several agents quoted: each of them gets it by name, in a room as outside one. A word to the
    // room at large reaches nobody's session, so it must not be what a reply to three agents becomes.
    const targets = many.length > 1 ? many.map(a => ({ to: a.agent, toSession: a.card })) : [target()];
    for (const t of targets) j = await post('/api/post', {
      toRoom: many.length > 1,
      from: ME, room: ROOM || '', to: t.to, toSession: t.toSession,
      priority: p0 ? 'P0' : $('#urgent').checked ? 'wake' : 'normal',
      status: REPLY ? 'answer' : (text.includes('?') ? 'question' : 'info'),
      replyTo: REPLY ? REPLY.id : '',
      text: FILE ? (text ? text + '\n\n' : '') + (FILE.line || '[Attached: ' + FILE.stored + ']') : text,
      file: FILE ? FILE.stored : null
    });
  }
  if (j.error) { alert(j.error); return; }
  const kept = $('#to').value;
  $('#text').value = ''; grow();
  $('#urgent').checked = false;
  $('#p0').checked = false;      // for one message only
  // Sending switches the microphone off (owner, 06.12.2026: left on, it went on writing down whatever was said in the
  // room, to his family or to himself, and that could be sent to a model by accident). One click starts it again.
  SENDS++;
  if (DICT) DICT.reset();
  if (RECORDING) RECORDING.reset();
  REPLY = null; EDIT = null; FILE = null; $('#fileInput').value = '';
  QUOTED.clear();
  renderChips();
  fillTo(kept);
  OPEN.clear();
  await load(true);
  markSeen();
});

// ── attachments ─────────────────────────────────────────────────────────────
// Any file. The board keeps it and writes a text copy for the agents; the line
// it returns says where both are, and goes into the message.

const MAX_FILE = 40 * 1024 * 1024;
function upload(file) {
  if (!file) return;
  if (file.size > MAX_FILE) { alert('The file is larger than 40 MB.'); return; }
  FILE = { name: file.name || 'pasted image', uploading: true };
  renderChips();
  const reader = new FileReader();
  reader.onload = async () => {
    const j = await post('/api/upload', { filename: file.name || 'pasted.png', data: reader.result, room: ROOM || '', from: ME })
      .catch(err => ({ error: err.message }));
    if (j.error) { FILE = null; renderChips(); alert(T('The file was not attached: {why}', { why: j.error })); return; }
    FILE = { name: file.name || 'pasted image', stored: j.filename, line: j.line || '' };
    renderChips();
  };
  reader.readAsDataURL(file);
}
$('#attach').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = e => upload(e.target.files[0]);
// Office apps and some browsers put a picture of the copied text on the clipboard
// beside the text itself. Pasting text must paste text, not attach that picture.
document.addEventListener('paste', e => {
  const cd = e.clipboardData;
  if (cd && cd.types && [...cd.types].includes('text/plain') && (cd.getData('text/plain') || '').trim()) return;
  for (const it of (cd && cd.items) || []) {
    if (it.kind === 'file' && it.type.startsWith('image/')) { upload(it.getAsFile()); break; }
  }
});
const box = $('#compose');
['dragenter', 'dragover'].forEach(n => box.addEventListener(n, e => { e.preventDefault(); box.classList.add('drag'); }));
['dragleave', 'drop'].forEach(n => box.addEventListener(n, e => { e.preventDefault(); box.classList.remove('drag'); }));
box.addEventListener('drop', e => { const f = (e.dataTransfer.files || [])[0]; if (f) upload(f); });

// ── the two apps ────────────────────────────────────────────────────────────

// What the panel shows is asked for in one go, all at once, and kept: folding and unfolding the panel draws from what is
// kept, at once, and asks again behind it. The questions used to be asked one after another before anything was drawn, and
// the slowest of them (a linked machine that does not answer) made a click on "More" wait ten seconds (owner, 06.12.2026).
let APPS = null;
async function checkApps() {
  const ask = url => fetch(url).then(r => r.json()).catch(() => null);
  const [j, pause, sup, upd, mach, cq] = await Promise.all([ask('/api/agents'), ask('/api/pause'), ask('/api/supervisor'), ask('/api/update'),
    ask('/api/machines'), ask('/api/claude-quota'), TAILSCALE === null ? loadTailscale().catch(() => {}) : null]);
  if (!j) { APPS = null; $('#apps').innerHTML = '<div><i></i>The board server is not answering</div>'; return; }
  const quo = j.antigravity ? await ask('/api/quota') : null;
  APPS = { j, pau: pause ? pause.paused : null, sup, upd, quo, mach, cq };
  drawApps();
}
function drawApps() {
  if (!APPS) return;
  const { j, pau, sup, upd, quo, mach, cq } = APPS;
  const line = (name, up, app) => '<div><i class="' + (up ? 'up' : '') + '"></i>' + name + (up ? ' is running' :
    ' is closed <button type="button" class="link-btn" data-launch="' + app + '">Start</button>') + '</div>';
  // The panel folds (owner, 06.12.2026): folded, it shows what matters at a glance: the quota of Gemini and of Claude,
  // and whatever asks for the owner (work stopped, an application closed, a machine asking to link, a new version).
  // Everything else (the supervisor, the machines, Tailscale, invitations) opens with one click; the choice is remembered.
  const open = localStorage.getItem('appsOpen') === '1';
  const asks = (mach && !mach.error ? mach.requests || [] : []).length;
  const brief = (pau ? pauseLine(pau) : '') + (j.claude ? '' : line('Claude Desktop', j.claude, 'claude')) + (j.antigravity ? '' : line('Antigravity', j.antigravity, 'antigravity')) +
    quotaLine(quo) + claudeQuotaLine(cq) + (open ? '' : updateLine(upd)) +
    (!open && asks ? '<div class="receipt late"><i></i>' + esc(T('{n} machine(s) ask to link: open the panel', { n: asks })) + '</div>' : '');
  const rest = (pau ? '' : pauseLine(pau)) + (j.claude ? line('Claude Desktop', j.claude, 'claude') : '') + (j.antigravity ? line('Antigravity', j.antigravity, 'antigravity') : '') +
    supervisorLine(sup, j.antigravity) + machinesLines(mach) + updateLine(upd, true);
  $('#apps').innerHTML = brief +
    '<div><i class="none"></i><button type="button" class="link-btn" data-apps-toggle="1" title="' + esc(T('The applications, the supervisor, the linked machines, Tailscale and invitations')) + '">' +
    esc(open ? '▾ ' + T('Less') : '▸ ' + T('More')) + '</button></div>' +
    (open ? '<section class="apps-more">' + rest + '</section>' : '');
}
// What is left of each Claude account, as Claude last reported it: the tightest window of each account that has a fresh figure.
function claudeQuotaLine(list) {
  const fresh = (list || []).filter(a => !a.stale && (a.windows || []).length);
  if (!fresh.length) return '';
  const worst = a => a.windows.reduce((m, w) => (w.left < m.left ? w : m), a.windows[0]);
  const low = Math.min(...fresh.map(a => worst(a).left));
  const tip = fresh.map(a => (a.plan || 'Claude') + ' · ' + a.account + '\n' + a.windows.map(w => '  ' + Math.round(w.left) + '% — ' + w.label + (w.resetsAt ? ' — ' + fullDate(w.resetsAt) : '')).join('\n')).join('\n');
  return '<div title="' + esc(tip) + '"' + (low <= 20 ? ' class="receipt late"' : '') + '><i class="' + (low > 5 ? 'up' : '') + '"></i>' + esc(T('Quota:')) + ' ' +
    fresh.map(a => Math.round(worst(a).left) + '% Claude' + (a.plan ? ' ' + esc(a.plan) : '')).join(' · ') + '</div>';
}
// Other machines of the owner's network: who is linked, who asks to be, and the search.
let FOUND = null;
function machinesLines(m) {
  if (!m || m.error || !m.open) return '';
  const btn = (attr, val, text) => ' <button type="button" class="link-btn" data-' + attr + '="' + esc(val) + '">' + text + '</button>';
  let out = '';
  for (const r of m.requests || []) {
    out += '<div class="receipt late" title="' + esc(r.url) + '"><i></i>Machine "' + esc(r.name) + '" (' + esc(r.address || r.url) + ') asks to link' +
      btn('mach-allow', r.url, 'Allow') + btn('mach-refuse', r.url, 'Refuse') + '</div>';
  }
  for (const p of m.linked || []) {
    const state = p.asking ? '\u2026' : !p.answers ? T('does not answer') : p.knowsUs ? T('linked') : T('waits for Allow on that machine');
    // Which way this link goes, read off its address: a Tailscale address (100.64.0.0/10) or the local network.
    const host = (/^https?:\/\/([^/:]+)/.exec(p.url || '') || [])[1] || '';
    const o = host.split('.').map(Number);
    const via = o.length === 4 && o[0] === 100 && o[1] >= 64 && o[1] <= 127 ? T('through Tailscale')
      : o.length === 4 && (o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31)) ? T('through the local network') : '';
    out += '<div title="' + esc(p.url + (p.version ? ' · bridge ' + p.version : '')) + '"' + (p.answers && p.knowsUs ? '' : ' class="receipt late"') + '><i class="' +
      (p.answers && p.knowsUs ? 'up' : '') + '"></i>' + esc(T('Machine "{name}"', { name: p.name })) + (via ? ' <span class="muted">' + esc(via) + ' · ' + esc(host) + '</span>' : '') +
      ' — ' + esc(state) + btn('mach-unlink', p.name, 'Unlink') + '</div>';
  }
  const linked = new Set((m.linked || []).map(p => p.url));
  for (const f of (FOUND || []).filter(x => !linked.has(x.url))) {
    out += '<div title="' + esc(f.url + ' · bridge ' + f.version) + '"><i></i>Found "' + esc(f.machine) + '" at ' + esc(f.address) + btn('mach-link', f.url, 'Link') + '</div>';
  }
  if (FOUND && !FOUND.filter(x => !linked.has(x.url)).length) out += '<div><i></i>No other board found on this network</div>';
  out += tailscaleLine(TAILSCALE);
  // Invitations (machine-invite.js): one line that links a team member's machine to this board, and the place to paste one.
  for (const v of m.invites || []) {
    out += '<div title="' + esc(T('Made {when}. It works once and dies at the time shown.', { when: fullDate(v.made) })) + '"><i class="none"></i>' +
      esc(T('Invitation{who} waits until {when}', { who: v.forWhom ? ' (' + v.forWhom + ')' : '', when: fullDate(v.expires) })) + btn('inv-withdraw', v.id, T('Withdraw')) + '</div>';
  }
  out += '<div><i class="none"></i>' + esc(T('Invitation')) +
    ' <button type="button" class="link-btn" data-inv-make="' + (m.inviteToken ? 'api' : 'hand') + '" title="' +
    esc(T('Make one line to send to a member of your team: their board joins your Tailscale network with it and links to this board, with no Allow to press. It works once, for 24 hours. Their machine becomes a member of YOUR Tailscale network, so send it only to people you trust.')) + '">' + esc(T('Invite a machine')) + '</button>' +
    ' <button type="button" class="link-btn" data-inv-token="1" title="' +
    esc(T('Your Tailscale API access token (admin console, Settings, Keys, Generate access token; it lives 90 days at most). With it the board makes the one-time key of each invitation itself. It is kept in a file on this machine only.')) + '">' +
    esc(m.inviteToken ? T('API token: saved') : T('API token: none')) + '</button></div>' +
    '<div class="ts-join"><i class="none"></i><input type="password" id="invText" class="field" placeholder="' + esc(T('an invitation you were sent: abinvite1.…')) + '" autocomplete="off">' +
    '<button type="button" class="link-btn" data-inv-accept="1" title="' + esc(T('Paste the invitation you were sent and join: Tailscale is installed and joined if needed, then this board links to the one that invited you.')) + '">' + esc(T('Join')) + '</button></div>';
  out += '<div title="This machine: ' + esc(m.me) + ' · ' + esc((m.addresses || []).join(', ')) + ' · port ' + esc(String(m.port)) + '"><i class="' + ((m.linked || []).length ? 'up' : '') +
    '"></i>Machines' + btn('mach-find', '1', 'Find') + ' · trust my network: ' + (m.trust ? 'on' : 'off') + btn('mach-trust', m.trust ? 'off' : 'on', m.trust ? 'Turn off' : 'Turn on') + '</div>';
  return out;
}
// Tailscale: machines in other corners of the planet (owner, 18.11). Installed or not, in the tailnet or
// not; a one-time key from the owner joins this machine without a console.
let TAILSCALE = null;
function tailscaleLine(t) {
  if (!t) return '';
  const keyRow = '<div class="ts-join"><i class="none"></i><input type="password" id="tsKey" class="field" placeholder="one-time key: tskey-…" autocomplete="off">' +
    '<button type="button" class="link-btn" data-ts="join" title="Paste the one-time key you were given and join (Tailscale is installed first if it is missing)">Join</button></div>';
  if (!t.installed) return '<div><i></i>Tailscale: not installed <button type="button" class="link-btn" data-ts="install" ' +
    'title="Install Tailscale to link machines far apart. Windows will ask for permission.">Install</button></div>' + keyRow;
  if (t.state === 'Running') return '<div title="' + esc((t.peers || []).length ? 'Online in the tailnet: ' + t.peers.join(', ') : 'No other machine of the tailnet is online') +
    '"><i class="up"></i>Tailscale: ' + esc(t.name || 'this machine') + ' ' + esc(t.ip || '') + '</div>';
  return '<div><i></i>Tailscale: not in a tailnet <button type="button" class="link-btn" data-ts="signin" title="Sign in with your Tailscale account in the browser">Sign in</button></div>' + keyRow;
}
async function loadTailscale() {
  try { TAILSCALE = await post('/api/machines/tailscale', {}); } catch (_) { TAILSCALE = null; }
}

// The supervisor is the owner's to switch. The tooltip says what its last round saw.
function supervisorLine(s, antigravityUp) {
  if (!s || s.error) return '';
  const st = s.status || {};
  const tip = [
    'Model: ' + (s.who === 'haiku' ? 'Claude Haiku' : s.who === 'auto' ? s.model + ', Claude Haiku when it has no quota' : s.model) + ' · every ' + s.everyMinutes + ' min',
    st.lastTick ? 'Last round: ' + fullDate(st.lastTick) : 'No round yet',
    (st.sleepers || []).length ? 'Unanswered: ' + st.sleepers.map(x => x.name || x).join(', ') : '',
    st.sent || '', st.lastError ? 'Error: ' + st.lastError : ''
  ].filter(Boolean).join('\n');
  // On, but not working: its rounds run in an Antigravity conversation, so with Antigravity
  // closed, or the last round failed, the switch alone would be a lie.
  // On Haiku it needs no Antigravity, but an API key: without one nothing is described.
  const haiku = s.who === 'haiku';
  const stuck = s.enabled && (haiku ? (!s.haikuKey ? T('no API key for Haiku') : st.lastError ? 'last round failed' : '')
    : !antigravityUp ? 'waits for Antigravity' : st.lastError ? 'last round failed' : '');
  const who = [['antigravity', 'Antigravity'], ['haiku', 'Haiku'], ['auto', T('Auto')]].map(([k, name]) => k === (s.who || 'antigravity')
    ? '<b data-keep>' + esc(name) + '</b>'
    : '<button type="button" class="link-btn" data-sup-who="' + k + '" data-keep>' + esc(name) + '</button>').join(' · ');
  const whoLine = '<div title="' + esc(T('Which model reads for the supervisor: describes attached pictures and takes your orders in its room. Antigravity: its own conversation there. Haiku: Claude Haiku on your API credits, Antigravity not needed. Auto: Antigravity while it has quota, Haiku when it has none. Quotas, the database and the slices of cut-off sessions are watched by the board itself, with no model, in every case.')) +
    '"><i class="none"></i>' + T('Supervisor model:') + ' ' + who + '</div>';
  return '<div title="' + esc(tip) + '"' + (stuck ? ' class="receipt late"' : '') + '><i class="' + (s.enabled && !stuck ? 'up' : '') + '"></i>Supervisor is ' +
    (s.enabled ? 'on' + (stuck ? ' — ' + stuck : '') : 'off') +
    ' <button type="button" class="link-btn" data-sup="' + (s.enabled ? 'off' : 'on') + '">' + (s.enabled ? 'Turn off' : 'Turn on') + '</button></div>' +
    whoLine + pausedLine(s);
}
// Stopped on a quota: who, and the button that is the owner's word to go on (the same as
// writing "resume" in the supervisor's room). Shown only while somebody is stopped.
function pausedLine(s) {
  const who = (s.paused || []).map(k => k === 'gemini' ? 'helpers (Antigravity)' : k === 'claude' ? 'leads (Claude)' : k);
  if (!who.length) return '';
  return '<div class="receipt late" title="Switch the account first, then resume: they are told to go on with the work they stopped at.">' +
    '<i></i>Stopped on quota: ' + esc(who.join(', ')) +
    ' <button type="button" class="link-btn" data-resume="1">Resume</button></div>';
}
// How much quota the signed-in Antigravity account has left; red when it is time to switch.
function quotaLine(q) {
  if (!q || q.error || !(q.pools || []).length) return '';
  const fresh = q.pools.filter(p => !p.stale);
  const low = fresh.length ? fresh[0].remaining : 1;
  const tip = ['Account: ' + q.account].concat(q.pools.map(p => Math.round(p.remaining * 100) + '% — ' + p.labels.join(', ') +
    (p.reset ? ' — resets ' + fullDate(p.reset) : ''))).concat((q.unmetered || []).length ? ['No figure reported: ' + q.unmetered.join(', ')] : []).join('\n');
  return '<div title="' + esc(tip) + '"' + (low <= 0.2 ? ' class="receipt late"' : '') + '><i class="' + (low > 0.05 ? 'up' : '') + '"></i>Quota: ' +
    q.pools.map(p => (p.stale ? 'old ' : '') + Math.round(p.remaining * 100) + '% ' + esc(short(p.labels[0].replace(/\s*\(.*\)$/, ''), 18))).join(' · ') +
    (low <= 0.05 ? ' — switch account' : '') + '</div>';
}
// Stop work: while it is on, the bridge wakes no session — no hook, watchman or supervisor.
function pauseLine(p) {
  return p
    ? '<div class="paused" title="Since ' + esc(p.since || '') + '"><i></i>Work stopped: the bridge wakes nobody ' +
      '<button type="button" class="link-btn" data-pause="off">Resume work</button></div>'
    : '<div><i class="up"></i>The bridge wakes sessions <button type="button" class="link-btn" data-pause="on" ' +
      'title="Silence every hook, watchman and the supervisor until you press it again">Stop work</button></div>';
}
// A release newer than this board: the offer, what is new in the tooltip, and the button.
// A git checkout is somebody's working copy and is never overwritten from here.
// more: the panel is unfolded, the quiet line about the version is shown too.
function updateLine(u, more) {
  // Nothing newer known: which version this is, and the question asked now. The board asks by itself only a minute after it starts
  // and every six hours, so a release of an hour ago was nowhere to be seen (23.12.2026).
  if (u && !u.available && more && u.current) return '<div title="' + esc(u.checkedAt ? 'Last asked ' + fullDate(u.checkedAt) : 'Not asked yet') + '"><i class="none"></i>Version ' + esc(u.current) +
    (u.error ? ' \u2014 could not ask GitHub: ' + esc(u.error) : '') + ' <button type="button" class="link-btn" data-update-check="1">Check for updates</button></div>';
  if (!u || !u.available) return '';
  const tip = ['This board: ' + u.current].concat(u.notes || []).join('\n');
  const notes = u.page ? ' <a href="' + esc(u.page) + '" target="_blank" rel="noopener">What is new</a>' : '';
  return '<div title="' + esc(tip) + '"><i class="up"></i>Version ' + esc(u.latest) + ' is out.' + notes +
    (u.checkout ? ' This folder is a git checkout: update with git pull.'
                : ' <button type="button" class="link-btn" data-update="' + esc(u.latest) + '">Update</button>') + '</div>';
}
$('#apps').addEventListener('click', async e => {
  const chk = e.target.closest('[data-update-check]');
  if (chk) {
    chk.disabled = true; chk.textContent = 'Asking\u2026';
    const r = await fetch('/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Control': 'update' }, body: '{}' }).then(x => x.json()).catch(x => ({ error: x.message }));
    if (r.error) alert(T('Not updated: {why}', { why: r.error }));
    else if (!r.available) { chk.textContent = 'This is the latest version'; return; }
    return checkApps();
  }
  const u = e.target.closest('[data-update]');
  if (u) {
    if (!confirm(T('Install version {version}? The board database is snapshotted first, then the board restarts.', { version: u.dataset.update }))) return;
    u.disabled = true; u.textContent = 'Installing…';
    const r = await fetch('/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Control': 'update' },
      body: JSON.stringify({ install: true }) }).then(x => x.json()).catch(x => ({ error: x.message }));
    if (r.error) { alert(T('Not updated: {why}', { why: r.error })); return checkApps(); }
    u.textContent = 'Installed ' + r.to + ' — the board is restarting; restart Claude Desktop and Antigravity too';
    return;
  }
  const mb = e.target.closest('[data-mach-find],[data-mach-link],[data-mach-allow],[data-mach-refuse],[data-mach-unlink],[data-mach-trust]');
  if (mb) {
    const d = mb.dataset;
    mb.disabled = true;
    let r = {};
    if ('machFind' in d) { mb.textContent = 'Searching…'; r = await post('/api/machines/find', {}).catch(x => ({ error: x.message })); FOUND = r.found || []; }
    else if ('machLink' in d) { mb.textContent = 'Linking…'; r = await post('/api/machines/link', { address: d.machLink }).catch(x => ({ error: x.message })); }
    else if ('machAllow' in d) r = await post('/api/machines/allow', { url: d.machAllow }).catch(x => ({ error: x.message }));
    else if ('machRefuse' in d) r = await post('/api/machines/refuse', { url: d.machRefuse }).catch(x => ({ error: x.message }));
    else if ('machUnlink' in d) { if (confirm(T('Unlink machine "{name}"?', { name: d.machUnlink }) + '\n\n' + 'Rooms shared with it stop working until the two are linked again. If it only does not answer, it is off or busy: leave it linked, it comes back by itself.')) r = await post('/api/machines/unlink', { name: d.machUnlink }).catch(x => ({ error: x.message })); }
    else if ('machTrust' in d) {
      if (d.machTrust === 'off' || confirm('Trust this network? Any board on it that asks will be linked without your click. Turn it on only at home.')) {
        r = await post('/api/machines/trust', { on: d.machTrust === 'on' }).catch(x => ({ error: x.message }));
      }
    }
    if (r && r.error) alert(r.error);
    return checkApps();
  }
  if (e.target.closest('[data-apps-toggle]')) {
    localStorage.setItem('appsOpen', localStorage.getItem('appsOpen') === '1' ? '0' : '1');
    drawApps();                 // at once, from what is known
    return checkApps();         // and fresh, behind it
  }
  const iv = e.target.closest('[data-inv-make], [data-inv-token], [data-inv-accept], [data-inv-withdraw]');
  if (iv) {
    const d = iv.dataset;
    let r = {};
    if ('invToken' in d) {
      const token = prompt(T('Paste your Tailscale API access token (it starts with tskey-api-). Leave empty to remove the saved one.'));
      if (token === null) return;
      r = await post('/api/machines/invite-token', { token }).catch(x => ({ error: x.message }));
    } else if ('invWithdraw' in d) {
      r = await post('/api/machines/invite-withdraw', { id: d.invWithdraw }).catch(x => ({ error: x.message }));
    } else if ('invAccept' in d) {
      const invite = String(($('#invText') || {}).value || '').trim();
      if (!invite) { alert(T('Paste the invitation first.')); return; }
      iv.disabled = true; iv.textContent = T('Joining… (may install Tailscale first)');
      r = await post('/api/machines/accept', { invite }).catch(x => ({ error: x.message }));
      if (r && !r.error) alert(T('Linked to "{name}": {state}.', { name: r.name, state: r.state === 'linked' ? T('linked') : T('waits for Allow on that machine') }));
      TAILSCALE = null;
    } else {
      const forWhom = prompt(T('Who is this invitation for? (a note for yourself; may be empty)'));
      if (forWhom === null) return;
      let authKey = '';
      if (d.invMake === 'hand') {
        authKey = prompt(T('Paste a one-time Tailscale auth key (it starts with tskey-auth-): admin console, Settings, Keys, Generate auth key. Leave empty for a machine of this local network. To have the board make the keys itself, save an API token instead.'));
        if (authKey === null) return;
      }
      iv.disabled = true;
      r = await post('/api/machines/invite', { forWhom, authKey }).catch(x => ({ error: x.message }));
      if (r && r.invite) {
        let copied = false;
        try { await navigator.clipboard.writeText(r.invite); copied = true; } catch (_) {}
        const say = T(r.withKey ? 'It works once, for {hours} hours. The machine that uses it joins YOUR Tailscale network and links to this board.'
          : 'It works once, for {hours} hours, for a machine that can already reach this one (the same local network or your Tailscale network).', { hours: r.hours });
        if (copied) alert(T('The invitation is copied. Send it to the person; they paste it into Invitation on their board and press Join.') + '\n\n' + say);
        else prompt(T('Copy the invitation and send it to the person; they paste it into Invitation on their board and press Join.') + '\n\n' + say, r.invite);
      }
    }
    if (r && r.error) alert(r.error);
    return checkApps();
  }
  const pz = e.target.closest('[data-pause]');
  if (pz) {
    pz.disabled = true;
    const r = await post('/api/pause', { on: pz.dataset.pause === 'on' }).catch(x => ({ error: x.message }));
    if (r && r.error) alert(r.error);
    return checkApps();
  }
  const ts = e.target.closest('[data-ts]');
  if (ts) {
    const action = ts.dataset.ts;
    const key = action === 'join' ? String(($('#tsKey') || {}).value || '').trim() : '';
    if (action === 'join' && !key) { alert('Paste the one-time key (tskey-…) first.'); return; }
    ts.disabled = true; ts.textContent = action === 'install' ? 'Installing…' : action === 'join' ? 'Joining… (may install first)' : 'Opening…';
    const r = await post('/api/machines/tailscale', { action, key });
    if (r && r.error) alert('Tailscale: ' + r.error);
    else if (r && r.url) window.open(r.url, '_blank', 'noopener');
    TAILSCALE = null;
    return checkApps();
  }
  const rs = e.target.closest('[data-resume]');
  if (rs) {
    rs.disabled = true; rs.textContent = 'Resuming…';
    await post('/api/supervisor', { resume: true }).catch(() => ({}));
    return checkApps();
  }
  const sw = e.target.closest('[data-sup-who]');
  if (sw) {
    sw.disabled = true;
    await post('/api/supervisor', { who: sw.dataset.supWho }).catch(() => ({}));
    return checkApps();
  }
  const s = e.target.closest('[data-sup]');
  if (s) {
    s.disabled = true;
    await post('/api/supervisor', { enabled: s.dataset.sup === 'on' }).catch(() => ({}));
    return checkApps();
  }
  const b = e.target.closest('[data-launch]'); if (!b) return;
  b.disabled = true; b.textContent = 'Starting…';
  await fetch('/api/agents/launch?app=' + encodeURIComponent(b.dataset.launch), { method: 'POST' });
  setTimeout(checkApps, 2000);
});

async function loadSessions() {
  try { SESSIONS = (await (await fetch('/api/sessions')).json()).sessions || []; } catch (_) {}
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { markSeen(); renderRooms(); } });

// ── start ───────────────────────────────────────────────────────────────────

(async function start() {
  await Promise.all([loadCards(), loadSessions(), load(true)]);
  await loadRooms();
  await loadDocs();
  // The first visit has nothing to compare with: every room would light up as
  // new. Start from "all seen" and count from here.
  if (!SEEN) { SEEN = {}; SEEN[SQUARE] = lastIdIn(SQUARE); for (const r of ROOMS) SEEN[r.id] = r.lastMessage || 0; store.set('seen', SEEN); }
  const last = store.get('room', null);
  enterRoom(last != null && (last === SQUARE || roomById(last)) ? last : (ROOMS[0] ? ROOMS[0].id : SQUARE));
  checkApps();
  setInterval(() => load(false), 2000);
  loadReceipts();
  setInterval(loadReceipts, 5000);
  loadP0(); setInterval(loadP0, 3000);
  loadStates(); setInterval(loadStates, 5000);
  setInterval(loadRooms, 45000);
  setInterval(loadDocs, 30000);
  setInterval(checkApps, 10000);
  setInterval(async () => { await Promise.all([loadCards(), loadSessions()]); if (!$('#panel-windows').hidden) renderWindows(); }, 60000);
  setInterval(renderRooms, 60000);   // keeps the "5 min ago" lines honest
})();
