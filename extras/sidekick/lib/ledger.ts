import type { EngineInterface } from 'claude-code'

import { toolFile } from './paths'

// A session's memory: one JSON-lines ledger per project, at <project>/.agents/ledger/LEDGER.jsonl, and a second file INBOX.jsonl beside it where a
// secretary (a scheduled job of your own, if you run one) may leave CANDIDATES that the session accepts or rejects. "Owner" in the texts below is
// the person the session works for. The file is the project's; the tools exist only in a project that has the ledger folder, so a session
// without one pays nothing for them. What rides in the context is short on purpose (full lines once grew a session's context from 30 to 48 %):
// a line of 170 characters, an entry shown once, at most three matches, nothing at all on a quiet day.

export const KINDS = ['decision', 'todo', 'next', 'event', 'fact', 'result', 'promise', 'ask', 'device', 'defect', 'idea', 'reminder'] as const
export type Kind = (typeof KINDS)[number]
// 'open' is WORK still to do; 'kept' is a RECORD in force (a decision, fact, result, event, device or idea): it is searched and matched, never
// counted as work. Until 13.12.2026 every record was 'open', and the head lead's ledger showed 4182 «open» items, 1519 of them plain records
// (owner: «the number of open questions frightens me»). 'done' and 'superseded' close either.
export type Status = 'open' | 'kept' | 'done' | 'superseded'
export const RECORD_KINDS: readonly Kind[] = ['decision', 'fact', 'result', 'event', 'device', 'idea']
export const statusFor = (kind: string): Status => ((RECORD_KINDS as readonly string[]).includes(kind) ? 'kept' : 'open')
export type Entry = {
  id: number
  at: string
  kind: Kind
  keys: string[]
  text: string
  quote?: string
  ref?: string
  due?: string
  status: Status
  closed_at?: string
  how?: string
}
// A candidate of kind 'close' does not become an entry: accepting it closes the open entry `closes` (done, how = its text).
export type Candidate = { id: number; at: string; kind: Kind | 'close'; keys: string[]; text: string; ref?: string; quote?: string; due?: string; closes?: number }

export const DIR = '.agents/ledger'

// ── pure parts ──────────────────────────────────────────────────────────────────────────────

export function parseLines<T>(raw: string): T[] {
  const out: T[] = []
  for (const line of String(raw).split('\n')) {
    const t = line.trim()
    if (!t) continue
    try { out.push(JSON.parse(t) as T) } catch { /* a broken line is skipped, never fatal */ }
  }

  return out
}

export const toLines = (list: readonly unknown[]): string => list.map(x => JSON.stringify(x)).join('\n') + '\n'

// The clock the ledger is written in: one fixed clock (UTC+1, labelled CET), so entries written on any machine order the same and "today" is one day.
export function stamp(d: Date): string {
  return new Date(d.getTime() + 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' CET'
}

// Filler words in English and Ukrainian: not worth matching on (functional data, not prose).
const STOP = new Set(
  ('the and for that this with from have what when will your into are was not but you they them ' +
    '\u0442\u0430\u043c \u0442\u0443\u0442 \u0442\u0430\u043a \u0449\u043e \u044f\u043a \u0430\u043b\u0435 \u0430\u0431\u043e \u0449\u043e\u0431 \u0434\u043b\u044f \u043f\u0440\u043e \u043f\u0440\u0438 ' +
    '\u0446\u0435\u0439 \u0446\u044f \u0446\u0435 \u0446\u0456 \u0439\u043e\u0433\u043e \u0457\u0457 \u0432\u043e\u043d\u0430 \u0432\u043e\u043d\u043e \u0432\u043e\u043d\u0438 \u043c\u0435\u043d\u0456 \u0442\u043e\u0431\u0456 \u0442\u0435\u0431\u0435 \u043c\u0435\u043d\u0435 ' +
    '\u0449\u0435 \u0432\u0436\u0435 \u0442\u0440\u0435\u0431\u0430 \u043c\u043e\u0436\u043d\u0430 \u0431\u0443\u0434\u0435 \u0431\u0443\u043b\u043e \u0457\u0445 \u043d\u0430\u0441 \u0432\u0430\u0441 \u043d\u0430\u0448 \u0432\u0430\u0448 ' +
    '\u044f\u043a\u0438\u0439 \u044f\u043a\u0430 \u044f\u043a\u0435 \u044f\u043a\u0456 \u0442\u0430\u043a\u043e\u0436 \u0442\u043e\u043c\u0443 \u044f\u043a\u0449\u043e \u043a\u043e\u043b\u0438 \u0442\u043e\u0434\u0456 \u043f\u0440\u043e\u0441\u0442\u043e').split(' '),
)

export function stems(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_.-]{3,}/gu) ?? []
  const set = new Set<string>()
  for (const w of words) if (!STOP.has(w)) set.add(w.slice(0, 6))

  return [...set]
}

export function score(e: Pick<Entry, 'text' | 'quote' | 'keys' | 'ref'>, qs: readonly string[]): number {
  if (qs.length === 0) return 0
  const hay = stems([e.text, e.quote ?? '', (e.keys ?? []).join(' '), e.ref ?? ''].join(' '))
  const keyStems = new Set(stems((e.keys ?? []).join(' ')))
  let s = 0
  for (const q of qs) {
    if (keyStems.has(q)) s += 3
    else if (hay.includes(q)) s += 1
  }

  return s
}

export function line(e: Entry): string {
  const st = e.status === 'open' || e.status === 'kept' ? '' : ` [${e.status}${e.how ? ': ' + e.how : ''}]`
  const due = e.due ? ` (due ${e.due})` : ''

  return `#${e.id} ${e.kind} ${e.at}${st}${due} — ${e.text}${e.quote ? ` (owner: «${e.quote}»)` : ''}${e.ref ? ` -> ${e.ref}` : ''}`
}

// An answer's form: the whole entry when it is short, else its first `max` characters; the id is the way to the rest (ledger_find id).
// The words of the entry come before how it was closed, so a long closing note never pushes them out.
export function cutLine(e: Entry, max = 400): string {
  const whole = `#${e.id} ${e.kind} ${e.at}${e.status === 'open' || e.status === 'kept' ? '' : ` [${e.status}]`}${e.due ? ` (due ${e.due})` : ''} — ${e.text}` +
    `${e.quote ? ` (owner: «${e.quote}»)` : ''}${e.ref ? ` -> ${e.ref}` : ''}${e.how ? ` [how: ${e.how}]` : ''}`

  return whole.length > max ? `${whole.slice(0, max - 1)}…` : whole
}

// The short form that rides in the context on its own; the full entry is one ledger_find away.
export function brief(e: Pick<Entry, 'id' | 'kind' | 'text' | 'status'>, max = 170): string {
  const st = e.status === 'open' || e.status === 'kept' ? '' : ` [${e.status}]`
  const own = e.text.replace(/\s+/g, ' ')
  const t = own.length > max ? own.slice(0, max - 1) + '…' : own

  return `#${e.id} ${e.kind}${st} — ${t}`
}

export function find(list: readonly Entry[], q: string, o: { kind?: string; status?: string; limit?: number; minScore?: number; overdueAt?: string } = {}): Entry[] {
  const qs = stems(q)
  const min = o.minScore ?? 1

  return list
    .filter(e => (!o.kind || e.kind === o.kind) && (!o.status || e.status === o.status))
    .filter(e => !o.overdueAt || (e.status === 'open' && !!e.due && e.due < o.overdueAt))
    .map(e => ({ e, s: q ? score(e, qs) : 1 }))
    .filter(x => x.s >= min)
    .sort((a, b) => b.s - a.s || b.e.id - a.e.id)
    .slice(0, o.limit ?? 12)
    .map(x => x.e)
}

// What a person's message touches in the ledger, for the note beside it (27.12.2026: with every match on one key word, five entries rode with
// nearly every message). A match counts by how rare its words are in this ledger: two of its words among the entry's KEYS (what the
// entry is about; a rare word in the text is mostly chance), both of them held by few entries; a message of a few words matches nothing. The stems of an entry are kept: the list objects live as long as the file is unchanged.
const stemsOf = new WeakMap<object, { all: Set<string>; keys: Set<string> }>()
function entryStems(e: Entry): { all: Set<string>; keys: Set<string> } {
  let s = stemsOf.get(e)
  if (!s) stemsOf.set(e, s = { all: new Set(stems([e.text, e.quote ?? '', (e.keys ?? []).join(' '), e.ref ?? ''].join(' '))), keys: new Set(stems((e.keys ?? []).join(' '))) })

  return s
}
export const MIN_WORDS = 4
const RARE = 60
export function rareMatches(list: readonly Entry[], text: string, max = 3): Entry[] {
  const qs = stems(text)
  if (qs.length < MIN_WORDS || !list.length) return []
  const df = new Map<string, number>(qs.map(q => [q, 0]))
  for (const e of list) { const { keys } = entryStems(e); for (const q of qs) if (keys.has(q)) df.set(q, df.get(q)! + 1) }
  const rareAt = Math.max(5, Math.min(RARE, Math.floor(list.length / 100)))
  const weight = (q: string): number => Math.log((list.length + 1) / (df.get(q)! || 1))

  return list.map(e => {
    const { all, keys } = entryStems(e)
    const hit = qs.filter(q => keys.has(q))

    return { e, isReal: hit.filter(q => df.get(q)! <= rareAt).length >= 2, s: hit.reduce((n, q) => n + weight(q), 0) + qs.filter(q => all.has(q)).length / 10 }
  }).filter(x => x.isReal).sort((a, b) => b.s - a.s || b.e.id - a.e.id).slice(0, max).map(x => x.e)
}

export const nextId = (list: readonly { id: number }[]): number => list.reduce((m, x) => Math.max(m, x.id), 0) + 1

// Accept candidates: they become ledger entries (new ids, status open) and leave the inbox. Unknown ids are reported, nothing else changes.
export function accept(ledger: readonly Entry[], inbox: readonly Candidate[], ids: readonly number[], at: string): { ledger: Entry[]; inbox: Candidate[]; taken: Entry[]; missing: number[] } {
  const want = new Set(ids)
  const taken: Entry[] = []
  const out = ledger.slice()
  let id = nextId([...ledger, ...inbox]) // one numbering for both files
  for (const c of inbox) {
    if (!want.has(c.id)) continue
    if (c.kind === 'close') {
      const i = out.findIndex(e => e.id === c.closes && (e.status === 'open' || e.status === 'kept'))
      if (i < 0) continue
      const upd: Entry = { ...(out[i] as Entry), status: 'done', how: `${c.text}${c.ref ? ` (${c.ref})` : ''}`, closed_at: at }
      out[i] = upd
      taken.push(upd)
      continue
    }
    const e: Entry = { id: id++, at, kind: c.kind, keys: c.keys, text: c.text, ...(c.quote ? { quote: c.quote } : {}), ...(c.ref ? { ref: c.ref } : {}), ...(c.due ? { due: c.due } : {}), status: statusFor(c.kind) }
    out.push(e)
    taken.push(e)
  }
  const have = new Set(inbox.map(c => c.id))

  return { ledger: out, inbox: inbox.filter(c => !want.has(c.id)), taken, missing: ids.filter(i => !have.has(i)) }
}

export const reject = (inbox: readonly Candidate[], ids: readonly number[]): { inbox: Candidate[]; dropped: number } => {
  const want = new Set(ids)
  const keep = inbox.filter(c => !want.has(c.id))

  return { inbox: keep, dropped: inbox.length - keep.length }
}

// The one-time backfill catalogue (ref «backfill …», tools/backfill.js) can add thousands of entries: they stay searchable, but what rides in
// the context counts them only.
const isBackfill = (x: Pick<Entry, 'ref'>) => /^backfill /.test(x.ref ?? '')

// The owner's queue: what the owner asked for and is not done yet (open to-dos, and open decisions and ideas in his own words), OLDEST FIRST.
// One list for both sections (focus and ledger), so they never disagree. Until 10.12.2026 the ledger section showed the 30 NEWEST open items,
// the session's own promises and next steps mixed in, and the owner's decisions only for the current day: every compaction added a few
// promises, the owner's older requests were pushed out of view, and yesterday's orders vanished at midnight (owner: the tasks "fell into the
// context, turned into an echo and went out").
export function ownerQueue(ledger: readonly Entry[]): Entry[] {
  return ledger.filter(x => x.status === 'open' && !isBackfill(x) &&
    (x.kind === 'todo' || ((x.kind === 'decision' || x.kind === 'idea') && !!x.quote)))
}

// The session's own open steps: only the newest `next` is current (an older one was overtaken by it), and the newest promises.
export function ownSteps(ledger: readonly Entry[], promises = 5): { current?: Entry; promises: Entry[]; olderPromises: number } {
  const open = ledger.filter(x => x.status === 'open' && !isBackfill(x))
  const all = open.filter(x => x.kind === 'promise')

  return { current: open.filter(x => x.kind === 'next').slice(-1)[0], promises: all.slice(-promises), olderPromises: Math.max(0, all.length - promises) }
}

// What rides in the context of a session, every request (a section of the system prompt): the owner's queue in order, the session's current
// step and newest promises, what is overdue, today's events, and the inbox. Empty when there is nothing: a quiet day costs nothing.
export function section(ledger: readonly Entry[], inbox: readonly Candidate[], now: string, file: string): string {
  if (ledger.length === 0 && inbox.length === 0) return ''
  const today = now.slice(0, 10)
  const queue = ownerQueue(ledger)
  const shown = queue.slice(0, 25)
  const own = ownSteps(ledger)
  const openBackfill = ledger.filter(x => x.status === 'open' && isBackfill(x)).length
  const events = ledger.filter(x => x.kind === 'event' && x.at.startsWith(today)).slice(-15)
  const overdue = find(ledger, '', { overdueAt: now.slice(0, 16), limit: 10 })
  const parts = [
    `# Ledger (file ${file})`,
    'Search it (ledger_find) before asking the owner or a line anything, and before saying "unknown". Record every new owner request at once',
    '(ledger_add, kind todo, his words in quote); close what is finished (ledger_close). Lines are cut; the whole entry: ledger_find id=<number>.',
  ]
  if (shown.length) {
    parts.push(`## The owner's queue, oldest first (${queue.length} open): work through it in this order; new work never pushes these down`,
      ...shown.map(x => brief(x)))
    if (queue.length > shown.length) parts.push(`… and ${queue.length - shown.length} more: ledger_find status=open kind=todo`)
  }
  if (own.current || own.promises.length) {
    parts.push('## Your current step and newest promises', ...(own.current ? [brief(own.current)] : []), ...own.promises.map(x => brief(x)))
    if (own.olderPromises) parts.push(`(+ ${own.olderPromises} older open promises: close the ones that are done or no longer apply)`)
  }
  if (openBackfill) parts.push(`(+ ${openBackfill} open items from the backfill catalogue: ledger_find q="<topic>" status=open; BACKFILL_*.md in this ledger folder)`)
  if (overdue.length) parts.push('## OVERDUE', ...overdue.map(x => brief(x) + ` (due ${x.due})`))
  if (events.length) parts.push('## Events today', ...events.map(x => brief(x)))
  if (inbox.length) {
    // Unclaimed results and closings first: they are what gets lost; then the rest, newest first.
    const rank = (c: Candidate) => (/^UNCLAIMED/.test(c.text) ? 0 : c.kind === 'close' ? 1 : c.kind === 'ask' || c.kind === 'decision' ? 2 : 3)
    const shownIn = inbox.slice().sort((a, b) => rank(a) - rank(b) || b.id - a.id).slice(0, 8)
    parts.push(`## Inbox: ${inbox.length} candidate(s) from the secretary — deal with them now (ledger_accept / ledger_reject by id; ledger_inbox lists all)`,
      ...shownIn.map(c => (c.kind === 'close' ? `#${c.id} close #${c.closes} — ${c.text.slice(0, 120)}` : brief({ id: c.id, kind: c.kind as Kind, text: c.text, status: 'open' }, 140))))
    if (inbox.length > shownIn.length) parts.push(`… and ${inbox.length - shownIn.length} more`)
  }

  return parts.join('\n').slice(0, 7000)
}

// ── files ───────────────────────────────────────────────────────────────────────────────────

export type Where = { dir: string; ledger: string; inbox: string; archive: string }

// The archive (13.12.2026, owner: «4 MB does not fit in the context… turn this file into a catalogue»): LEDGER.jsonl keeps the open work and
// the last days; closed entries and older records move to archive/LEDGER_YYYY-MM.jsonl (by the month of `at`, tools/ledger-tidy.js). Search,
// matching and closing read both; the context section reads the live file only. Months are probed from FIRST_MONTH, so no directory listing.
export const FIRST_MONTH = '2026-11'
export function months(from: string, to: string): string[] {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number) as [number, number]
  const [ty, tm] = to.split('-').map(Number) as [number, number]
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++ } }

  return out
}
export const archiveFile = (where: Pick<Where, 'archive'>, month: string): string => `${where.archive}/LEDGER_${month}.jsonl`

// Which entries leave the live file: everything closed or kept that was written before `cutoff` ("YYYY-MM-DD"); open work always stays.
export function split(list: readonly Entry[], cutoff: string): { live: Entry[]; archived: Map<string, Entry[]> } {
  const live: Entry[] = []
  const archived = new Map<string, Entry[]>()
  for (const e of list) {
    if (e.status === 'open' || (e.at ?? '') >= cutoff) { live.push(e); continue }
    const m = (e.at ?? '').slice(0, 7) || FIRST_MONTH
    if (!archived.has(m)) archived.set(m, [])
    archived.get(m)!.push(e)
  }

  return { live, archived }
}

// The project's ledger folder, if it has one: the session's folder or up to three parents. A project starts a ledger by creating the folder.
export async function locate($: EngineInterface): Promise<Where | undefined> {
  let cwd = ''
  try { cwd = String(await $.session.cwd()).replace(/\\/g, '/').replace(/\/+$/, '') } catch { return undefined }
  let at = cwd
  // 13.12: a session that cd'ed deep into its tree (cod-ui at ui/src/main/java/cod/ui/impl, 7 levels) lost its ledger with a
  // 4-level walk; walk up to the drive root.
  for (let i = 0; i < 16 && at; i++) {
    const dir = `${at}/${DIR}`
    if (await $.fs.exists(dir)) return { dir, ledger: `${dir}/LEDGER.jsonl`, inbox: `${dir}/INBOX.jsonl`, archive: `${dir}/archive` }
    const up = at.replace(/\/[^/]*$/, '')
    if (up === at || !up.includes('/')) break
    at = up
  }

  return undefined
}

const cache = new Map<string, { mtime: number; size: number; list: unknown[] }>() // size -1: the file is not there

// 13.12.2026: the lead's ledger passed 4 MiB, $.fs.read refused it, the old read swallowed the refusal as an EMPTY file, and
// the next add wrote a ledger of one line (7094 entries gone from the working copy; restored from git). So: a file that exists is
// read whole, by ranges past the engine's 4 MiB cap, and a read that fails THROWS; and a ledger write that would shrink the file to
// under half is refused.
// 24.12.2026: it happened again (6388 entries became one): in one long session the file looked empty or missing, and both
// the reader and the shrink check believed it (twice that day; not reproduced in a fresh session, the cause is not proven). So: every write goes through tools/save.js (a temporary
// file, then a rename, under a lock), and a ledger is written only over the very file that was read; otherwise Changed is thrown and
// the tool starts over from a fresh read.
const CAP = 4 * 1024 * 1024 - 4096

export function utf8Bytes(s: string): number {
  let n = 0
  for (const ch of s) { const c = ch.codePointAt(0) ?? 0; n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4 }

  return n
}

async function readWhole($: EngineInterface, file: string, size: number): Promise<string> {
  if (size <= CAP) return await $.fs.read(file) as string
  let text = ''
  for (let off = 0; off < size;) {
    const part = await $.fs.read(file, { offset: off, length: Math.min(CAP, size - off) }) as string
    if (!part) break
    // Keep whole lines only: a range may cut a character at its far edge, which always lies after the last newline.
    const end = off + utf8Bytes(part) >= size ? part.length : part.lastIndexOf('\n') + 1
    if (end <= 0) throw new Error(`readList: a line longer than ${CAP} bytes in ${file}`)
    const whole = part.slice(0, end)
    text += whole
    off += utf8Bytes(whole)
  }

  return text
}

// Read a JSON-lines file, served from memory until it changes on disk (another account, a hand edit, the secretary).
// A missing file is an empty list; a file that is there but cannot be read is an error, never an empty list.
export async function readList<T>($: EngineInterface, file: string): Promise<T[]> {
  const st = await $.fs.stat(file).catch(() => undefined)
  if (!st) { cache.set(file, { mtime: 0, size: -1, list: [] }); return [] }
  const mtime = st.mtimeMs ?? 0
  const size = st.size ?? 0
  const hit = cache.get(file)
  if (hit && hit.mtime === mtime && hit.size === size) return hit.list as T[]
  const raw = await readWhole($, file, size)
  const list = parseLines<T>(raw)
  cache.set(file, { mtime, size, list })

  return list
}

// The archive files that exist, oldest month first (a missing month is skipped; a file that is there and fails to read throws).
export async function readArchive($: EngineInterface, where: Pick<Where, 'archive'>, nowMonth: string): Promise<{ file: string; list: Entry[] }[]> {
  const out: { file: string; list: Entry[] }[] = []
  for (const m of months(FIRST_MONTH, nowMonth)) {
    const file = archiveFile(where, m)
    if (!(await $.fs.stat(file).catch(() => undefined))) continue
    out.push({ file, list: await readList<Entry>($, file) })
  }

  return out
}

// The file on disk is no longer the one that was read: nothing was written.
export class Changed extends Error {}
const CONFLICT = 9 // tools/save.js

export async function writeList($: EngineInterface, file: string, list: readonly unknown[], opts: { isLedger?: boolean } = {}): Promise<void> {
  const text = toLines(list)
  const bytes = utf8Bytes(text)
  const read = cache.get(file)
  if (opts.isLedger) {
    const st = await $.fs.stat(file).catch(() => undefined)
    if (st && (st.size ?? 0) > 65536 && bytes < (st.size ?? 0) / 2) {
      throw new Error(`writeList: refused, ${file} would shrink from ${st.size} to ${bytes} bytes (a failed read?)`)
    }
  }
  const argv = ['node', toolFile($, 'save.js'), file]
  if (opts.isLedger) argv.push(!read || read.size < 0 ? 'absent' : `${read.size}:${read.mtime}`)
  const ran = await $.process.run(argv, { stdin: text, timeoutMs: 60000 })
  cache.delete(file) // the next read takes it from the disk: another program may have written since
  if (ran.exitCode === CONFLICT) throw new Changed(`${file} changed since it was read`)
  if (ran.exitCode !== 0) throw new Error(`writeList: save.js failed: ${(ran.stderr || '').slice(0, 300)}`)
}
