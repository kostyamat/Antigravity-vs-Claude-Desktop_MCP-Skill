import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Summary } from '../types'
import { attach, forget, indexText, load } from '../lib/knowledge'

// The Agent Bridge board beside the chat. It asks the board on this machine for a few hundred
// bytes (/api/mod/summary, mod-summary.js in the bridge) every PERIOD ms and shows what a window
// needs to see: its own unread mail, who holds which stand, whether the board is stopped, the
// quota left. Nothing is written to the board from here: the mod only looks.
//
// One owner per thing (owner's order, 06.12.2026): MCP servers on demand (the hold list and the tool that loads one)
// and what a compaction keeps belong to the machine mod, which does both for every session whether the board is up
// or not. This mod did the same from the board's own list, so a session was told twice and two tools did one job;
// it no longer holds servers, registers no tool and leaves the compaction alone.
const PANE = 'agent-bridge-board'
const BOARD = 'http://127.0.0.1:8787'
const PERIOD = 20000

const summary = atom({ plugin: 'agent-bridge-board', key: 'summary' } as const, null)
const isOffline = atom({ plugin: 'agent-bridge-board', key: 'isOffline' } as const, false)

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined
  let seen = 0
  const touched = new Set<string>()      // topics already pointed at in this conversation (lib/knowledge.ts)
  let advice = ''                        // what the board says about this lead's helpers' quota, while it matters (helper-advice.js)

  on('session.start', async ($, e, next) => {
    forget()
    touched.clear()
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
        // What was said in its rooms and is not its mail: a quiet figure, never a toast, read on demand.
        if (s.window && (s.window.rooms ?? 0) > 0) parts.push(`💬 ${s.window.rooms}`)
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
