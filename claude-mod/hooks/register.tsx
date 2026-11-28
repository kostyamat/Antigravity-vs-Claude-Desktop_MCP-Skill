import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Summary } from '../types'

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

  on('session.start', async ($, e, next) => {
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

        const parts: string[] = []
        if (s.window && s.window.unread > 0) parts.push(`📮 ${s.window.unread}`)
        if (s.stands.length > 0) {
          parts.push(`🔧 ${s.stands.map(x => x.stand + (x.mine ? '*' : '')).join(',')}`)
        }
        if (s.paused) parts.push('⏸ board stopped')
        if (s.window && s.window.listening === false) parts.push('💤 not listening')
        if (s.quota) parts.push(`Gemini ${s.quota.leftPct}%`)
        $.ui.status(parts.length > 0 ? parts.join(' · ') : 'board ok')

        const urgent = s.window?.urgent ?? []
        const fresh = urgent.filter(u => u.id > seen)
        if (fresh.length > 0) {
          $.ui.toast(`Board: ${fresh.length} new for this window (#${fresh[fresh.length - 1].id})`)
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
