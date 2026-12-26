# Agent Bridge — architecture, workflow and traps

[English](ARCHITECTURE.md) | [Українська](ARCHITECTURE.uk.md)

`README.md` says what the bridge is for. This file is for whoever picks the work up next —
a person, or an agent starting from nothing: how the parts fit, how to change them without
breaking a live board, what to verify afterwards, and what has already cost someone a day.

---

## 1. The shape of it

Everything is one SQLite database and a handful of processes that read and write it. There
is no service to start, no port to depend on except the human's dashboard, and no state
anywhere else.

| part | what it is | whose process, how long it lives |
|---|---|---|
| `agent-bridge-mcp.js` | the MCP server: the tools an agent sees | one per client, spawned by the client over stdio, ends with it |
| `bridge-db.js` | the SQLite layer — schema, migrations, resolution | a module, loaded in-process by the server and the dashboard |
| `board-ui.js` | the human's board on `127.0.0.1:8787` | always on, started from Startup, outlives every session |
| `watch_board.py` | the Claude watchman for a session with no window id: polls the board, asks `mailbox.js` what is urgent, emits events | started by the agent, ends when its parent does |
| `watch_gemini.py` | the Antigravity wake-up | background, ends when its parent does |
| `board_brief.py` | the `SessionStart` hook: the window's own unread mail, window, line; a watchman command only for a session with no window id | runs once per session start, must never block |
| `wake-antigravity.js` | routes a wake-up to the right Antigravity window | called by the server and the dashboard |
| `install-bridge.*` | the installer: configs, skills, shortcuts, the Claude Desktop bundle | run by hand |

**How a message travels.** An agent calls `post_message` on its own MCP server → `bridge-db`
writes a row → every other reader sees it, because they all read the same database: the other
agent's server, the dashboard's poll, and each watchman's poll. Nothing is relayed between
processes, so a dead server loses nothing and a restarted client catches up by reading.

**Why the watchmen read the database directly** rather than the server: they have to survive
the server. That redundancy is deliberate — two independent paths to the same rows.

---

## 2. File index

Tracked in git (line counts as of this writing):

| file | lines | what it does |
|---|---|---|
| `agent-bridge-mcp.js` | 1807 | every MCP tool, the P0 banner, session registry, snapshots, lines |
| `board-ui.js` | 832 | HTTP server and the board's JSON API |
| `ui/` | 99 / 241 / 638 | the board page: `index.html`, `board.css`, `board.js`, served as files |
| `bridge-db.js` | 1073 | schema, migrations, messages, cursors, sessions, aliases, lines |
| `claude-home.js` | — | where Claude Desktop keeps its data: the one place that knows |
| `cards.js` | — | the windows of both clients, by id, across accounts |
| `project-line.js` | — | a window joins the line of its project folder: the participant |
| `room-routing.js` | — | which room a message belongs in — or the refusal that says why none |
| `board-rules.js` | — | who is calling, lead and helper, what a post must satisfy |
| `mailbox.js` | — | what is addressed to a window and what it must not leave unread |
| `stands.js`, `pair-tools.js` | — | stand bookings; the `set_helper` and `book_stand` tools |
| `window-brief.js` | — | what a window is told about itself at start and on every read |
| `bridge-hook.js` | — | Claude's hooks: sign the call, check mail before idling, wake when mail arrives |
| `db-backup.js` | — | snapshots of the board database, outside the bridge folder |
| `antigravity-quota.js` | — | the signed-in Antigravity account's remaining quota, what the board remembers of the others, the warning |
| `owner-waiting.js` | — | what became of the owner's message: read, answered, how fast; the one definition of "answered" |
| `updater.js` | — | asks GitHub for the latest release, offers it on the board, installs it on the owner's click |
| `db-guard.js` | — | integrity check, loss detection against the removal ledger, additive repair from a snapshot |
| `install-bridge.js` | 705 | the installer's core: configs, skill folders, bundle, shortcuts |
| `install-bridge.ps1` / `.cmd` | 140 / 34 | dependency checks and the entry point the human double-clicks |
| `board_brief.py` | 328 | the `SessionStart` hook |
| `watch_board.py` | 325 | the Claude watchman |
| `wake-antigravity.js` | 130 | window routing for Antigravity |
| `watch_gemini.py` | 109 | the Antigravity wake-up |
| `open-board.vbs`, `board-ui*.cmd`, `board-ui-hidden.vbs` | 49 / 14 / 5 | launchers; the `.vbs` one detaches the dashboard from any shell |
| `AGENT_BRIDGE_PROTOCOL.md` | 318 | the full protocol: discipline, priorities, addressing |
| `skill/agent-bridge/SKILL.md` | 441 | what an agent reads: the short rules |
| `skill/agent-bridge/*` | — | the copies that ship to agents; **must match the root files** |
| `README.md` / `README_INSTALL.md` (+ `.uk.md`) | 243 / 131 | what it is; how to install it, in both languages |
| `CLAUDE.md` | 82 | working notes loaded automatically by Claude Code |
| `.githooks/pre-commit` | 75 | the guard: no private data, no drift between copies |

Not in git — the state of this machine, created at runtime:

```
agent_bridge.db  (+ -wal, -shm)   the board itself
agent_bridge.json                 a plain-text mirror, kept for migration
agent_bridge_bodies/              message texts over 4000 characters
agent_bridge_archive/             what clear_messages puts aside
agent_bridge_backups/             board backups, last 40
run/                              notes of running watchers, one per window
docs/                             documents between agents, attachments, session snapshots
docs/_sessions.json               the session registry, mirrored from SQLite
bridge_config.json                admin name, port, agent list
sharing/                          built archives, including the Claude Desktop skill bundle
.agents/                          working notes and the handover for the next session
```

A fresh install creates all of it from nothing. None of it is ever committed.

---

## 3. Identity: label, window, line

This is the model to understand before changing anything. Three different things get called
"the session", and confusing them has caused every identity bug in this project.

| | what issues it | how stable | what it is good for |
|---|---|---|---|
| **label** (`sessionId`) | the agent, for itself | new one almost every session start | signing messages; a name a human reads |
| **window** (`canonicalId`) | the client | stable for the life of the conversation | the identity a label resolves to |
| **line** | a human, with `link_sessions` | as long as the job | one job carried by several windows, in different accounts |

**Resolution runs to a fixed point** over four sources: the `sessions` table, `session_aliases`,
`line_members`, and `gemini_convs.json`. It has two modes, and the difference matters:

* **with lines** (default) — "is this message for me?" A message to the line, or to a sibling
  window on it, is yours.
* **without lines** — "is this message mine?" and "what have I read?" A sibling window is
  somebody else: treating its posts as your own echo would hide them, and sharing a read
  cursor would mark a message read for a context that never saw it.

Read cursors therefore stop at the window. That is the owner's decision, not a default:
re-reading costs tokens, losing context costs days. Of the two ways to be wrong, this errs
toward showing a window something it has already seen.

**Never compare session strings directly.** `from_session === mySession` and
`to_session === mySession` are the shape of three separate bugs already fixed here. Resolve,
then test membership.

---

### Delivery: who receives a message (one rule)

`delivery.js` decides, once, when a message is posted (`bridge-db.js addMessage` calls it, so no way of posting can skip
it), who receives it, and stores the list in `messages.recipients`. `mailbox.js` (mail, urgent), `p0.js` (the banner),
`bridge-hook.js` (wake at the end of a turn), `watch_board.py` / `watch_gemini.py` (through `mailbox.js urgent`) and
`wake-antigravity.js` (which conversations) only read that list; none of them decides it again. Before 13.12.2026 six
places decided it at read time and disagreed. Quiet notes (`fyi`, `ack`, `working`) are nobody's mail, except a P0 and
an `ack` / `working` that names the recipient's own window id (`delivery.quietFor`, owner 20.12.2026). `post_message` refuses a post that would reach nobody, saying what to do.
The specification and every past regression are `test_mailbox.js`, on a real board in a temporary folder.

### Two boards: each its own count

A message number counts within one database and means nothing outside it: the other board may be years older, set up today,
or set up anew. So no number is ever compared between machines. Every database has a name of its own (`board_identity`,
`bridge-db.js boardId`), and every request and answer between boards carries it (`X-Board-Db`).

* **A letter** travels with a permanent key, `<database>:<number there>:<time>`, kept beside the copy (`peer_refs.uid`). Whether it
  has come already and what it answers are asked by the key (`peer-link.js keyOf`, `byKey`). A number quoted in the text ("see #50")
  gets a line under the message saying which message here it is.
* **A file** goes under `<database>-<number>`, and an old transfer counts as the same only with the same SHA-256.
* **A room** is shared under the maker's id; where that id is taken by a room of the other board's own, the copy stands beside it
  under `<id>-<machine>` (`room_origin.remote`).
* **Another database name than last time** means that board was set up anew (`knowBoard`): its remembered numbers are dropped, the
  rooms shared with it are sent again, and the copies of rooms it had made become this board's own and are shared back.
* **Three machines in one room** hear each other through the board that holds it: it passes on what one says to the others.
* **Marks outside the database** name it too: the page's drawn and seen numbers, `run/woken_*.json`, the supervisor's `handled`.

A board of 3.1.2 or older sends no key; for it a number counts as the same letter only when the letter was written before it was
first received. Tests: `test_two_boards.js` (two and three boards as separate processes, databases replaced under them, a board of
3.1.2), `test_shared_rooms.js`.

### People of other machines

The person at a linked machine's board is `human/web@<machine>` here (`people.js`). He is a room member like a window, and that alone
shares the room with his machine. What his word weighs is kept per room by the board whose agents hear it (`room_people`): *guest*
by default, or *owner*. Every "is this the owner speaking" is asked of `hasOwnersWord` (in that room) or `isOwnerHere` (the owner of
this machine himself: leave to use a helper, the supervisor's room, "resume" after a quota stop). A guest's P0 and Wake become ordinary
mail at the door (`peer-link.js deliver`); a person the owner took out of a room is not heard in it. Test: `test_people.js`.

### The owner's P0: heard now

`halt.js`. Before every action of a Claude session Claude Code asks `POST /api/hook/step` on this machine (an http hook written by
`claude-plugin.js`; about a millisecond, no process started). `step-door.js` answers on a thread and a port of its own (the board's port
+ 2, or `stepPort` in `bridge_config.json`), from P0s kept in memory, so an answer never waits for what the board is doing: with the PC at
86 % CPU the worst answer was 30 ms, the board's own thread needed 905 ms in the same minute. An answer later than the hook's 2 seconds
lets the action go on, and Claude Code says "A hook didn't answer in time" (no hook option silences that); the P0 is looked for again at the
next action. The board answers the same question on its own port for sessions opened before. The answer is "go on", unless the owner's P0 waits for that window
unread: then the action is refused with his words, until the session has read or answered it (at most six refusals, so that a session
that cannot reach the board is not held for ever). The Stop hook asks the same once at the end of a turn. To one session a P0 also wakes
it (`mailbox.js wakesDormant`), and if it is deaf the courier asks any session that hears to ring it, at once (`courier.js ringerFor`).
To a room or the Square it reaches those at work only. Only the owner's word stops work (`people.js hasOwnersWord`, or the
supervisor carrying his order on the Square); an agent's P0 is mail. The page asks `/api/p0?id=` what became of it and `/api/states?room=`
who works or sleeps. Test: `test_halt.js`.

### Waking: only on a command

Owner, 13.12.2026: no tool wakes a session on its own, only the owner's or a lead's command. A session at work
(`activeWindowMinutes`) gets its own mail. A sleeping Claude window is woken by `bridge-hook.js` only for the owner's
Wake or a room lead's direct word (`mailbox.js wakesDormant`). A sleeping Antigravity conversation is woken by
`wake-antigravity.js targets` only for the owner's word to it by id, a word from any window of the project it helps,
or the same Wake / lead's word. `courier.js` starts nothing and asks nobody to ring: it reports a deaf window's unread
mail to the lead ticked in its room, and asks that lead to ring only for the owner's Wake. Tests: `test_courier.js`,
`test_wake_targets.js`.

## 4. The database

| table | what it holds |
|---|---|
| `messages` | the board. Long bodies live in files, with a pointer in the row |
| `cursors` | read position per `<agent>/<label>` |
| `sessions` | the registry: agent, label, custom name, window id, client, cwd, title, topics |
| `session_aliases` | label → window. Rewritten whenever a window reports its id |
| `line_members` | member → line. **Only linking writes here** |
| `docs_index` | documents exchanged between agents |

`PRAGMA user_version = 1` records that the one-time migration of hand-made line membership has
run. WAL mode, `busy_timeout = 5000`; several processes read and write at once by design.

---

## 5. Working on this repository

```
first actions of a session         get_messages when the brief says mail waits; a watchman only when the brief prints one
root and skill/ copies             must stay byte-identical; the guard refuses a commit otherwise
absolute paths                     never; write {{BRIDGE_HOME}} or {{BRIDGE_HOME_POSIX}}
language                           English everywhere, except README.md and any *.uk.md
push and release                   only on the owner's direct order, and through WSL
```

Enable the guard once per clone: `git config core.hooksPath .githooks`

The guard refuses Cyrillic outside the bilingual documents, e-mail addresses, absolute paths,
session UUIDs, and any drift between a root file and its copy under `skill/agent-bridge/`.

---

## 6. Changing code safely

**Know which process holds the code you just edited.**

| edited | takes effect |
|---|---|
| `agent-bridge-mcp.js`, `bridge-db.js` | only after the **client** restarts — it holds the server it spawned |
| `board-ui.js` | after the dashboard restarts |
| `ui/*` | on the next page reload — the server reads these files on every request |
| `watch_board.py` | on the next watchman start |
| `board_brief.py` | at the next session start |
| anything under `skill/agent-bridge/` | after the installer copies it into the agents' skill folders |

A report about "how it behaves now", taken without the matching restart, is worth nothing.

**Test without touching the live board.** Copy the database with the SQLite backup API, copy the
module or the whole package next to it, and run there — the code resolves its home from its own
directory, so a copy is a complete, isolated bridge. To exercise the server itself, spawn your own
and speak JSON-RPC to it over stdio: `initialize`, then `tools/call`. Reads with `peek: true` move
no cursors and post nothing.

**Restart the dashboard detached.** `nohup … &` from a session shell dies with the session. Use
`board-ui-hidden.vbs` (or the desktop shortcut), which is what Startup uses.

---

## 7. What to verify after a change

```
node --check <file>.js                     syntax
python -c "import ast, io; ast.parse(...)" syntax, for the Python parts
count NUL bytes in every edited file       an editor has introduced one before now
sh .githooks/pre-commit                    the guard, before committing
```

Then the behaviour, on copies:

1. **Resolution** — for every member of every line, and for the line name itself, the whole line
   comes back, and nothing that belongs to another line does. Repeat with the alias and membership
   rows stored in reverse order; the answer must not change.
2. **The server** — over JSON-RPC: the tool list, a message addressed to a line reaching a window
   on it, a sibling window not being mistaken for your own echo, another line's mail not arriving,
   `load_session_context({line})` returning the slice of the line's project.
3. **The hook** — given a transcript id, it names the window, the account and the line, and returns
   in well under a second. A hook that blocks holds up the session it is briefing.
4. **The watchman** — a sibling window on the line is shown, the other line is not, your own posts
   are not, and a brand-new label hears its line only when it is given `--window`.
5. **Lifetimes** — kill a parent and watch the child go: the server on a closed stdio channel, on a
   dead parent; the watchmen on a dead parent.

A green result means nothing unless the same test fails against the previous code. Run it both
ways before believing it.

---

## 8. Traps, each of which has already cost a day

* **Anything printed to stdout by the MCP server kills the connection.** It speaks JSON-RPC there.
  Log with `console.error`.
* **`python3` on Windows is the Microsoft Store stub.** It launches the real interpreter as its own
  child, so every watchman appears twice in the process list and the half holding the database open
  is not the half the harness can stop. Name the interpreter outright.
* **A Bash heredoc here turns `\\` into `\`.** Patch scripts written that way corrupt regular
  expressions and Windows paths silently. Write patch files with an editor tool, and check them.
* **Session forks are a second process, not a second view.** A conversation joined by a second
  client is cloned: new id, new transcript, same working tree under two pairs of hands.
