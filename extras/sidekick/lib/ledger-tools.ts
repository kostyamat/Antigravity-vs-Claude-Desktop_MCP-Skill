import type { EngineInterface } from 'claude-code'

import { Changed, KINDS, accept, brief, cutLine, find, line, locate, nextId, rareMatches, readArchive, readList, reject, section, stamp, statusFor, writeList } from './ledger'
import type { Where } from './ledger'
import type { Candidate, Entry } from './ledger'

// The ledger tools of a session (see lib/ledger.ts). They are registered only in a project that has <project>/.agents/ledger/, so a session without a
// ledger pays nothing for them; what they answer and what rides in the context is short.

const NO_LEDGER = 'this project has no ledger: create the folder .agents/ledger/ in it to start one'
const now = (): string => stamp(new Date())

// Shown beside a message once, never twice; after a compaction the conversation no longer holds it, so the count starts over.
const shown = new Set<number>()
export const forgetShown = (): void => shown.clear()

// The live file and the archive together: what search, matching and closing look at.
async function everything($: EngineInterface, where: Where): Promise<Entry[]> {
  const arch = await readArchive($, where, now().slice(0, 7))

  return [...arch.flatMap(a => a.list), ...(await readList<Entry>($, where.ledger))]
}

export async function registerLedgerTools($: EngineInterface): Promise<boolean> {
  if (!(await locate($))) return false
  const T = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) =>
    $.tool.register({ name, description, inputSchema: { type: 'object', properties, required }, isDeferred: false })
  await T('ledger_add',
    "This lead's memory. Record at once, in English, every owner decision, owner to-do, notable event of today and the next step you commit to. " +
    'keys: English AND Ukrainian words a later message would use. quote: the owner\'s words, meaning kept. ref: the canonical place (plan row, file, board #). ' +
    'due: "YYYY-MM-DD HH:MM" for a promise or reminder. Returns the id.',
    { kind: { type: 'string', enum: [...KINDS] }, text: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } }, quote: { type: 'string' }, ref: { type: 'string' }, due: { type: 'string' } },
    ['kind', 'text', 'keys'])
  await T('ledger_find',
    'Search the memory (the live ledger and its archive) BEFORE asking the owner, before saying something is unknown, before answering a line. q: words in English or Ukrainian; kind / status filters (open = work to do, kept = a decision, fact or result in force, done, superseded); overdue: true lists open entries past their due time. Answers the best 5 (limit: more), each cut to 400 characters; id: that one entry whole, word for word.',
    { q: { type: 'string' }, id: { type: 'number' }, kind: { type: 'string', enum: [...KINDS] }, status: { type: 'string', enum: ['open', 'kept', 'done', 'superseded'] }, overdue: { type: 'boolean' }, limit: { type: 'number' } })
  await T('ledger_close', 'Close open work (a to-do, defect, promise, ask or next step: done), or mark a kept decision or fact superseded, with how / by what (e.g. "#42"). Works on archived entries too.',
    { id: { type: 'number' }, status: { type: 'string', enum: ['done', 'superseded'] }, how: { type: 'string' } }, ['id', 'status', 'how'])
  await T('ledger_accept', 'Take candidates from the secretary\'s inbox into the ledger (they keep their text, ref and keys), by id; several at once.',
    { ids: { type: 'array', items: { type: 'number' } } }, ['ids'])
  await T('ledger_reject', 'Throw candidates of the secretary\'s inbox away, by id; several at once.', { ids: { type: 'array', items: { type: 'number' } } }, ['ids'])
  await T('ledger_inbox', 'List every candidate waiting in the secretary\'s inbox (new results, asks, promises, owner decisions from the chats, UNCLAIMED results, closings of open entries), to accept or reject.', {})

  return true
}

type R = { result: string } | { deny: string }
const cutTo = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).replace(/…$/, '')}…` : s)

export async function ledgerAdd($: EngineInterface, a: Record<string, unknown>): Promise<R> {
  const where = await locate($)
  if (!where) return { deny: NO_LEDGER }
  if (!(KINDS as readonly string[]).includes(String(a.kind))) return { deny: `kind must be one of ${KINDS.join(', ')}` }
  const list = await readList<Entry>($, where.ledger)
  // one numbering for the ledger and the inbox: an inbox candidate #N and a ledger entry #N must never both exist
  const inbox = await readList<Candidate>($, where.inbox).catch(() => [] as Candidate[])
  const arch = await readArchive($, where, now().slice(0, 7))
  const entry: Entry = {
    id: nextId([...list, ...inbox, ...arch.flatMap(x => x.list)]), at: now(), kind: a.kind as Entry['kind'], keys: Array.isArray(a.keys) ? a.keys.map(String) : [], text: String(a.text),
    ...(a.quote ? { quote: String(a.quote) } : {}), ...(a.ref ? { ref: String(a.ref) } : {}), ...(a.due ? { due: String(a.due) } : {}), status: statusFor(String(a.kind)),
  }
  await writeList($, where.ledger, [...list, entry], { isLedger: true })

  // The writer has just said it: the answer carries the id, not the text again.
  return { result: `recorded ${brief(entry, 80)}` }
}

// What ledger_find answers by default (27.12.2026: fifteen whole entries were up to 17 000 characters, and stayed in the conversation).
export const FOUND = 5
const candidateLine = (c: Candidate): string =>
  `#${c.id} ${c.kind === 'close' ? `close #${c.closes}` : c.kind}${c.due ? ` (due ${c.due})` : ''} — ${c.text}${c.quote ? ` (owner: «${c.quote}»)` : ''}${c.ref ? ` -> ${c.ref}` : ''}`

export async function ledgerFind($: EngineInterface, a: Record<string, unknown>): Promise<R> {
  const where = await locate($)
  if (!where) return { deny: NO_LEDGER }
  const list = await everything($, where)
  if (a.id !== undefined) {
    const one = list.find(e => e.id === Number(a.id))
    if (one) return { result: line(one) }
    const c = (await readList<Candidate>($, where.inbox)).find(x => x.id === Number(a.id))

    return { result: c ? `in the inbox, not accepted yet: ${candidateLine(c)}` : `no entry #${a.id}` }
  }
  const all = find(list, String(a.q ?? ''), { kind: a.kind as string | undefined, status: a.status as string | undefined, limit: Infinity, overdueAt: a.overdue ? now().slice(0, 16) : undefined })
  if (!all.length) return { result: 'no match in the ledger' }
  const rows = all.slice(0, Math.max(1, Number(a.limit) || FOUND)).map(e => cutLine(e))
  const isCut = rows.some(r => r.endsWith('…'))
  const more = all.length > rows.length ? `${rows.length} of ${all.length} matches, best first (limit: more)` : ''

  return { result: [...rows, [more, isCut ? 'cut with …: id=<number> gives the whole entry' : ''].filter(Boolean).join('; ')].filter(Boolean).join('\n') }
}

export async function ledgerClose($: EngineInterface, a: Record<string, unknown>): Promise<R> {
  const where = await locate($)
  if (!where) return { deny: NO_LEDGER }
  // the live file first, then the archive months, newest first
  const files = [{ file: where.ledger, list: await readList<Entry>($, where.ledger) }, ...(await readArchive($, where, now().slice(0, 7))).reverse()]
  const f = files.find(x => x.list.some(e => e.id === Number(a.id)))
  if (!f) return { deny: `no entry #${a.id}` }
  const i = f.list.findIndex(x => x.id === Number(a.id))
  const upd: Entry = { ...(f.list[i] as Entry), status: a.status === 'superseded' ? 'superseded' : 'done', how: String(a.how), closed_at: now() }
  const copy = f.list.slice()
  copy[i] = upd
  await writeList($, f.file, copy, { isLedger: true })

  return { result: `closed ${brief({ ...upd, status: 'kept' }, 80)} [${upd.status}: ${String(upd.how).slice(0, 120)}]` }
}

const idsOf = (a: Record<string, unknown>): number[] => (Array.isArray(a.ids) ? a.ids.map(Number).filter(n => Number.isFinite(n)) : [])

export async function ledgerAccept($: EngineInterface, a: Record<string, unknown>): Promise<R> {
  const where = await locate($)
  if (!where) return { deny: NO_LEDGER }
  const ids = idsOf(a)
  if (!ids.length) return { deny: 'name the inbox ids' }
  const done = accept(await readList<Entry>($, where.ledger), await readList<Candidate>($, where.inbox), ids, now())
  if (done.taken.length) {
    await writeList($, where.ledger, done.ledger, { isLedger: true })
    await writeList($, where.inbox, done.inbox)
  }

  return { result: `${done.taken.length ? 'accepted:\n' + done.taken.map(e => brief(e, 100)).join('\n') : 'nothing accepted'}${done.missing.length ? `\nnot in the inbox: ${done.missing.join(', ')}` : ''}` }
}

export async function ledgerReject($: EngineInterface, a: Record<string, unknown>): Promise<R> {
  const where = await locate($)
  if (!where) return { deny: NO_LEDGER }
  const ids = idsOf(a)
  if (!ids.length) return { deny: 'name the inbox ids' }
  const out = reject(await readList<Candidate>($, where.inbox), ids)
  if (out.dropped) await writeList($, where.inbox, out.inbox)

  return { result: `rejected ${out.dropped} candidate(s)` }
}

export async function ledgerInbox($: EngineInterface): Promise<R> {
  const where = await locate($)
  if (!where) return { deny: NO_LEDGER }
  const inbox = await readList<Candidate>($, where.inbox)
  if (!inbox.length) return { result: 'the inbox is empty' }

  // Every id is listed; a long candidate is cut, whole by its id.
  const rows = inbox.map(candidateLine).map(l => (l.length > 220 ? `${l.slice(0, 219)}…` : l))

  return { result: [...rows, ...(rows.some(r => r.endsWith('…')) ? ['cut with …: ledger_find id=<number> gives the whole candidate'] : [])].join('\n') }
}

// One entry point for the five tools (the module that calls it passes `$` only into a function declaration, as the static analysis wants).
// A ledger that changed between the read and the write (another session, the secretary) is read again and the step repeated.
export async function ledgerRun($: EngineInterface, name: string, a: Record<string, unknown>): Promise<R> {
  for (let i = 1; ; i++) {
    try { return await ledgerOnce($, name, a) }
    catch (e) { if (!(e instanceof Changed) || i >= 8) throw e }
  }
}

async function ledgerOnce($: EngineInterface, name: string, a: Record<string, unknown>): Promise<R> {
  switch (name) {
    case 'ledger_add': return ledgerAdd($, a)
    case 'ledger_find': return ledgerFind($, a)
    case 'ledger_close': return ledgerClose($, a)
    case 'ledger_accept': return ledgerAccept($, a)
    case 'ledger_reject': return ledgerReject($, a)
    case 'ledger_inbox': return ledgerInbox($)
    default: return { deny: `unknown ledger tool ${name}` }
  }
}

// Every request: what is open, what happened today, what is overdue, the inbox. Nothing on a quiet day.
export async function ledgerSection($: EngineInterface): Promise<string> {
  const where = await locate($)
  if (!where) return ''
  const ledger = await readList<Entry>($, where.ledger).catch(() => [] as Entry[])
  const inbox = await readList<Candidate>($, where.inbox).catch(() => [] as Candidate[])

  return section(ledger, inbox, now(), where.ledger)
}

// Only what a person wrote is matched: a notification, a schedule or another session's message brings its own context (27.12.2026).
const PERSON = ['', 'composer', 'bridge', 'sdk', 'unclassified']
const MACHINE = /<cross-session-message[\s>]|<task-notification>|<side-sessions-event|<ci-monitor-event|\[SYSTEM NOTIFICATION/
export const isPerson = (kind: string, text: string): boolean => PERSON.includes(kind) && !MACHINE.test(text.slice(0, 600))

// A person's message: at most 3 real matches (rareMatches), 160 characters each, never one already shown.
export async function ledgerMatches($: EngineInterface, text: string, kind = ''): Promise<string> {
  if (!isPerson(kind, text)) return ''
  const where = await locate($)
  if (!where) return ''
  const list = (await everything($, where).catch(() => [] as Entry[])).filter(x => x.status !== 'superseded')
  const own = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').slice(0, 4000)
  const hits = rareMatches(list, own).filter(x => !shown.has(x.id))
  for (const h of hits) shown.add(h.id)

  return hits.length ? 'ledger: matching entries (whole: ledger_find id=<number>):\n' + hits.map(x => cutTo(brief(x, 160), 160)).join('\n') : ''
}
