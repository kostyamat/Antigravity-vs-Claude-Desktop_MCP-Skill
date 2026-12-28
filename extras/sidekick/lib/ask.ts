import type { EngineInterface } from 'claude-code'

import { toolFile } from './paths'

// tools/ask.js and tools/translate.js as tools of every session, so that digests, log reads, CSV captures and translations are done by a cheap
// model on the person's API credits instead of the session's own subscription quota.

export type AskArgs = { files?: string[]; question?: string; model?: string; why?: string; maxChars?: number; maxAnswer?: number; thinkingOff?: boolean; logcat?: boolean; focus?: string }

// What a logcat question is about: `focus` if given, else the package names and the quoted or `ticked` words in the question.
// The digest alone names only the loudest tags, so a question about one app got nothing of it (13.12, BitPerfect over a 12 MB boot log).
export function logFocus(question: string, focus?: string): string {
  if (focus && focus.trim()) return focus.trim()
  const words = new Set<string>()
  for (const m of question.matchAll(/\b[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2,}\b/g)) words.add(m[0])
  for (const m of question.matchAll(/[`«"]([\w.$:/-]{3,60})[`»"]/g)) words.add(m[1])

  return [...words].map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
}
export type TranslateArgs = { files?: string[]; to?: string; outDir?: string; model?: string; go?: boolean; overwrite?: boolean; android?: boolean; proof?: boolean; glossary?: string; collect?: string }

export const ASK_DESCRIPTION =
  'Ask a cheap model (default Haiku 5.5) a question over files, on the API credits configured for this machine, NOT your quota. Use it for every big read: logs, ' +
  'logcat dumps, CSV captures, decompiled listings, long reports, comparing two files, and for every picture: a screenshot, a photo of a screen, an ' +
  'attached image (do not look at a picture yourself when a question about it is enough). One question a call; what Haiku cannot do (a very long answer, a hard ' +
  'judgement) goes to your Antigravity helper. A failed answer is billed too, and the same request is then refused for 24 hours: split the question, or change ' +
  'maxAnswer or thinkingOff. files: absolute paths (text, or png / jpg / webp / gif up ' +
  'to 3.7 MB); question: what you need, ' +
  'precise. logcat: true digests a logcat first (tools/logdigest.js) and asks over the digest plus the lines it is about: focus (a regex of tags, ' +
  'packages or words; a package also keeps every line of its pids), else the package names and `quoted` words of the question. model: haiku (default) or sonnet (only with why, after Haiku has answered about the file, never for a picture, 1 USD a day in all; a machine may close it and name whom to ask instead) for harder ' +
  'reasoning. Returns only the answer with quoted lines and the cost. Nothing else leaves the machine.'

export const TRANSLATE_DESCRIPTION =
  'Translate text files on the API credits configured for this machine (Haiku by default), NOT your quota: release notes, READMEs, UI strings, letters. files: ' +
  'absolute paths; to: uk | en | ru | de | fr | es | pl. go: false (default) = dry run with the cost; true = translate. The result goes next ' +
  'to the source as NAME.<to>.EXT (or outDir); an existing file is not overwritten unless overwrite. android: true translates an app\'s ' +
  'RES/values/strings*.xml (every string file of one app at once: one approval covers them) into every qualifier in `to` ("uk,de,pt-rBR", any number) as one batch at half price, written to RES/values-<q>/; ' +
  'short UI wording, placeholders kept, only missing strings sent; it returns a job id at once: call again with collect: "<id>" later.'

async function node($: EngineInterface, argv: string[]): Promise<{ result: string } | { deny: string }> {
  let ran
  try { ran = await $.process.run(argv, { timeoutMs: 300000 }) } catch (error) { return { deny: `did not finish in 5 min or could not start: ${String(error).slice(0, 300)}` } }
  const out = (ran.stdout + (ran.stderr ? '\n' + ran.stderr : '')).trim()
  if (ran.exitCode !== 0) return { deny: out.slice(-1500) || `exit ${ran.exitCode}` }

  return { result: out.length > 12000 ? out.slice(-12000) : out }
}

// The answer limit and how much the model thinks before it: a request that failed is sent again only with one of these, or the question, changed.
function answerArgs(a: AskArgs): string[] {
  const limit = Number(a.maxAnswer)

  return [...(limit ? ['--max-tokens', String(Math.min(32000, Math.max(1000, Math.round(limit))))] : []), ...(a.thinkingOff ? ['--thinking-off'] : [])]
}

export async function runAsk($: EngineInterface, a: AskArgs): Promise<{ result: string } | { deny: string }> {
  const files = (a.files ?? []).map(String).filter(Boolean)
  const q = String(a.question ?? '').trim()
  if (!files.length || !q) return { deny: 'ask: give files (absolute paths) and a question' }
  // Haiku by default; a dearer model only with a written reason (owner, 13.12.2026: 105 Sonnet asks in a day, 16 USD, most on work Haiku
  // does): the reason is a sentence on why Haiku falls short for THIS question.
  if (a.model && !/haiku/i.test(String(a.model)) && String(a.why || '').trim().length < 20)
    return { deny: `ask: model "${a.model}" costs 20 times Haiku. Ask on Haiku (leave model out), or give why: one sentence on why Haiku falls short for this question (e.g. Haiku already answered it wrongly).` }
  if (a.logcat) {
    if (files.length !== 1) return { deny: 'ask: logcat mode takes exactly one file' }
    const argv = ['node', toolFile($, 'logdigest.js'), files[0], '--ask', q]
    const focus = logFocus(q, a.focus)
    if (focus) argv.push('--grep', focus, '--context', '2', '--grep-cap', '800')
    if (a.model) argv.push('--ask-model', String(a.model))
    argv.push(...answerArgs(a))

    return node($, argv)
  }
  const argv = ['node', toolFile($, 'ask.js'), '--q', q]
  if (a.model) argv.push('--model', String(a.model))
  if (a.maxChars) argv.push('--max-chars', String(Math.min(800000, Math.max(5000, Number(a.maxChars) || 400000))))
  argv.push(...answerArgs(a))

  return node($, [...argv, ...files])
}

export async function runTranslate($: EngineInterface, a: TranslateArgs): Promise<{ result: string } | { deny: string }> {
  const files = (a.files ?? []).map(String).filter(Boolean)
  const to = String(a.to ?? '').trim()
  // An app's strings: a batch that is started now and collected by a later call, so the tool never waits on it.
  if (a.collect) return node($, ['node', toolFile($, 'translate-android.js'), '--collect', String(a.collect), '--no-wait'])
  if (a.android) {
    if (!files.length || !to) return { deny: 'translate android: give the app\'s RES/values/strings*.xml in files (all of them, one approval covers them) and the qualifiers in to ("uk,de,pt-rBR")' }
    const argv = ['node', toolFile($, 'translate-android.js'), '--to', to, '--no-wait']
    if (a.go) argv.push('--go')
    if (a.proof) argv.push('--proof')
    if (a.overwrite) argv.push('--overwrite')
    if (a.glossary) argv.push('--glossary', String(a.glossary))
    if (a.model) argv.push('--model', String(a.model))

    return node($, [...argv, ...files])
  }
  if (!files.length || !to) return { deny: 'translate: give files (absolute paths) and to (uk, en, ru, ...)' }
  const argv = ['node', toolFile($, 'translate.js'), '--to', to]
  if (a.go) argv.push('--go')
  if (a.overwrite) argv.push('--overwrite')
  if (a.outDir) argv.push('--out-dir', String(a.outDir))
  if (a.model) argv.push('--model', String(a.model))

  return node($, [...argv, ...files])
}
