import type { EngineInterface } from 'claude-code'

// MCP servers kept out of a session's start, on the owner's list (the board's Settings tab: "MCP servers loaded on demand").
// A server on it is not started with the session — no process, none of its tools in every request — and a session loads it
// with the `use` tool when it needs it. Measured on one machine: two reverse-engineering servers and eight connectors were
// 11 000 tokens of a 67 000-token start, and 13 sessions of 58 used any of them.

const BOARD = 'http://127.0.0.1:8787'
const FRESH_MS = 60000

let cached: { at: number; list: string[] } | undefined

// The list from the board, kept a minute. A board that does not answer holds nothing back: a server is never lost to it.
export async function heldList($: EngineInterface): Promise<string[]> {
  const now = await $.clock.now()
  if (cached && now - cached.at < FRESH_MS) return cached.list
  let list: string[] = []
  try {
    const res = await $.http.fetch(`${BOARD}/api/mod/summary`)
    if (res.ok) {
      const body = JSON.parse(res.text) as { hold?: unknown }
      if (Array.isArray(body.hold)) list = body.hold.map(String)
    }
  } catch {
    list = []
  }
  cached = { at: now, list }

  return list
}

export const forgetList = (): void => {
  cached = undefined
}

// A pattern is a name, or a prefix ending in `*`; names compare without regard to case.
export const isHeld = (server: string, held: readonly string[]): boolean => {
  const name = server.toLowerCase()

  return held.some(pattern => {
    const p = pattern.toLowerCase()

    return p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : name === p
  })
}

// What `use` was asked for: "all" is every server held back in this session; else the one named.
export const targets = (what: string, heldNow: ReadonlySet<string>): string[] => {
  const asked = what.trim()
  if (asked.toLowerCase() === 'all') return [...heldNow]
  const exact = [...heldNow].find(name => name.toLowerCase() === asked.toLowerCase())

  return [exact ?? asked]
}
