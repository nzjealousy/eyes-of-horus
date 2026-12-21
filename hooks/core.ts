import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, SessionRateLimit, SessionUsage, ToolSpec } from 'claude-code'

import { GOD_TIERS, godId, tierOf, tierOfGod } from './gods'
import type {
  HorusAgent,
  HorusInflight,
  HorusLimit,
  HorusLogEntry,
  HorusLogKind,
  HorusPhase,
  HorusProgress,
  HorusUsage,
} from '../types'

// The mod's state. Other modules import these atoms (never their own copies), so shape tags stay in one place.
export const phase = atom({ plugin: 'eyes-of-horus', key: 'phase' } as const, 'idle')
export const phaseSince = atom({ plugin: 'eyes-of-horus', key: 'phaseSince' } as const, 0)
export const turnSeq = atom({ plugin: 'eyes-of-horus', key: 'turnSeq' } as const, 0)
export const turnId = atom({ plugin: 'eyes-of-horus', key: 'turnId' } as const, '')
export const tail = atom({ plugin: 'eyes-of-horus', key: 'tail' } as const, 0)
export const terminalBusy = atom({ plugin: 'eyes-of-horus', key: 'terminalBusy' } as const, false)
// agents-2: gained report; agents-1 values read as absent.
export const agents = atom({ plugin: 'eyes-of-horus', key: 'agents' } as const, [], { shape: 'agents-2' })
// progress-2: gained finishedAt; progress-1 values read as absent.
export const progress = atom({ plugin: 'eyes-of-horus', key: 'progress' } as const, null, { shape: 'progress-2' })
// usage-2: gained compactAt, compactFor and limits; usage-1 values read as absent.
export const usage = atom(
  { plugin: 'eyes-of-horus', key: 'usage' } as const,
  { contextPct: 0, contextUsed: 0, contextMax: 0, compactAt: 0, compactFor: '', limits: [], tokensTotal: 0, costUsd: 0, agentTimeMs: 0, turns: 0 },
  { shape: 'usage-2' },
)
export const voice = atom(
  { plugin: 'eyes-of-horus', key: 'voice' } as const,
  { enabled: false, speaking: false, subtitle: '', sentenceIndex: 0 },
  { shape: 'voice-1' },
)
// log-2: entries gained id, turn, status and endedAt; log-1 values read as absent.
export const sessionLog = atom({ plugin: 'eyes-of-horus', key: 'sessionLog' } as const, [], { shape: 'log-2' })
const inflight = atom({ plugin: 'eyes-of-horus', key: 'inflight' } as const, [], { shape: 'inflight-1' })
export const paneCollapsed = atom(
  { plugin: 'eyes-of-horus', key: 'paneCollapsed' } as const,
  { session: false, agents: false, running: false, finished: false },
  // pane-collapsed-2: gained running and finished (the Gods groups); pane-collapsed-1 values read as absent.
  { shape: 'pane-collapsed-2' },
)

/** Whether the mod's drawings animate (`/horus-motion`, doctor.ts); the OS reduced-motion setting is not consulted. */
export const motion = atom({ plugin: 'eyes-of-horus', key: 'motion' } as const, true)
/** Percent of the eye's width left free (`/horus-fit`, doctor.ts), 0 to 40: for a font wider than the app's cell estimate, whose rows wrap. */
export const fitSlack = atom({ plugin: 'eyes-of-horus', key: 'fitSlack' } as const, 0)
/** Whether the eye is drawn at all (`/horus-eye on|off`, eye.tsx); saved across sessions in `$.store`. */
export const eyeShown = atom({ plugin: 'eyes-of-horus', key: 'eyeShown' } as const, true)
/** The Activity log's filter chip and the user's turn fold marks (see hall.ts isTurnOpen). Written by the pane (and reset on /clear). */
export const hallFilter = atom({ plugin: 'eyes-of-horus', key: 'hallFilter' } as const, 'all')
export const hallOpen = atom({ plugin: 'eyes-of-horus', key: 'hallOpen' } as const, [], { shape: 'hall-open-1' })
/** The Stop Button pressed once and awaiting its confirming press: 'turn', `agent:<agentId>`, or ''. Written by the pane (and reset on /clear). */
export const armedStop = atom({ plugin: 'eyes-of-horus', key: 'armedStop' } as const, '')
/** Presses on the desktop's two panes so far (`keyOf` in pane.tsx and temple.tsx). */
export const panePresses = atom({ plugin: 'eyes-of-horus', key: 'panePresses' } as const, 0)
/** The agent id whose chamber the Temple focuses, '' for the overview (see hall.ts focusChamber). Written by the pane (a card's ↗) and the Temple. */
export const chamber = atom({ plugin: 'eyes-of-horus', key: 'chamber' } as const, '')

export const LOG_CAP = 400
const REPORT_CAP = 400
// The session log is kept in $.store per session (state is the host's, for this process only), so a resumed session
// gets its Activity log back. Only the newest STORED_SESSIONS sessions are kept: the store is capped at 4 MiB.
const STORED_SESSIONS = 5
const STORED_ENTRIES = 100 // only the newest entries are saved: about a quarter of the cap, so each write stays small
const AGENT_TOOL_CAP = 30
const SHELLS = ['Bash', 'PowerShell']
// The engine names a plugin's tool `mcp__<plugin>__<name>`.
const PROGRESS_TOOL = 'mcp__eyes-of-horus__progress'
const STEP_TOOL = 'mcp__eyes-of-horus__step'
// Prepended to the prompts of the plugin's own agents so they answer tersely (inline: a subagent may not have the Skill tool).
export const TERSE =
  'Be terse. Answer first, no filler, no pleasantries, no restating the task. ' +
  'Keep every technical fact; code, paths, commands, numbers and errors exact. Final report: shortest form that is complete. ' +
  // Agents skip `step` when only their agent file asks for it, so the brief does too.
  `Report your progress with ${STEP_TOOL}: first with done 0 and your total, then after each step, the last one included.\n\n`
const BLANK: HorusProgress = { title: '', total: 0, done: 0, phase: '', finished: false, tasks: [] }

type $ = EngineInterface

// Terminal control characters (ESC, OSC, CSI, newlines) are blanked: labels are model- and tool-written text drawn raw.
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
// Credentials a label could carry (a Bearer header, token=..., user:pass@host) are masked before it is shown or kept.
const redact = (s: string) =>
  s
    .replace(/(bearer\s+|(?:token|key|secret|password|passwd|auth)[=:]\s*)\S+/gi, '$1***')
    .replace(/\/\/[^\s/:@]+:[^\s/@]+@/g, '//***@')
const firstLine = (s: string, max = 80) => redact(clean(s.trim().split('\n')[0] ?? '')).slice(0, max)
/** An agent's final answer as its focus view shows it: control-free, credentials masked, runs of space as one, cut with '…'. */
export const reportOf = (answer: string) => {
  const s = redact(clean(answer)).replace(/\s+/g, ' ').trim()
  return s.length > REPORT_CAP ? s.slice(0, REPORT_CAP - 1) + '…' : s
}
// Blocks the harness puts ahead of the user's words, or sends as a prompt of their own.
const HARNESS = /^<(system-reminder|task-notification|local-command-\w+|bash-(?:input|stdout|stderr)|launch-selected-element|side-sessions-event|ci-monitor-event)(?=[\s>])[^>]*>/
/** The user's own words in a prompt: leading harness blocks gone, a slash command as its name, '' when nothing is left. */
export function promptOf(text: string): string {
  let s = text.trim()
  for (let m = HARNESS.exec(s); m; m = HARNESS.exec(s)) {
    const close = `</${m[1]}>`
    const end = s.indexOf(close)
    if (end < 0) return ''
    s = s.slice(end + close.length).trim()
  }
  // An agent's report, sent as a prompt: all of it is the agent's and the harness's words.
  if (/^(?:Another Claude session sent a message:\s*)?<agent-message\s/.test(s)) return ''
  return /^<command-(?:name|message|args)>/.test(s) ? (/<command-name>([^<]*)/.exec(s)?.[1]?.trim() ?? '') : s
}
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
// Model-written text kept as a short, control-free label.
const label = (v: unknown, max = 200) => {
  const s = str(v)
  return s === undefined ? undefined : clean(s).slice(0, max)
}
// A count from model-written input: a whole number in 0..max, else absent.
const count = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.trunc(v))) : undefined)
const MAX_TASKS = 50

// The plugin's two tools, as the model reads them. isDeferred false lists them up front instead of behind ToolSearch.
const TOOLS: readonly ToolSpec[] = [
  {
    name: 'progress',
    description:
      'Show how a multi-agent job stands, in the bar above the prompt and the Gods pane. Main session only; a subagent reports with `step`. ' +
      'Call it when the plan is set (title, total, phase, tasks), when an agent\'s work is accepted (done), when the phase changes, ' +
      'and at the end (finished: true). A field you leave out keeps its value; a new title starts a new job.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The job in a few words.' },
        total: { type: 'integer', minimum: 0, description: 'How many tasks are planned.' },
        done: { type: 'integer', minimum: 0, description: 'How many tasks are accepted so far.' },
        phase: { type: 'string', description: 'One word for the current stage, such as plan, delegate or review.' },
        finished: { type: 'boolean', description: 'True when the whole job is over.' },
        tasks: {
          type: 'array',
          description: 'Every planned task, in order; the first is number 1. Sending it replaces the list.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Use the same text as the `description` of the Agent call that runs the task: that is how the two are matched.' },
              agent: { type: 'string', enum: GOD_TIERS.map(godId), description: 'The god that will do it.' },
              after: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Numbers of the tasks that must end first.' },
            },
            required: ['title', 'agent'],
          },
        },
      },
    },
    isDeferred: false,
  },
  {
    name: 'step',
    description:
      'For a subagent: show how far your own task is, as a bar on your card. Call it once your steps are planned (done: 0, total), ' +
      'then each time one is finished. It changes nothing else.',
    inputSchema: {
      type: 'object',
      properties: {
        done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
        total: { type: 'integer', minimum: 1, description: 'Steps planned in all.' },
        note: { type: 'string', description: 'What you are doing now, in a few words.' },
      },
      required: ['done'],
    },
    isDeferred: false,
  },
]

// A `progress` call's input (model-written, unvalidated) merged over what stands; fields left out keep their value.
// `now` stamps finishedAt when the flow turns finished; a flow already finished keeps its stamp.
export function mergeProgress(prev: HorusProgress | null, input: Readonly<Record<string, unknown>>, now = 0): HorusProgress {
  const title = label(input.title)
  const base = prev && (title === undefined || title === prev.title) ? prev : BLANK
  const tasks = Array.isArray(input.tasks)
    ? input.tasks
        .filter((t): t is Record<string, unknown> => typeof t === 'object' && t !== null && typeof t.title === 'string')
        .slice(0, MAX_TASKS)
        .map(t => ({
          title: label(t.title) as string,
          tier: tierOfGod(str(t.agent) ?? '') ?? 'medium',
          after: Array.isArray(t.after) ? t.after.filter((n): n is number => typeof n === 'number').slice(0, MAX_TASKS) : [],
          status: 'pending' as const,
        }))
    : base.tasks
  const finished = typeof input.finished === 'boolean' ? input.finished : base.finished
  return {
    title: title ?? base.title,
    total: count(input.total, MAX_TASKS * 4) ?? base.total,
    done: count(input.done, MAX_TASKS * 4) ?? base.done,
    phase: label(input.phase, 40) ?? base.phase,
    finished,
    tasks,
    ...(finished ? { finishedAt: (base.finished ? base.finishedAt : undefined) ?? now } : {}),
  }
}

// A task's status is its newest agent's: each task is delegated with the task's title as the Agent description.
export const withStatus = (p: HorusProgress, list: readonly HorusAgent[]): HorusProgress => ({
  ...p,
  tasks: p.tasks.map(t => ({ ...t, status: list.findLast(a => a.title === t.title)?.status ?? 'pending' })),
})

const safe = (f: () => Promise<unknown>) => f().then(() => undefined, () => undefined)

async function log($: $, kind: HorusLogKind, label: string, extra: Partial<Pick<HorusLogEntry, 'id' | 'at' | 'status' | 'endedAt' | 'agentId'>> = {}) {
  const at = await $.clock.now()
  const turn = await read($, turnSeq)
  const entry: HorusLogEntry = { id: `${kind}:${turn}:${at}`, at, kind, label, turn, ...extra }
  const agentId = extra.agentId
  await update($, sessionLog, list => {
    // A subagent keeps its newest tools only, so one busy worker cannot flush the log and its feed stays current.
    const own = kind === 'tool' && agentId !== undefined ? list.filter(l => l.kind === 'tool' && l.agentId === agentId) : []
    const kept = own.length >= AGENT_TOOL_CAP ? list.filter(l => l !== own[0]) : list
    return [...kept, entry].slice(-LOG_CAP)
  })
}

// Ends the newest entry with this id; an id no longer (or never) logged changes nothing.
async function endEntry($: $, id: string, status: 'done' | 'failed') {
  const endedAt = await $.clock.now()
  await update($, sessionLog, list => {
    const i = list.findLastIndex(l => l.id === id)
    return i < 0 ? list : list.with(i, { ...(list[i] as HorusLogEntry), status, endedAt })
  })
}

async function setPhase($: $, to: HorusPhase, when: (from: HorusPhase) => boolean = () => true) {
  const from = await read($, phase)
  if (from === to || !when(from)) return
  const at = await $.clock.now()
  await update($, phase, () => to)
  await update($, phaseSince, () => at)
}

// The main loop's tools in flight drive `tool` and `terminalBusy`.
async function track($: $, change: (list: HorusInflight[]) => HorusInflight[]) {
  const list = await update($, inflight, change)
  const busy = list.some(c => SHELLS.includes(c.tool))
  if ((await read($, terminalBusy)) !== busy) await update($, terminalBusy, () => busy)
  if (list.length > 0) await setPhase($, 'tool', from => from !== 'idle')
  else await setPhase($, 'thinking', from => from === 'tool')
}

async function saveAgents($: $, change: (list: HorusAgent[]) => HorusAgent[]) {
  const list = await update($, agents, change)
  if ((await read($, progress)) !== null) await update($, progress, p => p && withStatus(p, list))
}

// Adds an agent, or marks a known one (a resumed agent or a woken teammate) and its log entry running again. Their
// start moves on by the time the agent was away, so their clocks count its work alone.
async function addAgent($: $, id: string, rawType: string, rawTitle: string) {
  const type = label(rawType) ?? ''
  const title = label(rawTitle) ?? ''
  const at = await $.clock.now()
  const resumed = (start: number, end: number | undefined) => (end === undefined ? start : start + at - end)
  await saveAgents($, list => {
    if (!list.some(a => a.id === id)) return [...list, { id, type, title, status: 'running', startedAt: at }]
    return list.map(a => {
      if (a.id !== id) return a
      const { endedAt, report: _, ...rest } = a
      return { ...rest, status: 'running', startedAt: resumed(a.startedAt, endedAt) }
    })
  })
  // Its entry may have aged out of the log: it is logged again, under the name its card has.
  const card = (await read($, agents)).find(a => a.id === id)
  let isLogged = false
  await update($, sessionLog, list => {
    const i = list.findLastIndex(l => l.id === `agent:${id}`)
    isLogged = i >= 0
    if (!isLogged || list[i]!.status === 'running') return list
    const { endedAt, ...rest } = list[i]!
    return list.with(i, { ...rest, status: 'running', at: resumed(rest.at, endedAt) })
  })
  if (!isLogged) await log($, 'agent', card?.title || card?.type || type, { id: `agent:${id}`, status: 'running', agentId: id })
}

/** Percent of the context in use: of the compaction window when that is the smaller one, as compaction comes first there. */
export function contextPercent(tokens: number, window: number, compactAt: number): number {
  const max = compactAt > 0 && compactAt < window ? compactAt : window
  return max > 0 ? Math.min(100, Math.max(0, Math.round((tokens / max) * 100))) : 0
}

const LIMITS = [['five_hour', '5h'], ['seven_day', '7d']] as const
export const limitsOf = (list: readonly SessionRateLimit[]): HorusLimit[] =>
  LIMITS.flatMap(([kind, label]) => list.filter(l => l.kind === kind).slice(0, 1).map(l => ({ label, pct: Math.round(l.percentUsed) })))

async function saveUsage($: $, { context, rateLimits, cost }: Pick<SessionUsage, 'context' | 'rateLimits' | 'cost'>) {
  // A `session.measure` never carries the breakdown that names the compaction window, so the window is kept and asked
  // for only when the model or its window changed, or a compaction blanked `compactFor`. Asking raises no measurement.
  // shortcut: an auto-compact window changed in the settings shows only after one of those; hook the change if it matters.
  const key = `${await $.session.model().catch(() => '')}:${context.window}`
  const old = await read($, usage)
  let found = context.breakdown?.rawMaxTokens
  if (found === undefined && old.compactFor === key) found = old.compactAt
  found ??= (await $.session.usage({ breakdown: 'summary' }).catch(() => undefined))?.context.breakdown?.rawMaxTokens
  // Not answered: the last figure stands while the model's window is the same, and the next event asks again.
  const compactAt = found ?? (old.contextMax === context.window ? old.compactAt : 0)
  await update($, usage, u => {
    // No count before the live window's first response (a fresh session, or one just compacted): the last one known stands.
    const used = context.tokens ?? u.contextUsed
    return {
      ...u,
      contextPct: contextPercent(used, context.window, compactAt),
      contextUsed: used,
      contextMax: context.window,
      compactAt,
      compactFor: found === undefined ? '' : key,
      limits: limitsOf(rateLimits),
      costUsd: cost?.usd ?? u.costUsd,
    }
  })
}

// The log's copy in $.store under `log:<session id>`; `logs` lists the ids kept, oldest first.
async function storeLog($: $) {
  const log = await read($, sessionLog)
  if (log.length === 0) return
  const id = await $.session.id()
  const ids = await $.store.get('logs')
  const kept = [...(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && x !== id) : []), id]
  for (const old of kept.slice(0, -STORED_SESSIONS)) await $.store.delete(`log:${old}`)
  await $.store.set(`log:${id}`, { shape: sessionLog.shape, log: log.slice(-STORED_ENTRIES) })
  await $.store.set('logs', kept.slice(-STORED_SESSIONS))
}

// A new process (a resumed session) starts with an empty log: the stored copy comes back, the turn count follows it,
// and what was running when the old process ended is marked failed (nothing runs it here). A hot reload
// (`/reload-plugins`) keeps state, so the log is not empty and nothing is read.
async function restoreLog($: $) {
  if ((await read($, sessionLog)).length > 0) return
  const kept = (await $.store.get(`log:${await $.session.id()}`)) as { shape?: unknown; log?: unknown } | undefined
  if (kept === undefined || kept.shape !== sessionLog.shape || !Array.isArray(kept.log)) return
  const log = (kept.log as HorusLogEntry[]).slice(-LOG_CAP).map(l => (l.status === 'running' ? { ...l, status: 'failed' as const, endedAt: l.at } : l))
  await update($, sessionLog, () => log)
  await update($, turnSeq, n => Math.max(n, ...log.map(l => l.turn)))
}

function toolLabel(tool: string, args: Readonly<Record<string, unknown>>) {
  // A shell command can carry secrets: shells show their description only.
  const keys = SHELLS.includes(tool) ? ['description'] : ['description', 'command', 'file_path', 'pattern', 'url', 'query']
  const key = keys.find(k => str(args[k]))
  const raw = key === undefined ? undefined : str(args[key])
  // A path's start says nothing at 60 columns: a file shows its name only.
  const detail = key === 'file_path' ? raw?.split(/[\\/]/).pop() : raw
  return detail ? `${tool} · ${firstLine(detail, 60)}` : tool
}

export const registerCore = (on: On) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    for (const tool of TOOLS) await safe(() => $.tool.register(tool))
    await safe(async () => {
      const u = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage()).catch(() => undefined)
      if (u) {
        await saveUsage($, u)
        await update($, usage, x => ({ ...x, startedAt: u.startedAt }))
      }
    })
    await safe(() => restoreLog($))
    return started
  })

  // Bookkeeping in the hooks below must never stop the engine's own handling: a failure is dropped and next(e) still runs.
  on('turn.start', async ($, e, next) => {
    await safe(async () => {
      const id = e.agentId
      if (id !== undefined) {
        // An agent whose spawn this module did not see (a teammate woken by a message) is looked up once.
        const isKnown = (await read($, agents)).some(a => a.id === id)
        const info = isKnown ? undefined : (await $.agent.list()).find(a => a.id === id)
        await addAgent($, id, info?.type ?? 'agent', info?.description ?? '')
        return
      }
      await update($, turnSeq, n => n + 1)
      await update($, turnId, () => e.turnId)
      await setPhase($, 'thinking')
      const text = promptOf(e.text)
      if (text !== '') await log($, 'prompt', firstLine(text))
    })
    return next(e)
  })

  // The plugin answers its own two tools here, ahead of the hook below (registered first is outermost) and without
  // calling `next`: they are no work of the loop, so they reach neither the log nor `track`.
  on('tool.call', { tool: PROGRESS_TOOL }, async ($, e) => {
    if (e.agentId !== undefined) return { result: 'ignored: only the main session reports progress; a subagent reports its own with `step`' }
    const list = await read($, agents)
    const at = await $.clock.now()
    const p = await update($, progress, prev => withStatus(mergeProgress(prev, e as unknown as Record<string, unknown>, at), list))
    await setPhase($, 'thinking', from => from === 'outputting') // the model goes on after the call
    return { result: p?.finished ? 'ok: finished' : `ok: ${p?.done}/${p?.total}` }
  })

  // A worker's own steps: its card's progress bar.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const { agentId, ...input } = e as unknown as { agentId?: string } & Record<string, unknown>
    if (agentId === undefined) return { result: 'ignored: only a subagent reports steps; the main session uses `progress`' }
    const list = await update($, agents, all =>
      all.map(a => {
        if (a.id !== agentId) return a
        const prev = a.steps ?? { done: 0, total: 0, note: '' }
        return { ...a, steps: { done: count(input.done, 1000) ?? prev.done, total: count(input.total, 1000) ?? prev.total, note: label(input.note) ?? prev.note } }
      }),
    )
    return { result: list.some(a => a.id === agentId) ? 'ok' : 'ignored: this agent has no card' }
  })

  on('tool.call', async ($, e, next) => {
    // The mod's own calls (a Stop Button's TaskStop, the doctor's probe) are no loop's tools: passed on unlogged.
    // next.origin is set by the host, so a model's TaskStop (origin engine) is still logged.
    if (next.origin.plugin === 'eyes-of-horus') return next(e)
    // A subagent's call is logged under its agent but leaves the main loop's phase, inflight and terminalBusy alone.
    const agentId = e.agentId
    const call: HorusInflight = { id: e.tool_use_id, tool: String(e.tool) }
    // An Agent call is logged as the agent itself, at agent.spawn.
    const logged = call.tool !== 'Agent'
    // Bookkeeping must never stop the user's tool: a failure here is dropped and the tool still runs.
    await safe(async () => {
      if (agentId === undefined) await track($, list => [...list, call])
      if (logged) {
        const text = toolLabel(call.tool, e as unknown as Record<string, unknown>)
        await log($, 'tool', text, agentId === undefined ? { id: call.id, status: 'running' } : { id: call.id, status: 'running', agentId })
      }
    })
    let status: 'done' | 'failed' = 'failed'
    try {
      const r = await next(e)
      // Core sets isError when the tool threw, was interrupted or answered an error; a deny means it never ran.
      if (r.isError !== true && r.deny === undefined) status = 'done'
      return r
    } finally {
      await safe(async () => {
        if (agentId === undefined) await track($, list => list.filter(c => c.id !== call.id))
        if (logged) await endEntry($, call.id, status)
      })
    }
  })

  on('agent.spawn', async ($, e, next) => {
    // Only the plugin's own agents get the terse prefix; others (reviewers, general-purpose) keep their prompt.
    const prompt = tierOf(String(e.subagentType)) === undefined || e.prompt.startsWith(TERSE) ? e.prompt : TERSE + e.prompt
    const spawned = await next({ ...e, prompt })
    const id = spawned.agentId
    if (id !== undefined) await safe(() => addAgent($, id, e.subagentType, e.description))
    return spawned
  })

  on('session.append', { door: 'response' }, async ($, e, next) => {
    await safe(async () => {
      if (e.agentId === undefined && e.message.content.some(b => b.type === 'text' && str(b.text)?.trim()))
        await setPhase($, 'outputting', from => from !== 'idle')
    })
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    await safe(async () => {
      const at = await $.clock.now()
      const used = e.usage
      const tokens = used ? used.input_tokens + used.output_tokens + used.cache_read_input_tokens + used.cache_creation_input_tokens : 0
      const id = e.agentId
      if (id !== undefined) {
        const status = e.reason === 'answer' ? 'done' : 'failed'
        const report = reportOf(e.answer)
        let name = ''
        await saveAgents($, list =>
          list.map(a => {
            if (a.id !== id) return a
            name = a.title || a.type
            return { ...a, status, endedAt: at, tokens: (a.tokens ?? 0) + tokens, ...(report ? { report } : {}) }
          }),
        )
        await endEntry($, `agent:${id}`, status)
        await update($, usage, u => ({ ...u, tokensTotal: u.tokensTotal + tokens }))
        // An in-app toast (never $.ui.notify, which leaves the app); its own safe() so it cannot block the rest.
        if (name !== '') await safe(async () => $.ui.toast(`Horus: ${firstLine(name)} ${status === 'done' ? 'finished' : 'failed'}`))
        return
      }
      // Tools still listed here were cut off with the turn.
      await update($, inflight, () => [])
      await update($, turnId, () => '')
      if (await read($, terminalBusy)) await update($, terminalBusy, () => false)
      await setPhase($, 'idle')
      await update($, tail, () => at)
      const turns = await $.session.turns()
      await update($, usage, u => ({ ...u, tokensTotal: u.tokensTotal + tokens, agentTimeMs: u.agentTimeMs + e.durationMs, turns }))
      // Logged without an answer too: its status is how the request ended, its `at` when the turn began.
      await log($, 'reply', firstLine(e.answer), { at: at - e.durationMs, status: e.reason === 'answer' ? 'done' : 'failed', endedAt: at })
    })
    if (e.agentId === undefined) await safe(() => storeLog($))
    return next(e)
  })

  // `/clear` ends the session (no session.start follows): the log, agents, flow, counters and the pane's marks start
  // over, and the Time tile counts from the clear. The context figures stay; the engine measures those again.
  on('session.end', { reason: 'clear' }, async ($, e, next) => {
    const ended = await next(e)
    await safe(async () => {
      await update($, sessionLog, () => sessionLog.initial)
      await update($, agents, () => agents.initial)
      await update($, progress, () => progress.initial)
      const at = await $.clock.now()
      await update($, usage, u => ({ ...u, tokensTotal: 0, costUsd: 0, agentTimeMs: 0, turns: 0, startedAt: at }))
      await update($, hallOpen, () => hallOpen.initial)
      await update($, hallFilter, () => hallFilter.initial)
      await update($, chamber, () => chamber.initial)
      await update($, armedStop, () => armedStop.initial)
    })
    return ended
  })

  // Any other end (exit, a resume elsewhere, logout): the log is kept for `claude --resume`.
  on('session.end', { reason: ['resume', 'prompt_input_exit', 'logout', 'other'] }, async ($, e, next) => {
    await safe(() => storeLog($))
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await safe(() => saveUsage($, e))
    return next(e)
  })

  // Right after a compaction the engine has no count until the next response: the compaction's own figure stands in.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && r.skip === undefined)
      await safe(() =>
        update($, usage, u => {
          const used = r.tokensAfter ?? 0
          return { ...u, contextUsed: used, contextPct: contextPercent(used, u.contextMax, u.compactAt), compactFor: '' }
        }),
      )
    return r
  })
}
