import type { EngineInterface } from 'claude-code'

// Where the plugin keeps what it writes, and where its own node tools are. Nothing here names a machine or a person:
//   data   SIDEKICK_HOME if set, else <home>/.claude/recall   (the hold list, what was seen, a ledger for a folder with no project files)
//   tools  <the plugin's folder>/tools                        (guard.js, ask.js, translate.js, logdigest.js; they run with `node`)

const slash = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '')

// The data folder from what the environment says (pure: the engine's calls are in dataHome).
export const homeFrom = (set?: string, userProfile?: string, home?: string): string =>
  set ? slash(set) : `${slash(userProfile || home || '.')}/.claude/recall`

export async function dataHome($: EngineInterface): Promise<string> {
  return homeFrom(
    await $.env.get('SIDEKICK_HOME').catch(() => undefined),
    await $.env.get('USERPROFILE').catch(() => undefined),
    await $.env.get('HOME').catch(() => undefined),
  )
}

export function toolFile($: EngineInterface, name: string): string {
  return `${slash($.plugin.root)}/tools/${name}`
}

// The model-facing name of one of this plugin's tools (`mcp__<plugin>__<name>`), whatever the plugin is installed as.
export function toolName($: EngineInterface, name: string): string {
  return `mcp__${$.plugin.name}__${name}`
}
