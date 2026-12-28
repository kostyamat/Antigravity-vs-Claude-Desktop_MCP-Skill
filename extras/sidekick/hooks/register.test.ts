import { expect, mock, test } from 'claude-code/testing'

import { accept, brief, cutLine, find, months, nextId, ownerQueue, ownSteps, rareMatches, reject, section, split, statusFor, stems } from '../lib/ledger'
import type { Candidate, Entry } from '../lib/ledger'
import { DEFAULT_DEFER, isDeferredByList } from '../lib/hold'
import { homeFrom } from '../lib/paths'
import { nowBlock } from '../lib/focus'
import { isPerson } from '../lib/ledger-tools'
import { atMs, boardNotes, isEcho, msgKey, parseSender, waitEntry, waitsBlock, waitsOf } from '../lib/waits'

// A refusal served at tool.run reaches the caller as the tool's error; an answer, as its result.
const said = (r: { deny?: string; text?: string; result?: unknown }) =>
  String(r.deny ?? r.text ?? (typeof r.result === 'string' ? r.result : JSON.stringify(r.result)))
const E = (id: number, kind: Entry['kind'], text: string, keys: string[], extra: Partial<Entry> = {}): Entry => ({ id, at: '2026-12-04 08:00 CET', kind, keys, text, status: 'open', ...extra })

test('ledger: records are kept, work is open; the archive takes closed and kept entries older than the cutoff, never open work', () => {
  expect(statusFor('decision')).toBe('kept')
  expect(statusFor('result')).toBe('kept')
  expect(statusFor('todo')).toBe('open')
  expect(statusFor('defect')).toBe('open')
  const list = [
    E(1, 'todo', 'old open work', [], { at: '2026-12-01 08:00 CET' }),
    E(2, 'decision', 'old decision', [], { at: '2026-12-01 09:00 CET', status: 'kept' }),
    E(3, 'todo', 'old closed work', [], { at: '2026-11-30 09:00 CET', status: 'done' }),
    E(4, 'result', 'new result', [], { at: '2026-12-12 09:00 CET', status: 'kept' }),
  ]
  const s = split(list, '2026-12-10')
  expect(s.live.map(e => e.id)).toEqual([1, 4])
  expect([...s.archived.keys()].sort()).toEqual(['2026-11', '2026-12'])
  expect(s.archived.get('2026-12')!.map(e => e.id)).toEqual([2])
  expect(months('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  // a kept decision is not in the owner's queue, and its brief carries no status tag
  expect(ownerQueue([E(5, 'decision', 'd', [], { quote: 'q', status: 'kept' }), E(6, 'todo', 't', [])]).map(e => e.id)).toEqual([6])
  expect(brief(list[1] as Entry)).toBe('#2 decision — old decision')
  // an accepted record is kept; a closing may close a kept entry
  const a = accept([E(7, 'decision', 'x', [], { status: 'kept' })], [
    { id: 8, at: 'a', kind: 'result', keys: [], text: 'built' },
    { id: 9, at: 'a', kind: 'close', keys: [], text: 'replaced by #12', closes: 7 },
  ], [8, 9], 'now')
  expect(a.taken.map(e => `${e.id} ${e.status}`)).toEqual(['10 kept', '7 done'])
})

test('ledger: search by key words, short lines, overdue, and a quiet day says nothing', () => {
  const list = [
    E(1, 'decision', 'No small helper; use the large model', ['small', 'large']),
    E(2, 'todo', 'Prove GPS after sleep on build 12', ['gps', 'sleep', 'build']),
    E(3, 'promise', 'Check the stand registry next round', ['registry', 'stand'], { due: '2026-12-04 06:00' }),
    E(4, 'next', 'x'.repeat(400), ['long'], { status: 'done' }),
  ]
  expect(stems('the GPS after sleeping')).toContain('gps')
  expect(find(list, 'gps sleep', { minScore: 3 }).map(e => e.id)).toEqual([2])
  expect(find(list, 'something unrelated entirely', { minScore: 3 })).toEqual([])
  expect(find(list, '', { overdueAt: '2026-12-04 08:30' }).map(e => e.id)).toEqual([3])
  expect(find(list, '', { overdueAt: '2026-12-04 05:00' })).toEqual([])
  expect(brief(list[3] as Entry).length).toBeLessThan(200)
  expect(nextId(list)).toBe(5)
  expect(section([], [], '2026-12-04 08:00 CET', 'f')).toBe('')
  const text = section(list, [], '2026-12-04 08:10 CET', 'D:/p/.agents/ledger/LEDGER.jsonl')
  expect(text).toContain("The owner's queue, oldest first (1 open)")
  expect(text).toContain('#2 todo')
  expect(text).toContain('OVERDUE')
  expect(text).toContain('#3 promise')
})

test("ledger: the owner's older requests stay on top however many promises and steps pile up after them", () => {
  const owner = [
    E(1, 'todo', 'Rework the boot animation', ['boot'], { at: '2026-12-01 10:00 CET', quote: 'rework the boot animation' }),
    E(2, 'decision', 'Ship one revision, not patches', ['revision'], { at: '2026-12-02 10:00 CET', quote: 'one revision' }),
    E(3, 'decision', 'A choice of the session itself, no owner words', ['own'], { at: '2026-12-02 11:00 CET' }),
  ]
  const noise = Array.from({ length: 60 }, (_, i) =>
    E(10 + i, i % 2 ? 'promise' : 'next', `step ${i}`, ['step'], { at: '2026-12-04 08:00 CET' }))
  const list = [...owner, ...noise]
  expect(ownerQueue(list).map(e => e.id)).toEqual([1, 2])
  const own = ownSteps(list)
  expect(own.current?.id).toBe(68)
  expect(own.promises.length).toBe(5)
  expect(own.olderPromises).toBe(25)
  // days later: yesterday's orders are still there, first, and the 30 superseded next steps are not shown
  const text = section(list, [], '2026-12-10 09:00 CET', 'f')
  const lines = text.split('\n')
  const head = lines.findIndex(l => l.startsWith("## The owner's queue"))
  expect(lines[head + 1]).toContain('#1 todo')
  expect(lines[head + 2]).toContain('#2 decision')
  expect(text).not.toContain('#3 decision')
  expect(text).not.toContain('#10 next')
  expect(text).toContain('+ 25 older open promises')
})

test("ledger: the secretary's candidates become entries only when accepted; a rejection drops them", () => {
  const ledger = [E(7, 'fact', 'old', ['old'])]
  const inbox: Candidate[] = Array.from({ length: 7 }, (_, i) => ({ id: 100 + i, at: 'x', kind: 'result', keys: ['k' + i], text: 'result ' + i, ref: 'board #' + (14000 + i) }))
  const a = accept(ledger, inbox, [101, 103, 999], '2026-12-04 09:00 CET')
  // one numbering for the ledger and the inbox: new entries come after the highest id of either file
  expect(a.taken.map(e => e.id)).toEqual([107, 108])
  expect(a.taken[0]).toMatchObject({ kind: 'result', ref: 'board #14001', status: 'kept' })
  expect(a.inbox.length).toBe(5)
  expect(a.missing).toEqual([999])
  expect(reject(inbox, [100, 102]).dropped).toBe(2)
  const big = section(ledger, inbox, '2026-12-04 09:00 CET', 'f')
  expect(big).toContain('Inbox: 7 candidate(s)')
  // at most 8 shown, the newest first; an UNCLAIMED result and a closing go to the top
  expect(big.split('\n').filter(l => /^#10\d result/.test(l)).length).toBe(7)
  const more = [...inbox, { id: 107, at: 'x', kind: 'result' as const, keys: [], text: 'r7' }, { id: 108, at: 'x', kind: 'result' as const, keys: [], text: 'UNCLAIMED for 5 h: helper posted done' }, { id: 109, at: 'x', kind: 'close' as const, keys: [], text: 'proved', closes: 1 }]
  const top = section(ledger, more, '2026-12-04 09:00 CET', 'f').split('\n')
  const at = top.findIndex(l => l.startsWith('## Inbox'))
  expect(top[at + 1]).toContain('UNCLAIMED')
  expect(top[at + 2]).toContain('close #1')
  expect(top.join('\n')).toContain('… and 2 more')
  const closed = accept([{ id: 1, at: 'a', kind: 'promise', keys: [], text: 'check X', status: 'open' }], more, [109], 'now')
  expect(closed.ledger[0]).toMatchObject({ id: 1, status: 'done', closed_at: 'now' })
  expect(closed.ledger.length).toBe(1)
})

test('ledger tools: they work on the project files and refuse a project without the folder', async ($, on) => {
  const files = new Map<string, string>()
  const emptied = new Set<string>() // files another program has just emptied and is still writing
  let tick = 1
  mock.env(on, { TEMP: 'C:/T' })
  mock.clock(on)
  on('session.cwd', () => ({ value: 'C:/proj' }))
  // The engine hands paths in the platform's style: compare them slash-normalised.
  const p = (e: unknown): string => String((e as { path: string }).path).replace(/\\/g, '/')
  on('fs.exists', (_, e) => ({ value: p(e) === 'C:/proj/.agents/ledger' }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: emptied.has(p(e)) ? 0 : files.get(p(e))?.length ?? 0, mtimeMs: files.has(p(e)) ? tick : 0, isLink: false } }))
  on('fs.read', (_, e) => ({ value: emptied.has(p(e)) ? '' : files.get(p(e)) ?? '' }))
  // tools/save.js as it behaves: a ledger is replaced only when it is still the file that was read
  let conflicts = 0
  on('process.run', (_, e) => {
    const { argv, init } = e as unknown as { argv: string[]; init?: { stdin?: string } }
    const file = String(argv[2]).replace(/\\/g, '/')
    expect(argv[1]?.endsWith('/tools/save.js')).toBe(true)
    if (argv[3]) {
      emptied.delete(file) // the other program has finished its write by now
      if (argv[3] !== `${files.get(file)?.length ?? 0}:${files.has(file) ? tick : 0}`) { conflicts += 1; return { value: { exitCode: 9, stdout: '', stderr: '' } } }
    }
    files.set(file, String(init?.stdin))
    tick += 1

    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })

  const added = said(await $.tool.call({ tool: 'mcp__sidekick__ledger_add', kind: 'decision', text: 'Use Haiku for screens', keys: ['haiku', 'screens'], quote: 'not Fable on the head unit' }))
  expect(added).toContain('recorded #1 decision')
  expect(files.get('C:/proj/.agents/ledger/LEDGER.jsonl')).toContain('"kind":"decision"')

  files.set('C:/proj/.agents/ledger/INBOX.jsonl', JSON.stringify({ id: 5, at: 'x', kind: 'result', keys: ['gps'], text: 'GPS proof done', ref: 'board #14470' }) + '\n')
  tick += 1
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_find', q: 'haiku screens' }))).toContain('#1 decision')
  // a candidate of the inbox is whole by its id too; an unknown id is said to be unknown
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_find', id: 5 }))).toContain('not accepted yet: #5 result — GPS proof done')
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_find', id: 77 }))).toBe('no entry #77')
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_accept', ids: [5] }))).toContain('#6 result')
  expect(files.get('C:/proj/.agents/ledger/INBOX.jsonl')?.trim()).toBe('')
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_close', id: 6, status: 'done', how: 'proof #14471' }))).toContain('[done: proof #14471]')
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_add', kind: 'nonsense', text: 'x', keys: [] }))).toContain('kind must be one of')

  // 24.12.2026: a ledger read in the moment another program had emptied it was taken for an empty one, and the add wrote one line over it
  const ledger = 'C:/proj/.agents/ledger/LEDGER.jsonl'
  tick += 1
  emptied.add(ledger)
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_add', kind: 'todo', text: 'after the race', keys: ['race'] }))).toContain('recorded #7 todo')
  expect(conflicts).toBe(1)
  expect(files.get(ledger)?.trim().split('\n').length).toBe(3)

  // 27.12.2026: an answer is the best 5, each cut to 400 characters; nothing is lost, the id gives the whole entry
  const long = `sleep ${'word '.repeat(300)}THE END`
  files.set(ledger, Array.from({ length: 9 }, (_, i) => JSON.stringify(E(20 + i, 'fact', long, ['sleep'], { status: 'kept' }))).join('\n') + '\n')
  tick += 1
  const few = said(await $.tool.call({ tool: 'mcp__sidekick__ledger_find', q: 'sleep' }))
  expect(few.split('\n').length).toBe(6)
  expect(few.length).toBeLessThan(2300)
  expect(few).toContain('5 of 9 matches')
  expect(few).toContain('id=<number>')
  expect(few).not.toContain('THE END')
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_find', q: 'sleep', limit: 9 })).split('\n').length).toBe(10)
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_find', id: 20 }))).toContain('THE END')
  // what the writer has just said does not come back whole
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ledger_add', kind: 'fact', text: long, keys: ['x'] })).length).toBeLessThan(150)
})

test('ledger: a message matches by two rare key words of an entry; short ones and those of machines match nothing', () => {
  const list = [
    ...Array.from({ length: 40 }, (_, i) => E(100 + i, 'fact', `head unit note ${i}`, ['unit', 'build'])),
    E(1, 'decision', 'One press of the held wheel key gives one step', ['wheel', 'volume', 'unit']),
    E(2, 'fact', 'The steering wheel is mentioned here, about the volume of a tank', ['tank']),
    E(3, 'todo', `Long\ntext ${'z'.repeat(500)}`, ['wheel', 'volume', 'hold'], { how: 'h'.repeat(500), status: 'done' }),
  ]
  expect(rareMatches(list, 'the wheel volume steps too slowly on the unit').map(e => e.id).sort()).toEqual([1, 3])
  expect(rareMatches(list, 'wheel volume')).toEqual([])
  expect(rareMatches(list, 'another build for this head unit please tonight')).toEqual([])
  expect(brief(list[42] as Entry, 160)).not.toContain('\n')
  const cut = cutLine(list[42] as Entry)
  expect(cut.length).toBe(400)
  expect(cut).toContain('#3 todo')
  expect(cutLine(list[40] as Entry).endsWith('…')).toBe(false)
  expect(isPerson('sdk', 'what about the wheel volume?')).toBe(true)
  expect(isPerson('', 'what about it?')).toBe(true)
  for (const k of ['peer', 'peer-send-message', 'task-notification', 'scheduled-trigger', 'plugin']) expect(isPerson(k, 'x')).toBe(false)
  expect(isPerson('sdk', 'Another Claude session sent a message:\n<cross-session-message from="a">x</cross-session-message>')).toBe(false)
})

test('tool schemas on demand: rarely used tools wait behind ToolSearch, the working tools and the machine\'s own never do', () => {
  const waits = (t: string) => isDeferredByList(t, DEFAULT_DEFER)
  for (const t of ['mcp__claude-artifacts__publish_files', 'mcp__Claude_Browser__computer', 'mcp__visualize__show_widget', 'Workflow', 'ScheduleWakeup',
    'SendUserFile', 'mcp__xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx__batch']) expect(waits(t)).toBe(true)
  for (const t of ['Bash', 'PowerShell', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Agent', 'Skill', 'ToolSearch', 'AskUserQuestion', 'mcp__machine__sh',
    'mcp__edit__apply', 'mcp__ccd_session__mark_chapter', 'mcp__terminal__read_terminal', 'mcp__rea-wsl__open_binary', 'mcp__claude-in-chrome__navigate',
    'mcp__agent-bridge__get_messages']) expect(waits(t)).toBe(false)
  // the owner's own list replaces the default one; an empty list turns it off; the machine's tools stay in front whatever a list says
  expect(isDeferredByList('Bash', ['Bash'])).toBe(true)
  expect(isDeferredByList('Workflow', [])).toBe(false)
  expect(isDeferredByList('mcp__machine__sh', ['mcp__*'])).toBe(false)
})

test('paths: data goes where SIDEKICK_HOME says, else under the home folder', () => {
  expect(homeFrom('X:\\data\\', 'X:\\Users\\someone')).toBe('X:/data')
  expect(homeFrom(undefined, 'X:\\Users\\someone')).toBe('X:/Users/someone/.claude/recall')
  expect(homeFrom(undefined, undefined, '/home/someone')).toBe('/home/someone/.claude/recall')
  expect(homeFrom()).toBe('./.claude/recall')
})

test('ask and translate run the plugin\'s own tools, wherever the plugin is installed', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_, e) => {
    ran.push((e as unknown as { argv: string[] }).argv)

    return { value: { exitCode: 0, stdout: 'the answer', stderr: '' } }
  })
  // the tool is found beside the plugin itself: a full path that ends in the plugin's own tools folder
  const own = (p: string | undefined, name: string) => Boolean(p && /^([A-Za-z]:)?\//.test(p) && p.endsWith(`/tools/${name}`) && !p.includes('\\'))
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ask', files: ['X:/a.log'], question: 'what failed?' }))).toContain('the answer')
  expect(ran[0]?.[0]).toBe('node')
  expect(own(ran[0]?.[1], 'ask.js')).toBe(true)
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ask', files: ['X:/a.log'], question: 'q', logcat: true }))).toContain('the answer')
  expect(own(ran[1]?.[1], 'logdigest.js')).toBe(true)
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__translate', files: ['X:/README.md'], to: 'uk' }))).toContain('the answer')
  expect(own(ran[2]?.[1], 'translate.js')).toBe(true)
  expect(ran[2]?.slice(2, 4)).toEqual(['--to', 'uk'])
  expect(said(await $.tool.call({ tool: 'mcp__sidekick__ask', files: [], question: '' }))).toContain('give files')
  expect(ran.length).toBe(3)
  // the answer limit and thinking reach both tools
  await $.tool.call({ tool: 'mcp__sidekick__ask', files: ['X:/a.log'], question: 'q', maxAnswer: 90000, thinkingOff: true })
  expect(ran[3]?.slice(-4)).toEqual(['--max-tokens', '32000', '--thinking-off', 'X:/a.log'])
  await $.tool.call({ tool: 'mcp__sidekick__ask', files: ['X:/a.log'], question: 'q', logcat: true, maxAnswer: 8000 })
  expect(ran[4]?.slice(-2)).toEqual(['--max-tokens', '8000'])
})

test('waits: the sender from the envelope, echoes skipped, one key per message, the entry, and the block with overdue first', () => {
  const msg = '<cross-session-message from="local_abc" from-name="wDSP">\nBuild ready, please install on 198.\n</cross-session-message>'
  expect(parseSender(msg)).toEqual({ id: 'local_abc', name: 'wDSP' })
  expect(parseSender('no envelope')).toBe(undefined)
  expect(isEcho('<x>Done: pushed e68a257.</x>')).toBe(true)
  expect(isEcho('ack')).toBe(true)
  expect(isEcho('Done. Can I take the stand now?')).toBe(false)
  expect(isEcho(msg)).toBe(false)
  // the same body inside another frame is the same message
  expect(msgKey(msg)).toBe(msgKey('Build ready, please install on 198.'))
  expect(msgKey(msg)).not.toBe(msgKey('Build ready, please install on 199.'))
  const w = waitEntry({ id: 'local_abc', name: 'wDSP' }, { waits: true, what: 'install on 198' }, 'session:local_abc', 'msg:x')
  expect(w).toEqual({ kind: 'ask', keys: ['wait', 'from:local_abc', 'wDSP', 'msg:x'], text: 'wDSP waits: install on 198', ref: 'session:local_abc' })
  expect(atMs('2026-12-13 16:40 CET')).toBe(Date.parse('2026-12-13T15:40:00Z'))
  const list = [
    E(1, 'ask', 'wDSP waits: install on 198', ['wait', 'from:a'], { at: '2026-12-13 16:30 CET' }),
    E(2, 'ask', 'Player waits: owner decision', ['wait', 'from:b'], { at: '2026-12-13 15:00 CET' }),
    E(3, 'ask', 'closed one', ['wait', 'from:a'], { at: '2026-12-13 14:00 CET', status: 'done' }),
    E(4, 'ask', 'a plain ask, not a wait', [], { at: '2026-12-13 14:00 CET' }),
  ]
  expect(waitsOf(list).map(e => e.id)).toEqual([1, 2])
  expect(waitsOf(list, 'a').map(e => e.id)).toEqual([1])
  const block = waitsBlock(list, Date.parse('2026-12-13T15:40:00Z'))
  expect(block).toContain('LINES WAITING ON YOU (2)')
  const rows = block.split('\n').slice(1)
  expect(rows[0]).toContain('OVERDUE #2 Player waits')
  // the moment it began, never the minutes passed: the row stays the same until the wait itself changes
  expect(rows[0]).toContain('since 12-13 15:00')
  expect(waitsBlock(list, Date.parse('2026-12-13T15:50:00Z'))).toBe(block)
  expect(rows[1]).toContain('#1 wDSP waits')
  expect(rows[1]).not.toContain('OVERDUE')
  expect(waitsBlock([], Date.now())).toBe('')
})

test('waits: board question and blocked notes are found, info notes are not', () => {
  const board = [
    '❓ #17125 🆕  wDSP (session local_x)  → Claude (session d:/p)   5m ago',
    '   [question · topic: stand]',
    'May I take 198 for the install?',
    '',
    '───',
    '',
    'ℹ️ #17126  QFPlayer (session local_y)  → Claude (session d:/p)   2m ago',
    '   [info · topic: x]',
    'Pushed.',
    '⛔ #17127 Translator (session local_z)  → Claude (session d:/p)   1m ago',
    '   [blocked · topic: strings]',
    'Waiting for the glossary file.',
  ].join('\n')
  const notes = boardNotes(board)
  expect(notes.map(n => [n.n, n.status, n.from])).toEqual([[17125, 'question', 'wDSP'], [17127, 'blocked', 'Translator']])
  expect(notes[0]!.body).toContain('May I take 198')
})

test('waits: a READY hand-over on the board is a wait for the install; a plain info is not', () => {
  const board = [
    '• #18237 🆕  Claude (session local_u)  → Claude (session d:/p)   just now',
    'cod.ui 0.8.9 READY (G57). Module C:\\x.zip sha256 16a8',
    'ℹ️ #18238 Claude (session local_v)  → Claude (session d:/p)   just now',
    '   [info · topic: x]',
    'Pushed, nothing ready yet.',
  ].join('\n')
  const notes = boardNotes(board)
  expect(notes.map(n => [n.n, n.status])).toEqual([[18237, 'ready']])
  expect(notes[0]!.body).toContain('0.8.9 READY')
})

test('focus: the NOW block holds the waits and the owner\'s open orders of the last 18 h only', () => {
  const now = atMs('2026-12-15 21:00 CET')
  const mk = (id: number, at: string, extra: Partial<Entry> = {}): Entry => ({ id, at, kind: 'todo', status: 'open', text: `order ${id}`, keys: [], ...extra }) as Entry
  const list = [mk(1, '2026-12-13 10:00 CET'), mk(2, '2026-12-15 20:00 CET'), mk(3, '2026-12-15 20:30 CET', { status: 'done' } as Partial<Entry>),
    mk(4, '2026-12-15 20:40 CET', { kind: 'ask', keys: ['wait', 'from:local_x'], text: 'repair waits: install w154' } as Partial<Entry>)]
  const first = nowBlock(list, now, true)
  const b = first.text
  expect(b).toContain('LINES WAITING ON YOU (1)')
  expect(b).toContain('#2 order 2')
  expect(b).not.toContain('#1 order 1')
  expect(b).not.toContain('#3 order 3')
  expect(nowBlock([mk(1, '2026-12-13 10:00 CET')], now, true).text).toBe('')

  // the next prompt: nothing changed (time alone is no change) = nothing at all
  const later = now + 5 * 60000
  expect(nowBlock(list, later, true, first.seen).text).toBe('')
  // a wait becomes overdue: that row once, and not again
  const over = nowBlock(list, now + 40 * 60000, true, first.seen)
  expect(over.text).toContain('OVERDUE #4 repair waits')
  expect(over.text).not.toContain('#2 order 2')
  expect(nowBlock(list, now + 90 * 60000, true, over.seen).text).toBe('')
  // a new order: only its row; a closed one: its id
  const more = [...list.map(e => (e.id === 2 ? { ...e, status: 'done' as const } : e)), mk(5, '2026-12-15 21:02 CET')]
  const d = nowBlock(more, later, true, first.seen)
  expect(d.text).toContain('#5 order 5')
  expect(d.text).toContain('Closed since they were last shown: #2')
  expect(d.text).not.toContain('#4 repair')
  // an order that only grew older than 18 h is not called closed
  expect(nowBlock(list, now + 17.5 * 3600_000, false, first.seen).text).toBe('')
  // what the block after a compaction already holds is not repeated, and counts as shown
  const beside = nowBlock(list, now, true, undefined, new Set([2]))
  expect(beside.text).not.toContain('order 2')
  expect(beside.text).toContain('LINES WAITING ON YOU')
  expect(nowBlock(list, later, true, beside.seen).text).toBe('')
  // more than 8: the newest 8 and where the rest is; the rest is not dribbled out later
  const many = Array.from({ length: 12 }, (_, i) => mk(30 + i, '2026-12-15 20:00 CET'))
  const m = nowBlock(many, now, true)
  expect(m.text).toContain('4 older of today: ledger_find status=open')
  expect(nowBlock(many, now, true, m.seen).text).toBe('')
})

test('prompt: the NOW block rides once, again after a refused prompt, never with every prompt', async ($, on) => {
  mock.env(on, { TEMP: 'C:/T' })
  on('session.cwd', () => ({ value: 'C:/proj' }))
  on('session.id', () => ({ value: 's1' }))
  const at = new Date(Date.now() + 3600_000).toISOString().slice(0, 16).replace('T', ' ') + ' CET'
  const raw = JSON.stringify(E(1, 'todo', 'fix the sleep', ['sleep'], { at })) + '\n'
  const p = (e: unknown): string => String((e as { path: string }).path).replace(/\\/g, '/')
  const isLedger = (e: unknown) => p(e) === 'C:/proj/.agents/ledger/LEDGER.jsonl'
  on('fs.exists', (_, e) => ({ value: p(e) === 'C:/proj/.agents/ledger' }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: isLedger(e) ? raw.length : 0, mtimeMs: 7, isLink: false } }))
  on('fs.read', (_, e) => ({ value: isLedger(e) ? raw : '' }))
  const got: string[] = []
  let refuse = true
  on('prompt.submit', (_, e) => { got.push((e.context ?? []).join('\n')); return refuse ? { drop: 'no' } : { text: e.text } })
  await $.prompt.submit({ text: 'go on' })
  refuse = false
  await $.prompt.submit({ text: 'go on' })
  await $.prompt.submit({ text: 'go on' })
  expect(got.map(g => g.includes('#1 fix the sleep'))).toEqual([true, true, false])
})
