import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Summary } from '../types'
import { attach, forget, indexText, load } from '../lib/knowledge'
import { forgetList, heldList, isHeld, targets, withKeep } from '../lib/lean'

// The Agent Bridge board beside the chat. It asks the board on this machine for a few hundred
// bytes (/api/mod/summary, mod-summary.js in the bridge) every PERIOD ms and shows what a window
// needs to see: its own unread mail, who holds which stand, whether the board is stopped, the
// quota left. Nothing is written to the board from here: the mod only looks.
const PANE = 'agent-bridge-board'
const BOARD = 'http://127.0.0.1:8787'
const PERIOD = 20000

const summary = atom({ plugin: 'agent-bridge-board', key: 'summary' } as const, null)
const isOffline = atom({ plugin: 'agent-bridge-board', key: 'isOffline' } as const, false)

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined
  let seen = 0
  const touched = new Set<string>()      // topics already pointed at in this conversation (lib/knowledge.ts)
  const heldNow = new Set<string>()      // MCP servers held back at this session's start (lib/lean.ts)
  let advice = ''                        // what the board says about this lead's helpers' quota, while it matters (helper-advice.js)

  on('session.start', async ($, e, next) => {
    forget()
    forgetList()
    touched.clear()
    await $.tool.register({
      name: 'use',
      description: 'Load an MCP server that was held back at start (the board\'s Settings tab lists them): server = its name as /mcp lists it, or "all".',
      inputSchema: { type: 'object', properties: { server: { type: 'string' } }, required: ['server'] },
      isDeferred: false,
    })
    await $.command.register({
      name: 'board',
      description: 'Show the Agent Bridge board in a pane: your unread mail, stands, quota',
    })
    const windowId = (await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')) ?? ''
    const url = `${BOARD}/api/mod/summary?window=${encodeURIComponent(windowId)}`

    const poll = async () => {
      try {
        const res = await $.http.fetch(url)
        if (!res.ok) throw new Error(`board answered ${res.status}`)
        const s = JSON.parse(res.text) as Summary
        await update($, summary, () => s)
        await update($, isOffline, () => false)
        advice = s.advice ?? ''

        const parts: string[] = []
        if (s.window && s.window.unread > 0) parts.push(`📮 ${s.window.unread}`)
        if (s.stands.length > 0) {
          parts.push(`🔧 ${s.stands.map(x => x.stand + (x.mine ? '*' : '')).join(',')}`)
        }
        if (s.paused) parts.push('⏸ board stopped')
        if (s.window && s.window.listening === false) parts.push('💤 not listening')
        if (s.quota) parts.push(`Gemini ${s.quota.leftPct}%${s.quota.minToFloor ? ' ~' + s.quota.minToFloor + 'm' : ''}`)
        $.ui.status(parts.length > 0 ? parts.join(' · ') : 'board ok')

        const urgent = s.window?.urgent ?? []
        const fresh = urgent.filter(u => u.id > seen)
        if (fresh.length > 0) {
          $.ui.toast(`Board: ${fresh.length} new for this window (#${fresh[fresh.length - 1]?.id})`)
        }
        for (const u of urgent) seen = Math.max(seen, u.id)
      } catch {
        await update($, isOffline, () => true)
        $.ui.status('board offline')
      }
    }

    void poll()
    timer?.cancel()
    timer = $.clock.every(PERIOD, () => void poll())

    return next(e)
  })

  // MCP on demand: a server the engine joins by itself at session start and the owner listed on the board is held back —
  // nothing is dialed, no process starts, its tools are not listed. This plugin's own $.mcp.connect (origin: it) passes.
  on('mcp.connect', async ($, e, next) => {
    if (next.origin.plugin !== 'engine') return next(e)
    const isHeldNow = isHeld(e.server, await heldList($))
    if (isHeldNow) heldNow.add(e.server)
    $.ui.log('mcp.connect: ' + e.server + (isHeldNow ? ' — held' : ''), { to: 'debug' })

    return isHeldNow ? { deny: 'held on demand: the use tool loads it' } : next(e)
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: 'mcp__agent-bridge-board__use' }, async ($, e) => {
    const asked = String((e as unknown as { server?: string }).server ?? '')
    if (!asked.trim()) return { deny: 'name a server (as /mcp lists it) or "all"' }
    const names = targets(asked, heldNow)
    if (!names.length) return { deny: 'no server is held back in this session' }
    const lines: string[] = []
    for (const name of names) {
      const joined = await $.mcp.connect(name)
      lines.push(joined.isConnected ? `${name}: loaded` : `${name}: not loaded — ${joined.message}`)
    }

    return { result: `${lines.join('\n')}\nTheir tools are listed from the next request; load a schema with ToolSearch.` }
  }).catch(() => ({ deny: 'agent-bridge-board: use failed' }))

  // Project knowledge on demand (lib/knowledge.ts): topic files under <project>/.agents/ with a frontmatter (id, title, when, paths)
  // are listed when a conversation starts and pointed at, once, when a tool touches a file they name. Not Bash: hooking it
  // would stop it moving to the background.
  on('prompt.context', async ($, e, next) => {
    const out = await next(e)
    const topics = await load($, await $.session.cwd())
    const extra = [
      ...(topics.length ? [{ name: 'projectKnowledge', text: indexText(topics) }] : []),
      // The lead is told about its helpers' quota here, and only while it is low or falling fast: no message, no wake-up, no alert.
      ...(advice ? [{ name: 'helperQuota', text: advice }] : []),
    ]

    return extra.length ? { ...out, blocks: [...out.blocks, ...extra] } : out
  }).catch(($, e, next) => next(e))
  on('tool.call', { tool: 'Read' }, async ($, e, next) => attach($, touched, String((e as unknown as { file_path?: string }).file_path ?? ''), await next(e))).catch(
    ($, e, next) => next(e),
  )
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => attach($, touched, String((e as unknown as { file_path?: string }).file_path ?? ''), await next(e))).catch(
    ($, e, next) => next(e),
  )
  on('tool.call', { tool: 'Write' }, async ($, e, next) => attach($, touched, String((e as unknown as { file_path?: string }).file_path ?? ''), await next(e))).catch(
    ($, e, next) => next(e),
  )
  on('tool.call', { tool: 'Grep' }, async ($, e, next) => attach($, touched, String((e as unknown as { path?: string }).path ?? ''), await next(e))).catch(
    ($, e, next) => next(e),
  )

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const held = await heldList($)
    if (!held.length) return composed

    return {
      sections: [
        ...composed.sections,
        {
          id: 'agent-bridge-board:held',
          text: `MCP servers not loaded at start: ${held.join(', ')}. Load one when you need its tools: mcp__agent-bridge-board__use({server: "<name>" | "all"}).`,
          scope: 'session' as const,
        },
      ],
    }
  }).catch(($, e, next) => next(e))

  // A subagent's or a fork's own compaction is left alone: only the main conversation is told what to keep.
  on('session.compact', (_$, e, next) => (e.agentId ? next(e) : next({ ...e, instructions: withKeep(e.instructions) }))).catch(
    (_$, e, next) => next(e),
  )

  on('command.run', { command: 'board' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Agent Bridge' })

    return { text: 'Board pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const s = await read($, summary)
    const isDown = await read($, isOffline)

    if (s === null) {
      return <Text dimColor>{isDown ? 'The board does not answer.' : 'Asking the board…'}</Text>
    }

    return (
      <Box flexDirection="column">
        {isDown && <Text color="red">The board does not answer; this is its last word.</Text>}
        {s.paused && <Text color="yellow">The owner stopped the board: nobody is woken.</Text>}
        {s.window && (
          <Box flexDirection="column">
            <Text bold>{s.window.name || 'this window'}</Text>
            <Text>
              {s.window.unread === 0 ? 'Nothing unread.' : `${s.window.unread} unread for it:`}
            </Text>
            {s.window.urgent.map(u => (
              <Text dimColor>
                #{u.id} {u.from} · {u.status}
                {u.topic ? ` · ${u.topic}` : ''}
              </Text>
            ))}
            {s.window.listening === false && (
              <Text color="yellow">It cannot hear the board: no watchman, no turn.</Text>
            )}
          </Box>
        )}
        <Text bold>Stands</Text>
        {s.stands.length === 0 && <Text dimColor>All free.</Text>}
        {s.stands.map(x => (
          <Text color={x.stale ? 'yellow' : undefined}>
            {x.stand} — {x.mine ? 'you' : x.holder}, {x.minutes} min
            {x.note ? ` (${x.note})` : ''}
            {x.stale ? ' [stale]' : ''}
          </Text>
        ))}
        <Text bold>Board</Text>
        <Text>
          Helpers {s.helpers} · courier {s.courier.lastHour} rings an hour
          {s.courier.failed > 0 ? `, ${s.courier.failed} failed` : ''}
        </Text>
        {s.quota && (
          <Text color={s.quota.leftPct <= 10 ? 'red' : undefined}>
            Gemini quota {s.quota.leftPct}% left, resets {s.quota.reset.slice(11, 16)}Z
          </Text>
        )}
      </Box>
    )
  })
}
