import type { EngineInterface, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { budget, compactNumber, ctxCells, ctxColor, ctxSvg, dashboardVisible, duration, fitStats, progressRuns, progressSvg, progressView } from '../hooks/band'
import type { Stat } from '../hooks/band'
import { err, gold, panelHi, purple, text } from '../hooks/theme'
import type { HorusProgress } from '../types'

const BAND = (bodyColumns = 80, maxRows = 12) =>
  ({
    plugin: 'eyes-of-horus',
    component: 'AbovePrompt',
    requestId: 'above-prompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows, bodyColumns, scroll: { offset: 0, bodyRows: maxRows - 1 }, view: {} },
  }) as const

const flow = (over: Partial<HorusProgress> = {}): HorusProgress => ({
  title: 'Build',
  total: 3,
  done: 1,
  phase: 'delegate',
  finished: false,
  tasks: [
    { title: 'a', tier: 'heavy', after: [], status: 'done' },
    { title: 'b', tier: 'medium', after: [], status: 'running' },
    { title: 'c', tier: 'light', after: [], status: 'pending' },
  ],
  ...over,
})

// Stands for the engine beneath the plugin (core's hooks run too: the clock, the tools).
const engine = (on: On) => ({ clock: mock.clock(on, { now: 100_000 }) })

const callProgress = ($: { tool: { call: unknown } }, input: object) =>
  ($.tool.call as (i: object) => Promise<unknown>)({ ...input, tool: 'mcp__eyes-of-horus__progress' })

test('compact numbers and durations', () => {
  expect(compactNumber(266_800_000)).toBe('266.8M')
  expect(compactNumber(12_345)).toBe('12.3k')
  expect(compactNumber(950)).toBe('950')
  expect(compactNumber(2_500_000_000)).toBe('2.5B')
  expect(duration(4_020_000)).toBe('1h 7m')
  expect(duration(432_000)).toBe('7m 12s')
  expect(duration(42_000)).toBe('42s')
  expect(duration(-5)).toBe('0s')
})

test('row budget: one stats row; the progress header drops, never the stats or the rail', () => {
  expect(budget(10, true, 'active')).toEqual({ detail: true, rows: 5 })
  expect(budget(5, true, 'active')).toEqual({ detail: true, rows: 5 })
  expect(budget(4, true, 'active')).toEqual({ detail: false, rows: 4 })
  // Past the minimum the tree scrolls; the rail row is still counted.
  expect(budget(1, true, 'active').rows).toBe(4)
  expect(budget(10, true, 'none')).toEqual({ detail: false, rows: 3 })
  expect(budget(2, false, 'none')).toEqual({ detail: false, rows: 2 })
  expect(budget(4, true, 'done')).toEqual({ detail: false, rows: 4 })
})

test('the stats row never outgrows its width, 1 to 120 columns, and drops in the agreed order', () => {
  // "cost $12345.67", "tokens 1234.5M", "agent 123h 59m", "turns 12345", "ctx 100%", "5h 100%", "7d 100%", [ Compact ].
  const widths: Record<Stat, number> = { cost: 14, tokens: 14, agent: 14, turns: 11, ctx: 8, bar: 8, '5h': 7, '7d': 7, compact: 11 }
  const order: Stat[] = ['turns', 'agent', 'tokens', 'bar', '7d', '5h', 'cost', 'compact', 'ctx']
  for (const given of [widths, { ...widths, compact: undefined }, { ...widths, '5h': undefined, '7d': undefined }]) {
    const all = order.filter(s => given[s] !== undefined)
    // Two cells between items, one between the ctx label, the bar and the percent.
    const size = (list: Stat[]) => list.reduce((n, s) => n + (given[s] ?? 0), 0) + 2 * Math.max(0, list.length - 1) - (list.includes('bar') ? 1 : 0)
    for (let cols = 1; cols <= 120; cols++) {
      const kept = fitStats(cols, given)
      expect(size(kept)).toBeLessThan(cols + 1)
      // The end of the order is kept, and nothing is dropped that had room.
      expect(kept).toEqual(all.slice(all.length - kept.length))
      if (kept.length < all.length) expect(size(all.slice(all.length - kept.length - 1))).toBeGreaterThan(cols)
    }
    expect(fitStats(120, given)).toEqual(all)
  }
  expect(fitStats(30, widths)).toEqual(['compact', 'ctx'])
})

test('a running shell hides the dashboard', () => {
  expect(dashboardVisible(false)).toBe(true)
  expect(dashboardVisible(true)).toBe(false)
})

test('progress segments: one run per task, gaps when there is room', () => {
  const runs = progressRuns(flow(), 11)
  expect(runs.map(r => r.text)).toEqual(['━━━', ' ', '━━━', ' ', '───'])
  expect(runs[0]?.color).toBe('#f6d77a')
  expect(runs[0]?.dim).toBe(false)
  expect(runs[2]?.dim).toBe(true)
  expect(runs[4]?.dim).toBe(true)
  // No room for gaps: one cell each.
  expect(progressRuns(flow(), 4).map(r => r.text)).toEqual(['━', '━', '─'])
  // More tasks than cells: cut to the width.
  expect(progressRuns(flow(), 2).map(r => r.text).join('')).toBe('━━')
  // No task list: cells from done/total.
  expect(progressRuns(flow({ tasks: [], total: 2, done: 1 }), 3).map(r => r.text)).toEqual(['━', ' ', '─'])
  // A failed task is solid err.
  expect(progressRuns(flow({ tasks: [{ title: 'a', tier: 'light', after: [], status: 'failed' }] }), 3)[0]?.color).toBe(err)
})

test('progress svg: rounded segments, sheen only on running', () => {
  const s = progressSvg(flow(), 300)
  expect(s.startsWith('<svg') && s.endsWith('</svg>')).toBe(true)
  expect((s.match(/class="eoh-sheen"/g) ?? []).length).toBe(1)
  expect(s).toContain('rx="2"')
  expect(s).not.toMatch(/NaN|Infinity/)
  // Pending gets only its track: three tracks, two fills (done + running).
  expect((s.match(new RegExp(`fill="${panelHi}"`, 'g')) ?? []).length).toBe(4) // 3 tracks + the running clip rect
})

test('ctx bar: colour thresholds, svg fill, terminal cells', () => {
  expect(ctxColor(0)).toBe(gold)
  expect(ctxColor(70)).toBe(gold)
  expect(ctxColor(71)).toBe(purple)
  expect(ctxColor(90)).toBe(purple)
  expect(ctxColor(91)).toBe(err)
  const low = ctxSvg(50, 96)
  expect(low).toContain(`fill="${gold}"`)
  expect(low).not.toContain('Gradient')
  expect(low).toContain('width="48"')
  expect(ctxSvg(95, 96)).toContain(`fill="${err}"`)
  // Empty: the track alone.
  expect((ctxSvg(0, 96).match(/<rect/g) ?? []).length).toBe(1)
  expect(ctxCells(50, 8)).toEqual(['━━━━', '────'])
  expect(ctxCells(150, 8)).toEqual(['━━━━━━━━', ''])
  expect(ctxCells(-5, 4)).toEqual(['', '────'])
})

// The engine's figures beneath the plugin: `measure` pushes them through core, as a turn's end does.
function measuring(on: On) {
  const { clock } = engine(on)
  const ran: string[] = []
  const toasts: string[] = []
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  return { clock, ran, toasts }
}
const measure = ($: { session: { measure: unknown } }, percent: number, limits: Record<string, number> = {}) =>
  ($.session.measure as (i: object) => Promise<unknown>)({
    context: { window: 200_000, tokens: percent * 2000, percent },
    rateLimits: Object.entries(limits).map(([kind, percentUsed]) => ({ kind, percentUsed })),
    cost: { usd: 11.47 },
    changed: ['context', 'rateLimits', 'cost'],
  })

for (const surface of ['terminal', 'desktop'] as const) {
  test(`one stats row on ${surface}: counts, context and plan limits, with a high limit coloured`, async ($, on) => {
    measuring(on)
    await measure($, 42, { five_hour: 40, seven_day: 95 })
    const ui = await $.ui.mount({ ...BAND(120), surface })
    for (const t of ['cost $11.47', 'tokens 0', 'agent 0s', 'turns 0', '5h 40%', '7d 95%']) expect(await ui.find({ type: 'Text', text: t })).toBeDefined()
    if (surface === 'desktop') expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('context 42% used')
    else expect(await ui.find({ type: 'Text', text: '━━━─────' })).toBeDefined()
    const color = async (value: RegExp) => (await ui.findAll({ type: 'Text', text: value })).map(t => t.props.color)
    expect(await color(/^42%$/)).toEqual([text])
    expect(await color(/^40%$/)).toEqual([text])
    expect(await color(/^95%$/)).toEqual([err])
    await ui.unmount()
  })

  test(`no plan limits, none drawn on ${surface}; a narrow row keeps the context and the button`, async ($, on) => {
    measuring(on)
    await measure($, 80)
    let ui = await $.ui.mount({ ...BAND(120), surface })
    expect(await ui.find({ type: 'Text', text: /5h|7d/ })).toBeUndefined()
    await ui.unmount()
    await measure($, 80, { five_hour: 40, seven_day: 33 })
    ui = await $.ui.mount({ ...BAND(30), surface })
    expect(await ui.find({ type: 'Text', text: 'ctx 80%' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /cost|tokens|agent|turns|5h|7d/ })).toBeUndefined()
    expect(await ui.find({ type: 'Svg' })).toBeUndefined()
    await ui.unmount()
  })

  test(`Compact on ${surface}: from 70 percent, not in a turn; a press runs compact once and hides it until the run ends`, async ($, on) => {
    const { clock, ran, toasts } = measuring(on)
    let started = () => {}
    let end = () => {}
    let fail = false
    on('command.run', async (_, e) => {
      ran.push(e.command)
      started()
      await new Promise<void>(done => (end = done))
      if (fail) throw new Error('boom')
      return { text: 'Compacted' }
    })
    const base = BAND(120)
    const button = async (isWorking = false) => {
      const ui = await $.ui.mount({ ...base, props: { ...base.props, isWorking }, surface })
      const b = await ui.find({ type: 'Button', key: 'compact' })
      await ui.unmount()
      return b
    }
    await measure($, 69)
    expect(await button()).toBeUndefined()
    await measure($, 70)
    expect(await button(true)).toBeUndefined()
    expect((await button())?.text).toContain('Compact')

    for (fail of [false, true]) {
      ran.length = 0
      const ui = await $.ui.mount({ ...base, surface })
      await Promise.all([ui.press({ key: 'compact' }), ui.press({ key: 'compact' })])
      expect(ran).toEqual([]) // the press only sets the timer
      await ui.unmount()
      const running = new Promise<void>(done => (started = done))
      const run = clock.advance(1)
      await running
      expect(await button()).toBeUndefined()
      end()
      await run
      expect(await button()).toBeDefined()
      expect(ran).toEqual(['compact'])
    }
    expect(toasts.length).toBe(1)
    expect(toasts[0]).toContain('Horus: compacting failed (')
  })

  test(`band on ${surface}: dashboard, no buttons, rail`, async ($, on) => {
    engine(on)
    const ui = await $.ui.mount({ ...BAND(), surface })

    expect((await ui.find({ type: 'Text', text: /266|cost/ }))?.text).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'ctx' })).toBeDefined()
    // The ctx bar: one Svg on the desktop, a solid text line on the terminal.
    if (surface === 'desktop') expect(await ui.find({ type: 'Svg' })).toBeDefined()
    else expect(await ui.find({ type: 'Text', text: /─/ })).toBeDefined()
    // The dashboard only shows; nothing in it is pressed.
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: ' >_ ' })).toBeUndefined()
    expect((await ui.findAll({ type: 'Text', in: 'horus:rail' })).length).toBeGreaterThan(0)
    await ui.unmount()
  })

  test(`progress row on ${surface}: active, then done, then collapsed`, async ($, on) => {
    const { clock } = engine(on)
    const title = `Flow ${surface}`
    await callProgress($, { title, total: 2, done: 1, phase: 'delegate', tasks: [{ title: 'x', agent: 'anubis' }, { title: 'y', agent: 'bastet' }] })
    let ui = await $.ui.mount({ ...BAND(), surface })
    expect(await ui.find({ type: 'Text', text: `◈ ${title}` })).toBeDefined()
    await ui.unmount()

    await callProgress($, { done: 2, finished: true })
    ui = await $.ui.mount({ ...BAND(), surface })
    expect((await ui.find({ type: 'Text', text: /done 2\/2/ }))?.text).toBe(`✓ ${title} · done 2/2`)
    await ui.unmount()

    await clock.advance(10_001)
    ui = await $.ui.mount({ ...BAND(), surface })
    expect(await ui.find({ type: 'Text', text: /done 2\/2|◈/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a flow with no title reads Horus flow on ${surface}`, async ($, on) => {
    engine(on)
    await callProgress($, { total: 2, done: 1 })
    const ui = await $.ui.mount({ ...BAND(), surface })
    expect(await ui.find({ type: 'Text', text: '◈ Horus flow' })).toBeDefined()
    await ui.unmount()
  })

  test(`a survey takes the band on ${surface}`, async ($, on) => {
    engine(on)
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return <Text>engine</Text>
    })
    const base = BAND()
    const ui = await $.ui.mount({ ...base, props: { ...base.props, hasSurvey: true }, surface })
    expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
    await ui.unmount()
  })
}

test('the done line runs 10 s from the stored finishedAt, so a reload (fresh module) keeps or skips it alike', () => {
  // Only the fade-out redraw is asked of the engine here.
  const timers: number[] = []
  const $ = { clock: { after: (ms: number) => timers.push(ms) }, ui: { invalidate: () => {} } } as unknown as EngineInterface
  expect(progressView($, flow(), 100_000)).toBe('active')
  const fin = flow({ finished: true, finishedAt: 96_000 })
  expect(progressView($, fin, 100_000)).toBe('done')
  expect(progressView($, fin, 106_001)).toBe('none')
  // Finished long before this render (as after a reload past the window): collapsed straight away.
  expect(progressView($, flow({ finished: true, finishedAt: 1 }), 100_000)).toBe('none')
  // One redraw at the window's end, not one per render.
  expect(progressView($, fin, 101_000)).toBe('done')
  expect(timers).toEqual([6000])
})

test('the prompt hint gets a horus tail on the terminal only', async ($, on) => {
  engine(on)
  const seen: (string | undefined)[] = []
  on('ui.render', ($, e) => {
    if (e.component === 'PromptHint') seen.push((e.props as { tail?: string }).tail)
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const hint = { isDraft: false, isWorking: false, hint: '? for shortcuts' }
  await $.ui.render({ component: 'PromptHint', surface: 'terminal', requestId: 'hint', props: hint })
  await $.ui.render({ component: 'PromptHint', surface: 'desktop', requestId: 'hint', props: hint })
  expect(seen).toEqual(['◈ horus · idle', undefined])
})
