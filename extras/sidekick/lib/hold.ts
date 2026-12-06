import type { EngineInterface } from 'claude-code'

import { dataHome } from './paths'

// MCP servers on demand. Not every session needs a database, a browser driver or a reverse-engineering toolkit, yet a configured server
// starts in every session and its tools ride in every request. A held server: no process, none of its tools or names in any request; the
// plugin's `use` tool loads it in the session that needs it.
// The list is a file, edited without a rebuild: <data home>/mcp_hold.json
//   { "hold": [ { "server": "supabase", "what": "the project database" }, ... ], "defer": [ "mcp__some-server__*", ... ] }
// Every server name the engine starts is written to mcp_seen.json beside it, so the list can be made exact.
// Only servers the engine itself connects pass here; what a desktop app provides on its own (its extensions, its connectors) does not.

async function holdFile($: EngineInterface): Promise<string> {
  return `${await dataHome($)}/mcp_hold.json`
}

async function seenFile($: EngineInterface): Promise<string> {
  return `${await dataHome($)}/mcp_seen.json`
}

export type Held = { server: string; what?: string }

// Nothing is held until the person lists it: which servers a machine has is its own business.
export const DEFAULT_HOLD: Held[] = []

const norm = (s: string): string => s.toLowerCase().replace(/[\s_]+/g, ' ')

// '*' matches any run of characters; case, spaces and underscores do not matter.
export const matches = (server: string, pattern: string): boolean => {
  const re = new RegExp('^' + norm(pattern).split('*').map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')

  return re.test(norm(server))
}

// Tool schemas on demand. Measured in a desktop session: 67 tool schemas, 187 000 characters (about 47 000 tokens), ride in EVERY request of
// every session, and more than half of that is tools a coding session almost never calls (publishing pages, the built-in browser, widgets, workflows,
// plugin suggestions). A tool named here keeps its name in the list and its schema is loaded by ToolSearch when a task needs it, exactly like an MCP
// server's tool. Patterns are on the tool's name, '*' as in the hold list. The file's "defer" list replaces this one; "defer": [] turns it off.
// A placement changes only in a new conversation (the engine keeps a running one's tool block), so nothing is re-read because of it.
export const DEFAULT_DEFER: string[] = [
  'mcp__claude-artifacts__*',
  'mcp__Claude_Browser__*',
  'mcp__visualize__*',
  'mcp__*-*-*-*-*__*', // claude.ai connectors, named by id
  'Workflow',
  'ScheduleWakeup',
  'ReportFindings',
  'SuggestPluginInstall',
  'SuggestSkills',
  'SearchPlugins',
  'ListAgents',
  'SendUserFile',
]

let cache: { at: number; list: Held[]; defer: string[] } | undefined

async function load($: EngineInterface): Promise<{ list: Held[]; defer: string[] }> {
  const now = await $.clock.now()
  if (cache && now - cache.at < 60000) return cache
  let list = DEFAULT_HOLD
  let defer = DEFAULT_DEFER
  try {
    const file = await holdFile($)
    if (await $.fs.exists(file)) {
      const body = JSON.parse(await $.fs.read(file)) as { hold?: Held[]; defer?: string[] }
      if (Array.isArray(body.hold)) list = body.hold.filter(h => h && typeof h.server === 'string')
      if (Array.isArray(body.defer)) defer = body.defer.filter(p => typeof p === 'string' && p)
    } else {
      await $.fs.write(file, JSON.stringify({ hold: DEFAULT_HOLD, defer: DEFAULT_DEFER }, null, 2))
    }
  } catch {
    list = DEFAULT_HOLD
    defer = DEFAULT_DEFER
  }
  cache = { at: now, list, defer }

  return cache
}

export async function holdList($: EngineInterface): Promise<Held[]> {
  return (await load($)).list
}

// Is this tool's schema to wait behind ToolSearch. A mod's own wide tools never are: they are what replaces the chains of calls.
export const isDeferredByList = (tool: string, patterns: readonly string[]): boolean =>
  !/^mcp__(machine|edit|sidekick)__/.test(tool) && patterns.some(p => matches(tool, p))

export async function deferList($: EngineInterface): Promise<string[]> {
  return (await load($)).defer
}

export const heldBy = (server: string, list: readonly Held[]): Held | undefined => list.find(h => matches(server, h.server))

export async function noteSeen($: EngineInterface, server: string, held: boolean): Promise<void> {
  try {
    const file = await seenFile($)
    const seen = (await $.fs.exists(file)) ? (JSON.parse(await $.fs.read(file)) as Record<string, { held: boolean; last: string }>) : {}
    const prev = seen[server]
    if (prev && prev.held === held) return
    seen[server] = { held, last: new Date(await $.clock.now()).toISOString() }
    await $.fs.write(file, JSON.stringify(seen, null, 2))
  } catch {
    // only a note
  }
}

export const noteHead = (useTool: string): string =>
  `MCP servers held back on this machine (not loaded, cost nothing). Load one only when the task needs it: ${useTool}({server: "<name>"}).`
