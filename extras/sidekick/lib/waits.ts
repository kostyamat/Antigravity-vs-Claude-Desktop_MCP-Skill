import type { EngineInterface } from 'claude-code'

import { ledgerAdd, ledgerClose } from './ledger-tools'
import { locate, readList } from './ledger'
import type { Entry } from './ledger'
import { toolFile } from './paths'

// Lines waiting on the lead (head lead's order 13.12, owner: «sessions wait for hours for their turn on the head unit, for hours for their
// installs. Their work stands.»). A message from another session, or a board question / blocked note addressed here, is judged by Haiku on the
// API credits (tools/waits.js): does the sender now wait on this session? A wait becomes a ledger entry of kind `ask` (keys `wait`,
// `from:<id>`); a reply to that sender is judged again and closes what it answers; a board reply (replyTo #N) closes the wait on #N at once.
// The focus section shows the open waits, overdue (over 30 min) first. On only in a project whose ledger folder holds the file WAITS.

export const OVERDUE_MIN = 30
export const FLAG = 'WAITS'

export type Sender = { id: string; name: string }
export type Verdict = { waits: boolean; what: string }
export type Close = { id: number; how: string }
export type BoardNote = { n: number; status: 'question' | 'blocked' | 'ready'; from: string; body: string }

// ── pure parts ──────────────────────────────────────────────────────────────────────────────

// The sender of a cross-session message, from the envelope the engine puts round it.
export function parseSender(text: string): Sender | undefined {
  const m = String(text).match(/<cross-session-message\s+from="([^"]+)"(?:\s+from-name="([^"]*)")?/)

  return m ? { id: m[1]!, name: m[2] || m[1]! } : undefined
}

// A status echo or an acknowledgement with nothing asked: never sent to the model.
export function isEcho(text: string): boolean {
  const body = String(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  if (!body) return true
  if (/\?/.test(body)) return false

  return body.length < 400 && /^(\[?(done|ack|ok|noted|recorded|thanks|thank you|got it)\b|✅|👍)/i.test(body)
}

export const fromKey = (id: string): string => `from:${id}`
// One entry per message: the same delivery may reach both session.receive and prompt.submit.
export function msgKey(text: string): string {
  let h = 5381
  for (const ch of String(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) h = ((h * 33) ^ ch.codePointAt(0)!) >>> 0

  return `msg:${h.toString(36)}`
}
export const isWait = (e: Entry): boolean => e.kind === 'ask' && e.status === 'open' && (e.keys ?? []).includes('wait')
export const waitsOf = (list: readonly Entry[], id?: string): Entry[] => list.filter(e => isWait(e) && (!id || e.keys.includes(fromKey(id))))

// The ledger entry for a wait (what ledger_add takes).
export function waitEntry(s: Sender, v: Verdict, ref?: string, msg?: string): { kind: 'ask'; keys: string[]; text: string; ref?: string } {
  return { kind: 'ask', keys: ['wait', fromKey(s.id), s.name, ...(msg ? [msg] : [])], text: `${s.name} waits: ${v.what || 'an answer'}`, ...(ref ? { ref } : {}) }
}

// '2026-12-13 16:40 CET' (the ledger's clock, UTC+1) -> epoch ms.
export function atMs(at: string): number {
  const m = String(at).match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/)

  return m ? Date.parse(`${m[1]!}T${m[2]!}:00+01:00`) : NaN
}

// The open waits as rows: overdue first, then oldest first. A row names the moment the wait began, not the minutes passed: it stays true in a
// conversation that keeps it, and it changes only when the wait does (or once, when it becomes overdue).
export type Row = { id: number; text: string }
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
export function waitRows(list: readonly Entry[], nowMs: number): Row[] {
  const rows = waitsOf(list).map(e => ({ e, min: Math.max(0, Math.round((nowMs - atMs(e.at)) / 60000)) }))
  rows.sort((a, b) => Number(b.min > OVERDUE_MIN) - Number(a.min > OVERDUE_MIN) || b.min - a.min)

  return rows.map(r => ({ id: r.e.id, text: `- ${r.min > OVERDUE_MIN ? 'OVERDUE ' : ''}#${r.e.id} ${cut(r.e.text, 150)} — since ${r.e.at.slice(5, 16)}${r.e.ref ? ` (${cut(r.e.ref, 60)})` : ''}` }))
}
export const WAITS_MORE = 'ledger_find q=wait kind=ask status=open'

// The block in the focus section; empty when nothing waits.
export function waitsBlock(list: readonly Entry[], nowMs: number): string {
  const rows = waitRows(list, nowMs)
  if (!rows.length) return ''

  return [`## LINES WAITING ON YOU (${rows.length}): answer these before new work; close with your reply (SendMessage / board replyTo)`,
    ...rows.slice(0, 8).map(r => r.text),
    ...(rows.length > 8 ? [`… and ${rows.length - 8} more: ${WAITS_MORE}`] : [])].join('\n')
}

// Board notes that may be a wait: get_messages blocks with status question or blocked (the header line, then the [status · …] line, then the body),
// and a READY hand-over of any status (rule teamwork, owner 15.12: "the lead just gets the READY and installs it"): the line waits for its install.
export function boardNotes(text: string): BoardNote[] {
  const out: BoardNote[] = []
  const blocks = String(text).split(/\n(?=\S*\s*#\d+ )/)
  for (const b of blocks) {
    const head = b.match(/#(\d+)\s+(?:🆕\s+)?(.+?)\s+\(session [^)]*\)\s+→/u)
    const st = b.match(/\[(question|blocked)\b/)
    if (!head) continue
    const rest = b.split('\n').slice(1)
    const body = (st ? rest.slice(1) : rest).join('\n').trim()
    const ready = !st && /(^|\s)READY\b/.test(body.slice(0, 200))
    if (!st && !ready) continue
    out.push({ n: Number(head[1]), status: (st ? st[1] : 'ready') as BoardNote['status'], from: head[2]!.replace(/^[^\p{L}]+/u, '').trim(), body })
  }

  return out
}

// ── engine parts ────────────────────────────────────────────────────────────────────────────

export type Judge = (mode: 'wait' | 'close', input: unknown) => Promise<unknown>

const seen = new Set<string>() // keys judged in this process: the two hooks of one delivery may run at once

export async function runJudge($: EngineInterface, mode: 'wait' | 'close', input: unknown): Promise<unknown> {
  const ran = await $.process.run(['node', toolFile($, 'waits.js'), mode], { stdin: JSON.stringify(input), timeoutMs: 60000 })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.slice(-300))

  return JSON.parse(ran.stdout)
}

// The stub a test passes, else the cheap model through tools/waits.js.
async function judged($: EngineInterface, judge: Judge | undefined, mode: 'wait' | 'close', input: unknown): Promise<unknown> {
  return judge ? judge(mode, input) : runJudge($, mode, input)
}

export async function waitsOn($: EngineInterface): Promise<boolean> {
  const where = await locate($).catch(() => undefined)

  return !!where && (await $.fs.exists(`${where.dir}/${FLAG}`).catch(() => false))
}

async function openWaits($: EngineInterface): Promise<Entry[]> {
  const where = await locate($)

  return where ? waitsOf(await readList<Entry>($, where.ledger)) : []
}

// An incoming message: a wait from its sender is recorded (one model call; echoes and unknown senders cost nothing).
export async function noteIncoming($: EngineInterface, text: string, judge?: Judge): Promise<string | undefined> {
  const s = parseSender(text)
  if (!s || isEcho(text)) return undefined
  const key = msgKey(text)
  if (seen.has(key)) return undefined
  seen.add(key)
  const where = await locate($)
  if (!where || (await readList<Entry>($, where.ledger)).some(e => e.keys.includes(key))) return undefined
  const v = (await judged($, judge, 'wait', { from: s.name, text })) as Verdict
  if (!v || !v.waits) return undefined
  const r = await ledgerAdd($, waitEntry(s, v, `session:${s.id}`, key))

  return 'result' in r ? r.result : undefined
}

// A board question / blocked note addressed here: the same judgement; one entry per board message.
export async function noteBoard($: EngineInterface, text: string, judge?: Judge): Promise<number> {
  const open = await openWaits($)
  let n = 0
  for (const b of boardNotes(text)) {
    if (open.some(e => e.ref === `board:#${b.n}`) || /^supervisor/i.test(b.from)) continue
    const v = (await judged($, judge, 'wait', { from: b.from, text: b.body })) as Verdict
    if (!v || !v.waits) continue
    await ledgerAdd($, waitEntry({ id: `board:${b.from}`, name: b.from }, v, `board:#${b.n}`))
    n++
  }

  return n
}

// A reply to another session: the model says which of that sender's waits it settles.
export async function noteReply($: EngineInterface, to: string, text: string, judge?: Judge): Promise<Close[]> {
  const mine = (await openWaits($)).filter(e => e.keys.includes(fromKey(to)))
  if (!mine.length) return []
  const r = (await judged($, judge, 'close', { reply: text, waits: mine.map(e => ({ id: e.id, what: e.text })) })) as { closes?: Close[] }
  const closes = (r && r.closes) || []
  for (const c of closes) await ledgerClose($, { id: c.id, status: 'done', how: `answered: ${c.how}` })

  return closes
}

// A board reply (post_message with replyTo #N): the wait on #N is answered, no model needed.
export async function noteBoardReply($: EngineInterface, replyTo: number, posted: string): Promise<number> {
  const mine = (await openWaits($)).filter(e => e.ref === `board:#${replyTo}`)
  for (const e of mine) await ledgerClose($, { id: e.id, status: 'done', how: `answered on the board${posted ? `: ${posted}` : ''}` })

  return mine.length
}
