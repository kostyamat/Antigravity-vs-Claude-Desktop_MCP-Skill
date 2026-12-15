import type { EngineInterface } from 'claude-code'

import { ownerQueue, ownSteps, readList } from './ledger'
import type { Entry } from './ledger'
import { ledgerFile } from './guard'
import { atMs, waitsBlock, waitsOn } from './waits'

// The focus reminder, a system-prompt section (rendered when a conversation starts and after each compaction; never piled up in the conversation).
// A person thinks aloud: new ideas arrive in the middle of a task, the session jumps to the new one and forgets the old. The section names the
// current step (the newest open `next`) and the head of the owner's queue, oldest first: the same list the ledger section shows (ownerQueue).
// Until 10.12.2026 it was a rule «One task at a time» with the session's own promises in the queue: a session, and above all a lead, circled
// round its latest small step while the owner's older requests waited behind it. Empty ledger = nothing shown.

export async function focusSection($: EngineInterface): Promise<string> {
  const file = await ledgerFile($)
  const list = await readList<Entry>($, file).catch(() => [] as Entry[])
  const queue = ownerQueue(list)
  const { current } = ownSteps(list)
  // Lines waiting on this session (lib/waits.ts), only where the project turned it on: on top, they block other people's work.
  const waits = (await waitsOn($).catch(() => false)) ? waitsBlock(list, Date.now()) : ''
  if (!queue.length && !current && !waits) return ''
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
  const lines = ['# Focus', ...(waits ? [waits] : [])]
  if (current) lines.push(`Your current step: #${current.id} ${cut(current.text, 220)}`)
  if (queue.length) {
    lines.push(`The owner's queue, oldest first (${queue.length} open). When the current step is done or blocked, take the oldest; new requests go`,
      'into the queue (ledger_add) and never push these down:', ...queue.slice(0, 5).map(e => `- #${e.id} ${e.kind}: ${cut(e.text, 140)}`))
  }
  lines.push(`Ledger: ${file}`)

  return lines.join('\n').slice(0, waits ? 3200 : 1800)
}

// The NOW block, in the context of EVERY prompt (owner 15.12.2026: "what is the assistant for, if you still do not remember
// who came to you ... you forget my orders, what we had to do in the day"). The focus section above is drawn once per conversation and after a compaction,
// so a long session stops seeing it. This block is short and rides with every prompt: who waits on this session (where WAITS is on), and the
// owner's orders of the last DAY_H hours that are still open, newest last. Empty when there is nothing.
export const DAY_H = 18
export function nowBlock(list: readonly Entry[], nowMs: number, withWaits: boolean): string {
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
  const waits = withWaits ? waitsBlock(list, nowMs) : ''
  const today = ownerQueue(list).filter(e => nowMs - atMs(e.at) <= DAY_H * 3600_000)
  if (!waits && !today.length) return ''
  const lines: string[] = []
  if (waits) lines.push(waits)
  if (today.length) {
    lines.push(`## THE OWNER'S ORDERS OF TODAY, still open (${today.length}): none may sink; close each with ledger_close when done`,
      ...today.slice(-8).map(e => `- #${e.id} ${cut(e.text.replace(/\s+/g, ' '), 150)}`),
      ...(today.length > 8 ? [`… ${today.length - 8} older of today: ledger_find status=open`] : []))
  }

  return lines.join('\n').slice(0, 2600)
}

export async function nowSection($: EngineInterface): Promise<string> {
  const list = await readList<Entry>($, await ledgerFile($)).catch(() => [] as Entry[])

  return nowBlock(list, Date.now(), await waitsOn($).catch(() => false))
}
