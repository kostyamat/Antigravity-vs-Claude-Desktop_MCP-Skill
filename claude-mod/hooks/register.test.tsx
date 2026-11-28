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
