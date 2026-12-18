import type { Atom, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import {
  TERSE,
  contextPercent,
  limitsOf,
  mergeProgress,
  promptOf,
  agents,
  phase,
  progress,
  sessionLog,
  tail,
  terminalBusy,
  turnId,
  turnSeq,
  usage,
} from '../hooks/core'
import type { HorusLogEntry } from '../types'

// Nothing sits beneath the plugin: these hooks stand for the engine. A test's own hook may not read `$.state`,
// so the state is read off the writes passing down to the kit; `inTool` records it as each tool ran.
function engine(on: On, failKey?: string, usageOf?: (breakdown: unknown) => unknown) {
  const written: Record<string, unknown> = {}
  const val = <T>(a: Atom<T>): T => (a.ref.key in written ? written[a.ref.key] : a.initial) as T
  const peek = () => ({
    phase: val(phase),
    turnSeq: val(turnSeq),
    turnId: val(turnId),
    tail: val(tail),
    terminalBusy: val(terminalBusy),
    agents: val(agents),
    progress: val(progress),
    usage: val(usage),
    sessionLog: val(sessionLog),
  })
  const inTool: ReturnType<typeof peek>[] = []
  on('state.set', (_, e, next) => {
    if (e.key === failKey) throw new Error('boom')
    const v = e.value as unknown
    // A key declared Shaped<T> is stored as { shape, value }.
    written[e.key] = typeof v === 'object' && v !== null && 'shape' in v && 'value' in v ? v.value : v
    return next(e)
  })
  const clock = mock.clock(on, { now: 1000 })
  on('tool.call', async (_, e) => {
    inTool.push(peek())
    // Test-only tool names outside the typed union: compared as strings.
    if (String(e.tool) === 'Slow') await clock.advance(250)
    if (String(e.tool) === 'Boom') throw new Error('tool blew up')
    return { result: {} }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', (_, e) => ({
    value: (usageOf?.(e.breakdown) as never) ?? { startedAt: 0, context: { window: 200000, tokens: 50000 }, rateLimits: [], cost: { usd: 1.5 } },
  }))
  on('session.turns', () => ({ value: 1 }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('agent.list', () => ({ value: [] }))
  on('agent.spawn', (_, e) => {
    spawnedPrompts.push(e.prompt)
    return { model: 'm', agentId: 'a1' }
  })
  return { clock, inTool, peek, written }
}

// The typed tool-call union is too deep for tsc (TS2589); the call itself is plain.
const callTool = ($: { tool: { call: unknown } }, input: object) => (($.tool.call as (i: object) => Promise<unknown>)(input))

// What the engine beneath was asked to spawn with: the mod prefixes its own agents' prompts with TERSE.
const spawnedPrompts: string[] = []

const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 80, cache_creation_input_tokens: 5, model: 'm' }

const reply = (text: string, uuid = 'r1') => ({
  message: { type: 'assistant' as const, role: 'assistant' as const, content: [{ type: 'text', text }] },
  door: 'response' as const,
  origin: { kind: 'model' as const, model: 'm' },
  uuid,
})

const PROGRESS = 'mcp__eyes-of-horus__progress'
const STEP = 'mcp__eyes-of-horus__step'
const callProgress = ($: Parameters<typeof callTool>[0], input: object, agentId?: string) =>
  callTool($, { ...input, tool: PROGRESS, ...(agentId === undefined ? {} : { agentId }) })

test('phase runs idle -> thinking -> tool -> thinking -> outputting -> idle', async ($, on) => {
  const { clock, inTool, peek } = engine(on)

  expect(peek().phase).toBe('idle')

  await $.turn.start({ text: 'fix the bug\nplease', turnId: 't1' })
  let s = peek()
  expect(s.phase).toBe('thinking')
  expect(s.turnSeq).toBe(1)

  await callTool($, { tool: 'Read', file_path: 'a.ts' })
  expect(inTool[0]?.phase).toBe('tool')
  expect(peek().phase).toBe('thinking')

  await $.session.append(reply('Done.'))
  expect(peek().phase).toBe('outputting')

  await clock.advance(500)
  await $.turn.complete({ answer: 'Done.', durationMs: 4000, isAborted: false, turnId: 't1', reason: 'answer', usage: USAGE })
  s = peek()
  expect(s.phase).toBe('idle')
  expect(s.tail).toBe(1500)
  expect(s.usage.agentTimeMs).toBe(4000)
  expect(s.usage.tokensTotal).toBe(100)
  expect(s.usage.turns).toBe(1)
  expect(s.sessionLog.map(l => `${l.kind}:${l.label}`)).toEqual(['prompt:fix the bug', 'tool:Read · a.ts', 'reply:Done.'])
})

test('harness blocks and blank prompts stay out of the session log', async ($, on) => {
  const { peek } = engine(on)
  await $.turn.start({ text: '<task-notification>\n<task-id>x</task-id>', turnId: 't1' })
  await $.turn.start({ text: '  <system-reminder>hi</system-reminder>', turnId: 't2' })
  await $.turn.start({ text: '   \n ', turnId: 't3' })
  await $.turn.start({ text: 'a < b?', turnId: 't4' })
  const s = peek()
  expect(s.turnSeq).toBe(4) // still counted as turns
  expect(s.sessionLog.map(l => `${l.kind}:${l.label}`)).toEqual(['prompt:a < b?'])
})

test("a prompt is the user's own words: leading harness blocks go, ordinary text starting with < stays", () => {
  const cases: [string, string][] = [
    ['<system-reminder>\na <b> c\n</system-reminder>\n\nfix the log', 'fix the log'],
    ['<system-reminder>x</system-reminder><ci-monitor-event id="1">y</ci-monitor-event> go', 'go'],
    ['<launch-selected-element>\n<element tag="p">\n</launch-selected-element>\n\nremove this', 'remove this'],
    ['<system-reminder>x</system-reminder>', ''],
    ['<task-notification>cut off', ''],
    ['<agent-message from="a1">\nTask: done\n</agent-message>\n\nThat session is an agent.', ''],
    ['<system-reminder>x</system-reminder>\nAnother Claude session sent a message:\n<agent-message from="a1">b</agent-message>', ''],
    ['what is <agent-message from="a1">?', 'what is <agent-message from="a1">?'],
    ['<div> is broken', '<div> is broken'],
    ['<my-event>a</my-event> never fires', '<my-event>a</my-event> never fires'],
    ['why <system-reminder>x</system-reminder>', 'why <system-reminder>x</system-reminder>'],
    ['<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>', '/compact'],
    ['<command-message>flow</command-message>\n<command-name>/flow</command-name>\n<command-args>go</command-args>', '/flow'],
  ]
  expect(cases.map(([text]) => promptOf(text))).toEqual(cases.map(([, words]) => words))
})

test("a main turn's end is logged with how it ended and when it began, with or without an answer", async ($, on) => {
  const { clock, peek } = engine(on)
  await $.turn.start({ text: '<system-reminder>x</system-reminder>go', turnId: 't1' })
  await clock.advance(5000)
  await $.turn.complete({ answer: '', durationMs: 5000, isAborted: true, turnId: 't1', reason: 'aborted', usage: USAGE })
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete({ answer: 'Done.', durationMs: 400, isAborted: false, turnId: 't2', reason: 'answer', usage: USAGE })
  expect(peek().sessionLog.map(({ id: _, ...l }) => l)).toEqual([
    { at: 1000, kind: 'prompt', label: 'go', turn: 1 },
    { at: 1000, kind: 'reply', label: '', turn: 1, status: 'failed', endedAt: 6000 },
    { at: 5600, kind: 'reply', label: 'Done.', turn: 2, status: 'done', endedAt: 6000 },
  ])
})

test('a response row outside a turn leaves the phase idle', async ($, on) => {
  const { peek } = engine(on)
  await $.session.append(reply('stray'))
  expect(peek().phase).toBe('idle')
})

test('terminalBusy is true only while a Bash or PowerShell call runs', async ($, on) => {
  const { inTool, peek } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })

  await callTool($, { tool: 'Bash', command: 'npm test' })
  await callTool($, { tool: 'Read', file_path: 'a.ts' })
  await callTool($, { tool: 'PowerShell', command: 'ls' })
  expect(inTool.map(s => s.terminalBusy)).toEqual([true, false, true])
  expect(peek().terminalBusy).toBe(false)

  // A subagent's Bash is its own loop's, not the main terminal.
  await callTool($, { tool: 'Bash', command: 'ls', agentId: 'a9' })
  expect(inTool.at(-1)?.terminalBusy).toBe(false)
})

test('progress calls are captured, merged and joined with agents', async ($, on) => {
  const { peek } = engine(on)
  await $.turn.start({ text: 'plan', turnId: 't1' })

  await callProgress($, {
    title: 'Build Horus',
    total: 2,
    phase: 'delegate',
    tasks: [
      { title: 'Mod core', agent: 'anubis', after: [] },
      { title: 'Band', agent: 'thoth', after: [1] },
      { agent: 'bastet' }, // no title: dropped
    ],
  })
  let p = peek().progress
  expect(p?.title).toBe('Build Horus')
  expect(p?.tasks.map(t => `${t.title}/${t.tier}/${t.status}`)).toEqual(['Mod core/heavy/pending', 'Band/medium/pending'])

  await $.agent.spawn({
    tool_use_id: 'tu1',
    prompt: 'do it',
    description: 'Mod core',
    subagentType: 'eyes-of-horus:anubis',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'm',
    background: true,
    fork: false,
  })
  expect(spawnedPrompts.at(-1)).toBe(TERSE + 'do it')
  let s = peek()
  expect(s.agents.map(a => `${a.id}/${a.title}/${a.status}`)).toEqual(['a1/Mod core/running'])
  expect(s.progress?.tasks[0]?.status).toBe('running')
  expect(s.sessionLog.at(-1)).toEqual({ id: 'agent:a1', at: 1000, kind: 'agent', label: 'Mod core', turn: 1, status: 'running', agentId: 'a1' })

  await $.turn.complete({ answer: 'report', durationMs: 9, isAborted: false, turnId: 'ta', agentId: 'a1', reason: 'answer', usage: USAGE })
  s = peek()
  expect(s.sessionLog.at(-1)).toEqual({ id: 'agent:a1', at: 1000, kind: 'agent', label: 'Mod core', turn: 1, status: 'done', endedAt: 1000, agentId: 'a1' })
  expect(s.agents[0]?.status).toBe('done')
  expect(s.agents[0]?.tokens).toBe(100)
  expect(s.progress?.tasks[0]?.status).toBe('done')

  // Fields left out keep their value; a subagent's call is ignored.
  await callProgress($, { done: 1 })
  await callProgress($, { title: 'Hijack', finished: true }, 'a1')
  p = peek().progress
  expect(p?.title).toBe('Build Horus')
  expect(p?.done).toBe(1)
  expect(p?.finished).toBe(false)
  expect(p?.tasks.length).toBe(2)

  // A new title starts a new flow.
  await callProgress($, { title: 'Next', total: 1 })
  p = peek().progress
  expect(p?.tasks).toEqual([])
  expect(p?.done).toBe(0)
})

test('session start registers progress and step, listed up front, one refusal not stopping the other', async ($, on) => {
  engine(on)
  const specs: { name: string; isDeferred?: boolean; inputSchema: Record<string, unknown> }[] = []
  on('tool.register', (_, e) => {
    specs.push(e)
    if (e.name === 'progress') throw new Error('refused')
    return { value: { tool: `mcp__eyes-of-horus__${e.name}` } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(specs.map(s => [s.name, s.isDeferred])).toEqual([['progress', false], ['step', false]])
  const props = specs.map(s => Object.keys(s.inputSchema.properties as object))
  expect(props).toEqual([['title', 'total', 'done', 'phase', 'finished', 'tasks'], ['done', 'total', 'note']])
  expect(JSON.stringify(specs[0]?.inputSchema)).toContain('"enum":["ra","anubis","horus","thoth","bastet"]')
})

test('a god named in a task gives its tier; tiers and unknown names fall back to medium', () => {
  const names = ['ra', 'anubis', 'horus', 'thoth', 'bastet', 'heavy', 'set', undefined]
  const p = mergeProgress(null, { title: 'F', tasks: names.map(agent => ({ title: 't', agent })) })
  expect(p.tasks.map(t => t.tier)).toEqual(['fable', 'heavy', 'careful', 'medium', 'light', 'medium', 'medium', 'medium'])
})

test('progress is the main session\'s: a subagent\'s call is refused in words and changes nothing', async ($, on) => {
  const { inTool, peek } = engine(on)
  expect(await callProgress($, { title: 'F', total: 2 })).toMatchObject({ result: 'ok: 0/2' })
  const refused = (await callProgress($, { title: 'Hijack', finished: true }, 'a1')) as { result: string }
  expect(refused.result).toMatch(/^ignored: only the main session/)
  expect(peek().progress).toMatchObject({ title: 'F', finished: false })
  expect(await callProgress($, { done: 2, finished: true })).toMatchObject({ result: 'ok: finished' })
  expect(inTool).toEqual([]) // answered here, never by the engine beneath
})

test('step fills the calling agent\'s bar, clamped and merged; the main session and unknown agents are refused', async ($, on) => {
  const { peek } = engine(on)
  await $.turn.start({ text: 'wake', turnId: 'ta', agentId: 'a7' })
  const step = (input: object) => callTool($, { ...input, tool: STEP }) as Promise<{ result: string }>
  expect((await step({ done: 0, total: 4, agentId: 'a7' })).result).toBe('ok')
  await step({ done: 1, note: 'tests\u001b[31m', agentId: 'a7' })
  expect(peek().agents[0]?.steps).toEqual({ done: 1, total: 4, note: 'tests [31m' })
  await step({ done: -3, total: 1e9, agentId: 'a7' })
  expect(peek().agents[0]?.steps).toMatchObject({ done: 0, total: 1000 })
  expect((await step({ done: 3 })).result).toMatch(/^ignored: only a subagent/)
  expect((await step({ done: 3, agentId: 'zz' })).result).toMatch(/^ignored: this agent has no card/)
  expect(peek().agents.map(a => a.steps?.done)).toEqual([0])
})

test('progress and step calls stay out of the log and never show as a running tool', async ($, on) => {
  const { peek, written } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await callProgress($, { title: 'F', total: 1 })
  await callTool($, { tool: STEP, done: 1, agentId: 'a9' })
  expect(peek().sessionLog.map(l => l.kind)).toEqual(['prompt'])
  expect(peek().phase).toBe('thinking')
  expect('inflight' in written).toBe(false)
  await $.session.append(reply('Plan set.'))
  await callProgress($, { done: 1 })
  expect(peek().phase).toBe('thinking') // the model goes on after the call
})

test('a response row holding a progress call is not counted as a second report', async ($, on) => {
  const { peek } = engine(on)
  await $.session.append({
    ...reply(''),
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'tool_use', id: 'tp', name: PROGRESS, input: { title: 'F', total: 1 } }] },
  })
  expect(peek().progress).toBe(null)
})

test('a flow is stamped when it turns finished, keeps that stamp, and loses it when reopened', () => {
  const run = mergeProgress(null, { title: 'F', total: 1 }, 10)
  expect(run.finishedAt).toBeUndefined()
  const fin = mergeProgress(run, { done: 1, finished: true }, 20)
  expect(fin.finishedAt).toBe(20)
  expect(mergeProgress(fin, { phase: 'x' }, 30).finishedAt).toBe(20)
  expect(mergeProgress(fin, { finished: false }, 40).finishedAt).toBeUndefined()
  // A new flow finished at once takes its own stamp, not the old flow's.
  expect(mergeProgress(fin, { title: 'G', finished: true }, 50).finishedAt).toBe(50)
})

test('/clear resets the log, agents, flow, counters and the pane marks; other session ends keep them', async ($, on) => {
  const { peek, written } = engine(on)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await callProgress($, { title: 'F', total: 1 })
  await $.turn.complete({ answer: 'ok', durationMs: 9, isAborted: false, turnId: 't1', reason: 'answer', usage: USAGE })
  await $.session.end({ reason: 'resume', sessionId: 's0', resume: { id: 's0' } })
  expect(peek().sessionLog.length).toBe(2)

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  const s = peek()
  expect([s.sessionLog, s.agents, s.progress]).toEqual([[], [], null])
  expect(s.usage).toEqual({ contextPct: 25, contextUsed: 50000, contextMax: 200000, compactAt: 0, compactFor: '', limits: [], tokensTotal: 0, costUsd: 0, agentTimeMs: 0, turns: 0, startedAt: 1000 })
  for (const [k, v] of [['hallFilter', 'all'], ['chamber', ''], ['armedStop', '']] as const) expect(written[k]).toBe(v)
  expect(written.hallOpen).toEqual([])
  // railOffset is gone (the Hall draws every line); the motion switch is a preference, not a pane mark: /clear keeps it.
  expect(['railOffset', 'motion'].filter(k => k in written)).toEqual([])
})

test('hostile progress input is clamped', () => {
  const p = mergeProgress(null, {
    title: 'T\u001b]52;c;x\u0007' + 'x'.repeat(500),
    total: 1e9,
    done: -5,
    phase: 'p'.repeat(100),
    tasks: [
      ...Array.from({ length: 80 }, () => ({ title: 'a', agent: 'constructor' })),
      { title: 'b', agent: 'anubis' },
    ],
  })
  expect(p.total).toBe(200)
  expect(p.done).toBe(0)
  expect(p.title.length).toBe(200)
  expect(p.title).not.toMatch(/[\u0000-\u001f]/)
  expect(p.phase.length).toBe(40)
  expect(p.tasks.length).toBe(50)
  expect(p.tasks[0]?.tier).toBe('medium') // an unknown god (even `constructor`) falls back
  expect(mergeProgress(null, { total: Infinity }).total).toBe(0)
  expect(mergeProgress(null, { total: '9' }).total).toBe(0)
})

test('log labels lose control characters and credentials; shells log their description only', async ($, on) => {
  const { peek } = engine(on)
  await $.turn.start({ text: 'use \u001b[31mred\u001b[0m token=abc123 now', turnId: 't1' })
  await callTool($, { tool: 'Bash', command: 'curl -H "Authorization: Bearer sk-secret" https://x.dev' })
  await callTool($, { tool: 'Bash', command: 'ls', description: 'List files' })
  await callTool($, { tool: 'WebFetch', url: 'https://user:pw@host.dev/a' })
  const log = peek().sessionLog.map(l => `${l.kind}:${l.label}`)
  expect(log).toEqual(['prompt:use  [31mred [0m token=*** now', 'tool:Bash', 'tool:Bash · List files', 'tool:WebFetch · https://***@host.dev/a'])
})

test('a file path logs as its basename, still cleaned and redacted', async ($, on) => {
  const { peek } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await callTool($, { tool: 'Read', file_path: 'C:\\Users\\u\\Documents\\vault\\Projects\\Eyes of Horus\\Tasks-ToDo.md' })
  await callTool($, { tool: 'Edit', file_path: '/home/u/a very long directory name/that goes/on/token=abc\u001b.ts' })
  await callTool($, { tool: 'Grep', pattern: 'x/y/z' }) // other keys keep their whole text
  expect(peek().sessionLog.slice(1).map(l => l.label)).toEqual(['Read · Tasks-ToDo.md', 'Edit · token=*** .ts','Grep · x/y/z'])
})

test('only the plugin\'s own agents get the terse prompt prefix', async ($, on) => {
  engine(on)
  const spawn = (subagentType: string) =>
    $.agent.spawn({
      tool_use_id: 'tu',
      prompt: 'review it',
      description: 'Review',
      subagentType,
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'm',
      background: true,
      fork: false,
    })
  for (const type of ['general-purpose', 'ra', 'other:ra', 'eyes-of-horus:nope']) {
    await spawn(type)
    expect(spawnedPrompts.at(-1)).toBe('review it')
  }
  await spawn('eyes-of-horus:ra')
  expect(spawnedPrompts.at(-1)).toBe(TERSE + 'review it')
})

test("a model's own TaskStop is logged as a main-loop tool (only the mod's own calls are skipped: pane.test)", async ($, on) => {
  const { inTool, peek } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await callTool($, { tool: 'TaskStop', task_id: 'a1' })
  expect(inTool.at(-1)?.phase).toBe('tool')
  expect(peek().sessionLog.at(-1)).toMatchObject({ kind: 'tool', label: 'TaskStop', status: 'done' })
})

test('a failing state write does not stop the tool call', async ($, on) => {
  const { inTool } = engine(on, 'inflight')
  await callTool($, { tool: 'Read', file_path: 'a.ts' })
  expect(inTool.length).toBe(1) // the tool ran
})

// The engine also skips a throwing hook (fails open), so these pin the contract (next's answer comes back), not safe().
test('a failing state write does not block turn.start', async ($, on) => {
  engine(on, 'turnSeq')
  expect(await $.turn.start({ text: 'go', turnId: 't1' })).toMatchObject({ turnId: 't1' })
})

test('a failing state write does not block turn.complete', async ($, on) => {
  engine(on, 'inflight')
  await $.turn.start({ text: 'go', turnId: 't1' })
  const done = await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', usage: USAGE })
  expect(done).toMatchObject({ text: 'ok' })
})

test('sessionLog keeps the newest 400 entries', { timeoutMs: 120000 }, async ($, on) => {
  const { peek } = engine(on)
  for (let i = 0; i < 405; i++) await callTool($, { tool: 'Grep', pattern: `p${i}` })
  const log = peek().sessionLog
  expect(log.length).toBe(400)
  expect(log[0]?.label).toBe('Grep · p5')
  expect(log.at(-1)?.label).toBe('Grep · p404')
})

test('a tool entry runs, then ends done with its duration', async ($, on) => {
  const { inTool, peek } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await callTool($, { tool: 'Slow', file_path: 'a.ts' })
  const running = inTool[0]?.sessionLog.at(-1)
  expect(running?.status).toBe('running')
  expect(running?.endedAt).toBe(undefined)
  const { id, ...rest } = peek().sessionLog.at(-1) as HorusLogEntry
  expect(rest).toEqual({ at: 1000, kind: 'tool', label: 'Slow · a.ts', turn: 1, status: 'done', endedAt: 1250 })
  expect(id).toBe(running?.id) // the call's tool_use_id, from start to end
  expect(id === '' || id.startsWith('tool:')).toBe(false)
  // Prompt entries carry <kind>:<turn>:<at>.
  expect(peek().sessionLog[0]?.id).toBe('prompt:1:1000')
})

test('a tool that throws ends failed and still clears the main loop', async ($, on) => {
  const { peek } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  let threw = false
  await callTool($, { tool: 'Boom' }).catch(() => (threw = true))
  expect(threw).toBe(true)
  const s = peek()
  expect(s.sessionLog.at(-1)).toMatchObject({ kind: 'tool', label: 'Boom', status: 'failed', endedAt: 1000 })
  expect(s.phase).toBe('thinking')
})

test('a subagent tool call is logged under its agent and leaves the main loop alone', async ($, on) => {
  const { inTool, peek } = engine(on)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await callTool($, { tool: 'Bash', command: 'rm -rf x', description: 'Clean', agentId: 'a9' })
  expect(inTool.at(-1)?.phase).toBe('thinking')
  expect(inTool.at(-1)?.terminalBusy).toBe(false)
  const s = peek()
  expect(s.phase).toBe('thinking')
  expect(s.terminalBusy).toBe(false)
  expect(s.sessionLog.at(-1)).toMatchObject({ kind: 'tool', label: 'Bash · Clean', turn: 1, status: 'done', agentId: 'a9' })
})

test('a subagent keeps its newest 30 tool calls in the log', { timeoutMs: 60000 }, async ($, on) => {
  const { peek } = engine(on)
  for (let i = 0; i < 35; i++) await callTool($, { tool: 'Grep', pattern: `p${i}`, agentId: 'a9' })
  await callTool($, { tool: 'Grep', pattern: 'other', agentId: 'a8' })
  await callTool($, { tool: 'Grep', pattern: 'main' })
  const log = peek().sessionLog
  expect(log.filter(l => l.agentId === 'a9').length).toBe(30)
  expect(log.filter(l => l.agentId === 'a9').map(l => l.label)).toEqual(Array.from({ length: 30 }, (_, i) => `Grep · p${i + 5}`))
  expect(log.slice(-2).map(l => `${l.agentId}:${l.label}`)).toEqual(['a8:Grep · other', 'undefined:Grep · main'])
})

test('an agent entry ends failed when its turn does not answer', async ($, on) => {
  const { clock, peek } = engine(on)
  await $.turn.start({ text: 'wake', turnId: 'tb', agentId: 'b1' })
  expect(peek().sessionLog.at(-1)).toMatchObject({ id: 'agent:b1', kind: 'agent', status: 'running', agentId: 'b1' })
  await clock.advance(300)
  await $.turn.complete({ answer: '', durationMs: 9, isAborted: true, turnId: 'tb', agentId: 'b1', reason: 'aborted', usage: USAGE })
  expect(peek().sessionLog.at(-1)).toMatchObject({ id: 'agent:b1', status: 'failed', endedAt: 1300 })
})

test('a resumed agent runs again in the log too, and its time away is not counted', async ($, on) => {
  const { clock, peek } = engine(on)
  const start = (turnId: string) => $.turn.start({ text: 'go', turnId, agentId: 'b1' })
  const end = (turnId: string) => $.turn.complete({ answer: 'ok', durationMs: 9, isAborted: false, turnId, agentId: 'b1', reason: 'answer', usage: USAGE })
  await start('x1')
  await clock.advance(1000)
  await end('x1')
  await clock.advance(600_000)
  await start('x2')
  const entry = () => peek().sessionLog.filter(l => l.id === 'agent:b1')
  expect(entry()).toHaveLength(1)
  expect(entry()[0]?.status).toBe('running')
  expect(entry()[0]?.endedAt).toBeUndefined()
  await start('x2') // told twice: nothing moves
  await clock.advance(1000)
  await end('x2')
  expect(entry()[0]!.endedAt! - entry()[0]!.at).toBe(2000)
  const a = peek().agents[0]!
  expect([a.status, a.endedAt! - a.startedAt]).toEqual(['done', 2000])
})

test('turnId follows the main loop only', async ($, on) => {
  const { peek } = engine(on)
  expect(peek().turnId).toBe('')
  await $.turn.start({ text: 'go', turnId: 't7' })
  expect(peek().turnId).toBe('t7')
  await $.turn.start({ text: 'sub', turnId: 'ts', agentId: 'b1' })
  await $.turn.complete({ answer: 'r', durationMs: 1, isAborted: false, turnId: 'ts', agentId: 'b1', reason: 'answer', usage: USAGE })
  expect(peek().turnId).toBe('t7')
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't7', reason: 'answer', usage: USAGE })
  expect(peek().turnId).toBe('')
})

test('context usage is read at session start', async ($, on) => {
  const { peek } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  let s = peek()
  expect(s.usage.contextPct).toBe(25)
  expect(s.usage.contextMax).toBe(200000)
  expect(s.usage.costUsd).toBe(1.5)

  await $.session.measure({ context: { window: 200000, tokens: 90000, percent: 45 }, rateLimits: [], cost: { usd: 2 }, changed: ['context', 'cost'] })
  s = peek()
  expect(s.usage.contextPct).toBe(45)
  expect(s.usage.contextUsed).toBe(90000)
  expect(s.usage.costUsd).toBe(2)
})

test('context percent: of the compaction window when it is the smaller one, clamped', () => {
  expect(contextPercent(130_000, 1_000_000, 180_000)).toBe(72)
  expect(contextPercent(190_000, 1_000_000, 180_000)).toBe(100)
  expect(contextPercent(-5, 200_000, 0)).toBe(0)
  // No smaller compaction window: the model's own.
  for (const at of [0, 200_000, 300_000]) expect(contextPercent(50_000, 200_000, at)).toBe(25)
  expect(contextPercent(5, 0, 0)).toBe(0)
})

test('plan limits: 5h then 7d, whole percents, other kinds and missing ones left out', () => {
  const limit = (kind: string, percentUsed: number) => ({ kind, percentUsed })
  expect(limitsOf([limit('seven_day', 33.4), limit('spend_limit', 140), limit('five_hour', 39.6)])).toEqual([{ label: '5h', pct: 40 }, { label: '7d', pct: 33 }])
  expect(limitsOf([limit('seven_day', 12)])).toEqual([{ label: '7d', pct: 12 }])
  expect(limitsOf([])).toEqual([])
})

// A session of a million tokens that compacts at `compactsAt()`; `asked` lists the breakdowns asked for.
function compacting(on: On, compactsAt: () => number) {
  const asked: unknown[] = []
  const now = { model: 'big' }
  on('session.model', () => ({ value: now.model }))
  const { peek } = engine(on, undefined, breakdown => {
    asked.push(breakdown)
    const context = { window: 1_000_000, tokens: 90_000, percent: 9, breakdown: { rawMaxTokens: compactsAt() } }
    return { startedAt: 0, context, rateLimits: [{ kind: 'five_hour', percentUsed: 40 }], cost: { usd: 1 } }
  })
  return { asked, now, peek }
}
const measured = (tokens?: number, window = 1_000_000) =>
  ({ context: { window, ...(tokens === undefined ? {} : { tokens, percent: Math.round((tokens / window) * 100) }) }, rateLimits: [], changed: ['context' as const] })

test('the compaction window is the denominator, also for later events, which carry no breakdown and ask for none', async ($, on) => {
  const { asked, peek } = compacting(on, () => 180_000)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(peek().usage).toMatchObject({ contextPct: 50, compactAt: 180_000, contextMax: 1_000_000, limits: [{ label: '5h', pct: 40 }] })
  expect(asked).toEqual(['summary'])
  await $.session.measure(measured(130_000))
  await $.session.measure(measured(140_000))
  expect(peek().usage).toMatchObject({ contextPct: 78, contextUsed: 140_000, limits: [] })
  // No count in an event: the last one stands, against the same window.
  await $.session.measure(measured())
  expect(peek().usage.contextPct).toBe(78)
  expect(asked).toEqual(['summary'])
})

test('a changed model or window has the compaction window read again, once; a failed read falls back and is retried', async ($, on) => {
  let at: number | undefined = 180_000
  const { asked, now, peek } = compacting(on, () => {
    if (at === undefined) throw new Error('no breakdown')
    return at
  })
  await $.session.measure(measured(90_000))
  expect(peek().usage.contextPct).toBe(50)
  now.model = 'other'
  at = 300_000
  await $.session.measure(measured(90_000))
  await $.session.measure(measured(150_000))
  expect(peek().usage.contextPct).toBe(50)
  expect(asked.length).toBe(2)
  // Not answered for another model of the same window: the last figure stands. For another window: the window itself.
  at = undefined
  now.model = 'third'
  await $.session.measure(measured(150_000))
  expect(peek().usage).toMatchObject({ contextPct: 50, compactAt: 300_000, compactFor: '' })
  await $.session.measure(measured(100_000, 200_000))
  expect(peek().usage).toMatchObject({ contextPct: 50, compactAt: 0 })
  at = 125_000
  await $.session.measure(measured(100_000, 200_000))
  expect(peek().usage.contextPct).toBe(80)
})

test('a compaction of the main conversation sets the count it left; a skip, a precompute or an agent\'s own does not', async ($, on) => {
  const { peek } = compacting(on, () => 180_000)
  const messages = [{ role: 'user' as const, text: 'summary', toolUses: [] }] as never
  let answer: { messages: never; tokensAfter?: number } | { skip: string } = { messages, tokensAfter: 18_000 }
  on('session.compact', () => answer)
  await $.session.measure(measured(162_000))
  expect(peek().usage.contextPct).toBe(90)
  await $.session.compact({ trigger: 'precompute', messages })
  await $.session.compact({ trigger: 'auto', messages, agentId: 'a1' })
  answer = { skip: 'no' }
  await $.session.compact({ trigger: 'manual', messages })
  expect(peek().usage.contextPct).toBe(90)
  answer = { messages, tokensAfter: 18_000 }
  await $.session.compact({ trigger: 'manual', messages })
  expect(peek().usage).toMatchObject({ contextPct: 10, contextUsed: 18_000 })
  await $.session.measure(measured())
  expect(peek().usage.contextPct).toBe(10)
  // A compaction that gives no figure leaves none.
  answer = { messages }
  await $.session.compact({ trigger: 'auto', messages })
  expect(peek().usage.contextPct).toBe(0)
})

test('an agent ending toasts once (finished or failed) and keeps its report cleaned and redacted', async ($, on) => {
  const { peek } = engine(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  await $.turn.start({ text: 'wake', turnId: 'ta', agentId: 'a7' })
  const hostile = `All done.\u001b[31m\nkey token=sk-live-123 and \u0007bell ${'x'.repeat(500)}`
  await $.turn.complete({ answer: hostile, durationMs: 9, isAborted: false, turnId: 'ta', agentId: 'a7', reason: 'answer', usage: USAGE })
  const report = peek().agents.find(a => a.id === 'a7')?.report ?? ''
  expect(report.startsWith('All done. [31m key token=*** and bell x')).toBe(true)
  expect(report).not.toContain('sk-live')
  expect(/[\u0000-\u001f\u007f-\u009f]/.test(report)).toBe(false)
  expect(report.length).toBe(400)
  expect(report.endsWith('…')).toBe(true)
  await $.turn.start({ text: 'wake', turnId: 'tb', agentId: 'b2' })
  await $.turn.complete({ answer: '', durationMs: 9, isAborted: true, turnId: 'tb', agentId: 'b2', reason: 'aborted', usage: USAGE })
  expect(peek().agents.find(a => a.id === 'b2')?.report).toBeUndefined()
  expect(toasts).toEqual(['Horus: agent finished', 'Horus: agent failed'])
  // A main turn's end toasts nothing; a woken agent loses its stale report.
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete({ answer: 'ok', durationMs: 9, isAborted: false, turnId: 't1', reason: 'answer', usage: USAGE })
  await $.turn.start({ text: 'again', turnId: 'tc', agentId: 'a7' })
  expect(toasts.length).toBe(2)
  expect(peek().agents.find(a => a.id === 'a7')?.report).toBeUndefined()
})

test('a toast that throws does not block the agent turn.complete', async ($, on) => {
  const { peek } = engine(on)
  on('ui.toast', () => {
    throw new Error('no toasts here')
  })
  await $.turn.start({ text: 'wake', turnId: 'ta', agentId: 'a7' })
  const done = await $.turn.complete({ answer: 'fine', durationMs: 9, isAborted: false, turnId: 'ta', agentId: 'a7', reason: 'answer', usage: USAGE })
  expect(done).toMatchObject({ text: 'fine' })
  expect(peek().agents.find(a => a.id === 'a7')).toMatchObject({ status: 'done', report: 'fine' })
})

// $.store as the engine keeps it, in `db`, which the test reads (a test's own `$` has no store).
function storeOf(on: On, db: Record<string, unknown>) {
  on('store.get', (_, e) => ({ value: db[e.key] }))
  on('store.set', (_, e) => {
    db[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete db[e.key]
    return { value: undefined }
  })
}

test('the log is stored per session at each main turn end and session end, the newest five sessions kept', async ($, on) => {
  const { peek } = engine(on)
  const db: Record<string, unknown> = { logs: ['old1', 'old2', 'old3', 'old4', 'old5'], 'log:old1': { shape: 'log-2', log: [] } }
  storeOf(on, db)
  on('session.id', () => ({ value: 's1' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.start({ text: 'wake', turnId: 'ta', agentId: 'a1' })
  await $.turn.complete({ answer: 'ok', durationMs: 9, isAborted: false, turnId: 't1', reason: 'answer', usage: USAGE })
  expect(db.logs).toEqual(['old2', 'old3', 'old4', 'old5', 's1'])
  expect('log:old1' in db).toBe(false) // the oldest session's copy goes
  const kept = db['log:s1'] as { shape: string; log: HorusLogEntry[] }
  expect([kept.shape, kept.log.map(l => l.kind)]).toEqual(['log-2', ['prompt', 'agent', 'reply']])
  // The agent ends after the turn: the session's end stores that too.
  await $.turn.complete({ answer: 'done', durationMs: 9, isAborted: false, turnId: 'ta', agentId: 'a1', reason: 'answer', usage: USAGE })
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })
  expect((db['log:s1'] as { log: HorusLogEntry[] }).log.find(l => l.kind === 'agent')?.status).toBe('done')
  expect(peek().sessionLog.length).toBe(3)
})

test('a resumed session in a new process gets its stored log back, its turn count, and nothing left running', async ($, on) => {
  const { peek } = engine(on)
  const log: HorusLogEntry[] = [
    { id: 'prompt:4:1', at: 1, kind: 'prompt', label: 'go', turn: 4 },
    { id: 'agent:a1', at: 2, kind: 'agent', label: 'Work', turn: 4, status: 'running', agentId: 'a1' },
    { id: 'tu', at: 3, kind: 'tool', label: 'Read · a.ts', turn: 4, status: 'done', endedAt: 4 },
  ]
  storeOf(on, { 'log:s1': { shape: 'log-2', log } })
  on('session.id', () => ({ value: 's1' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const s = peek()
  expect(s.sessionLog.map(l => `${l.kind}:${l.status ?? '-'}`)).toEqual(['prompt:-', 'agent:failed', 'tool:done'])
  expect(s.sessionLog[1]?.endedAt).toBe(2)
  expect(s.turnSeq).toBe(4)
  await $.turn.start({ text: 'next', turnId: 't5' })
  expect(peek().sessionLog.at(-1)).toMatchObject({ kind: 'prompt', label: 'next', turn: 5 }) // a new turn group, not merged
})

test('a stored log of another shape is not restored; a session whose log is not empty reads nothing', async ($, on) => {
  const { peek } = engine(on)
  const entry: HorusLogEntry = { id: 'x', at: 1, kind: 'prompt', label: 'old', turn: 3 }
  const db: Record<string, unknown> = { 'log:s1': { shape: 'log-1', log: [entry] } }
  storeOf(on, db)
  on('session.id', () => ({ value: 's1' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(peek().sessionLog).toEqual([])
  db['log:s1'] = { shape: 'log-2', log: [entry] }
  await $.turn.start({ text: 'now', turnId: 't1' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(peek().sessionLog.map(l => l.label)).toEqual(['now'])
})
