import type { EngineInterface } from 'claude-code'

// Project knowledge read when the work needs it, not at every start (owner, 28.11.2026: «the information in the slices is
// important … let them structure it»). A project splits what is not needed at every start into topic files under
// `.agents/`, each with a frontmatter:
//
//   ---
//   id: tef6686-canon
//   title: TEF6686 tuner canon
//   when: working on the tuner, RDS or AF
//   paths: tef6686|tuner|rds            (optional: regex over the path of a file the session touches)
//   ---
//
// The conversation starts with the list of the topics (id, title, when). When a tool then reads, edits or searches a file
// whose path matches a topic's `paths`, the topic is pointed at once per conversation (a small one is put in whole).
// Nothing is injected that the session did not touch, and the session reads the rest itself from the list.

export type Topic = { id: string; title: string; when: string; paths: string; file: string; size: number }

const SKIP = /^(AGENTS|HANDOFF|TODO|DEBT|INDEX|DECISIONS)\.md$/i
const INLINE_MAX = 2500
const HEAD = 2048

// "key: value" lines between two --- lines at the very start; null when there is none.
export function frontmatter(head: string): Record<string, string> | null {
  const text = head.replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) return null
  const end = text.indexOf('\n---', 4)
  if (end < 0) return null
  const meta: Record<string, string> = {}
  for (const line of text.slice(4, end).split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line)
    const key = kv?.[1]
    if (key) meta[key] = (kv?.[2] ?? '').trim()
  }

  return meta
}

export const bodyOf = (text: string): string => text.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').trim()

const cache = new Map<string, Topic[]>()

// The topics of a project folder: only the head of each file is read.
export async function load($: EngineInterface, cwd: string): Promise<Topic[]> {
  const known = cache.get(cwd)
  if (known) return known
  const topics: Topic[] = []
  const dir = `${cwd}/.agents`
  let entries: { name: string; kind: string; size: number }[] = []
  try {
    entries = await $.fs.list(dir)
  } catch {
    entries = []
  }
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.md') || SKIP.test(entry.name)) continue
    try {
      const meta = frontmatter(await $.fs.read(`${dir}/${entry.name}`, { length: HEAD }))
      if (meta?.id && meta.title && meta.when) {
        topics.push({ id: meta.id, title: meta.title, when: meta.when, paths: meta.paths ?? '', file: `${dir}/${entry.name}`, size: entry.size })
      }
    } catch {
      // a file that cannot be read is not a topic
    }
  }
  topics.sort((a, b) => a.id.localeCompare(b.id))
  cache.set(cwd, topics)

  return topics
}

export const forget = (): void => cache.clear()

// The list the conversation starts with.
export function indexText(topics: readonly Topic[]): string {
  return (
    'Knowledge of this project is in topic files, not loaded now. Read one before the work it names ' +
    '(a topic is also pointed at when you touch a file it names):\n' +
    topics.map(t => `- ${t.id} — ${t.title}. When: ${t.when}. File: ${t.file.replace(/\//g, '\\')}`).join('\n')
  )
}

// Pure: the topics whose `paths` regex matches a file path.
export function matching(topics: readonly Topic[], filePath: string): Topic[] {
  const path = filePath.replace(/\//g, '\\').toLowerCase()

  return topics.filter(t => {
    if (!t.paths) return false
    try {
      return new RegExp(t.paths, 'i').test(path)
    } catch {
      return false
    }
  })
}

// What a tool call that touched `filePath` gets beside its result: the topics it is relevant to, once per conversation.
export async function attach<T extends { deny?: string; context?: readonly string[] }>(
  $: EngineInterface,
  seen: Set<string>,
  filePath: string,
  ran: T,
): Promise<T> {
  if (ran.deny || !filePath) return ran
  const cwd = await $.session.cwd()
  // A tool may give a path relative to the session's folder: the topics are matched against the whole path.
  const full = /^[A-Za-z]:[\\/]|^[\\/]/.test(filePath) ? filePath : `${cwd}/${filePath}`
  const fresh = matching(await load($, cwd), full).filter(t => !seen.has(cwd + '|' + t.id))
  if (!fresh.length) return ran
  const notes: string[] = []
  for (const topic of fresh) {
    seen.add(cwd + '|' + topic.id)
    let body = ''
    if (topic.size <= INLINE_MAX) {
      try {
        body = '\n' + bodyOf(await $.fs.read(topic.file))
      } catch {
        body = ''
      }
    }
    notes.push(`Topic "${topic.id}" (${topic.title}) is relevant to this file — when: ${topic.when}. ${body ? 'It follows.' : 'Read ' + topic.file.replace(/\//g, '\\') + ' before you change anything here.'}${body}`)
  }

  return { ...ran, context: [...(ran.context ?? []), notes.join('\n\n')] } as T
}
