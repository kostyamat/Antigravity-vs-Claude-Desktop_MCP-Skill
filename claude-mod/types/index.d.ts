export type Urgent = { id: number; from: string; status: string; topic: string }
export type Summary = {
  at: string
  paused: boolean
  window: { id: string; name: string; unread: number; urgent: Urgent[]; listening: boolean | null } | null
  stands: { stand: string; holder: string; mine: boolean; minutes: number; stale: boolean; note: string }[]
  helpers: number
  courier: { lastHour: number; failed: number }
  quota: { leftPct: number; reset: string; minToFloor?: number | null } | null
  hold?: string[]
  advice?: string
}

declare module 'claude-code' {
  interface PluginState {
    'agent-bridge-board': { summary: Summary | null; isOffline: boolean }
  }
}
