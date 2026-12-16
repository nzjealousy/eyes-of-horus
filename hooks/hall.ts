// The Activity log's display lines, pure: the log grouped by request (a header per turn, newest first, and the steps of
// an open one in plain words), the filter, the Now line and the stats line. No engine imports, so it is unit-tested directly.
import type { HorusAgent, HorusAgentStatus, HorusHallFilter, HorusLogEntry, HorusPhase, HorusProgress } from '../types'
import { fmtElapsed } from './clients/agent-clock'
import { slaveKey } from './gods'

export const HALL_FILTERS: readonly HorusHallFilter[] = ['all', 'main', 'agents', 'tools']
export const FILTER_LABEL: Record<HorusHallFilter, string> = { all: 'All', main: 'Main', agents: 'Agents', tools: 'Tools' }

// --- plain words, made from the stored label (`Tool · detail`, core.ts toolLabel) when drawn, so old entries read the same.

// A tool's words on its own, then the words its detail follows ('' for a shell: its description says it all; none when
// the detail would not help a reader).
const WORDS = new Map<string, readonly [alone: string, before?: string]>([
  ['Bash', ['Ran a command', '']],
  ['PowerShell', ['Ran a command', '']],
  ['Read', ['Read a file', 'Read ']],
  ['Edit', ['Edited a file', 'Edited ']],
  ['Write', ['Wrote a file', 'Wrote ']],
  ['NotebookEdit', ['Edited a notebook']],
  ['Grep', ['Searched the files', 'Searched for ']],
  ['Glob', ['Searched the files', 'Searched for ']],
  ['WebFetch', ['Opened a web page', 'Opened ']],
  ['WebSearch', ['Searched the web', 'Searched the web for ']],
  ['Skill', ['Used a skill']],
  ['AskUserQuestion', ['Asked you a question']],
  ['ExitPlanMode', ['Asked you to approve a plan']],
  ['TaskCreate', ['Updated the task list']],
  ['TaskUpdate', ['Updated the task list']],
  ['TodoWrite', ['Updated the task list']],
  ['TaskList', ['Checked the task list']],
  ['TaskGet', ['Checked the task list']],
  ['TaskStop', ['Stopped a background task']],
  ['SendMessage', ['Sent a message to an agent']],
  ['SendUserFile', ['Sent you a file']],
  ['SubagentHandback', ['Handed in the report']],
  ['ToolSearch', ['Looked up tools']],
  ['mcp__ccd_turn__update_plan', ['Updated the plan']],
  ['mcp__ccd_turn__wrap_up', ['Wrote the closing note']],
  ['mcp__ccd_session__mark_chapter', ['Marked a chapter']],
])
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
// `TaskOutput` -> `Task output`, `browser_batch` -> `browser batch`.
const spaced = (s: string) => s.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`).replace(/[_-]+/g, ' ').trim()
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
// `mcp__claude_ai_Notion__notion-search` -> `Notion: search`; a server known only by an id is left out.
function mcpWords(server: string, tool: string) {
  const from = UUID.test(server) ? '' : [...new Set(spaced(server).replace(/^(plugin|claude ai) /, '').split(' '))].join(' ')
  const act = spaced(tool)
  if (from === '') return capital(act)
  return `${capital(from)}: ${act.toLowerCase().startsWith(`${from.toLowerCase()} `) ? act.slice(from.length + 1) : act}`
}
/** A tool entry's label in plain words: `Read · a.ts` -> `Read a.ts`, `Bash · Run the tests` -> `Run the tests`. */
export function stepWords(label: string): string {
  const [tool = '', ...rest] = label.split(' · ')
  const detail = rest.join(' · ')
  const known = WORDS.get(tool)
  if (known) return detail !== '' && known[1] !== undefined ? known[1] + detail : known[0]
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  const words = mcp ? mcpWords(mcp[1]!, mcp[2]!) : capital(spaced(tool))
  return detail === '' ? words : `${words} · ${detail}`
}

// Claude's own bookkeeping (its plan and wrap-up, chapter marks, tool lookups, this plugin's tools): only Tools lists it.
const INTERNAL = /^(?:ToolSearch|WrapUp|mcp__ccd_session__mark_chapter|mcp__(?:ccd_turn|eyes-of-horus)__.*?)(?: · |$)/
export const isInternal = (e: HorusLogEntry) => e.kind === 'tool' && INTERNAL.test(e.label)

/** A reply's first line without its markdown marks, links as their text, and without a leading `Task:`. */
export const plainReply = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)?/g, '$1') // the closing bracket may be cut off
    .replace(/(?<!\*)\*\*(?!\*)|`/g, '') // not `***`, a masked credential
    .replace(/^\s*(?:#{1,6}\s+)?(?:Task:\s*)?/i, '')
    .trim()

/** A length of time in words: 0s, 51s, 4m 40s, 1h 5m. */
export function fmtSpan(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return m === 0 ? `${s}s` : m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

const plural = (n: number, one: string) => (n === 0 ? '' : `${n} ${one}${n === 1 ? '' : 's'}`)

/** `15 requests · 48 min · context 7% full`, its last parts left out when `W` is too narrow for them. */
export function statsLine(turns: number, ms: number, contextPct: number, W: number) {
  const time = ms >= 60_000 && ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min` : fmtSpan(ms)
  const parts = [plural(turns, 'request') || '0 requests', time, `context ${Math.round(contextPct)}% full`]
  while (parts.length > 1 && parts.join(' · ').length > W) parts.pop()
  return parts.join(' · ')
}

/** Main = the main loop's own entries; Agents = a subagent's steps and the agents themselves; Tools = every tool call. */
export const matches = (e: HorusLogEntry, f: HorusHallFilter) => {
  if (f === 'tools') return e.kind === 'tool'
  if (isInternal(e)) return false
  return f === 'main' ? e.agentId === undefined : f === 'agents' ? e.agentId !== undefined || e.kind === 'agent' : true
}

// `hallOpen` holds the user's fold marks: n >= 0 means the user opened turn n, n < 0 means the user closed turn -n-1
// (signed so turn 0 can be closed too). An unmarked turn is open only while it is the newest.
const MARKS_CAP = 100
export const isTurnOpen = (turn: number, newest: number, marks: readonly number[]) =>
  marks.includes(turn) ? true : marks.includes(-turn - 1) ? false : turn === newest
/** The marks after the user presses turn `turn`'s header: its old mark goes, the opposite of what it showed is kept. */
export const toggleTurn = (marks: readonly number[], turn: number, newest: number) => {
  const wasOpen = isTurnOpen(turn, newest, marks)
  return [...marks.filter(m => m !== turn && m !== -turn - 1), wasOpen ? -turn - 1 : turn].slice(-MARKS_CAP)
}

/**
 * A request: `mark` is how it stands (running, done = answered, failed = it ended without an answer; none when the log
 * does not say), `prompt` the user's words (none: a background update), `note` the line under it while closed, '' none.
 */
export type HallHead = {
  kind: 'head'
  turn: number
  open: boolean
  mark?: HorusAgentStatus
  prompt?: string
  ms: number
  note: string
}
/**
 * A step, an agent or the reply of an open request. `text` may be cut to fit, `tail` (a count) not. `sub`: a subagent's
 * step, drawn indented under its agent's tag; `dur`: '' (none), '…' (running) or in words.
 */
export type HallRow = { kind: 'row'; entry: HorusLogEntry; sub: boolean; text: string; tail: string; dur: string }
export type HallLine = HallHead | HallRow

// A request this small needs no line to say so.
const SMALL = 5
const isFailed = (e: HorusLogEntry) => e.status === 'failed' && e.kind !== 'reply'
/** What a closed request held: agents, steps and failures, zeros left out; '' for a small one where nothing failed. */
function headNote(all: readonly HorusLogEntry[]) {
  const seen = all.filter(e => !isInternal(e))
  const agents = seen.filter(e => e.kind === 'agent').length
  const steps = seen.filter(e => e.kind === 'tool').length
  const failed = plural(seen.filter(isFailed).length, 'step')
  return [plural(agents, 'agent'), agents > 0 || steps > SMALL ? plural(steps, 'step') : '', failed && `${failed} failed`].filter(Boolean).join(' · ')
}

// Two steps in a row that read as one: finished, of one agent, and the same step or two reads.
const isRead = (e: HorusLogEntry) => e.label.startsWith('Read · ')
const repeats = (a: HorusLogEntry, b: HorusLogEntry) =>
  a.kind === 'tool' &&
  b.kind === 'tool' &&
  a.status === 'done' &&
  b.status === 'done' &&
  a.agentId === b.agentId &&
  ((isRead(a) && isRead(b)) || stepWords(a.label) === stepWords(b.label))

/** An open request's rows, oldest first, the reply last (`all` is the request's whole log). */
function rowsOf(all: readonly HorusLogEntry[], filter: HorusHallFilter): HallRow[] {
  const shown = all.filter(e => matches(e, filter))
  const runs: HorusLogEntry[][] = []
  const agents = new Set(all.filter(e => e.kind === 'agent').map(e => e.agentId))
  for (let e of shown) {
    if (e.kind === 'prompt' || e.kind === 'reply') continue
    if (filter === 'all' && e.kind === 'tool' && e.agentId !== undefined) {
      // All folds an agent's steps into its row. One whose row aged out of the log gets a bare one, at its first step.
      if (agents.has(e.agentId)) continue
      agents.add(e.agentId)
      e = { id: `agent:${e.agentId}`, at: e.at, kind: 'agent', label: '', turn: e.turn, agentId: e.agentId }
    }
    const run = runs.at(-1)
    if (run && filter !== 'tools' && repeats(run[0]!, e)) run.push(e)
    else runs.push([e])
  }
  const rows = runs.map((run): HallRow => {
    const e = run[0]!
    const ms = run.reduce((sum, x) => sum + ((x.endedAt ?? x.at) - x.at), 0)
    const row = { kind: 'row' as const, entry: e, dur: e.status === 'running' ? '…' : e.endedAt === undefined ? '' : fmtSpan(ms) }
    if (e.kind === 'agent') {
      const steps = plural(all.filter(x => x.kind === 'tool' && x.agentId === e.agentId && !isInternal(x)).length, 'step')
      return { ...row, sub: false, text: e.label, tail: steps && e.label ? ` · ${steps}` : steps }
    }
    const different = new Set(run.map(x => x.label)).size
    const sub = e.agentId !== undefined
    if (different > 1 && isRead(e)) return { ...row, sub, text: `Read ${different} files`, tail: '' }
    return { ...row, sub, text: stepWords(e.label), tail: run.length > 1 ? ` ×${run.length}` : '' }
  })
  for (const e of shown) {
    const text = e.kind === 'reply' ? plainReply(e.label) : ''
    if (text !== '') rows.push({ kind: 'row', entry: e, sub: false, text: `↳ ${text}`, tail: '', dur: '' })
  }
  return rows
}

/**
 * Every display line, the newest request first. A request with no entry passing the filter is left out; its header's
 * mark, note and time cover all of it whatever the filter, the time running to `now` while anything in it runs.
 * `live` is the turn the main loop is in, if any. Requests after turn `upTo` are left out, as if not made yet.
 */
export function hallLines(
  log: readonly HorusLogEntry[],
  filter: HorusHallFilter,
  marks: readonly number[],
  now: number,
  live?: number,
  upTo = Infinity,
): HallLine[] {
  const groups = new Map<number, HorusLogEntry[]>()
  // An agent's steps belong to the request that started it, also those it took after a later turn had begun.
  const home = new Map<string, number>()
  for (const e of log) {
    if (e.kind === 'agent' && e.agentId !== undefined) home.set(e.agentId, e.turn)
    const turn = (e.agentId === undefined ? undefined : home.get(e.agentId)) ?? e.turn
    const g = groups.get(turn)
    if (g) g.push(e)
    else groups.set(turn, [e])
  }
  const drawn = [...groups].filter(([turn, all]) => turn <= upTo && all.some(e => matches(e, filter))).sort(([a], [b]) => b - a)
  return drawn.flatMap(([turn, all]): HallLine[] => {
    const isRunning = turn === live || all.some(e => e.status === 'running')
    const reply = all.findLast(e => e.kind === 'reply')
    // A reply logged before ends were recorded has no status: it was an answer.
    const mark = isRunning ? 'running' : reply && (reply.status ?? 'done')
    const prompt = all.find(e => e.kind === 'prompt')?.label
    const end = isRunning ? now : Math.max(...all.map(e => e.endedAt ?? e.at))
    // A running agent's row holds its Stop: its turn stays open (any fold mark waits) until nothing in it runs.
    const open = all.some(e => e.kind === 'agent' && e.status === 'running') || isTurnOpen(turn, drawn[0]![0], marks)
    const head: HallHead = {
      kind: 'head',
      turn,
      open,
      ...(mark === undefined ? {} : { mark }),
      ...(prompt === undefined ? {} : { prompt }),
      ms: Math.max(0, end - Math.min(...all.map(e => e.at))),
      note: open ? '' : headNote(all),
    }
    return open ? [head, ...rowsOf(all, filter)] : [head]
  })
}

/**
 * What runs now: the main loop's running step, else the running agents (`who` names one by its id), else the phase.
 * `since` is when the shown thing started (the clock's zero); none while idle.
 */
export function nowLine(
  log: readonly HorusLogEntry[],
  phase: HorusPhase,
  phaseSince: number,
  who: (agentId: string) => string | undefined,
): { text: string; since?: number } {
  if (phase !== 'idle') {
    const tool = log.findLast(e => e.kind === 'tool' && e.status === 'running' && e.agentId === undefined && !isInternal(e))
    // These two stand still until the user answers.
    if (tool && /^(AskUserQuestion|ExitPlanMode)\b/.test(tool.label)) return { text: '● Waiting for your answer', since: tool.at }
    if (tool) return { text: `● Working · ${stepWords(tool.label)}`, since: tool.at }
  }
  const running = log.filter(e => e.kind === 'agent' && e.status === 'running')
  if (running.length > 0) {
    const names = [...new Set(running.map(e => (e.agentId === undefined ? undefined : who(e.agentId))).filter(Boolean))]
    return { text: `● ${plural(running.length, 'agent')} working${names.length > 0 ? ' · ' + names.join(', ') : ''}`, since: Math.min(...running.map(e => e.at)) }
  }
  if (phase === 'idle') return { text: 'Idle: waiting for you' }
  return { text: phase === 'outputting' ? '● Writing the answer' : phase === 'tool' ? '● Working' : '● Thinking', since: phaseSince }
}

// The two-step Stop Buttons: `armedStop` holds the key armed ('turn' or `agent:<agentId>`), '' when none.
export const STOP_ARM_MS = 3000
/** A press on `key`: on the armed key it confirms (`fire`, and nothing stays armed); on any other it arms that key. */
export const pressStop = (armed: string, key: string) => (armed === key ? { armed: '', fire: true } : { armed: key, fire: false })
/** What stays armed when `key`'s disarm timer runs out: nothing if `key` is still the one armed, else what is. */
export const disarmStop = (armed: string, key: string) => (armed === key ? '' : armed)

// --- the Temple's data: a hall of idle and just-finished members, a chamber per running agent, a feed per agent.

const rowDuration = (e: HorusLogEntry) => (e.status === 'running' ? '…' : e.endedAt === undefined ? '' : fmtElapsed(e.endedAt - e.at))
export type FeedItem = { id: string; label: string; status: HorusAgentStatus; dur: string; running: boolean }
/** An agent's own tool entries, oldest first, the newest `cap` only; `older` counts the ones left out. */
export function agentFeed(log: readonly HorusLogEntry[], agentId: string, cap = 12): { items: FeedItem[]; older: number } {
  const own = log.filter(e => e.kind === 'tool' && e.agentId === agentId)
  const kept = cap > 0 ? own.slice(-cap) : []
  const items = kept.map(e => ({ id: e.id, label: e.label, status: e.status ?? 'done', dur: rowDuration(e), running: e.status === 'running' }))
  return { items, older: own.length - kept.length }
}

/** `key`: the roster member the agent belongs to (its god tier, else `slave:<type>`), for its sprite. */
export type Chamber = {
  id: string
  key: string
  type: string
  tier?: string
  title: string
  steps?: { done: number; total: number; note: string }
  startedAt: number
  tokens: number
}
export type Celebrant = { id: string; key: string; type: string; tier?: string; title: string; failed: boolean }
export type TempleInput<M extends { key: string; isRunning: boolean }> = {
  agents: readonly HorusAgent[]
  progress: HorusProgress | null
  /** The roster, gods first in tier order, then slaves (pane.tsx `roster`). */
  members: readonly M[]
  tierOf: (type: string) => string | undefined
  now: number
  celebrateMs?: number
  maxChambers?: number
}

/**
 * The Temple: running agents get a chamber (newest first, `maxChambers` at most, `more` the rest); agents that ended
 * within `celebrateMs` celebrate in the hall (newest first); every other member stands idle, in roster order.
 * A chamber's tier is its flow task's, else its type's (as buildCards); hall membership uses the type's alone (as roster).
 */
export function templeModel<M extends { key: string; isRunning: boolean }>(input: TempleInput<M>) {
  const { agents, progress, members, tierOf, now, celebrateMs = 6000, maxChambers = 8 } = input
  const keyOf = (type: string) => tierOf(type) ?? slaveKey(type)
  const tierPart = (tier: string | undefined) => (tier === undefined ? {} : { tier })
  const celebrating: Celebrant[] = agents
    .filter(a => a.status !== 'running' && a.endedAt !== undefined && now - a.endedAt < celebrateMs)
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .map(a => ({ id: a.id, key: keyOf(a.type), type: a.type, ...tierPart(tierOf(a.type)), title: a.title, failed: a.status === 'failed' }))
  const busy = new Set(celebrating.map(c => c.key))
  const idle = members.filter(m => !m.isRunning && !busy.has(m.key))
  const running = agents
    .filter(a => a.status === 'running')
    .reverse() // equal starts: the later-listed (newer) agent first, the sort being stable
    .sort((a, b) => b.startedAt - a.startedAt)
  const tasks = progress?.tasks ?? []
  const chambers: Chamber[] = running.slice(0, Math.max(0, maxChambers)).map(a => ({
    id: a.id,
    key: keyOf(a.type),
    type: a.type,
    ...tierPart(tasks.findLast(t => t.title === a.title)?.tier ?? tierOf(a.type)),
    title: a.title,
    ...(a.steps === undefined ? {} : { steps: a.steps }),
    startedAt: a.startedAt,
    tokens: a.tokens ?? 0,
  }))
  return { hall: { idle, celebrating }, chambers, more: running.length - chambers.length }
}

/** The Temple's focus after a press on `agentId`'s chamber: the open one closes, another replaces it, '' clears. */
export const focusChamber = (current: string, agentId: string) => (agentId === current ? '' : agentId)
