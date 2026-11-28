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

// What every compaction of the main conversation is told to keep (owner, 28.11.2026: a compaction should not lose the context). The
// automatic one at ~97 % has no instructions of its own; this gives it, and adds to a manual /compact's.
export const KEEP =
  'Keep, in this order: (1) the owner\'s latest instructions and decisions, quoted exactly, with their dates; (2) what is in progress and ' +
  'the exact next step; (3) open questions awaiting an answer, with their board message ids and rooms; (4) which files and commits are ' +
  'changed and verified, and what is installed where; (5) the reasons behind decisions, not only the decisions; (6) the path of the ' +
  'project slice (.agents/HANDOFF.md), which holds the rest. Drop: tool output already acted on, repeated attempts and dead ends — for ' +
  'a dead end keep one line saying what was ruled out and why.'

// What the summarizer is told: the owner's own instructions (a manual /compact) first, then what to keep.
export const withKeep = (instructions?: string): string => [instructions, KEEP].filter(Boolean).join('\n\n')
