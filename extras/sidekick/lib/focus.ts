import type { EngineInterface } from 'claude-code'

import { readList } from './ledger'
import type { Entry } from './ledger'
import { ledgerFile } from './guard'

// The focus reminder, a system-prompt section (rendered when a conversation starts and after each compaction; never piled up in the conversation).
// A person thinks aloud: new ideas arrive in the middle of a task, the session jumps to the new one and forgets the old. The section names the task
// in progress (the newest open `next` of the project's ledger) and the queue in order (the oldest open to-dos and promises first). Empty ledger = nothing shown.

export async function focusSection($: EngineInterface): Promise<string> {
  const file = await ledgerFile($)
  const list = await readList<Entry>($, file).catch(() => [] as Entry[])
  const mine = list.filter(e => e.status === 'open' && !/^backfill /.test(e.ref ?? ''))
  if (!mine.length) return ''
  const current = mine.filter(e => e.kind === 'next').slice(-1)[0]
  const queue = mine.filter(e => e.kind === 'todo' || e.kind === 'promise').slice(0, 6)
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
  const lines = ['# Focus (rule «One task at a time»)']
  if (current) lines.push(`Now: #${current.id} ${cut(current.text, 220)}`)
  if (queue.length) lines.push('Queue, in order (do not start these before «Now» is done; the owner\'s new ideas go to the END of it):', ...queue.map(e => `- #${e.id} ${e.kind}: ${cut(e.text, 140)}`))
  lines.push(`Ledger: ${file}`)

  return lines.join('\n').slice(0, 1800)
}
