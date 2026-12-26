---
name: agent-workflow
description: "How to work on a project so that nothing is lost and no tokens are wasted: working in big finished pieces instead of small hesitant steps, building and testing in batches, the owner's queue so no request is lost, the team lead and project sessions, the .agents/ files and what goes in each, the session slice (HANDOFF.md) that survives compaction and account switches, commits as the only history, context economy, one source of truth. Use at the start of every session in a project, before a long autonomous stretch, at every milestone (commit, install, decision), when the context is filling up, and whenever a project's notes look like a pile."
---

# Working on a project

Two things matter: **get real work done in big, finished pieces**, and **never lose it**. The
context is wiped by compaction, a window reset, an account switch: whatever is not on disk is lost.
So the state of the work lives in the project's files, and those files stay small, because every
session pays to read them.

The user's own instructions win. Where the project has none, work like this. Where it has a pile
of notes (a WORKLOG, a CLAUDE.md grown into a diary, notes in five places), propose moving it into
the layout below and do it once the user agrees.

**The first time you work in a project without `.agents/`**, offer in a line or two to set it up by
this skill; do it after they agree. If they decline, leave an empty `.no-agent-workflow` in the
project root so nobody asks again.

## Rhythm: big steps, few interruptions

The user hands over a task to have it done, not to supervise each move.

- **Take the whole task.** Read what you need, make a plan, and carry it through to a working,
  verified result in one go. Do not stop after each file to report, ask or commit.
- **Ask only what you cannot decide.** Before starting, ask once, and only about what the task,
  the project or a sensible default does not answer: a real choice of approach, something
  irreversible, a missing fact. Take the obvious default for everything else and say which.
  Questions that come up midway go under ❓ in the slice; carry on with what does not depend on them.
- **Build and test in batches.** Write the whole feature or screen first. Then build once, take the
  emulator or the stand once, go through everything, and list every defect you find. Fix them
  together, then make one more pass. Never a build, an emulator run and a set of screenshots per
  small change (a colour, a margin, one button): that loop burns hours and quota and moves nothing.
  One screenshot per screen per pass, not one per variant. The only reason to stop a pass early is a
  crash that blocks the rest of it.
- **Verify at the end of the piece**, not after every edit, including what sits next to the change.
- **Commit per finished, verified piece of work** (a feature, a fix, a coherent refactor), not per
  micro-step. Split a commit only where its parts might need to be reverted separately.
- **Record at milestones**, not continuously: the slice after a commit, before a long autonomous
  stretch, before compaction or an account switch.
- **Stay on the task.** Something off-topic you notice (a second copy of a rule, an old bug) goes
  into the queue or `DEBT.md` in one line; fix it now only if your task cannot be done right
  without it.

## The owner's queue: nothing the user asked for is lost

People think out of order: mid-task the user brings up a new idea, then returns to an old one.
Agents fix on the current task and let the rest fall out of the context, where after a few
compactions it fades to nothing. A request the user made is not a passing remark; it stays until it
is done or the user drops it.

- **One queue per project.** Where the project has `.agents/ledger/` (the sidekick mod), the queue
  is the ledger: `ledger_add` with kind `todo` and the user's words in `quote`, `ledger_close` when
  done; the mod shows it, oldest first, in every request. Elsewhere it is `.agents/TODO.md`. Never
  both: two lists drift apart.
- **Write it down at once.** Every task, request or idea the user states, even in passing and in
  the middle of other work, goes into the queue before you go on: in the user's words, with the
  date and a priority. Confirm in one line ("added to the queue, #3") and carry on with the task
  at hand. A request for another project goes into that project's queue, or to the team lead.
- **Order is kept, not recency.** New work is placed by priority, never on top just because it is
  newest. An item leaves the queue only when it is done (deleted, with its commit) or the user drops
  it; never because it went quiet.
- **Come back to it.** At session start, after a compaction and after finishing each piece of work,
  look at the queue and take the next item in order. When the user switches topic mid-task, finish
  or park the current piece (⏳ in the slice with the exact next step), queue the new one, and
  return to the old one afterwards.
- **Report against the queue**: which items moved, which are next, which wait for the user.

## A team: the team lead and the project sessions

When several sessions work for the user at once, one is the **team lead** and the others are
**project sessions**, each owning its project. The user expects general control from the lead and
real work from the sessions, not a lead that holds everyone's breath.

**The team lead**
- Keeps the **roadmap** (`.agents/ROADMAP.md` in its own project): the user's goals, the milestones
  of each project and their order, plus the team-wide queue of the user's requests. It follows
  that order and does not let current noise bury older items: every day the oldest open items are
  checked, and anything that nobody has started is assigned or raised with the user.
- **Hands out big pieces**: a whole feature, screen or milestone with its acceptance, not a button.
  Then it leaves the session to do it.
- **Does not do the sessions' work.** It does not collect their logs, research for them, debug their
  code or click through their UI. A session that needs something does it itself or with its helper;
  the lead's time goes to the roadmap, decisions, review and the user.
- **Remembers**: decisions made with the user, what was agreed with each session, what is due.
  These live in its files (roadmap, queue, slice), not in its context.
- Checks on sessions at milestones or once a day (done / next / blocked), not after every step.
- **Does not relay.** A session reports its result to the user itself; the lead does not retell it
  to the user, nor the user's words to a session that can read them on the board. It marks the item
  in the roadmap and moves on.
- Coordination needs no top effort: run the team lead on medium and the working sessions on high.

**A project session**
- Owns its project: works through its whole assigned plan by itself, in one long turn, and decides
  what lies inside its project without asking. A turn that ends after one piece leaves the session
  asleep until someone wakes it.
- Does its own routine (logs, research, UI runs) itself or with its own helper, never through the
  lead.
- Reports at milestones only, once and straight to the user (the lead reads it on the board): a
  plan done, a blocker, a decision only the lead or the user can make. Never after each button.
- Never sits idle waiting for an answer: it carries on with what does not depend on it, or takes
  the next item from its own queue.

## When the user says…

**"Write this down" · "an idea for later" · "don't forget"**: into the queue at once (above), one
line of confirmation, back to the task at hand.

Recognise the intent, in any language.

**"Work autonomously" · "I'm stepping away" · "finish it yourself"**: rewrite the slice (goal,
plan, next step, decisions already made, quoting the user), commit what is verified, make sure the
board watchman runs if you use the board. Then work through the plan without stopping to ask what
the slice already decides; a commit and a fresh slice after each finished piece. Leave to the user
anything irreversible or outward-facing (push, release, delete, send) unless they authorised exactly
that. When done, the slice says what was done, what was verified, and what waits for them.

**"Prepare for compaction" · "save the state" · "I'm switching accounts" · "closing this window"**:
rewrite the slice, commit, re-arm the board watchman; say it is ready in one line.

**"Refresh the slice" · "write the handoff"**: rewrite `.agents/HANDOFF.md` by the rules below.

**"Set up the project" · "tidy up the notes"**: the `.agents/` layout below; move scattered notes
into it, do not copy them.

**"Remember this" · "this is a rule"**: a project rule goes into `AGENTS.md`; a fact about the
user or a hard-won lesson into memory; the state of the work into the slice.

## Where files go

- **A project is its folder.** What you make for it stays inside it: never next to where an input
  happened to lie, in Downloads, on another drive or on the device under test.
- **Work outside a project** (unpacking someone's APK, a one-off tool): unless the user said where,
  use the sandbox `{{SANDBOX_DIR}}`, one folder per task named by date and task
  (`2026-10-01-dialer-autocall`): `input/` a copy of what you were given, `work/`, `tools/`, `out/`
  the result, `NOTES.md` how it was built.
- **One working copy.** No `_v2`, `_final`, `_fixed` siblings; for more than a step or two,
  `git init` the work folder: commits are the versions.
- **Every project is a git repository** (owner, 11.11.2026). In a folder that is not one, offer
  `git init` (with a `.gitignore` for build output and secrets) first.
- **When you finish, say where everything is:** the result's full path, what changed, how to install
  or check it; where tools and intermediates are and roughly how big; what you cleaned up. A result
  the user has to search for was not delivered.

## `.agents/`: one purpose per file

| file | what is in it | read | size |
|---|---|---|---|
| `AGENTS.md` | stable rules: what the project is, build / install / verify, bans, dependencies on other projects, where things live | every session (imported) | ≤ 8 KB |
| `HANDOFF.md` | **the slice**: date and who; branch, commit, what is deployed; ✅ done but not committed; ⏳ in progress with the exact next step; 📋 next few items; ❓ questions for the user | every session (imported) | ≤ 4 KB |
| `TODO.md` | the owner's queue (unless the project has `ledger/`, then the ledger is): every request and idea, dated, by priority; finished items are deleted | at session start, after compaction, after each piece | — |
| `ROADMAP.md` | team lead only: the user's goals, each project's milestones and their order | when planning or assigning | — |
| `DEBT.md` | known defects and unfinished work: symptom, where, why postponed | when touching that code | — |
| `<TOPIC>.md` + `INDEX.md` | project knowledge by topic | through the index only | — |
| `DECISIONS.md` | why a rule exists, when that is worth keeping | rarely | — |

`CLAUDE.md` (or the client's equivalent) imports `AGENTS.md` and `HANDOFF.md` plus whatever is
specific to one client. Each rule lives in one file only. `AGENTS.md` holds no history and no
status: one line per rule in force.

**The slice** exists once, in the project, never copied to the board or to memory. It is rewritten,
never appended to; a ✅ line disappears with its commit. It is a handover, not a diary: nothing git
already says, no logs or measurements, no rules from `AGENTS.md`. It is in English, because it is
read at every session start.

## Commits are the notes

No WORKLOG: git is the history.

- Subject `area: what was done`; the body says **what** changed and **why**, and how it was
  verified where that is not obvious. A few lines, not a form.
- No `--amend`; no `fix`, `wip` or `update` as the whole message.
- Experiments go on a working branch, not straight into `main`.
- A rejected commit means fixing the message or the content, never bypassing a hook.

## Writing code

The program is a living organism: a change in one place is felt everywhere that place is used.

**Write less.** Before writing anything, stop at the first rung that holds:
1. Does this need to exist at all?
2. Is it already in this codebase? Reuse it.
3. Does the standard library, the platform or an installed dependency do it?
4. Only then: the minimum code that works. No unrequested abstractions; deletion over addition.

**Change it right.**
- Read the real file before editing it, not your memory of it: another session may have changed it.
- Before changing a function, flag or field, find its uses across the project and make the change
  work for all of them. Trace a bug from the source of the data to what the user sees.
- Point changes only: keep the file's formatting, comments and style. Never regenerate a file from
  memory; it silently drops the edge cases nobody remembers.
- If a line looks odd and you cannot tell why it is there, find out before removing it.
- **One source of truth**: every state, rule or decision has one canonical place, and everyone else
  calls it. No local patches, hardcoded values or one-off database writes that fix a symptom.
- Do not disable or stub out something another session built and that works, to get past your
  problem.
- Keep files to what one reader can hold; pull reusable blocks into their own modules.

**Never minimal about:** input validation at trust boundaries, error handling that prevents data
loss, security, anything explicitly requested.

**Check it.** Build, run, look at it on the real target; say plainly what you could not verify. A
syntax check is not a check of behaviour. Test the way the user runs it: no permissions forced from
a shell, no test-only shortcuts that hide what the user will hit. When deleting something, grep for
its traces and update the docs in the same piece of work. Stage only your own work.

**Hard limits:**
- Anything that destroys data for good (dropping a table, a broad `DELETE`, removing storage,
  cloud resources or keys): tell the user what will be lost and wait for an explicit yes.
- No destructive git: no `reset --hard`, `clean`, `checkout -- .`, `stash` to get clean, no
  force-push. Restore one file with `git restore <file>`.
- Do not delete the user's data to make room or tidy up: move or rename it, and say where.

**Findings.** Write a hard-won finding down at the end of the piece of work, in its one canonical
place (a topic file, `DEBT.md`, memory), before a compaction can take it. Where it matters, mark
how it is known: 🔬 read in code, 📻 measured, 🧩 inferred, ❓ unverified.

## Context economy

- Do not read what you do not need: `AGENTS.md` and `HANDOFF.md` arrive by import; other files only
  when the task touches them.
- Search for the symbol, then read the region you need. Keep big output out of the context: filter
  logs with a script, write long artifacts to a file and pass the path.
- Prefer one wide command over several narrow ones; do not re-read what is already in context.
- Write a non-trivial patch to a file and run it rather than inlining it in a shell command.
- Rules agents read are best in English (other scripts cost up to twice the tokens). What only the
  user reads (the queue, the debt list, commit messages) is in the user's language.
- Memory holds facts that outlive the task (who the user is, what was learned the hard way), never
  the state of the work: that is the slice's job.

## Working with a helper agent

A helper is a cheaper agent in another window (Gemini in Antigravity) paired with you on the board.
The user is above both; you, the lead, keep design, review, decisions and the talk with the user.

- **When to have one.** When the work is big enough to split (a large port, research across a
  firmware tree, a long test campaign), offer once: "Shall I start a helper for <task>?" Do not
  stop small or medium work to ask; do it yourself. With a helper, hand it whole, independent
  chunks (research, ports, translations, tests, device measurements), not single lines.
- **Starting.** `set_helper({ start: true, task: "<task name>", brief: "…" })` opens the
  conversation and the room. The brief is the whole handover: project and folder, the state in
  short, the task with its base commit and acceptance, what not to touch. If the user names a
  window instead: `set_helper({ helper: "<id>" })`. If starting fails, say so and carry on alone.
- **Naming and count.** A helper is named after its task, never "helper 2". Give a new task to a
  helper you already have before starting another; the board refuses a fourth. When its task is
  merged, release it with `set_helper({ helper: "<id>", release: true })` and tell the user its
  conversation can be closed.
- **Choose its model by the work: the ladder** (owner, 26.12.2026). Cheapest rung that fits first:

  | kind | model | for |
  |---|---|---|
  | `ui` | Helium low | tapping a screen, a known command, copying files |
  | `translate` | Helium low | translation |
  | `routine` | Helium low | logs, searches, renames by a known recipe; no code that ships |
  | `code` | Helium medium | code by a clear spec: a known change, a pattern already in the project |
  | `complex` | Helium medium | hard code: a new mechanism, threads, native/smali patches |
  | `analysis` | Helium medium | reading code or firmware, finding a cause |
  | `deep` | Helium high | a subsystem, a protocol, a long investigation |
  | `research` | Helium xhigh | very deep research, when `deep` fell short |

  - Helium takes the place of Sonnet: from medium up its code is no worse than Sonnet's on high effort. Code that ships starts
    at medium, never on low.
  - One rung up only after a wrong or shallow result, and back down once the hard part is done.
  - High and xhigh take a written reason (`why`): what the lower rung got wrong, or why this work needs it.
  - Hydrogen runs only when you name it (`model: "hydrogen"`), after Helium on the same effort fell short: on its highest it
    empties a pool in a few requests.
  - A family Antigravity does not offer now is stood in for by the next one (Flash by Helium, Helium by the cheapest
    Hydrogen), and the answer says so.

  Start with `kind` or `model` + `effort`; change a helper you have with
  `set_helper({ helper, model?, effort?, kind? })`, or one task only with `post_message` `kind` / `effort`.
  Google's own models only, never Claude or GPT-OSS in Antigravity: their quota there is very small. The
  pair room says which model the helper really runs on; trust that line, and change the model only through
  set_helper.
- **A task names** the base commit, what to change and what not to touch, the acceptance (build,
  tests, what to show on the device), and "research only" when no code is wanted.
- **Review before merging** the helper's branch: point changes only (check `git diff --stat` for
  line-ending churn), no second source of truth, no swallowed errors, no private text in logs.
  Return it with concrete fixes. The helper never edits your slice.
- **One room per lead and helper; every message in it, in English** both ways. Quote the user's
  own words as they were said.
- **The user may task the helper directly.** The helper tells its lead in their room at once,
  before starting ("Task from the owner, taken first: <quoted>. Your task <which> is paused."),
  does it, then reports what changed (files, commits, what is on the device) and resumes. The lead
  waits: it does not hand the paused task elsewhere or touch the files the user's task touches
  until the report is in.
- **Other leads.** A helper takes tasks from its own lead, the user, and a lead given leave
  (`set_helper({ helper, allow: "<project>" })`, or by the user, recorded with
  `approval: <message id>`). It finishes its own lead's task first, tells its lead, and answers in
  the room it was asked in.
- **The project, not the window, is the participant.** Window ids and names change with every
  restart; never key anything to them. A helper that does not know its lead asks the user.
- **Shared devices are booked**: `book_stand` before an install or test run, `done` after; the
  lead gives an explicit "go". "Agreed" is not "started": ask who, on which branch, and when.
- **Research for yourself** can go to another session or room instead of filling your context.

## Between projects

Agreements between applications live in the shared contracts folder (see the `agent-bridge`
skill), never copied into one project's notes. Every project's `AGENTS.md` has a "Dependencies"
section: who it depends on, who depends on it, which contracts.
