import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'agent-bridge-board',
  component: 'Pane',
  requestId: 'agent-bridge-board',
  props: {
    title: 'Agent Bridge',
    isFocused: false,
    bodyColumns: 50,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const SUMMARY = {
  at: '2026-11-28T17:00:00Z',
  paused: false,
  window: { id: 'local_x', name: 'repos', unread: 2, urgent: [{ id: 7, from: 'Claude', status: 'question', topic: 'stand' }], listening: false },
  stands: [{ stand: '198', holder: 'qfplayer_fork', mine: false, minutes: 12, stale: false, note: 'install' }],
  helpers: 1,
  courier: { lastHour: 3, failed: 1 },
  quota: { leftPct: 9, reset: '2026-11-28T20:04:27Z' },
}

test('the board is asked for this window; the status line and a toast follow, and it is asked again', async ($, on) => {
  const urls: string[] = []
  const said: string[] = []
  const toasts: string[] = []
  const clock = mock.clock(on)
  mock.env(on, { CLAUDE_CODE_HOST_SESSION_ID: 'local_x' })
  on('command.register', () => ({ value: { command: 'board' } }))
  on('tool.register', () => ({ value: { tool: 'use' } }))
  on('http.fetch', (_, e) => {
    urls.push(e.url)

    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(SUMMARY) } }
  })
  on('ui.status', (_, e) => {
    said.push(String(e.text))

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text))

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  expect(urls[0]).toBe('http://127.0.0.1:8787/api/mod/summary?window=local_x')
  const line = said.join('|')
  expect(line).toContain('📮 2')
  expect(line).toContain('🔧 198')
  expect(line).toContain('💤')
  expect(line).toContain('Gemini 9%')
  expect(toasts.length).toBe(1)
  expect(toasts[0]).toContain('#7')

  await clock.advance(20000)
  expect(urls.length).toBe(2)
  expect(toasts.length).toBe(1)
})

test('a board that does not answer is said on the status line', async ($, on) => {
  const said: string[] = []
  const clock = mock.clock(on)
  mock.env(on, { CLAUDE_CODE_HOST_SESSION_ID: 'local_x' })
  on('command.register', () => ({ value: { command: 'board' } }))
  on('tool.register', () => ({ value: { tool: 'use' } }))
  on('http.fetch', () => ({ value: { status: 503, ok: false, headers: {}, text: '' } }))
  on('ui.status', (_, e) => {
    said.push(String(e.text))

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  expect(said).toContain('board offline')
})

test('the pane draws what the board said, on every surface', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: e.key === 'summary' ? SUMMARY : false, version: 1 } }))

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /2 unread/ }))?.text).toContain('2 unread')
    expect((await ui.find({ type: 'Text', text: /198 — qfplayer_fork/ }))?.text).toContain('12 min')
    expect((await ui.find({ type: 'Text', text: /Gemini quota 9% left/ }))?.text).toContain('9%')
    await ui.unmount()
  }
})

test('a board that is down and never heard from is said in the pane', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: e.key === 'summary' ? null : true, version: 1 } }))

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('The board does not answer.')
  await ui.unmount()
})

// ── lean: MCP on demand and project knowledge ──
import { isHeld, targets, withKeep } from '../lib/lean'
import { frontmatter, indexText, matching } from '../lib/knowledge'

test('lean: a server on the owner\'s list is held back, by name or by a * prefix, whatever its case', () => {
  const held = ['rea', 'claude.ai *']
  for (const name of ['rea', 'REA', 'claude.ai Gmail', 'Claude.ai Google Drive']) expect(isHeld(name, held)).toBe(true)
  for (const name of ['rea-wsl', 'agent-bridge', 'plugin:adb-mcp:adb']) expect(isHeld(name, held)).toBe(false)
  expect(isHeld('anything', [])).toBe(false)
  const now = new Set(['rea', 'claude.ai Gmail'])
  expect(targets('all', now)).toEqual(['rea', 'claude.ai Gmail'])
  expect(targets(' CLAUDE.AI gmail ', now)).toEqual(['claude.ai Gmail'])
  expect(targets('other', now)).toEqual(['other'])
})

test('lean: the use tool loads a held server; with none held it says so', async ($, on) => {
  on('mcp.connect', (_, e) => ({ value: { isConnected: true, server: String((e as unknown as { server: string }).server) } }))
  const named = await $.tool.call({ tool: 'mcp__agent-bridge-board__use', server: 'rea' })

  expect(typeof named.result === 'string' ? named.result : JSON.stringify(named.result)).toContain('rea: loaded')
  const all = await $.tool.call({ tool: 'mcp__agent-bridge-board__use', server: 'all' })

  expect(String(all.deny ?? all.text ?? JSON.stringify(all.result))).toContain('no server is held back')
})

test('knowledge: a topic file is a frontmatter; its paths pick the files it belongs to; the list is one line each', () => {
  expect(frontmatter('---\nid: tef\ntitle: TEF6686 canon\nwhen: tuner work\npaths: tef6686|rds\n---\nbody')).toEqual({
    id: 'tef', title: 'TEF6686 canon', when: 'tuner work', paths: 'tef6686|rds',
  })
  expect(frontmatter('no frontmatter here')).toBeNull()
  const topics = [
    { id: 'tef', title: 'TEF6686 canon', when: 'tuner work', paths: 'tef6686|rds', file: 'C:/p/.agents/TEF.md', size: 100 },
    { id: 'misc', title: 'Misc', when: 'never by path', paths: '', file: 'C:/p/.agents/MISC.md', size: 100 },
  ]
  expect(matching(topics, 'C:/p/src/TEF6686_driver.c').map(t => t.id)).toEqual(['tef'])
  expect(indexText(topics)).toContain('- tef — TEF6686 canon. When: tuner work. File: C:\\p\\.agents\\TEF.md')
})

test('knowledge: a file the session reads points at its topic once; a relative path is read from the session folder', async ($, on) => {
  on('session.cwd', () => ({ value: 'C:/p' }))
  on('fs.list', () => ({ value: [{ name: 'TEF.md', kind: 'file', size: 9000, mtimeMs: 1, isLink: false }, { name: 'HANDOFF.md', kind: 'file', size: 9000, mtimeMs: 1, isLink: false }] }))
  on('fs.read', () => ({ value: '---\nid: tef\ntitle: TEF canon\nwhen: tuner work\npaths: tef6686\n---\nlong body' }))
  on('tool.call', () => ({ result: 'file text' }))

  const first = await $.tool.call({ tool: 'Read', file_path: 'src/tef6686.c' })

  expect((first.context ?? []).join('\n')).toContain('Topic "tef" (TEF canon) is relevant to this file')
  const second = await $.tool.call({ tool: 'Read', file_path: 'C:/p/src/tef6686.h' })
  expect(second.context ?? []).toEqual([])
})

test('compact: what to keep is added to what the owner typed, and is there when he typed nothing', () => {
  expect(withKeep('stress the slice')).toMatch(/^stress the slice\n\nKeep, in this order/)
  expect(withKeep(undefined)).toMatch(/^Keep, in this order: \(1\) the owner's latest instructions/)
  expect(withKeep('')).toBe(withKeep(undefined))
})
