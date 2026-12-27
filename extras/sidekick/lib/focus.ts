import type { EngineInterface } from 'claude-code'

import { ownerQueue, ownSteps, readList } from './ledger'
import type { Entry } from './ledger'
import { ledgerFile } from './guard'
import { WAITS_MORE, atMs, waitRows, waitsBlock, waitsOn } from './waits'
import type { Row } from './waits'

// The focus reminder, a system-prompt section (rendered when a conversation starts and after each compaction; never piled up in the conversation).
// A person thinks aloud: new ideas arrive in the middle of a task, the session jumps to the new one and forgets the old. The section names the
// current step (the newest open `next`) and the head of the owner's queue, oldest first: the same list the ledger section shows (ownerQueue).
// Until 10.12.2026 it was a rule «One task at a time» with the session's own promises in the queue: a session, and above all a lead, circled
// round its latest small step while the owner's older requests waited behind it. Empty ledger = nothing shown.

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export async function focusSection($: EngineInterface): Promise<string> {
  const file = await ledgerFile($)
  const list = await readList<Entry>($, file).catch(() => [] as Entry[])
  const queue = ownerQueue(list)
  const { current } = ownSteps(list)
  // Lines waiting on this session (lib/waits.ts), only where the project turned it on: on top, they block other people's work.
  const waits = (await waitsOn($).catch(() => false)) ? waitsBlock(list, Date.now()) : ''
  if (!queue.length && !current && !waits) return ''
  const lines = ['# Focus', ...(waits ? [waits] : [])]
  if (current) lines.push(`Your current step: #${current.id} ${cut(current.text, 220)}`)
  if (queue.length) {
    lines.push(`The owner's queue, oldest first (${queue.length} open). When the current step is done or blocked, take the oldest; new requests go`,
      'into the queue (ledger_add) and never push these down:', ...queue.slice(0, 5).map(e => `- #${e.id} ${e.kind}: ${cut(e.text, 140)}`))
  }
  lines.push(`Ledger: ${file}`)

  return lines.join('\n').slice(0, waits ? 3200 : 1800)
}

// The NOW block, beside a prompt (owner 15.12.2026: "what is the assistant for, if you still do not remember who came to you ... you forget
// my orders, what we had to do in the day"): who waits on this session (where WAITS is on), and the owner's orders of the last DAY_H hours that
// are still open. The focus section above is drawn once per conversation and after a compaction, so a long session stops seeing it.
// Until 27.12.2026 it rode whole with EVERY prompt; each copy stayed in the conversation, about 4000 characters a time (owner: the
// conversations swell). Now: whole once, at the first prompt of a conversation and after a compaction; then only the rows that are new or
// changed, and what was closed; nothing changed = nothing.
export const DAY_H = 18
const SHOWN = 8
export type Seen = ReadonlyMap<number, string> // ledger id -> its row as this conversation last got it
export function nowBlock(list: readonly Entry[], nowMs: number, withWaits: boolean, before?: Seen, elsewhere: ReadonlySet<number> = new Set()): { text: string; seen: Seen } {
  const waits = withWaits ? waitRows(list, nowMs) : []
  const today = ownerQueue(list).filter(e => nowMs - atMs(e.at) <= DAY_H * 3600_000)
    .map(e => ({ id: e.id, text: `- #${e.id} ${cut(e.text.replace(/\s+/g, ' '), 150)}` }))
  const seen = new Map([...waits, ...today].map(r => [r.id, r.text]))
  const fresh = (r: Row): boolean => before?.get(r.id) !== r.text && !elsewhere.has(r.id)
  const newWaits = waits.filter(fresh)
  const newToday = today.filter(fresh)
  // An order that only grew older than DAY_H is not closed: it is still in the queue, and said nowhere.
  const closed = before ? list.filter(e => before.has(e.id) && e.status !== 'open').map(e => `#${e.id}`) : []
  const lines: string[] = []
  const since = before ? ', new or changed' : ''
  if (newWaits.length) {
    lines.push(`## LINES WAITING ON YOU (${waits.length})${since}: answer these before new work; close with your reply (SendMessage / board replyTo)`,
      ...newWaits.slice(0, SHOWN).map(r => r.text), ...(newWaits.length > SHOWN ? [`… and ${newWaits.length - SHOWN} more: ${WAITS_MORE}`] : []))
  }
  if (newToday.length) {
    lines.push(`## THE OWNER'S ORDERS OF TODAY, still open (${today.length})${since}: none may sink; close each with ledger_close when done`,
      ...newToday.slice(-SHOWN).map(r => r.text), ...(newToday.length > SHOWN ? [`… ${newToday.length - SHOWN} older of today: ledger_find status=open`] : []))
  }
  if (closed.length) lines.push(`Closed since they were last shown: ${closed.join(', ')}`)

  return { text: lines.join('\n'), seen }
}

// What this conversation holds already. Forgotten at a compaction; another conversation in the same process (/clear) has another id.
let told: { session: string; seen: Seen } | undefined
export const forgetTold = (): void => { told = undefined }

// The block for this prompt, and `sent`, to be called once the prompt has entered: a refused prompt must not take the rows with it.
export async function nowSection($: EngineInterface, elsewhere?: ReadonlySet<number>): Promise<{ text: string; sent: () => void }> {
  const list = await readList<Entry>($, await ledgerFile($))
  const session = String(await $.session.id().catch(() => ''))
  const { text, seen } = nowBlock(list, Date.now(), await waitsOn($).catch(() => false), told?.session === session ? told.seen : undefined, elsewhere)

  return { text, sent: () => { told = { session, seen } } }
}
