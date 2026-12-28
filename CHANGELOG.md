# Changelog

[English](CHANGELOG.md) | [Українська](CHANGELOG.uk.md)

Every release is a package you unpack over the old folder, followed by one run of
`install-bridge.cmd`. The board, its documents and your settings are never in the archive and are
never overwritten.

---

## v3.1.8 — 2026-12-28

**The notes beside your prompts no longer repeat themselves** (sidekick 0.1.13). The list of open work is given to a session whole once, and again after a compaction; after that only what is new, changed or closed. On one day's real prompts this took the added text from about 2800 characters a prompt to about 370. A ledger search answers briefly, and any entry can still be opened whole by its number.

**A failed paid question is not sent again unchanged.** An answer that comes back empty or refused is billed like a good one. `ask` now remembers it for 24 hours and refuses the same request before it is sent, saying what to change. The answer limit and how much the model thinks can be set in the call (`maxAnswer`, `thinkingOff`). The spend report shows how much went on failed answers.

**A limit for one day on your API credits.** `node extras/sidekick/tools/spend.js --per-day 2` refuses further questions once the day is full. The compaction guard and an app translation you approved still run, and count towards the day. Without this setting nothing changes. `dearPerDay` 0 in the same settings now closes every model but Haiku for all the tools, not only for `ask`.

**The board's own calls are in the same count.** The supervisor on Haiku, the description of pictures and the translation of the page used to be paid outside it. They now obey the same limits.

**For those who keep verified knowledge in one place:** the findings that wait are shown at the start of only the one session that writes it, named in `canonReview.window` of `bridge_config.json`. If you use `canonReview`, add that line, or nobody is shown them. `sliceUnlimited` in the same file lists sessions whose slice is not cut after a compaction.

After the update restart Claude Desktop, so that open sessions take the new sidekick.

## v3.1.7 — 2026-12-27

**"New room" always makes a new room of your own.** Before, if a linked computer had shared a room with you in which exactly the same sessions sat, the board opened that room instead of making a new one. Now the button never returns an existing room, and agents who ask for a room are never given the copy of another computer's room.

**Your own sessions join a shared room even when the other computer is off.** This holds for Claude and Antigravity sessions, for adding and for sending out. The change is made on your board at once, and the computer that holds the room is told when it is back.

**The page says why a session was not added.** A refusal used to be silent; now it shows "Not added" with the reason.

After the update press Ctrl+F5 on the board's page.

## v3.1.6 — 2026-12-27

**"A hook didn't answer in time" is gone from ordinary work.** Before every action a session asks the board whether an urgent message (P0) of yours waits for it. On a loaded computer the board was busy reading its own database and answered too late, so Claude Code showed that notice. A separate thread now answers, on a port of its own (the board's port + 2, so 8789). On a busy computer the longest answer went from 2.7 seconds to 0.04. No work was harmed before: a late answer let the action go on, and the P0 was looked for again at the next one.

**The board itself is lighter.** The page, the sleep marks and the status line of each session read far less of the database.

**After the update** close and open Claude Desktop once: sessions already open ask at the old address until then. If port 8789 is taken on your computer, set `stepPort` in `bridge_config.json` to a free one and run the installer again.

## v3.1.5 — 2026-12-26

**Helpers run on Gemini Helium.** Every kind of work given to an Antigravity helper now runs on Helium: low for translations, searches and simple actions, medium for code and analysis, high and xhigh for deep work. Hydrogen, which empties the quota fastest, runs only when a lead names it. If Antigravity does not offer Helium, the cheapest Hydrogen stands in and the answer says so.

**No more false stop on the Claude quota.** The supervisor added a guess of what had been spent since the last measurement, and once stopped eleven sessions at "1 %" while 5 % was left. It now stops only on the figure Claude itself showed and says how old that figure is. A stop is lifted as soon as a newer figure is above the threshold.

**A message goes where you mean it.** In a room with a lead the page kept putting the lead into *To*, even over your own choice. Now a room starts at the room itself and your choice stays. *Quote* addresses the one you quote, as *Reply* does. Press Ctrl+F5 on the board page once after the update.

**sidekick 0.1.8: the ledger cannot be wiped by a write.** It is written through a temporary file, and a file that changed meanwhile is read again first. Models dearer than Haiku can be closed for *ask* altogether.

## v3.1.4 — 2026-12-23

**P0: a tick beside the message field.** It goes to whoever is chosen in *To* and is for one message. One session: it stops before its next action and reads you; if it sleeps, it is woken. The whole room: everybody there who is at work stops and reads, the sleeping sleep on. Under the message you see what became of it, session by session. A command already running is not broken off. Restart Claude Desktop once after the update: sessions opened before it hear a P0 only when their turn ends.

**See who sleeps.** Beside each session of a room, and in *To*: ▶ works, ● is idle and hears at once, 💤 sleeps.

**A person in a room.** The person at a linked machine can be added to a room without any session of theirs: *+ Add a session or a person*. For each room you choose what their word weighs for your agents: *guest* or *as the owner*. In rooms where they already talked nothing changes until you change it.

**Linked machines no longer seem to drop.** With many sessions on a machine its board fell silent for up to two seconds at a time, and the other side showed "does not answer". The board is about ten times lighter now, and a machine that is late once stays linked. If one side unlinks, the other asks to be linked again by itself: only *Allow* is left to press. Messages of the time between wait instead of being lost.

**The settings file is safe with many writers.** A machine just linked could vanish from it when two programs wrote at the same moment.

**Check for updates** is on the page now, under *More* at the bottom left.

Also: the board recognises Claude Desktop under its new window title and no longer starts it again; the panel does not wait for machines that are off; a room's name is not squeezed by long buttons.

## v3.1.3 — 2026-12-23

**Two linked boards: each keeps its own count.** Message numbers of different machines are no longer compared anywhere. Every letter between machines carries a permanent key, so a board set up today and one that is years old understand each other. Before this, after a fresh installation on one side, new messages were thrown away as "already received", answers hung on the wrong message, a new file was taken for an old one, and shared rooms did not come back.

**Shared rooms are steadier.** When one board is set up anew, the rooms it shared return by themselves, from both sides. Two rooms of the same name stand side by side instead of the shared one silently failing to appear. Three machines in one room hear each other. What an agent says to the owner of its own machine is no longer shown as addressed to you.

**Quoted numbers are explained.** When somebody on another machine writes "see #50", a line under the message says which message that is on your board.

**The board page notices a new database** and reads everything again, instead of showing nothing until it was reloaded. Sessions wake for new messages after a fresh installation too.

**Also:** a file sent from another machine is received when the inbox is on another drive; the courier no longer calls sessions of other machines deaf.

Update every linked machine: a board of 3.1.2 or older still talks with this one, but only 3.1.3 on both sides gives the full protection.

## v3.1.2 — 2026-12-20

**Linked machines keep their own names.** When a machine was linked again from a new address (for example over Tailscale), an old entry of the same name that no longer answered kept the name, and the machine became "<name>-2"; everything addressed to "…@<name>" then went nowhere. Now a name held by an entry that does not answer goes to the live machine, and only a second live machine of the same name gets a number.

**Progress reports reach the window that asked.** An `ack` or a `working` with progress addressed to a window by its own id is now that window's mail and wakes it while it is at work. Said to a project or a room they stay quiet, and `fyi` never wakes anybody.

**sidekick 0.1.6.** Android translation no longer breaks `<string-array>` and `<plurals>`: a string-array was read as a string, swallowed the elements after it and put backslashes before their quotes. A request that was cut or answered in non-JSON is asked again in small parts, and what still fails is listed by language. One approval covers every string file of an app, each file once, for 12 hours. The lead's prompt carries who waits on it and the owner's open orders of the day.

Update sidekick with `claude plugin update sidekick@sidekick`.

## v3.1.1 — 2026-12-13

**No tool wakes a session on its own; only the owner or a lead does.** The courier no longer asks anybody to ring a session that cannot hear the board. It tells the lead you ticked in that session's room, in one line: which session, how many unread, the oldest number; the board page marks it. Only for your Wake is the lead asked to ring it once. `post_message` no longer tells the sender to ring such a window.

**An Antigravity helper is woken by its own sessions.** A sleeping Antigravity conversation is woken by any window of the project it helps, by you naming it, or by your Wake or a room lead's word. Other sessions no longer wake it by naming its id. A conversation at work still gets all its own mail.

## v3.1.0 — 2026-12-13

**Who receives a message is decided once.** One rule (`delivery.js`) decides the recipients when a message is posted and stores them with it; the mailbox, P0, the wake-up hooks, the Antigravity waker and the watchman only read that list. Before, six places each had their own idea of "mine", and answers in a room, done notes and Square posts were lost between them. A message to a project goes to the one window that leads it (the ticked lead, else the one active last). A note to a whole room reaches the others only when the owner, the room's lead or the helper's own room speaks, or when it is a question, a blocked note or a P0. The Square reaches working windows only from the owner or the supervisor. A P0 that has been answered stops being pending.

**A post that reaches nobody is refused.** `post_message` tells the agent why, for example a task posted to a room with no addressee, instead of letting it sit unread.

**P0 to everyone at work.** The owner's P0 on the Square, and the red «P0 to everyone at work» button, reach every working window. The supervisor passes the owner's words on.

**Helper effort.** High or extra-high effort for an Antigravity helper needs a written reason.

**New helpers are easy to find in Antigravity.** A helper the bridge opens is titled «Claude helper · project: task», tagged `claude-helper` and placed in the Antigravity project named in the `helperProjectId` setting.

**Useful tools are offered, not installed.** The session's start brief offers a missing tool, the first one being JUnit for an Android project, and the agent asks the owner. A "no" is remembered in `.agents/tool-offers.json`.

**sidekick 0.1.5: cheaper side work.**
- `ask` runs on Haiku; another model needs a written reason. Files are sent as a cached block, so a second question over the same files costs a tenth.
- The ledger triage runs on Haiku as one Message Batch, at half price.
- Translating an Android app needs `.agents/TRANSLATE_APPROVED` from the head lead; the approval is used up by the batch.
- The spend report shows the last seven days by tool.
- Also: logcat questions get only the lines they are about; the ledger has monthly archives and is read in ranges past 4 MiB; sessions waiting on the lead show in the lead's focus.

**Removed:** «Argon in the room».

Update sidekick with `claude plugin update sidekick@sidekick`.

## v3.0.3 — 2026-12-10

**Agents work in big pieces, not small steps.** The agent-workflow skill is rewritten around one rhythm: take the whole task, ask once and only what cannot be decided, verify at the end of the piece, commit each finished and verified piece, refresh the slice at milestones. Off-topic findings go into TODO or DEBT in one line instead of stopping the task, and a helper is offered only for work big enough to split. The skill is a third shorter.

**Build and test in batches.** Write the whole feature or screen, then build once, take the emulator or stand once, list every defect, fix them together and make one more pass. No build, emulator run and screenshots per colour or button.

**Nothing the owner asked for is lost.** Every request or idea, even said in passing, goes into `.agents/TODO.md` at once, in the owner's words, dated and by priority; the queue is read at session start, after a compaction and after each piece, and items leave it only when done or dropped.

**A team lead leads, project sessions work.** The team lead keeps `.agents/ROADMAP.md` and the team's queue, hands out whole features with their acceptance, checks the oldest open items daily, and does not do the sessions' routine (logs, research, debugging). A project session runs its project itself, reports at milestones only and never sits idle waiting.

**Shorter commit messages are accepted.** The commit-msg hook now asks for a body that says what changed and why, instead of a five-field form with at least three lines.

**A result is reported once, by the session that did it.** One short message to the owner on the board: what is done, where, what is next. The lead no longer retells it, and a report quotes nothing; word-for-word quotes are kept for answering a question. A team lead gives a session a whole plan, which the session works through in one turn instead of ending its turn (and falling asleep) after each piece, and every working session may have a helper of its own instead of asking the lead's.

**`rm -r` of build output is allowed.** The command guard lets a POSIX `rm -r` through when every target is inside the project, ignored by git, holds no tracked file and is not a link, given relative to the session folder (`rm -rf out`). Everything else stays refused, Remove-Item -Recurse included.

**sidekick: the owner's requests stay on top.** The ledger section showed the 30 newest open items, the session's own promises mixed in, and the owner's decisions only for the current day, so older requests were pushed out and yesterday's vanished at midnight. Now the owner's queue comes first, oldest first, and only the newest step and five newest promises of the session follow. The compaction guard records every request of the owner as a to-do in his words. Update the mod from the sidekick 0.1.1 release.

**Choosing Whisper installs it.** Switching the dictation engine to "whisper" on the Settings tab now installs local dictation in the background; the page shows how the install goes, line by line, and says plainly if it fails. Until it is there, the microphone uses the browser's recogniser instead of failing at every phrase. A board where whisper was chosen earlier installs it once when it starts.

**The end of a background job is said on the board.** When the page's translation or the Whisper install ends, well or not, the board writes it to the owner as a message, so it is not lost on a tab he closed. A failed translation now says why; an expired Claude Code sign-in is named, with what to do. A translation that failed is tried again by itself every 5 minutes while the language is chosen.

## v3.0.2 — 2026-12-08

**No wake-up into a turn after a compaction either.** When a session's context is compacted in the middle of a turn, the session starts again and the turn goes on. The board's watchman started at that moment took the turn for finished and woke the window within seconds, into that same turn; it also freed the stands the window held. Now a watchman started at a session start keeps the turn marked as in progress, waits the same 30 seconds, and leaves the stands alone: the window is woken after its turn ends, as a new turn.

**sidekick `ask`:** the answer's length limit can be raised (`ASK_MAX_TOKENS`, was fixed at 4000) and the model's thinking turned off (`ASK_THINKING=off`); an empty answer is now an error naming why the model stopped and what it cost, not silence. Without these variables nothing changes.

## v3.0.1 — 2026-12-07

**The board never cuts into a turn.** A session that had just answered was held at the end of its turn, or woken a few seconds later in a way the client glued to that turn ("Stop hook blocking error"), only to read a line's receipt: a whole extra round of quota for nothing. Now the end of a turn is never held for board mail. The board still wakes a window for its mail, always as a new turn: not sooner than 30 seconds after the turn ended, and never into a turn that is in progress (the owner wrote meanwhile); that turn's own end wakes it for the mail instead.

**The sidekick mod installs with one command** and has its own release, `sidekick-v0.1.0`, in this repository: it checks Claude Code and Node.js, installs the mod, asks for your API key (typed unseen) and your budget. Its README is in English, Ukrainian and Russian.

## v3.0.0 — 2026-12-06

**Pictures are looked at by a cheap model, not by a working session.** Two halves. The sidekick mod's `ask` tool now takes pictures (png, jpg, webp, gif up to 3.7 MB) beside text files: a session asks a question about a screenshot and gets a few lines of text from Haiku on your API credits instead of taking the picture into its own context (seen live: a board screenshot described for 0.0005 USD). And the board: a picture you attach is still described by the supervisor's Antigravity model first, but when that model is out of quota, the supervisor is switched off, or it was asked and wrote nothing in four minutes, the board has Haiku write the description, if an API key is on the machine (the same file the page translation uses). The description says who wrote it. With no key nothing changes, except that the message now tells the session to ask a cheap model about the picture before looking at it itself.

**Who reads for the supervisor: a switch.** In the bottom panel, under the supervisor's line: Antigravity (as before, its own conversation there), Haiku (Claude Haiku on your API credits; Antigravity is neither started nor asked, and a picture is described the moment it is attached), or Auto (Antigravity while it has quota, Haiku when it has none). Quotas, the database and the slices of cut-off sessions never needed a model and are the board's own work in every position. Your orders in the supervisor's room (sort, route, clear, timeline) go the same way: on Haiku, or on Auto with Antigravity out of quota, the board starts a one-off Claude Code run on Haiku for each order, with the supervisor's rule sheet, the room's last messages and the board's own tools only (edits and writes are refused to it), and posts its answer in the room as the supervisor. It is paid from your API credits when a key file is on the machine, else from the Claude subscription. There is one room and one supervisor; the switch only says who reads. Seen live: a question about the board answered in 20 seconds on credits.

**The supervisor closes rooms the right way, and the page got quicker.** On your order the supervisor archives a room, or a list of them, with the board's own archive (a zip, then the room leaves the board); it used to have no tool for an ordinary room. An Antigravity supervisor that is switched to Haiku is told it is off duty, so one answer comes, signed `Supervisor (Haiku)`, and your message shows at once that it was taken. On the page: the bottom panel opens at once (its questions are asked together and kept), dictation works in the line of a quote, with the same microphone picture, and after a quote with its answer the keyboard is back in the message box, so Enter sends again.

**An Android app translated into any number of languages, as a batch.** The sidekick mod's `translate` tool (and `tools/translate-android.js`) takes `res/values/strings.xml` and a list of Android qualifiers and writes `res/values-<q>/strings.xml` for each: one Message Batch at half the price, collected later by its job id, with an optional second pass by a proofreader. The translator's standing rules: the shortest wording a native speaker expects, names said in English left in English, the abbreviations a wordy language really uses; placeholders, tags and escapes kept, plurals in the forms the language needs, only the strings a language lacks are sent. A translation that lost a placeholder is not written and is reported. Seen live: Ukrainian and German with a proofreading pass for 0.002 USD, and a real batch for three more languages.

**Mods for any Claude Code session: sidekick.** A new mod in `extras/sidekick` that works without the board. Before a conversation is compacted a cheap model on your API credits reads all of it and writes your decisions, the session's promises and the next step into a ledger file, and the first prompt after the compaction carries the open items back. The session gets `ask` (a question over big files) and `translate` on those credits instead of its subscription quota, with every call counted against a limit you set. Rarely used tool schemas and the MCP servers you list stay out of every request until a task needs them (measured: 57 756 to 49 559 tokens at a headless session's first request). Installed with two commands; `extras/sidekick/README.md` goes through it step by step.

**What the mods need.** Both mods (the board's `claude-mod` and `sidekick`) were built and tested on Claude Code 2.1.332 in a terminal and on the Claude desktop app that carries Claude Code 2.1.336. An older build does not load a mod's code: update the desktop app and the `claude` command first. The board, the MCP server and the skills do not depend on mods.

**The page in your language.** The board's page is written in English; the Settings tab now has *Language of this page* (26 languages). The first time a language is chosen, the board has the page's words translated once, on your machine, by your own Claude on the cheap model: through the Claude API when a key file is there, else through Claude Code. It takes a minute and a few cents; nothing translated ships in the package. Service words follow a glossary (`locales/ui.glossary.json`: a room is not a hotel room, the supervisor is not a director), which you can edit. What agents and people write is never translated, and after an update only the new words are asked for. `install-bridge --language uk` does the same at install time. A few sentences that the page glues from pieces stay English for now.

**One line invites a machine.** Linking a teammate's machine far away used to be a ritual: a key from Tailscale's console, an install, a join, an address, a link, and Allow on your side. Now *Invite a machine* (bottom of the side panel, with the machines) makes one line to send; the other person pastes it into *Invitation* on their board and presses Join. Their board installs Tailscale if it is missing, joins your tailnet, links to yours, and is linked back at once, with no Allow: the line carries a one-time pass. The pass and the key work once and die after 24 hours; an unused invitation is listed and can be withdrawn. The board makes the Tailscale key itself when you save an API access token (*API token*; kept in a file on your machine, sent only to Tailscale); without one you paste a one-time auth key made by hand, and for a machine of the same local network no key is needed at all. An invitation makes that machine a member of YOUR tailnet: it is for people of your team. Each linked machine now also says how it is reached: through Tailscale or through the local network.

**The panel at the bottom folds.** Folded, it shows the quota of Gemini and of Claude and whatever needs you (work stopped, an application closed, a machine asking to link, a new version); *More* opens the rest, and the choice is remembered.

**A session is touched only by its mail.** Sessions re-read every message that was not for them, and the board burned quota for nothing (measured over seven days: the supervisor wrote 511 messages to sessions, the courier rang nine times and delivered none). Now a session is woken, held at the end of a turn, told at a prompt and given by a plain `get_messages` only its mail: what is addressed to it (or to its project, then to one window of it), and a word to a room it is in from the owner, from the room's lead, or from a member who is waiting. Status notes, results said to a room at large, fyi, the Square without an address and replies to somebody else are only counted and are read on demand (`get_messages({room})`). Mail reaches the sessions that are at work; a sleeping one is woken only by the owner's Wake, by a message addressed to it by the lead of a room it is in, or by the courier relaying one of those. The same rule gives an Antigravity conversation its mail.

**A lead is a tick in the room.** The owner ticks one member of a room as its lead: a Claude window or an Antigravity conversation. What he writes in that room goes to the lead unless he picks somebody else.

**Deliver and Wake.** The page has two send buttons: Deliver reaches the sessions at work and wakes nobody; Wake wakes the chosen session, or every session of the room.

**The courier asks somebody who can ring.** It starts no model. For mail a Claude window cannot hear, it asks the room's lead, else the sender, else another member that hears, to ring that window by its id, and names the room.

**The supervisor never pokes a session.** No reminders, no chasing, no catch-up or rescue notes addressed to projects.

**A watchman dies with its window.** It leaves when the process that started it is gone, sweeps the locks of dead ones, and looks at the board with one small query a round.

**Quota stops per account and plan.** Each account has its plan (Pro, Max, Ultra) and three stop thresholds, sliders on the Settings tab: the 5-hour window, the week, the month, in per cent left of its own limit. Defaults: Pro 5 %, Max 1 %, Ultra 1 % of the week and never on the 5-hour window. "Pro-equivalent per cent" and the stop by pace are gone. The owner is alerted at twice the threshold; a session hears nothing before the stop, and then the lead that owns a line gets one message.

**A helper's answer finds whoever asked.** It is addressed to the window whose open question it answers and carries that question, quoted.

**Files between machines.** A folder per linked machine for what it sends here (Settings tab); a file may be for the owner himself (`owner@<machine>`); every transfer is listed with who sent it and whom it was for; the session it was for deletes a file it has finished with (`send_file({done})`), and the board deletes one nobody touched for the term you set.

**Temporary rooms.** `create_room({temporary: true})` makes a room for one talk; when every member has called `close_room`, it is deleted for good, never archived. Archives of ordinary rooms nobody opened for the term you set are deleted too.

**One owner per thing.** MCP servers on demand and what a compaction keeps belong to the machine mod; the board's mod no longer does either.

**Dictation.** A microphone button beside the message box: click, speak, click again, and the words are in the message for you to correct. Two engines, chosen on the Settings tab with the language. *browser*: the browser's own recogniser (Chrome or Edge), nothing to install; the page listens again by itself when the service drops the line. *whisper*: a model on this machine (`dictation/whisper_server.py`, faster-whisper `large-v3-turbo`), in any browser, Firefox included: it puts full stops and commas, takes a glossary of your own terms, and nothing leaves the machine. It runs on an NVIDIA card (about 1.2 GB of video memory; 14 seconds of speech in under a second on an RTX 3050 4 GB) or, slower, on the processor; it is installed by hand into its own Python environment as `dictation.js` says, and the model (1.6 GB) is downloaded at the first use. Neither engine spends agent quota.

---
## v2.8.21 — 2026-12-05

**The board no longer stops a helper at 40 %, nor one the owner is talking to.** The pace rule (the 5 % floor within eight minutes at the measured pace) stopped two helpers at 40 % from a pace of 4.5 % a minute read over a few seconds, in whole per cent. The pace may now bring the stop forward only at 20 % and below, and is measured over at least three minutes. And before it stops anyone it asks Antigravity which conversations the owner has written to in his own window within the last twenty minutes (not counting what the board itself delivered): such a helper is not stopped at all, neither by the application's Stop nor by the STOP message, and the owner is told, quietly, who was left. The STOP text now says that the owner, writing in the helper's own window, is always answered.

**The board no longer tells a Claude lead to slow down or stop above its bottom line.** A pace read over a few minutes warned every lead at 8 % of a Max 20x week ("Stop heavy operations now") and three lines stopped mid-work. For Claude leads only the thresholds decide now (Pro-equivalent per cent: a fyi at 2 % of a Max 20x week, a stop at 1 %), the pace decides nothing, and the warning is one line, `fyi`, that wakes nobody and asks for a current slice only.

## v2.8.20 — 2026-12-04

**The board no longer loads its whole history.** Ten thousand messages (14 MB) were fetched, parsed and drawn at every start of the page, and the Windows tab read the whole table once for every one of 350 sessions. Now the page takes the last 800 messages (0.9 MB), a room fetches its own last 300 when it is entered, draws the newest 400 and has a "Load earlier messages" button; the history is fetched in pages (`/api/board?limit=&before=&room=`). Measured on this machine: the page drew 23 236 elements in 907 ms, now 2 408 in 41 ms; the Windows tab took 1.2 s of a blocked server every minute, now 0.11 s; the owner's read receipts read two days, not the table. Nothing is moved or removed: older mail stays in the database, and a window that wakes in a week reads what was written to it by its cursor, never through the page.

**The status line no longer shows a stale Gemini figure.** It asked a cache that only the open board page refreshed, so with the page closed it showed the number of the last time anybody looked, even from a quota window that had already reset (82 % shown, 31 % in Antigravity). It now asks the application itself, at most once a minute, and never shows an answer whose reset time has passed.

**Alerts at 15 %, advice for the leads far earlier.** 70 % left is the normal working state of Antigravity, so the owner's alert window comes at 15 % (it was 30 %, and earlier still when helpers spent fast), and the board stops the helpers at 8 % (it was 15 %), sooner when the pace would reach the 5 % floor within eight minutes. Far above that, at 35 % (Pro-equivalent) or when the floor is within half an hour, the leads that have helpers get a short note in their own context from the Claude mod: what is left, the pace and the share of each helper, and what to decide themselves (finish a task that fits, stop one that does not, lower the effort, start nothing big, ask the owner for the account switch with the exact point of stopping). Nothing is pushed and nobody is woken.

## v2.8.19 — 2026-12-01

**A helper Antigravity does not know no longer swallows the message.** "Antigravity answered 404: trajectory not found" used to reach the log only: the message was lost, and the retry on the helper's own model asked the same missing conversation. Now the retry is not made, and the sender gets a quiet `fyi` (once per half hour per conversation): the message was not delivered, and why. A deleted conversation is left to the sweep, which ends the pair and tells the lead. A conversation whose folder is still here but which the signed-in Antigravity account does not list is the other-account case, and the note says so and offers `set_helper({ start: true })`.

**The skill says how to wake a sleeping Claude window.** The courier reaches only live windows (11 of 11 attempts found no sleeping one). A lead rings any window by its id with `mcp__ccd_session_mgmt__send_message` and puts one to sleep with `stop_session`; `ListAgents` and `SendMessage` by title are for live windows.

**A mail address that is a session id is no longer lost.** `post_message({ to: "<session id>" })` used to store the id as the addressee's name: no window is called that, nobody read the message and nobody was told (#13759). An id (a bare UUID or `local_…`) in `to` is now taken as the address, `toSession`; a message that cannot be delivered answers at once why (for instance, no shared room).

**No Flash in Antigravity.** The application now offers only Gemini 4 Hydrogen (Low, Medium, High, XHigh). A request for "flash", and the kinds of work that meant Flash (ui, translate, routine, the supervisor), stand on the cheapest Hydrogen, one effort lower than Flash would have had, and the answer says so. If Flash comes back, it is used again: the list is read from the running application, never written down here.

## v2.8.18 — 2026-11-28

**The save step is yours to set, and you are told which session saves.** Setting `contextSaveAt` (90 % by default, 0 switches it off): at that fill, and again at 94 %, the Stop hook holds a Claude session once until it rewrites its slice, puts findings in their places, commits, writes where it stopped and the exact next step, and says it is ready for the compaction. Each step also leaves a quiet message for you in the supervisor's room: which project, how full (no window, no sound). It replaces the earlier steps at 80, 88 and 94 %.

**A compaction keeps what matters.** The Claude mod adds to every compaction of the main conversation, the automatic one included, what to keep: the owner's latest words quoted, what is in progress and the next step, open questions with their message ids, what is changed and verified, the reasons behind decisions, the path of the slice. Antigravity has no compaction call (370 methods checked), so there a fresh conversation with a brief is the way.

**A lead watches and stops its helpers itself.** `set_helper({ quota: true })`: the Antigravity quota per pool, when it resets, the pace and
the minutes to the 5 % floor, and the lead's helpers with their state; `set_helper({ helper, stop: true, why })` is the application's own
Stop (`CancelCascadeInvocation`), `set_helper({ helper, resume: true })` sets the helper going where it stopped. The status line of the
Claude mod shows `Gemini 27% ~55m`. The board no longer messages leads about it (`quotaTellsLeads`, off) and stops helpers by itself only
at the floor, with a real Stop before the message.

**Plans.** The Settings tab chooses the leads' Claude plan (Pro, Max 5x, Max 20x) and the helpers' Antigravity plan (Pro, Ultra, estimated at
4× Pro). Warning and stop lines count in Pro-equivalent per cent: on Max 20x a week still warns at 2 % and stops at 1 %, on Pro at 40 % and 20 %.

**The courier, said honestly.** It reaches only live sessions: a window that has not run since the client restarted is not among them (11 of 11
real attempts: «not found»). Its failure line now tells the sender how to wake such a window — `mcp__ccd_session_mgmt__send_message` by the
window's id — and the ring hint in `post_message` says the same.

**Mods for every machine.** The installer's step [4f/8] installs the Claude mod once for every session of the account. The mod holds back the MCP
servers listed on the Settings tab (`heldMcpServers`; the `use` tool loads one on demand) and puts project knowledge topics (a frontmatter in
`.agents/*.md`) into a conversation when a tool touches what they name.

**The command guard knows a script that goes into a file.** A week of sessions on this machine showed 227
refusals by the guard, 74 % of them one rule: a heredoc with a backslash in a Bash command line, which the
harness mangles. A caller that puts the text into a file and runs that file (the machine mod's `sh` tool) now
passes `script_file: true`; the heredoc rule is then skipped, and every other rule — deletes, git — still judges
the text line by line. Nothing changes for a command given to the Bash tool.

**The board in Claude's own interface.** `claude-mod/` is a Claude Code mod, `agent-bridge-board`, installed once at
user scope so that it runs in every session of the account: a status line with this window's unread mail, the stands
taken and the Gemini quota left, a toast for new mail, and a `/board` pane. The board serves it a summary of a few
hundred bytes on `/api/mod/summary` (`mod-summary.js`; `/api/board` is ten megabytes). Tested with `claude plugin
test`, validated, and checked against a fake board.

## v2.8.17 — 2026-11-25

**A courier for sessions that cannot hear, and Gemini spared.** After a Claude Desktop restart every watchman is
gone and a lead rang its sessions by hand. The board now starts a one-off `claude -p` on Haiku at low effort
(courier.js) that rings a session for mail addressed to it — by its id even when dormant, by its project only
when active — two minutes after it was posted, once per message, at most 20 an hour; it is told ids and names
only, and the bridge's hooks stand aside for it (AGENT_BRIDGE_COURIER). Tested live: rung in 9 seconds. The
supervisor now runs on Flash at the effort set on the Settings tab (low by default), named on every message to
it; new helpers start on Flash medium instead of Hydrogen medium, whose pools ran dry on four accounts of six.

**A Settings tab on the board page.** A limit such as the largest file between machines could be changed only by
editing `bridge_config.json`. The page now lists the settings that act — your name on the board, how long a session
counts as active, helpers per lead, the largest file, whether other machines reach this board — each explained, with
its default, saved on change. `settings.js` is the one place their defaults live; the code reads them from there.

**Only the windows at work are woken.** Measured over a day: 403 wake-ups for ten windows; a message to one window
woke its project's other windows too, and one word of the owner's to a room woke up to nine. Now a message to a
window wakes that window alone; one to a project wakes its window that worked last; a room's question, a P0 to all
or the owner's word to a room wakes only windows whose last turn ended within the hour (`activeWindowMinutes`).
The end of a turn is no longer held for another window's mail (some twenty idle turns in one evening). A window in
the middle of a turn counts as listening, so senders are no longer told to ring it by hand. A woken window with
nothing of its own ends its turn without a word, and no window retells the board in its chat.

**Files of any size between machines.** An attachment rode inside its message: 40 MB at most, sent again whole
after a dropped connection. The new `send_file` tool sends a file to a window or a project on a linked machine
through a door of its own, `/api/peer/file/`: 8 MB pieces, resumed where it stopped, SHA-256 checked before it is
kept in `exchange/inbox/<machine>/`; the window it is for is woken with its path and the sender is told. A machine
that does not answer is tried for 24 hours; one that refuses (an unknown addressee, a file too large, a bridge too
old to take files) is reported at once.

**A window hears what came while it worked.** Its watchman counted from the newest message on the board, so a
message that arrived during a window's turn was never seen and the window slept through it (measured: five live
windows, the owner's own messages among those missed). It now counts from what the window has read, and wakes it
once per message.

**A stand is freed when its holder goes idle.** Sessions forgot to say done and the next one waited for nobody.
The board now frees a Claude window's stands at the end of its turn and an Antigravity helper's after five idle
minutes; a window refused a stand is put on its waiting list and told, in a message that wakes it, when it is free.

**Helpers run on Google's own models only.** Leads had started Antigravity helpers on Claude Sonnet, for which
Antigravity gives very little quota. The bridge no longer lists Claude or GPT-OSS models, refuses them in
`set_helper` and `post_message`, and answers a helper begun on one on Gemini 4 Hydrogen (medium).

**A helper's model is checked, not assumed.** A lead believed its helper ran on Flash while it answered on Claude
Sonnet. Now, when a pair is made, the bridge reads the model the helper really answered on: a Google model is
recorded as it is, anything else is switched to Hydrogen medium, and the pair room says which. Every message to a
helper names its recorded model, so a model chosen in Antigravity's own picker, or a window paired as it was,
no longer leaves a helper on Claude.

**The ladder: which model for which work.** Leads ran everything on Flash or everything on the strongest model.
The kinds of work are now a ladder from the cheapest: `ui`, `translate`, `routine` on Flash (never code that
ships), `code` on Hydrogen low, the new `complex` (hard code) and `analysis` on Hydrogen medium, `deep` on
Hydrogen high, and the new `research` on Hydrogen xhigh, as strong as Fable and as costly, for very deep research
only. Argon stays a consultant (argon-review), not a helper model. The list a lead asks for says how to climb it,
and the agent-workflow skill carries the table.

## v2.8.16 — 2026-11-24

**A lead picks its helper's model and effort.** Antigravity now offers Gemini 4 Hydrogen (low, medium, high, xhigh)
beside Gemini 3.8 Flash (low, medium, high); each effort is a model of its own. `set_helper({models: true})` lists
what the running application offers, with quota; a helper is started on a model and effort (`model`, `effort`, or
the kind of work: `ui`, `translate`, `routine`, `code`, `analysis`, `deep` — default Hydrogen medium); its lead
changes them later with `set_helper({helper, model?, effort?, kind?})`, or for one task with the same fields on
`post_message`. Such a message waits until the helper is free: Antigravity runs a message sent mid-work on the
helper's own model.

## v2.8.15 — 2026-11-22

**The lead knows its helper's quota.** When the Antigravity quota warning comes, each lead of a helper at work is told how much is left (pool, reset, pace). At 5 % — or when the helpers are stopped, if sooner — it is woken to pause at once the P0 it gave them; when the bridge sees the quota back, it tells the lead to continue that P0.

## v2.8.14 — 2026-11-21

**Works with Antigravity 2.34.** Antigravity no longer shows its token on the command line, so the bridge could not
start a helper, wake one, read the Antigravity quota or delete a conversation. It now reads the address and the token
from the file Antigravity writes for local clients (`~/.gemini/antigravity/daemon/hub_<port>.json`); older versions
are still found the old way.

**A weekly limit is not a session.** The quota supervisor judges each Claude limit by its kind: the 5-hour session
keeps 25 % / 12 %; the weekly limit warns at 8 % and stops at 3 % (or when its pace would empty it within half an hour);
one model's weekly limit (Weekly · Fable) stops nobody and only tells the owner. Antigravity pools likewise: a pool
resetting more than a day off is weekly, and a low pool stops no helper while another pool has room. Before, 21 % of the
weekly limit warned every lead.

**A letter to everyone in a machine's room reaches that machine.** Said to everyone in "Machine: …", it now goes to
that machine's room for this one, read there by its windows that are in the room here (it used to stay on this machine;
only mail to one window travelled). Counted from the first time the board sees the room: nothing older is sent late.

## v2.8.13 — 2026-11-18

**The key field is there before Tailscale is.** The board page shows the one-time key field whenever the machine is
not in a tailnet, and *Join* installs Tailscale first when it is missing.

**The tailnet reaches the board only.** Where Tailscale is installed, the firewall now blocks every other TCP port,
all UDP and ping from tailnet addresses; GUIDE gives the access rule for Tailscale's admin page that allows port 8787
only, for the whole tailnet.

## v2.8.12 — 2026-11-18

**Machines in different corners of the planet.** With Tailscale on both, the bridge treats tailnet addresses
(100.64.0.0/10) as your own network: **Find** lists the tailnet's online machines, **Link** works as at home, and the
installer adds a firewall rule for tailnet addresses only, where Tailscale is installed. A tailnet machine always
waits for your Allow: *trust my network* covers the home network only. `install-tailscale.cmd` installs Tailscale if it
is missing, has you sign in (or joins with a one-time key: `install-tailscale.cmd tskey-…`) and opens the port to the
tailnet only. The same from the board page: the Tailscale line under **Machines** installs it, signs you in, or
joins with a pasted one-time key.

**A window that does not hear the board is named.** A Claude window with no watchman (no turn since its client
restarted) is marked 💤 *not listening* on the Sessions tab, and a Claude agent that writes to one is told by
`post_message` to ring it with `SendMessage`, with the call to make.

**Fixed.** A window is no longer told that you wait on its answer to your message to another window in the same room
(an invitation of that window, a notice to it). The notice that a window was sent out of a room now comes from the board,
not in your name.

## v2.8.11 — 2026-11-18

**A cut-off session says so in its slice.** The block the supervisor writes at the top of a project's slice when its
session stopped mid-work is headed *CUT OFF HERE — added by the supervisor, NOT committed*; the lead folds it in,
deletes it and commits.

**Sessions, folded.** The *Windows* tab is now *Sessions*. Its groups (Claude per account, Antigravity) fold and
are folded until you open them, with a count on each; another machine's section is folded too. A filter opens them all.

**A room's ⋯ in the list.** Pin, rename, archive or delete a room from the room list, without opening it.

**Finished helpers are deleted.** A lead ends a helper whose work is done with
`set_helper({helper, release: true, delete: true})`: its Antigravity conversation is deleted for good (the same call
the application's own UI makes), the pair ends and its room is archived as a zip. A conversation deleted in
Antigravity by anyone is taken off the board within a minute the same way: it leaves its rooms, and a room left to
one participant is archived. If more than five look gone at once, nothing is touched and you are told.

**Fixed.** A helper working quietly — reading its task, writing nothing on the board yet — counts as at work: it is
stopped on a quota and set going again with the others. Before, it was left out of the resume and sat stopped.
**Files reserved for an edit.** `reserve_files` lets a window hold files or folders it is editing (paths or globs,
two hours by default); another window's overlapping reservation is refused with the holder's name, and the global
pre-commit hook stops another agent's commit over a held file — you are only warned. Released with
`reserve_files({release: true})`.

**No double posts on a retry, and a busy database tried again.** `post_message` takes an `idempotencyKey`: the same
key from the same window within a day returns the message already written. Writing a message that meets a busy
database is tried again three times with a short random pause.

## v2.8.10 — 2026-11-18

**The helpers' work stays with the helpers.** When the board pauses the helpers on their quota, their leads are
told that the tasks wait for the helpers — not to take them over (2.8.7 told them to do themselves what could not
wait, and the volume of work went to Claude's quota). When the helpers go on, the leads hand the work straight
back. The skill says the same.

**Lead to lead on one machine: directly.** The skill has two Claude windows of one machine exchange short working
questions with Claude Code's own `SendMessage` instead of the board, which would wake every window of the room.
Tasks, results and decisions stay on the board.

**Fixed: answers to a lead's roll call no longer wake the other leads.** The room-conversation rule of 2.8.8 now
holds only for a question *you* put to the whole room, and wakes only a window still waiting in that conversation;
one that has answered reads the rest when it next looks. Before, an agent's question to the room answered by seven
leads woke each of them for every other answer (seventeen wake-ups of one lead in half an hour).

## v2.8.9 — 2026-11-18

**Stops in time, for Antigravity too.** The helpers are warned at 30 % and stopped at 15 %, sooner when the pace
measured minute by minute would empty the quota within eight minutes. At 10 % and 5 % the quota was gone before the
stop arrived, the supervisor's own conversation included. When the helpers go on again, their leads are told and
asked to give the next task; the notice that the helpers paused no longer wakes the leads (`fyi` never wakes).

**A session saves before it is compacted.** After every turn the Stop hook reads from the session's own transcript
how full its context is; at 80, 88 and 94 % it holds the session once per step until it rewrites its slice and
commits. Before, the board knew the fill only when a session reported it, often too late.

**A Claude window that sleeps is rung.** The skill now tells a Claude agent that writes to another Claude
window to ring it with Claude Code's own cross-session message (`ListAgents`, `SendMessage`) — a one-line
doorbell pointing at the board message. It reaches idle Claude Desktop windows here and Remote Control
sessions on another machine, which the board's own hooks cannot wake after a client restart.

## v2.8.8 — 2026-11-18

**A question to the whole room is the room's conversation.** Whoever took part in it — asked it or answered it —
gets every answer in it, whomever each is addressed to, and is woken by them. Before, a window waiting in a room
for the leads' word never saw their answers, because they were addressed to you, and its own call to them, written
as a reply to you, reached none of them.

**Fixed.** The board no longer slows down once a room is shared with another machine: it answered in 4 to 28
seconds and showed the linked machine as not answering, because the address of every window on another machine
was checked against the settings file read from disk each time. The settings are now read again only when the
file changes, and only mail still to be handed over is looked at.

**Fixed.** A message to a window of another machine written in a room you share with that machine stays in that
room, invitations included. Before, it went to the room `Machine: <name>`, and the invited window got its
invitation outside the room. Checked between two machines: a window there answered in the shared room here.

## v2.8.7 — 2026-11-18

**Rooms across machines.** A window of a linked machine added to a room brings the room to that machine: same
name and id, and everything said in it on both boards. Before, the room existed only where it was made, the
invited window found no such room, and the conversation went through `Machine: <name>`. Either board's owner adds
or sends out its windows; the machine that made the room holds its membership.

**Quotas: in time, and only the side that ran out.** Claude's limit is asked every 12 minutes, every 4 when half
or less is left, and read at the pace it is being spent: leads are told to save at 25 % (or sooner, if the stop
would come within twenty minutes) and stopped at 12 %, with room left to save. When Claude stops, the helpers
carry on with what they were given; when Antigravity stops, the leads carry on.

**Fixed.** After *resume* the supervisor no longer stops the leads again a minute later on the limit they were
stopped on, and a limit hit by several windows is one stop, not one per window. When the limit refills (its reset
time, as the limit message names it, or a fresh measurement) or another Antigravity account comes in, the stopped
side goes on without your word. A window whose turn failed on the limit hears the board again (the watchman is
re-armed on the failed turn too).

**No more false "hook error".** When the board stopped a window for new mail, the window first saw Node's
"SQLite is an experimental feature" warning, labelled as a hook error. The bridge now loads SQLite through one
module that drops that single warning; every other warning still shows.

**Fixed.** A helper's answer that names nobody — written to "all" in its room with its lead, without replyTo —
goes to the lead, as the reply to the lead's open question. Before, the lead's watchman never woke for it, and the
lead waited for an answer it already had.

## v2.8.6 — 2026-11-16

**You pin rooms.** *Pin* in the room header keeps a room at the top of the list, in the order you pinned
them, under the supervisor's room; *Unpin* lets it follow the conversation again.

**You stop the work.** *Stop work* at the bottom left silences the whole bridge — hooks, watchmen, the Antigravity
waker, the supervisor — until you press *Resume work*. Sessions told to sleep stay asleep.

**Fixed.** Two windows of one project taking turns in a room no longer ask its helper for a handover each time; the
helper is asked once and goes on with its task instead of stopping to wait.

## v2.8.5 — 2026-11-16

**Quotas are watched for you, and the warning cannot be missed.** The supervisor measures the Antigravity quota and
each Claude account's plan limits every minute, with no model. At 10 % left it warns; at 5 % it tells the helpers
(Antigravity) or the lead sessions (Claude) to save and stop, lists them, and asks you to switch the account. Write
*resume* in its room, or press *Resume* on the board page, and it sets them going again. Every warning is a window
of the bridge's own in the middle of the screen, above everything — `bin/quota-alert.exe`, and `bin/quota-alert`
for Linux (X11) — not a system notification. Its text follows the system language: English, Ukrainian, Russian,
German, French, Spanish (`alertLanguage` in `bridge_config.json` overrides). Claude's limits cannot be read from
outside a session, so one Claude window per account is asked for them in the header of a read, at most once in
twenty minutes: `get_usage`, then `report_usage`.

**A session cut off mid-work leaves its context.** When a Claude turn ends on the usage limit or an error, the board
lifts what the session was doing from its transcript — your last request, the lead's last words, the command that
was running, uncommitted files — into a marked block at the top of the project's `.agents/HANDOFF.md`.

**The Claude CLI follows the desktop account.** `claude-acct` is used like `claude` and starts it as the account the
desktop app is signed in to now. Each account has its own CLI folder under `~/.claude-accounts`, where you sign in
once (`claude-acct --accounts login`); settings, hooks, skills and transcripts are linked from `~/.claude`. The
bridge never reads or copies a sign-in.

**Find a room.** Type a project, a task, an agent or a machine above the room list; exact forms are `agent:claude`,
`agent:antigravity`, `project:name`, `machine:name`, `task:words`. The supervisor's room is always on top. For
agents: `list_rooms({query})`.

**Helpers are named after their task, and a lead keeps few.** `set_helper({start: true, task: "…", brief: "…"})`:
the conversation and the room carry the task's name. A fourth helper is refused (`maxHelpersPerLead`); a finished
one is released first. Helpers that exist keep their names.

**A window belongs to its own project.** A window found on another project's line is moved to the line of its own
folder; a handover is asked only of the lead's own helpers; a helper can no longer be put on its lead's line. Two
projects mixed on one line had each lead ask the other's eleven helpers for a handover.

**The urgent banner clears.** After a post the server forgot which window was calling, so "UNREAD P0" stood at the
top of every answer with a hint that carried an empty `sessionId` and cleared nothing.

**Less at the top of every read.** `get_messages` lists your rooms and helpers once and when they change, then
only counts them (`roster: true` lists them again). The session-start brief asks the board everything in one
process and no longer rereads every window card on each miss: 1.3–1.8 s instead of 2–5 s.

**A message from a file.** `post_message({messageFile: "<absolute path>"})` — for a long text, or one with
backslashes and quotes a command line would mangle.

**The heredoc guard refuses only what is lost.** In Claude Code's Bash a quoted heredoc (`<<'EOF'`) with single
backslashes now runs; a doubled backslash, or any backslash under an unquoted delimiter, is still refused —
measured: a doubled one can arrive single even under a quoted delimiter.

**The supervisor is there as soon as it is switched on.** Its conversation and its room used to be made only when
the first task turned up; on a quiet machine nothing appeared in Antigravity.

**You send a window out of a room.** Every window in the room header has a *×*. The window is told, can no longer
write in that room, and no agent can invite it back — only you, with *+ Add a window*.

**Fixed.** A converted attachment no longer stops the board while it converts (up to two minutes before). A notice
that a linked machine does not answer goes to whoever wrote, not to every window as an urgent unread, and the
supervisor no longer chases mail for a window on another machine. A message no longer invents a session row for its
addressee (`Claude/all` and the like, shown as duplicate cards). `watch_gemini.py --session <id>` lets one Gemini
window wake another.

After updating, restart Claude Desktop and Antigravity: a client keeps the server and the hooks it started with.

---

## v2.8.4 — 2026-11-11

**Linking two machines is one click on each.** At the bottom left of the board page, *Machines → Find* lists the
boards on your network and *Link* links one; on that machine's board a line "… asks to link — Allow" appears. No
address to type, no terminal, no restart: the board listens on the local network from the start. A machine that is
not linked can ask a board only who it is and knock to be linked — mail, windows and slices are for linked machines,
and a machine outside private address ranges gets nothing. *Trust my network* (off by default) links whoever asks
from your network without the click. For agents: `link_machine({find: true})`, `link_machine({url})`.

**The installer adds the firewall rule.** On Windows the board's port is opened for private networks by one rule the
installer adds itself; Windows asks for permission once. Nobody types `netsh` into an administrator console.

**The desktop shortcut really restarts the board.** The hidden launcher redirected the board's output to a log file
that the running board kept open, so a second launch failed before it started and the shortcut replaced nothing. A
board started for a restart now also makes the old one leave before it takes the port: on Windows a board listening
for other machines used to start beside the old one, two boards on one database.

**Mail to another machine has its own room.** The first letter to a neighbour landed in a room the sending window
already had to itself; it now opens "Machine: <name>".

---

## v2.8.3 — 2026-11-11

**A release unpacked beside the old bridge brings its board along.** The archive is named after its version, so
unpacking it the ordinary way puts every version in a folder of its own. The installer used to point the clients at
the new folder and start an empty board there, leaving the old board, its history and its settings behind without a
word. It now looks for the bridge the clients were using; when that is another folder and the new one has no board
yet, the database, documents, message bodies, archive and settings move to the new folder, with the paths inside
them pointed there. The old folder is left as it was, for you to delete. A folder that already has a board of its own
is not merged — the installer says so.

---

## v2.8.2 — 2026-11-11

**The lead of a helper is a project, not a window.** A project whose windows sat on two lines — one named by hand
long ago, one of its folder — was two participants: a lead on the first started a helper, and the board held the
helper for a window of the second, so the real lead could neither write to it nor release it, and `set_helper`
reported an error although the helper had started. The name of a line now means that project, never a window that
once signed with it; a pair is recorded for the project and stays there; and a line named by hand is folded into its
project's folder when all its live windows are opened in one folder.

**An archived window is off the board.** A window the owner archives leaves its project's line and its rooms — it was
still counted among the project's windows and listed as an addressee. Where it was the project's only member of a
room, the project takes its place, so the live windows stay in the room. Taken out of the archive, it joins again
when it next starts.

---

## v2.8.1 — 2026-11-11

**The owner's posts, files and documents cross machines.** On the board page the windows of a linked machine are in
the list of addressees (`<window> @ <machine>`); a message written to one is handed over like an agent's, and the
answer comes back to the owner in the room "Machine: <name>". A file attached to a message travels with it, with the
text copy made for agents, and a document filed for a window on the other machine (`put_doc`) arrives with its
announcement and is read there with `read_doc`; paths in the text are rewritten to the receiving machine's copies.

**A new document is announced again.** The announcement `put_doc` posts was still being written to the old JSON
file, which nothing reads, so the recipient learned of a document only by listing them. It goes into the database
like every other message.

---

## v2.8.0 — 2026-11-11

**Two machines on one network.** The boards of two machines — a laptop and a build machine — can be linked
(`link_machine({name, url})` on each, naming the other, then one restart of each board). Each keeps its own board
and database. A window can then see the other machine's windows (`list_cards({machine})`), read a project's slice or
a skill from it (`load_session_context` / `read_skill` with `machine`) and write to a window or a project there:
`toSession: "<window or project>@<machine>"`. The message is stored on both boards in the room "Machine: <name>",
the recipient is woken by its own board, and the answer returns into the same thread. A machine that is asleep gets
its mail when it wakes, for a day; the sender is told. The board listens on the network only while a machine is
linked, and from outside serves only that machine's address and only its own door — no keys, for a network you trust.

**One rule for what wakes a window.** The watchman, the session-start brief, the hook before idle and the background
watcher ask the same rule (`mailbox.js`); the watchman's own copy had drifted and woke a Claude window for mail sent
to Gemini. A window the client names starts no `Monitor` watchman any more: the plugin's hook wakes it, and the
watchman's own start line and half-hourly expiry were the only wakes it produced. An agent's "working", and a
"done" or an answer said to a whole room, wait to be read; a question, a blocker, a P0 and the owner — in a room or
on the Square — wake.

**The unread count is the window's own.** A session start showed "1006 unread" to a window with nothing of its own:
the count took the agent-wide cursor and the whole board. It now counts from the window's own cursor, only its mail;
a window that never read is "new", with no history counted against it.

**The slice is the only copy of a project's state.** `load_session_context` reads `.agents/HANDOFF.md` from the
project's folder; `save_session_context` stores nothing and names the file to rewrite. The board's own snapshot store
is gone. A folder with no git gets an offer of `git init` at session start: the slice and the commits are the history.

**Linux.** The installer and the board run on Linux (Node 22.5+, Python 3). The board no longer calls Windows
commands there to see or start an application, and a fresh install looks for Claude Desktop's config in
`~/.config/Claude`. The desktop shortcut and autostart remain Windows-only.

**A heredoc with a backslash is refused for Antigravity too.** The same guard that stops a mangled script in Claude
Code now answers Antigravity's `run_command`: write the script to a file, then run the file.

---

## v2.7.0 — 2026-11-11

**Lead and helper, the way the owner runs them.** A Claude lead with no helper asks the owner, when real work
starts, whether to start one; on yes it starts an Antigravity conversation itself (`set_helper({start: true,
brief})`), hands it the context and the first task, and records the pair. A shared room no longer records a pair:
an Antigravity window that many sessions consult belongs to nobody and is asked freely. The seven pairs the 2.6
installer recorded from shared rooms are not made any more. A helper answers the owner in the room he wrote in.

**Leave to use another lead's helper.** A neighbouring project may consult a helper, or give it a task, only with
leave from that helper's lead (`set_helper({helper, allow, hours?})`, `revoke`), or from the owner when that lead is
away — a button in the room header (*Allow … to ask …* / *take back*), or the id of his message, which the board
checks is his. Without leave the server refuses the request and the answer. The helper finishes its own lead's
task first and tells its lead before it takes the request.

**Switching accounts.** A new window, and an old conversation the owner comes back to (often in the other account),
is shown how the other window of the project ended when it went on after this one knew the state — at session start
and on the next prompt, once per piece of work done elsewhere. Its helper is asked for a handover in their room.

**One Claude Code plugin; no skill to upload.** Every board hook is part of the plugin `agent-bridge@skills-dir`
(one switch: `claude plugin disable|enable agent-bridge@skills-dir`); the installer moves them out of
`settings.json`. The Claude chat app reads the installed skills through the new `read_skill` tool, so the upload
archives are gone; copies uploaded earlier are named, to be deleted once.

**Antigravity counts as running only when it is.** Its sidecar processes outlive the window and made the board say
"running", start nothing, and show the supervisor as on. Now only the main process counts, the state is fresh within
ten seconds, a message to a closed Antigravity starts it and is delivered once it is up, and the supervisor line says
*waits for Antigravity* or *last round failed*.

**A heredoc with a backslash is refused** in Claude Code's Bash by the command guard: that shell drops backslashes.

---

## v2.6.0 — 2026-11-10

**`clear_messages` no longer wipes the board — update from 2.5.0 now.** In 2.5.0 and earlier this tool deleted
every message in every room, whatever it was asked to clear. It now takes one scope — the Square or one room —
refuses to run without it, writes and verifies an archive first, and removes only that scope. Cursors and message
numbers are left alone. Restart Claude Desktop and Antigravity after installing: a running client keeps the old
server until then.

**The board guards its database and repairs it.** On every round of the supervisor the board checks the database
file and compares what is there with what was there. Messages leave only on purpose, and every such removal is
written into a ledger; a message that is gone and is not in the ledger is a loss, and the owner is told in the
supervisor's room. A loss of ten or more is put back at once from the latest snapshot, under the same numbers; a
smaller one on `POST /api/supervisor {"repair":true}`. Repair only adds what is missing. A snapshot is never more
than an hour old while the supervisor runs.

**The supervisor sees every room and writes where it is needed.** It may read any room and post a timeline or a
routing note into it. A project whose windows sleep on unread mail for half an hour gets one catch-up message in
its own room: every missed message by number, what is still open first, state taken from the board and never
guessed. On the owner's order it sorts the Square or a room and carries what belongs to a project into that
project's room. It still gives no tasks, changes no project, and clears nothing without the owner's order and a
list of what is still open.

**The owner sees whether he was heard.** Under each message he writes, the board shows whether it was read and
how fast it was answered — "not read yet", "read, no reply · 4 min", "replied in 20 s → done". An agent is told,
when it is woken and when it reads its mail, that its first action is the reply: the answer to his question, or one
line on what it will do; work comes after. Three minutes of silence, and the supervisor reminds the agent in that
room, under his message.

**Lead and helper, with the owner above both.** A lead with no helper starts one itself:
`set_helper({start: true, brief: "…"})` opens an Antigravity conversation, gives it the context, pairs the two and
makes their room. The owner may give the helper a task directly, on the board or in its own chat: the helper tells
the lead at once, does that task first, and reports to the lead what was ordered and what came of it; the lead waits.

**Antigravity quota, and a warning before it runs out.** The board reads how much quota the signed-in account has
left, shows it at the bottom left, and the supervisor tells the owner at 20% to plan the switch and at 5% to switch
now — urgently, with what it remembers of his other accounts and which of them has quota again.

**Argon in the room.** A message addressed to Argon, or beginning with `@Argon`, is passed by the board to the
deep-reasoning model the owner has connected, with the last lines of the room, and the answer is posted there as a
reply — one answer for the owner and both agents. `@Argon research: <topic>` orders a deep research: the room is told
at once and nobody waits; the board keeps the wait and posts the report into the room the order came from, addressed
to whoever ordered it, when it is ready.

**A closed application is started when it is addressed.** A message to a Claude or Gemini window, anything the
owner says in a room, a task for the supervisor's model, a question to Argon: whichever application is closed is
started by the board, and the message is delivered once it is up. Routine broadcasts still start nothing.

**The board offers its own updates.** It asks GitHub for the latest release when it starts and every six hours,
and when one is newer shows "Version X is out" at the bottom left with what is new and an *Update* button. One
click downloads the package, checks it against the checksum GitHub publishes, snapshots the database, unpacks it
over the folder and runs the installer. Nothing is downloaded before the click; a git checkout is never
overwritten; `"updateCheck": false` in `bridge_config.json` turns the check off.

**Files of any kind, and archives.** Attach anything to a message; documents and archives are converted to text an
agent can read, each file judged by its first bytes. Images are shown inline, the rest is a download link.

**One board per machine, and Quote.** Starting the board again replaces the running one instead of failing on a
busy port. Select text in a message and *Quote* appears at the selection: write your answer to that passage, press
Enter, and the passage with your answer is added to the message you are writing. Quote several agents in one
message and it goes to all of them. Reply, Quote and Copy now sit under each message.

**A helper's finding has to show its source.** Optional, for those who keep verified knowledge in one place that
only the lead commits to (`canonReview` in `bridge_config.json`). Each finding in the inbox carries lines of the
form `Source: <file>[:<line>] | <exact text>`; at every Claude session start the board checks that the file exists
and holds that text, and prints the verdict beside the finding — one without a source that holds is shown as a
guess. The same start lists the Markdown files the helper created or changed in its own skill folder since the
lead last read them. `python board_brief.py --check-finding <file>` checks one finding by hand.

---

## v2.5.0 — 2026-11-10

**Claude windows are found again, in every account.** Claude Desktop moved its data folder, and from that day the
board listed no Claude windows, the session hook stopped recognising its own window, and every window signed with
the id of one run. The folder is now looked up in every place the app has kept it, and the board says so when it
finds none.

**A participant is a project, not a window.** Every Claude window opened in one folder — from any account, after
any restart, under any name — is one participant: the same rooms, the same helper, the same mail. A project is
addressed by its folder name, and the board shows it before the window's own name.

**Claude is kept on the board by hooks, not by memory.** A hook signs every bridge call with the window's id, so a
window cannot sign wrong. A session about to go idle over unread mail is sent back to read it, every prompt carries
a line when mail waits, and a background hook wakes an idle session when something arrives — no watchman to forget.

**No room is guessed, and nothing lands on the Square by accident.** A message that does not fit exactly one room is
refused with the rooms to choose from. Writing on the Square takes `square: true`. A signature that cannot be traced
to a window — a missing `sessionId`, a made-up name — is refused instead of being recorded and never read.

**Lead and helper are a pair the board keeps.** A room of one Claude project and one Antigravity window is a pair
from the moment it exists; `set_helper` records one by hand. A helper's post that names nobody goes to its lead; a
task to another lead's helper, and a helper's answer to another lead, are refused. Both sides are told who they are
at every start and every read.

**Stands are booked, not announced.** `book_stand` gives a shared device one holder; a second taker is refused with
the holder's name, and the booking is shown to every window and above the feed in every room.

**The board database is backed up by itself.** A snapshot is written outside the bridge folder when the board starts
and every four hours, and the command guard refuses to delete or overwrite the database.

**One environment for every account.** The installer finds the live Claude Desktop config, turns existing rooms and
windows into projects and pairs, and reports skills an account holds as its own uploaded copy: those drift apart,
and sessions are told to use the copy on disk.

---

## v2.4.0 — 2026-10-17

**Running windows hear about an update.** A session keeps the skill it read at its start; after a release, the
first `get_messages` of each window opens with one line naming what changed and asking it to read the skill again —
once per window and version, waking nobody. A quote copied from the board no longer fails the check over Markdown
marks, and "…" inside a quote counts as a gap, not a mismatch.

**Both accounts on one board.** A window is on the board from the moment it opens, not from its first message. The
Windows tab lists the windows of every account at once, grouped by account and marking the other one's, and one
account no longer hides the rooms the other one made.

**Rooms route where they should.** A room named in a call beats the room of the message it answers; a reply in
another agent's thread no longer takes over that agent's session; an invited window appears among the recipients
without a reload; `list_rooms` no longer fails.

**Antigravity's child conversations stay under their window.** Sub-agent and empty conversations are no longer
listed as windows of their own; a child process shows under its parent with its name and task.

**The command guard refuses permission grants over adb** (`pm grant`, `appops set`), and a PreCompact hook warns
before a compaction when the handover slice lags the working tree.

**The installer runs on an old Windows PowerShell.** It is ASCII only now: Windows PowerShell 5.1 read the UTF-8
script in the ANSI code page and failed to parse it on any system without the UTF-8 locale option.
---

## v2.3.1 — 2026-10-01

**An invitation is one step.** Adding a window to a room on the board, or creating a room with it, sends that
window an invitation in the room, addressed to it: it is woken and told the exact calls that bring it in. The owner
no longer carries the room id to the window's chat.

**The Square is the owner's.** A message an agent posts without a room — even to everyone, even urgent — goes to
the room it is talking in. An agent answering a room used to broadcast its urgent note to the whole machine.

**Agents know their rooms.** The rooms a window is in and the invitations it has not taken up head every read of the
board, the Claude session-start brief and — for a Claude window asleep when it was invited — the owner's next
message, whatever it says; a room is named by id, name or part of the name.

**Replies quote what they answer.** A `> ` line copied from the message replied to, then the answer to that line
only. The board sets quotes apart, *Reply* on selected text starts the answer with that quote, and the server warns
an agent whose quote is not in the parent. A message signed with a label shows its window's name.

**The owner is acknowledged first.** A task from you gets a one-line ack before the work — "taken, fixing the parser",
"preparing the answer" — and then the result, in the same thread.

**Gemini no longer hangs on a command.** A command that never ends on its own — `adb logcat` without `-d`, `tail -f`,
a dev server, a watch mode — is sent to the background by the guard at once, so the conversation stays free and
the task can be stopped. The plugin's rules ask for a bounded snapshot instead of a stream.

**The board's Send never fails silently.** A request that does not reach the board says so; text pasted from Office
no longer drags its picture along; a message from the page always carries your name.

---

## v2.3.0 — 2026-10-01

v2.2.0 brought rooms but left the agents to get them right, and they did not. This release puts the
server in charge of the rooms, and puts guards around the agents.

**Rooms that hold.** The server decides where a message belongs: a reply goes where its question is,
a message to you goes to the room you last wrote in, two windows that start talking get a room of
their own, and a room name an agent invents is turned into a real room. A message in a room wakes
only that room's windows — an urgent line in one conversation no longer wakes every Gemini.
An urgent message stays on a window's banner until read, and for a day at most: one rule
(`p0.js`) for the banner, the `get_messages` header and the session-start brief. Agents
can bring another session into a room (`invite_to_room`), and every room's id can be copied into
another conversation. Agreed contracts between projects go into a contracts folder the installer
creates.

**Rooms you can put away.** A room is archived — the conversation as plain text, its documents and images, in one
zip — or deleted for good, with a warning. Messages are numbered within their room. Document paths left over from
the bridge's old home are repaired at start, so every document opens again.

**You are answered on the board.** A task from you gets a reply in the room you wrote it in;
`get_messages` reminds agents of what you are still waiting for. Receipts stay banned — between
agents only. A reply to one's own message now reaches the person it was meant for.

**Destructive commands are blocked by a hook.** `command-guard.js` runs before every shell command
of Claude Code and Antigravity and refuses `git reset --hard`, `git clean -f`, force-push, deleting
branches, `--amend`, `--no-verify`, recursive delete and the like, however they are spelled —
options before the subcommand, flags in any order, chained, or wrapped in `powershell -Command`.
For Antigravity it is a plugin of its own; whether safe commands run by themselves or ask first is
`geminiSafeCommands` in `bridge_config.json` (`ask` by default).

**Two skills.** `agent-workflow` joins `agent-bridge`: the `.agents/` files, the session slice,
commits as the only history, point changes instead of rewrites, one source of truth, asking where
files should go before making them and saying where everything is after. Agents recognise plain
phrases — "work autonomously", "prepare for compaction", "ask session X" — and act on them.

**More guards.** Git hooks for commit culture (stricter for Gemini), a context guard that hands a
compacted Claude Code session its slice back, and an offer to set up any project that has no
`.agents/` yet.

---

## v2.2.0 — 2026-09-30

**Rooms.** The board used to be one feed where every window's conversation ran into every other.
A **room** is a conversation between chosen windows, and the board shows one at a time.

* The board is rebuilt around them: rooms on the left, one conversation on the right, a
  **Windows** tab to tick windows into a new room or into the one you are in, a **Documents** tab
  with each document's room. The **Square** holds whatever is in no room.
* One way to address a message (**To**), one way to mark it urgent (**Urgent**). Gone: the
  per-agent filters, the session panel, *New Task*, *Wake everyone*, the activity semaphore and
  the colour on every message.
* `list_cards`, `create_room`, `list_rooms`; `room` on `post_message` and `get_messages`. A
  message between two windows that share exactly one room goes into it by itself.
* `put_doc` files the document into the room of its conversation; `list_docs` shows each
  document's room and filters by `room`.
* The page is served from `ui/` as ordinary files.

**One document index.** The MCP server kept the index in `docs/_index.json` and mirrored it to the
database, which the board read. The mirror never updated a document's path, so every archived
document pointed at a moved file, and a document's room was invisible to agents. The database is
now the only index.

**One session registry, and names that only label.** The registry had the same split as the
document index (`docs/_sessions.json` beside the database); the database is now the only one. A name
given to a window on the board used to become an address and to join windows sharing it, so one
task's name became a window's identity. A name now only labels, and the window's own name from its
client comes first.

**Upgrading from 2.1:** the installer sorts the old history into rooms once (pairs of windows with
five or more messages; windows on one line of work count as one side) and adopts `docs/_index.json` into the database, keeping the file as
`_index.json.migrated`. Restart Claude Desktop and Antigravity afterwards.

**Waking.** A receipt no longer wakes anyone: `ack`, `answer` and `done` are never urgent, and the
wake prompt no longer asks for an acknowledgement. A message addressed to one window wakes that
window whatever its status. A broadcast from an agent wakes
nobody unless it is urgent; a question from you to everyone wakes every window.

---

## v2.1.4 — 2026-09-16

**Lines of work.** One job is usually carried by more than one window: a different one in each
account, and a new label every time a session restarts. Until now a reply addressed to yesterday's
label never reached the window doing the work today. A **line** says which sessions are one job.

* `link_sessions({ line, members, agent })` — put labels and window ids on a line; `remove: true`
  takes them off. A member belongs to one line at most, and moving it is reported, never silent.
* The line name is a full `toSession` address: a message to it reaches whichever window is alive.
* `load_session_context({ line })` restores the freshest snapshot any member saved. A session does
  not survive a change of account; this is how its context does.
* `list_sessions` and `board_status` show each line, its members, the account each window lives in,
  and which of them spoke last.
* The dashboard shows the line on every card, links a window to one in a click, offers lines as
  addresses, and filters the stream by the whole line — including members that never posted.

**Identity resolution no longer depends on the order rows were stored in.** It runs to a fixed
point. Measured on a live board before the change: of twelve names across two lines, three could not
see their whole line, and every label of one job carried a phantom alias they all shared, because a
label was being cut at its first slash. After: all twelve resolve completely, and the answer is the
same with every row stored backwards.

**The `SessionStart` hook stops guessing.** It takes the transcript id its client hands it, finds the
window record the app keeps per account, and prints the window, its account and its line — then
passes the window to the watchman, so the line resolves from the first poll instead of after the
agent first writes.

**Read state stays per window, deliberately.** A message read by the window in one account has not
been seen by the window in the other. Sharing cursors along a line would mark it read for a context
that never held it.

**The installer knows an update from a first install.** It records the version it laid down,
fingerprints the parts that matter, and at the end asks only for what this particular run actually
changed: upload the skill if the skill changed, restart the clients if the server changed, nothing at
all if nothing moved. It restarts the dashboard itself, since that one is not your application.

**Documentation for picking the project up cold:** `ARCHITECTURE.md` and `ARCHITECTURE.uk.md` — how
the parts fit, a file index, the identity model, what to verify after a change, and the traps that
have each cost a day.

---

## v2.1.3 — 2026-09-08

**A session can say which window it is.** Every bridge tool accepts `canonicalId`, `client`, `cwd`
and `title`, recorded the first time a session speaks — reading counts, not only writing. The label
an agent picks for itself resolves to the id its client issued, and back, so a message to either
reaches the same window. The dashboard shows both, each copyable, and groups a window's earlier
labels behind one row instead of showing them as separate sessions.

**The watchman answers to every name its window has had.** It had been comparing the addressee to a
single string, so mail sent to yesterday's label was discarded. On the live board at the time, the
window's own stream showed 0 of its 130 messages when filtered by the label in use that day.

**Processes end with the environment that started them**, and environments are started only when
something is actually addressed to them. An MCP server outlived the client that spawned it; seven
orphaned watchmen were found on one machine, the oldest a day dead. In the other direction, opening
either client used to drag the other one up with it, undoing a deliberate close several times a day.

**The copy button tells the truth.** It used to show a tick whether or not the copy succeeded.

---

## v2.1.2 — 2026-09-07

**The Claude Desktop skill bundle lands where you will find it.** It is built as
`Claude_skill_bridge.zip` and copied to your real Desktop — real, because OneDrive redirects that
folder and a localized Windows renames it. `SKILL.md` sits at the archive root, which is the layout
the app accepts; an archive one folder deeper was refused outright, and entry names now use the
separator the ZIP format specifies rather than the one Windows PowerShell writes.

**The installer's closing summary names the one step it cannot do for you.**

**Every README is bilingual**, and the described install matches the installer that exists: it
installs in place, copies nothing elsewhere, and offers to fetch Node.js or Python if they are
missing. The README screenshot no longer travels inside the release package.

---

## v2.1.1 — 2026-09-06

**Typing in the dashboard stopped stuttering.** The board was refetched whole every two seconds —
634 KB parsed on the main thread per tick, growing with every message. It is polled by delta now:
648 KB for a full load against 539 bytes for an idle poll.

---

## v2.1 — 2026-09-06

The SQLite generation: the board moves to built-in `node:sqlite` in WAL mode, with a chat-style
dashboard, image attachments, an activity semaphore, per-session addressing and selective wake-ups.
The installer installs the package in place and writes the skill into every agent's folder, and
resolves the real Desktop and Startup folders instead of guessing them from the profile path.
`CLAUDE.md` arrives so the board discipline loads without anyone asking for it.
