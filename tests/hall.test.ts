import { expect, test } from 'claude-code/testing'

import type { HorusAgent, HorusLogEntry, HorusProgress } from '../types'
import {
  agentFeed,
  disarmStop,
  fmtSpan,
  focusChamber,
  hallLines,
  isTurnOpen,
  matches,
  nowLine,
  plainReply,
  pressStop,
  statsLine,
  stepWords,
  templeModel,
  toggleTurn,
} from '../hooks/hall'
import type { HallHead, HallLine, HallRow } from '../hooks/hall'
import { tierOf } from '../hooks/gods'
import { roster } from '../hooks/pane'

const E = (id: string, turn: number, kind: HorusLogEntry['kind'], at: number, extra: Partial<HorusLogEntry> = {}): HorusLogEntry => ({
  id,
  at,
  kind,
  label: id,
  turn,
  ...extra,
})

// Turn 1: a prompt, a main tool, a reply. Turn 2: a prompt, an agent running with one of its tools running and one
// failed, and a main tool done.
const LOG: HorusLogEntry[] = [
  E('p1', 1, 'prompt', 1000),
  E('t1', 1, 'tool', 2000, { status: 'done', endedAt: 5000 }),
  E('r1', 1, 'reply', 6000),
  E('p2', 2, 'prompt', 10_000),
  E('agent:a1', 2, 'agent', 11_000, { status: 'running', agentId: 'a1' }),
  E('s1', 2, 'tool', 12_000, { status: 'failed', endedAt: 12_500, agentId: 'a1' }),
  E('s2', 2, 'tool', 13_000, { status: 'running', agentId: 'a1' }),
  E('t2', 2, 'tool', 14_000, { status: 'done', endedAt: 17_000 }),
]
// LOG with everything that runs ended.
const ENDED = LOG.map(e => (e.status === 'running' ? { ...e, status: 'done' as const, endedAt: 18_000 } : e))
const heads = (lines: HallLine[]) => lines.filter((l): l is HallHead => l.kind === 'head')
const rows = (lines: HallLine[]) => lines.filter((l): l is HallRow => l.kind === 'row').map(l => `${l.text}${l.tail}`)
const show = (lines: HallLine[]) => lines.map(l => (l.kind === 'head' ? `${l.open ? 'v' : '>'}${l.turn}` : `${l.sub ? '  ' : ''}${l.entry.id}`))

test('grouping: a header per request, newest first and open, older folded, steps oldest first, the prompt only in the header', async () => {
  const lines = hallLines(LOG, 'all', [], 20_000)
  expect(show(lines)).toEqual(['v2', 'agent:a1', 't2', '>1'])
  const [h2, h1] = heads(lines)
  // Turn 1 ran 1000..6000; turn 2 still runs, so its time runs to now.
  expect(h1).toEqual({ kind: 'head', turn: 1, open: false, mark: 'done', prompt: 'p1', ms: 5000, note: '' })
  expect(h2).toEqual({ kind: 'head', turn: 2, open: true, mark: 'running', prompt: 'p2', ms: 10_000, note: '' })
  // The reply comes last, also when a step ended up behind it in the log.
  const late = [...LOG.slice(0, 3), E('late', 1, 'tool', 7000, { status: 'done', endedAt: 7000 })]
  expect(show(hallLines(late, 'all', [], 9000))).toEqual(['v1', 't1', 'late', 'r1'])
  expect(hallLines([], 'all', [], 0)).toEqual([])
})

test('how a request stands: answered, ended without an answer, running, or nothing when an old log does not say', async () => {
  const mark = (log: HorusLogEntry[], live?: number) => heads(hallLines(log, 'all', [], 9000, live))[0]?.mark
  const step = E('t', 1, 'tool', 2000, { status: 'failed', endedAt: 3000 })
  const end = (status?: HorusLogEntry['status']): HorusLogEntry => ({ ...E('r', 1, 'reply', 1000, { ...(status ? { status } : {}), endedAt: 4000 }), label: '' })
  const p = E('p', 1, 'prompt', 1000)
  expect(mark([p, step, end('done')])).toBe('done') // a failed step fails no request
  expect(mark([p, step, end('failed')])).toBe('failed')
  expect(mark([p, step, end()])).toBe('done')
  expect(mark([p, step])).toBeUndefined()
  expect(mark([p, step], 1)).toBe('running')
  expect(mark([p, step], 2)).toBeUndefined()
  expect(mark([p, { ...step, status: 'running' }])).toBe('running')
  // No answer text: the end draws no row, and still times a background update that logged nothing else.
  expect(hallLines([end('done')], 'all', [], 9000)).toEqual([{ kind: 'head', turn: 1, open: true, mark: 'done', ms: 3000, note: '' }])
})

test('the line under a closed request: agents, steps, failures; none for a small one', async () => {
  const note = (n: number, extra: HorusLogEntry[] = []) => {
    const steps = Array.from({ length: n }, (_, i) => E(`Grep · ${i}`, 1, 'tool', i, { status: 'done', endedAt: i }))
    return heads(hallLines([...steps, ...extra, E('p', 2, 'prompt', 99)], 'all', [], 100))[1]?.note
  }
  const failed = E('Bash', 1, 'tool', 50, { status: 'failed', endedAt: 50 })
  const agent = E('agent:a1', 1, 'agent', 50, { status: 'done', endedAt: 60, agentId: 'a1' })
  expect([note(1), note(5), note(6)]).toEqual(['', '', '6 steps'])
  expect([note(2, [failed]), note(6, [failed, failed])]).toEqual(['1 step failed', '8 steps · 2 steps failed'])
  expect([note(0, [agent]), note(1, [agent])]).toEqual(['1 agent', '1 agent · 1 step'])
  // Bookkeeping is no step, failed or not.
  expect(note(5, [E('mcp__ccd_turn__update_plan', 1, 'tool', 51, { status: 'failed', endedAt: 51 })])).toBe('')
})

test('plain words for steps, from the labels as stored', async () => {
  const cases: [string, string][] = [
    ['Bash · Review core changes', 'Review core changes'],
    ['PowerShell · Say a · b', 'Say a · b'],
    ['Bash', 'Ran a command'],
    ['Read · foo.ts', 'Read foo.ts'],
    ['Read', 'Read a file'],
    ['Edit · band.tsx', 'Edited band.tsx'],
    ['Write · foo.ts', 'Wrote foo.ts'],
    ['Grep · main', 'Searched for main'],
    ['Glob', 'Searched the files'],
    ['WebFetch · https://x.dev/a', 'Opened https://x.dev/a'],
    ['WebSearch · svg', 'Searched the web for svg'],
    ['Skill', 'Used a skill'],
    ['AskUserQuestion', 'Asked you a question'],
    ['TaskCreate · Fix the long thing', 'Updated the task list'],
    ['mcp__ccd_turn__update_plan', 'Updated the plan'],
    ['TaskOutput', 'Task output'],
    ['constructor', 'Constructor'],
    ['mcp__notion__search', 'Notion: search'],
    ['mcp__claude_ai_Notion__notion-search · plans', 'Notion: search · plans'],
    ['mcp__Claude_Browser__browser_batch', 'Claude Browser: browser batch'],
    ['mcp__plugin_canva_canva__resize-design', 'Canva: resize design'],
    ['mcp__e6b7e5b0-a3f6-48e6-9ca4-fd975b32c79f__notion-update-page', 'Notion update page'],
  ]
  expect(cases.map(([label]) => stepWords(label))).toEqual(cases.map(([, words]) => words))
})

test('repeats in a row become one line with a count and their summed time; not across agents, states or under Tools', async () => {
  const S = (label: string, extra: Partial<HorusLogEntry> = {}): HorusLogEntry => ({ ...E('x', 1, 'tool', 1000, { status: 'done', endedAt: 3000 }), label, ...extra })
  const lines = (log: HorusLogEntry[], f: Parameters<typeof matches>[1] = 'all') => hallLines(log, f, [], 9000)
  const log = [
    ...['a.ts', 'b.ts', 'a.ts'].map(f => S(`Read · ${f}`)),
    S('Edit · band.tsx'),
    S('mcp__ccd_turn__update_plan'), // hidden, so it breaks no run
    S('Edit · band.tsx'),
    S('Edit · core.ts'),
    S('Edit · core.ts', { status: 'failed' }),
    S('Edit · core.ts', { status: 'running' }),
    S('Read · a.ts'),
    S('Read · a.ts'),
  ]
  expect(rows(lines(log))).toEqual(['Read 2 files', 'Edited band.tsx ×2', 'Edited core.ts', 'Edited core.ts', 'Edited core.ts', 'Read a.ts ×2'])
  expect(lines(log).flatMap(l => (l.kind === 'row' ? [l.dur] : []))).toEqual(['6s', '4s', '2s', '2s', '…', '4s'])
  expect(rows(lines(log, 'tools')).length).toBe(log.length)
  const two = [S('Grep · x', { agentId: 'a' }), S('Grep · x', { agentId: 'b' }), S('Grep · x', { agentId: 'b' })]
  expect(rows(lines(two, 'agents'))).toEqual(['Searched for x', 'Searched for x ×2'])
})

test("All folds an agent's steps into its row, also those it took in a later turn; a lost agent row gets a bare one", async () => {
  const step = (id: string, turn: number, agentId: string, label = `Grep · ${id}`) => ({ ...E(id, turn, 'tool', 500, { status: 'done', endedAt: 600, agentId }), label })
  const log = [
    E('p1', 1, 'prompt', 0),
    { ...E('agent:a1', 1, 'agent', 100, { status: 'done', endedAt: 900, agentId: 'a1' }), label: 'Rewrite the log' },
    step('s1', 1, 'a1'),
    step('s2', 1, 'a1', 'mcp__eyes-of-horus__step'),
    E('p2', 2, 'prompt', 400),
    step('s3', 2, 'a1'),
    step('o1', 2, 'old'),
    step('o2', 2, 'old'),
  ]
  const lines = hallLines(log, 'all', [1], 1000)
  expect(show(lines)).toEqual(['v2', 'agent:old', 'v1', 'agent:a1'])
  expect(rows(lines)).toEqual(['2 steps', 'Rewrite the log · 2 steps'])
  expect(show(hallLines(log, 'agents', [1], 1000))).toEqual(['v2', '  o1', '  o2', 'v1', 'agent:a1', '  s1', '  s3'])
  expect(show(hallLines(log, 'tools', [1], 1000))).toEqual(['v2', '  o1', '  o2', 'v1', '  s1', '  s2', '  s3'])
})

test('replies lose their markdown marks; credentials stay masked', async () => {
  const cases: [string, string][] = [
    ['**Task:** Finish the band, push, tag v0.', 'Finish the band, push, tag v0.'],
    ['## `core.ts` is **done**', 'core.ts is done'],
    ['See [the log](https://x.dev/a) and [this](https://x.dev/cut-o', 'See the log and this'],
    ['Issue #12 uses token=***', 'Issue #12 uses token=***'],
    ['Task list is ready', 'Task list is ready'],
    ['``', ''],
  ]
  expect(cases.map(([s]) => plainReply(s))).toEqual(cases.map(([, s]) => s))
})

test('times in words, and the stats line: singular, hours, and its last parts dropped when narrow', async () => {
  expect([-5, 999, 51_000, 280_000, 3_600_000, 3_900_000].map(fmtSpan)).toEqual(['0s', '0s', '51s', '4m 40s', '1h 0m', '1h 5m'])
  expect(statsLine(15, 48 * 60_000 + 9000, 6.6, 46)).toBe('15 requests · 48 min · context 7% full')
  expect(statsLine(1, 51_000, 0, 46)).toBe('1 request · 51s · context 0% full')
  expect(statsLine(0, 3_900_000, 42, 25)).toBe('0 requests · 1h 5m')
})

test('folding: marks n >= 0 open turn n, n < 0 close turn -n-1; a toggle flips what the turn showed', async () => {
  expect([isTurnOpen(2, 2, []), isTurnOpen(1, 2, []), isTurnOpen(1, 2, [1]), isTurnOpen(2, 2, [-3]), isTurnOpen(0, 2, [-1])]).toEqual([
    true,
    false,
    true,
    false,
    false,
  ])
  // Open old turn 1, then close the newest (2).
  let marks = toggleTurn([], 1, 2)
  expect(marks).toEqual([1])
  marks = toggleTurn(marks, 2, 2)
  expect(marks).toEqual([1, -3])
  // (LOG's turn 2 runs an agent, which holds it open: see the next test; here everything in it has ended.)
  expect(show(hallLines(ENDED, 'all', marks, 20_000))).toEqual(['>2', 'v1', 't1', 'r1'])
  // A closed turn stays closed when a newer turn arrives, and an opened one stays open.
  expect([isTurnOpen(2, 3, marks), isTurnOpen(1, 3, marks)]).toEqual([false, true])
  // Toggling again replaces the mark rather than stacking it.
  expect(toggleTurn(toggleTurn(marks, 1, 2), 1, 2)).toEqual([-3, 1])
  expect(toggleTurn(Array.from({ length: 100 }, (_, i) => i + 10), 1, 2).length).toBe(100) // capped
})

test('a folded turn with a running agent stays open (its Stop reachable), and folds again once the agent ends', async () => {
  const closed = toggleTurn([], 2, 2) // the newest turn folded: [-3]
  expect(show(hallLines(LOG, 'all', closed, 20_000))).toEqual(['v2', 'agent:a1', 't2', '>1'])
  // The mark is kept: the agent ends and the turn folds.
  expect(show(hallLines(ENDED, 'all', closed, 20_000))).toEqual(['>2', '>1'])
  // A running tool alone does not hold a folded turn open.
  const toolOnly = LOG.filter(e => e.kind !== 'agent')
  expect(show(hallLines(toolOnly, 'all', closed, 20_000))).toEqual(['>2', '>1'])
})

test('filters: Main without agentId, Agents with agentId or kind agent, Tools every tool; empty turns drop', async () => {
  const ids = (f: Parameters<typeof matches>[1]) => LOG.filter(e => matches(e, f)).map(e => e.id)
  expect(ids('all').length).toBe(LOG.length)
  expect(ids('main')).toEqual(['p1', 't1', 'r1', 'p2', 't2'])
  expect(ids('agents')).toEqual(['agent:a1', 's1', 's2'])
  expect(ids('tools')).toEqual(['t1', 's1', 's2', 't2'])
  // Turn 1 has no agent entries: under Agents it is left out, header and all.
  expect(show(hallLines(LOG, 'agents', [], 20_000))).toEqual(['v2', 'agent:a1', '  s1', '  s2'])
  // Bookkeeping, failed or not, is listed under Tools alone.
  const names = ['ToolSearch · select:x', 'mcp__ccd_turn__wrap_up', 'mcp__ccd_session__mark_chapter', 'mcp__eyes-of-horus__step']
  const internal = names.map(label => ({ ...E('i', 1, 'tool', 1, { status: 'failed' }), label }))
  for (const f of ['all', 'main', 'agents', 'tools'] as const) expect(internal.filter(e => matches(e, f)).length).toBe(f === 'tools' ? 4 : 0)
  expect(matches({ ...internal[0]!, label: 'mcp__ccd_session__start_session' }, 'all')).toBe(true)
})

test('row durations: in words when ended, … while running, none for replies', async () => {
  const lines = [...hallLines(LOG, 'agents', [], 20_000), ...hallLines(LOG, 'main', [1], 20_000)]
  expect(lines.flatMap(l => (l.kind === 'row' ? [[l.entry.id, l.dur]] : []))).toEqual([['agent:a1', '…'], ['s1', '0s'], ['s2', '…'], ['t2', '3s'], ['t1', '3s'], ['r1', '']])
})

test('Now line: the main step in plain words, else running agents by name, else the phase, else idle', async () => {
  const who = (id: string) => ({ a1: 'Horus', a2: 'Thoth', a3: 'Horus' })[id]
  const tool = E('b', 3, 'tool', 4000, { status: 'running', label: 'Bash · List files' })
  expect(nowLine([tool], 'tool', 1000, who)).toEqual({ text: '● Working · List files', since: 4000 })
  const agentsLog = ['a1', 'a2', 'a3'].map((a, i) => E(`agent:${a}`, 3, 'agent', 5000 + i, { status: 'running', agentId: a }))
  expect(nowLine(agentsLog, 'thinking', 1000, who)).toEqual({ text: '● 3 agents working · Horus, Thoth', since: 5000 })
  // A subagent's running tool is not the main loop's.
  expect(nowLine([E('s', 3, 'tool', 1, { status: 'running', agentId: 'a1' })], 'thinking', 7000, who)).toEqual({ text: '● Thinking', since: 7000 })
  // A stale running main tool after the turn ended does not count.
  expect(nowLine([tool], 'idle', 0, who)).toEqual({ text: 'Idle: waiting for you' })
  expect(nowLine([E('agent:z', 1, 'agent', 9, { status: 'running', agentId: 'z' })], 'idle', 0, who)).toEqual({ text: '● 1 agent working', since: 9 })
  // A question waits on the user.
  expect(nowLine([{ ...tool, label: 'AskUserQuestion' }], 'tool', 1000, who)).toEqual({ text: '● Waiting for your answer', since: 4000 })
  // Bookkeeping is never named.
  expect(nowLine([{ ...tool, label: 'mcp__ccd_turn__update_plan' }], 'tool', 1000, who)).toEqual({ text: '● Working', since: 1000 })
  expect(nowLine([], 'outputting', 1000, who)).toEqual({ text: '● Writing the answer', since: 1000 })
})

test('stop arming: a first press arms, the same key confirms, another key re-arms, the timer disarms only its own key', async () => {
  expect(pressStop('', 'turn')).toEqual({ armed: 'turn', fire: false })
  expect(pressStop('turn', 'turn')).toEqual({ armed: '', fire: true })
  expect(pressStop('turn', 'agent:a1')).toEqual({ armed: 'agent:a1', fire: false })
  expect(pressStop('agent:a1', 'agent:a2')).toEqual({ armed: 'agent:a2', fire: false })
  expect([disarmStop('turn', 'turn'), disarmStop('agent:a1', 'turn'), disarmStop('', 'turn')]).toEqual(['', 'agent:a1', ''])
})

test('agent feed: only that agent tools, oldest first, newest cap kept, older counted, running flagged', async () => {
  const f = agentFeed(LOG, 'a1')
  expect(f.items).toEqual([
    { id: 's1', label: 's1', status: 'failed', dur: '00:00', running: false },
    { id: 's2', label: 's2', status: 'running', dur: '…', running: true },
  ])
  expect(f.older).toBe(0)
  const many = Array.from({ length: 15 }, (_, i) => E(`x${i}`, 1, 'tool', i, { status: 'done', endedAt: i, agentId: 'b' }))
  const g = agentFeed([...LOG, ...many], 'b', 12)
  expect([g.items.length, g.items[0]?.id, g.items.at(-1)?.id, g.older]).toEqual([12, 'x3', 'x14', 3])
  expect(agentFeed(LOG, 'nobody')).toEqual({ items: [], older: 0 })
})

const A = (id: string, type: string, extra: Partial<HorusAgent> = {}): HorusAgent => ({ id, type, title: id, status: 'running', startedAt: 0, ...extra })
const temple = (agents: HorusAgent[], now = 100_000, progress: HorusProgress | null = null) => {
  const { gods, slaves } = roster(agents)
  return templeModel({ agents, progress, members: [...gods, ...slaves], tierOf, now })
}
const keys = (ms: readonly { key: string }[]) => ms.map(m => m.key)

test('temple: no agents leaves every member idle in roster order, no chambers', async () => {
  const m = temple([])
  const { gods, slaves } = roster([])
  expect(keys(m.hall.idle)).toEqual(keys([...gods, ...slaves]))
  expect(keys(m.hall.idle).slice(0, 5)).toEqual(['fable', 'heavy', 'careful', 'medium', 'light'])
  expect([m.hall.celebrating, m.chambers, m.more]).toEqual([[], [], 0])
})

test('temple: a running god gets a chamber and leaves the idle list; two of one type get two chambers, newest first', async () => {
  const one = temple([A('g1', 'eyes-of-horus:horus', { startedAt: 5, tokens: 1200, steps: { done: 1, total: 4, note: 'tests' } })])
  expect(one.chambers).toEqual([
    { id: 'g1', key: 'careful', type: 'eyes-of-horus:horus', tier: 'careful', title: 'g1', steps: { done: 1, total: 4, note: 'tests' }, startedAt: 5, tokens: 1200 },
  ])
  expect(keys(one.hall.idle).includes('careful')).toBe(false)
  expect(keys(one.hall.idle).includes('medium')).toBe(true)
  const two = temple([A('e1', 'Explore', { startedAt: 10 }), A('e2', 'Explore', { startedAt: 20 })])
  expect(two.chambers.map(c => [c.id, c.key, c.tier, c.tokens])).toEqual([
    ['e2', 'slave:Explore', undefined, 0],
    ['e1', 'slave:Explore', undefined, 0],
  ])
  expect(keys(two.hall.idle).includes('slave:Explore')).toBe(false)
})

test('temple: a finished agent celebrates for celebrateMs then stands idle; a failed one is flagged', async () => {
  const done = [A('d1', 'eyes-of-horus:thoth', { status: 'done', endedAt: 95_000 }), A('f1', 'Plan', { status: 'failed', endedAt: 99_000 })]
  const now = temple(done, 100_000)
  expect(now.hall.celebrating).toEqual([
    { id: 'f1', key: 'slave:Plan', type: 'Plan', title: 'f1', failed: true },
    { id: 'd1', key: 'medium', type: 'eyes-of-horus:thoth', tier: 'medium', title: 'd1', failed: false },
  ])
  expect(keys(now.hall.idle).some(k => k === 'medium' || k === 'slave:Plan')).toBe(false)
  expect(now.chambers).toEqual([])
  const later = temple(done, 101_000) // d1 ended 6 s ago: back in the hall; f1 still celebrates
  expect(later.hall.celebrating.map(c => c.id)).toEqual(['f1'])
  expect(keys(later.hall.idle).includes('medium')).toBe(true)
})

test('temple: at most 8 chambers, newest first, the rest counted in more', async () => {
  const many = Array.from({ length: 11 }, (_, i) => A(`a${i}`, 'general-purpose', { startedAt: i }))
  const m = temple(many)
  expect([m.chambers.length, m.chambers[0]?.id, m.chambers.at(-1)?.id, m.more]).toEqual([8, 'a10', 'a3', 3])
})

test('temple: a task tier and the agent steps carry into the chamber; an unknown type gets a slave chamber', async () => {
  const p: HorusProgress = { title: 'T', total: 1, done: 0, phase: '', finished: false, tasks: [{ title: 'Fix it', tier: 'heavy', after: [], status: 'running' }] }
  const m = temple([A('u1', 'my-plugin:odd-worker', { title: 'Fix it', steps: { done: 2, total: 3, note: 'n' } }), A('u2', 'mystery')], 100_000, p)
  expect(m.chambers.map(c => [c.id, c.key, c.tier, c.steps?.done])).toEqual([
    ['u2', 'slave:mystery', undefined, undefined],
    ['u1', 'slave:my-plugin:odd-worker', 'heavy', 2],
  ])
  // Seen unknown types join the roster as slaves and are running, so they are not idle.
  expect(keys(m.hall.idle).some(k => k === 'slave:mystery')).toBe(false)
})

test('chamber focus: open one, press it again to close, another replaces, empty clears', async () => {
  expect([focusChamber('', 'a1'), focusChamber('a1', 'a1'), focusChamber('a1', 'a2'), focusChamber('a2', ''), focusChamber('', '')]).toEqual([
    'a1',
    '',
    'a2',
    '',
    '',
  ])
})
