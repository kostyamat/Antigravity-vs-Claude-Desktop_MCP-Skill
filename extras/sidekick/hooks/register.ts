import type { Register } from 'claude-code'

import { forgetShown, ledgerMatches, ledgerRun, ledgerSection, registerLedgerTools } from '../lib/ledger-tools'
import { ASK_DESCRIPTION, TRANSLATE_DESCRIPTION, runAsk, runTranslate } from '../lib/ask'
import type { AskArgs, TranslateArgs } from '../lib/ask'
import { afterCompactBlock, beforeCompact } from '../lib/guard'
import { deferList, heldBy, holdList, isDeferredByList, noteHead, noteSeen } from '../lib/hold'
import { focusSection, forgetTold, nowSection } from '../lib/focus'
import { toolName } from '../lib/paths'
import { isWait, noteBoard, noteBoardReply, noteIncoming, noteReply, waitsOn } from '../lib/waits'

// sidekick: what a long Claude Code session loses or wastes, kept or saved by a mod instead of by the session's own quota.
//   - a compaction guard: before the conversation is summarised, a cheap model writes the person's decisions, the session's promises and
//     the next step into the project's ledger, and the first prompt after the compaction carries them back (lib/guard.ts);
//   - a ledger and a focus reminder: the open items and the queue, as a short system-prompt section (lib/ledger.ts, lib/focus.ts);
//   - MCP servers and tool schemas on demand (lib/hold.ts);
//   - side work on API credits: `ask` reads big files with a cheap model, `translate` translates (lib/ask.ts, tools/*.js).
// Every tool is served at tool.run, after the permission question has been settled.

const SIDE_NOTE = (ask: string, translate: string): string =>
  `Side work: ${ask} answers one short question over a small file or a picture (screenshots too) with a cheap model on this machine's API credits, and ${translate} translates on them. ` +
  'Big reads go to an Antigravity helper first when there is one; none of it on your own quota: keep your own turns for the work that needs you.'

export const register: Register = on => {
  const heldNow = new Map<string, string>() // server held back at this session's start -> what it is for

  on('session.start', async ($, e, next) => {
    // heldNow is not cleared here: the engine may start (and this mod hold) servers before session.start runs.
    await $.tool.register({
      name: 'use',
      description: 'Load an MCP server that this machine holds back at start (listed in the system prompt with what it is for): server = its name, or "all".',
      inputSchema: { type: 'object', properties: { server: { type: 'string' } }, required: ['server'] },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'ask',
      description: ASK_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' } },
          question: { type: 'string' },
          model: { type: 'string', description: 'haiku (default) or sonnet.' },
          why: { type: 'string', description: 'With a model other than haiku: one sentence on why Haiku falls short for this question. Refused without it, and until Haiku has answered about the file.' },
          maxChars: { type: 'number', description: 'Total characters sent, default 400000.' },
          maxAnswer: { type: 'number', description: 'The answer limit in tokens, thinking included: default 12000 (logcat 4000), at most 32000.' },
          thinkingOff: { type: 'boolean', description: 'true: the model thinks as little as it can. For an answer that failed with no text (stop_reason max_tokens).' },
          logcat: { type: 'boolean', description: 'One logcat file: digest it first, then ask over the digest and the lines it is about.' },
          focus: { type: 'string', description: 'logcat: a regex of the tags, packages or words the question is about (a package keeps its pids\' lines too). Default: the package names and `quoted` words of the question.' },
        },
        required: ['files', 'question'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'translate',
      description: TRANSLATE_DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'string' } },
          to: { type: 'string' },
          go: { type: 'boolean' },
          outDir: { type: 'string' },
          overwrite: { type: 'boolean' },
          model: { type: 'string' },
          android: { type: 'boolean', description: 'files = the app\'s RES/values/strings*.xml (all of them at once); to = Android qualifiers, comma-separated, any number.' },
          proof: { type: 'boolean', description: 'android: a second pass by a proofreader.' },
          glossary: { type: 'string', description: 'android: a JSON file of names to keep and fixed terms.' },
          collect: { type: 'string', description: 'android: the job id of a batch started earlier.' },
        },
        required: [],
      },
      isDeferred: false,
    })
    // The ledger tools exist only in a project that has the folder .agents/ledger/.
    await registerLedgerTools($)

    return next(e)
  })

  on('tool.run', { tool: 'mcp__sidekick__ledger_add' }, ($, e) => ledgerRun($, 'ledger_add', e as unknown as Record<string, unknown>)).catch(() => ({ deny: 'sidekick: ledger_add failed, nothing changed' }))
  on('tool.run', { tool: 'mcp__sidekick__ledger_find' }, ($, e) => ledgerRun($, 'ledger_find', e as unknown as Record<string, unknown>)).catch(() => ({ deny: 'sidekick: ledger_find failed' }))
  on('tool.run', { tool: 'mcp__sidekick__ledger_close' }, ($, e) => ledgerRun($, 'ledger_close', e as unknown as Record<string, unknown>)).catch(() => ({ deny: 'sidekick: ledger_close failed, nothing changed' }))
  on('tool.run', { tool: 'mcp__sidekick__ledger_accept' }, ($, e) => ledgerRun($, 'ledger_accept', e as unknown as Record<string, unknown>)).catch(() => ({ deny: 'sidekick: ledger_accept failed, nothing changed' }))
  on('tool.run', { tool: 'mcp__sidekick__ledger_reject' }, ($, e) => ledgerRun($, 'ledger_reject', e as unknown as Record<string, unknown>)).catch(() => ({ deny: 'sidekick: ledger_reject failed, nothing changed' }))
  on('tool.run', { tool: 'mcp__sidekick__ledger_inbox' }, ($, e) => ledgerRun($, 'ledger_inbox', e as unknown as Record<string, unknown>)).catch(() => ({ deny: 'sidekick: ledger_inbox failed' }))

  on('tool.run', { tool: 'mcp__sidekick__ask' }, ($, e) => runAsk($, e as unknown as AskArgs)).catch(() => ({ deny: 'sidekick: ask failed, nothing was sent' }))
  on('tool.run', { tool: 'mcp__sidekick__translate' }, ($, e) => runTranslate($, e as unknown as TranslateArgs)).catch(() => ({ deny: 'sidekick: translate failed' }))

  // What a person's message touches in the ledger rides beside it; after a compaction, the open items, once. Everything put here stays in the
  // conversation until the next compaction, so nothing is said twice (27.12.2026).
  on('prompt.submit', async ($, e, next) => {
    if ((e as { command?: unknown }).command) return next(e)
    // Another session's message as a turn of its own: the same wait judgement as at session.receive (one entry per message: lib/waits.ts).
    const kind = String((e as { origin?: { kind?: string } }).origin?.kind ?? '')
    if ((kind === 'peer' || kind === 'peer-send-message') && (await waitsOn($).catch(() => false))) await noteIncoming($, String((e as { text?: string }).text ?? '')).catch(() => undefined)
    const withWaits = await waitsOn($).catch(() => false)
    const after = await afterCompactBlock($, x => withWaits && isWait(x)).catch(() => undefined)
    const block = await ledgerMatches($, String((e as { text?: string }).text ?? ''), kind).catch(() => '')
    // Who waits on this session and the owner's open orders of today: whole once, then only what changed (lib/focus.ts nowBlock).
    const now = await nowSection($, after?.ids).catch(() => undefined)
    const add = [now?.text, after?.text, block].filter(Boolean) as string[]
    const out = await (add.length ? next({ ...e, context: [...((e as { context?: string[] }).context ?? []), ...add] } as typeof e) : next(e))
    if (!(out as { drop?: unknown }).drop) now?.sent()

    return out
  }).catch(($, e, next) => next(e))

  // Lines waiting on the lead (lib/waits.ts), only where the project's ledger folder holds WAITS. The delivery and the send go on first;
  // a failure of the judgement never stops a message.
  on('session.receive', async ($, e, next) => {
    const out = await next(e)
    if (!e.agentId && (await waitsOn($).catch(() => false))) await noteIncoming($, e.text).catch(() => undefined)

    return out
  }).catch(($, e, next) => next(e))

  on('session.send', async ($, e, next) => {
    const out = await next(e)
    if (!e.agentId && (await waitsOn($).catch(() => false))) await noteReply($, String(e.to), e.text).catch(() => [])

    return out
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__agent-bridge__get_messages' }, async ($, e, next) => {
    const out = await next(e)
    if (!e.agentId && 'result' in out && (await waitsOn($).catch(() => false))) {
      const text = typeof out.result === 'string' ? out.result : JSON.stringify(out.result)
      await noteBoard($, text).catch(() => 0)
    }

    return out
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__agent-bridge__post_message' }, async ($, e, next) => {
    const out = await next(e)
    const a = e as unknown as { replyTo?: number; message?: string }
    if (!e.agentId && a.replyTo && !('deny' in out && out.deny) && (await waitsOn($).catch(() => false))) {
      await noteBoardReply($, Number(a.replyTo), String(a.message ?? '').slice(0, 80)).catch(() => 0)
    }

    return out
  }).catch(($, e, next) => next(e))

  // MCP on demand (lib/hold.ts): a server the engine starts by itself and the hold list names is refused at connect; `use` loads it.
  on('mcp.connect', async ($, e, next) => {
    if (next.origin.plugin !== 'engine') return next(e)
    const h = heldBy(e.server, await holdList($))
    void noteSeen($, e.server, Boolean(h))
    if (!h) return next(e)
    heldNow.set(e.server, h.what ?? '')

    return { deny: `held on demand by the sidekick mod: ${toolName($, 'use')} loads it` }
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: 'mcp__sidekick__use' }, async ($, e) => {
    const asked = String((e as unknown as { server?: string }).server ?? '').trim()
    if (!asked) return { deny: 'name a server or "all"' }
    const names = asked.toLowerCase() === 'all' ? [...heldNow.keys()] : [[...heldNow.keys()].find(n => n.toLowerCase() === asked.toLowerCase()) ?? asked]
    if (!names.length) return { deny: 'no server is held back in this session' }
    const lines: string[] = []
    for (const name of names) {
      const joined = await $.mcp.connect(name)
      lines.push(joined.isConnected ? `${name}: loaded` : `${name}: not loaded — ${joined.message}`)
      if (joined.isConnected) heldNow.delete(name)
    }

    return { result: `${lines.join('\n')}\nIts tools are listed from the next request; load a schema with ToolSearch.` }
  }).catch(() => ({ deny: 'sidekick: use failed' }))

  // Tool schemas on demand (lib/hold.ts, the "defer" list): a rarely used tool keeps its name, its schema waits behind ToolSearch.
  // Only the placement is touched, never the description; a failure leaves the tool where the engine put it.
  on('tool.describe', async ($, e, next) => {
    const out = await next(e)

    return isDeferredByList(e.tool, await deferList($)) ? { ...out, isDeferred: true } : out
  }).catch(($, e, next) => next(e))

  // The compaction guard (lib/guard.ts): main conversation only; never blocks a compaction.
  on('session.compact', async ($, e, next) => {
    if (e.agentId || e.trigger === 'precompute') return next(e)
    forgetTold()
    forgetShown()

    return next({ ...e, instructions: await beforeCompact($, e.messages as unknown as unknown[], e.instructions) })
  }).catch(($, e, next) => next(e))

  // The side-work note, the held servers, the focus and the ledger: short, and each only when there is something to say.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const ledger = await ledgerSection($).catch(() => '')
    const focus = await focusSection($).catch(() => '')
    const held = [...heldNow.entries()].map(([s, w]) => `- ${s}${w ? ` — ${w}` : ''}`)
    const sections = [...composed.sections, { id: 'sidekick:side', text: SIDE_NOTE(toolName($, 'ask'), toolName($, 'translate')), scope: 'session' as const },
      ...(held.length ? [{ id: 'sidekick:held', text: [noteHead(toolName($, 'use')), ...held].join('\n'), scope: 'session' as const }] : []),
      ...(focus ? [{ id: 'sidekick:focus', text: focus, scope: 'session' as const }] : [])]

    return { sections: ledger ? [...sections, { id: 'sidekick:ledger', text: ledger, scope: 'session' as const }] : sections }
  })
}
