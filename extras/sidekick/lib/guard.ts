import type { EngineInterface } from 'claude-code'

import { cutLine, locate, readList } from './ledger'
import { dataHome, toolFile } from './paths'
import type { Entry } from './ledger'

// The compaction guard. A long session is compacted several times a day, and what the summary drops is what the person told the session to do.
//  1. before the main conversation is compacted, tools/guard.js (a cheap model on the person's API credits) reads what is about to be
//     summarised and appends the person's decisions, promises, next steps, open to-dos, defects, questions and unfinished work to the ledger;
//  2. the summariser is told what to keep and where the saved items are;
//  3. the first prompt after the compaction carries the open items, once.
// It never blocks a compaction: with no API key, no budget or no network the conversation is compacted as it would be without the plugin.

export const KEEP_LINE =
  'Keep the person\'s decisions with their exact words and dates, every promise you made and have not kept, the exact next step, open questions ' +
  'with their message ids, and what is changed but not committed or installed. The compaction guard also saved them to the ledger named below; ' +
  'after the compaction read them before doing anything else.'

let pending: string | undefined // the ledger file to show in full on the next prompt, after a compaction

const slug = (s: string): string => s.replace(/[:\\/]+/g, '-').replace(/[^\w.-]+/g, '_').replace(/^-+|-+$/g, '').slice(-80) || 'session'

// Where this session's items go: the project's ledger if it has one; else a ledger folder created inside the project's .agents; else one per folder
// under <data home>/guard (a session with no project files still keeps its promises).
export async function ledgerFile($: EngineInterface): Promise<string> {
  const where = await locate($)
  if (where) return where.ledger
  let cwd = ''
  try { cwd = String(await $.session.cwd()).replace(/\\/g, '/').replace(/\/+$/, '') } catch { cwd = '' }
  if (cwd && (await $.fs.exists(`${cwd}/.agents`))) return `${cwd}/.agents/ledger/LEDGER.jsonl`

  return `${await dataHome($)}/guard/${slug(cwd)}/LEDGER.jsonl`
}

type Msg = { role?: string; text?: string; toolUses?: { name?: string; text?: string }[] }

function transcript(messages: readonly Msg[]): string {
  const out: string[] = []
  for (const m of messages) {
    const text = String(m.text ?? '').trim()
    const tools = (m.toolUses ?? []).map(t => t.name).filter(Boolean)
    if (!text && !tools.length) continue
    out.push(`${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${text.slice(0, 6000)}${tools.length ? `  [tools: ${tools.join(', ')}]` : ''}`)
  }

  return out.join('\n\n')
}

// Before a compaction of the main conversation: save, then tell the summariser. A failure never blocks the compaction.
export async function beforeCompact($: EngineInterface, messages: readonly unknown[], instructions?: string): Promise<string> {
  let file = ''
  let note = ''
  try {
    file = await ledgerFile($)
    const tx = transcript(messages as Msg[])
    if (tx.length > 2000) {
      let cwd = ''
      try { cwd = String(await $.session.cwd()) } catch { cwd = '' }
      // One file per folder, overwritten each time ($.fs has no delete): no pile of transcripts.
      const txFile = `${await dataHome($)}/guard/${slug(cwd.replace(/\\/g, '/'))}/last_compaction.txt`
      await $.fs.write(txFile, tx)
      const ran = await $.process.run(['node', toolFile($, 'guard.js'), '--transcript', txFile, '--ledger', file, '--project', cwd], { timeoutMs: 150000 })
      note = (ran.stdout + ran.stderr).trim().split('\n').pop() ?? ''
    }
    pending = file
  } catch (error) {
    note = `guard failed: ${String(error).slice(0, 200)}`
  }
  $.ui.log(`compaction guard: ${note || 'nothing to save'}`, { to: 'debug' })

  return [instructions, `${KEEP_LINE}${file ? ` Ledger: ${file}.` : ''}`].filter(Boolean).join('\n\n')
}

// The first prompt after a compaction: the open items, newest first, once; a long one is cut and whole by its id. `ids`: what the block holds,
// so the NOW block beside it does not repeat them. `skip`: entries said there (the lines that wait).
export const AFTER_MAX = 12000
export async function afterCompactBlock($: EngineInterface, skip: (e: Entry) => boolean = () => false): Promise<{ text: string; ids: Set<number> } | undefined> {
  if (!pending) return undefined
  const file = pending
  pending = undefined
  const list = await readList<Entry>($, file).catch(() => [] as Entry[])
  const open = list.filter(e => e.status === 'open' && !/^backfill /.test(e.ref ?? '') && !skip(e)).reverse()
  if (!open.length) return undefined
  const lines: string[] = []
  const ids = new Set<number>()
  let size = 300
  for (const e of open.slice(0, 40)) {
    const l = cutLine(e)
    if ((size += l.length + 1) > AFTER_MAX) break
    lines.push(l)
    ids.add(e.id)
  }
  const rest = open.length - lines.length

  return { ids, text: [`# After the compaction: this session's open items, newest first (compaction guard, ${file})`,
    'Act on them; close what is done (ledger_close if you have it, or say so). An entry cut with … is whole by ledger_find id=<number>.', ...lines,
    ...(rest ? [`… and ${rest} older open items: ledger_find status=open`] : [])].join('\n') }
}
