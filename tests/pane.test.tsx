import type { On, RenderSurface } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import type { HorusAgent, HorusProgress } from '../types'
import { fmtElapsed } from '../hooks/clients/agent-clock'
import { setMotion } from '../hooks/motion'
import type { BackdropApi, Card } from '../hooks/pane'
import {
  agentSvg,
  barFill,
  BEHIND,
  buildCards,
  roster,
  cardLayout,
  clockSvg,
  elapsedLabel,
  fitText,
  fmtCost,
  fmtTokens,
  groupCards,
  headerLayout,
  headerSvg,
  OPEN_W,
  plannedLayout,
  plannedSvg,
  rowSvg,
  setBackdrop,
  textWidth,
  TOGGLE_W,
  trunc,
  X0,
} from '../hooks/pane'

const A = (id: string, title: string, status: HorusAgent['status'] = 'running', endedAt?: number, type = 'worker'): HorusAgent => ({
  id,
  type,
  title,
  status,
  startedAt: 1000,
  ...(endedAt === undefined ? {} : { endedAt }),
})

const flow = (tasks: { title: string; after?: number[]; tier?: string }[]): HorusProgress => ({
  title: 'Flow',
  total: tasks.length,
  done: 0,
  phase: 'delegate',
  finished: false,
  tasks: tasks.map(t => ({ title: t.title, tier: t.tier ?? 'medium', after: t.after ?? [], status: 'pending' })),
})

test('cards: plain list without tasks, elapsed from startedAt/endedAt', async () => {
  const cards = buildCards([A('a1', 'one'), A('a2', 'two', 'done', 4000)], null, 11000)
  expect(cards.map(c => [c.key, c.depth, c.ms])).toEqual([
    ['a1', 0, 10000],
    ['a2', 0, 3000],
  ])
})

test('cards: tasks joined with agents, tree by after, strays last', async () => {
  const p = flow([{ title: 'T1' }, { title: 'T2', after: [1] }, { title: 'T3' }, { title: 'T4', after: [1, 2] }, { title: 'T5', after: [9, 5] }])
  const cards = buildCards([A('a1', 'T1', 'done', 2000), A('a2', 'T2'), A('x', 'other')], p, 5000)
  expect(cards.map(c => `${c.depth}:${c.title}:${c.agentId ?? '-'}:${c.status}`)).toEqual([
    '0:T1:a1:done',
    '1:T2:a2:running',
    '2:T4:-:pending',
    '0:T3:-:pending',
    '0:T5:-:pending', // forward/self/out-of-range refs are ignored
    '0:other:x:running',
  ])
  expect(cards[0]?.tier).toBe('medium')
})

test('groups split running, finished (newest first) and planned', async () => {
  const list = [A('a1', 'one', 'done', 2000, 'eyes-of-horus:bastet'), A('a2', 'two', 'failed', 3000), A('a3', 'three')]
  const cards = buildCards(list, flow([{ title: 'one', tier: 'fable' }, { title: 'later' }]), 5000)
  expect(cards.find(c => c.key === 'a1')?.tier).toBe('fable') // the task's tier wins over the type's
  expect(buildCards(list, null, 5000)[0]?.tier).toBe('light')
  const g = groupCards(cards)
  expect([g.running.map(c => c.key), g.finished.map(c => c.key), g.planned.map(c => c.title)]).toEqual([['a3'], ['a2', 'a1'], ['later']])
})

test('formatting: elapsed, tokens, cost, truncation', async () => {
  expect([fmtElapsed(-5), fmtElapsed(42_900), fmtElapsed(187_000), fmtElapsed(3_725_000)]).toEqual(['00:00', '00:42', '03:07', '1:02:05'])
  expect([fmtTokens(950), fmtTokens(12_400), fmtTokens(2_500_000)]).toEqual(['950', '12k', '2.5M'])
  expect([fmtCost(1.5), fmtCost(12.34)]).toEqual(['≈$1.50', '≈$12.3'])
  expect([trunc('abcdef', 4), trunc('abc', 4), trunc('abc', 0)]).toEqual(['abc…', 'abc', ''])
  const c = (status: Card['status'], ms?: number): Card => ({ key: 'k', depth: 0, type: 'x', title: 't', status, ...(ms === undefined ? {} : { ms }) })
  // A refused run (failed in under a second) and a card with no start read '—'.
  expect([elapsedLabel(c('failed', 0)), elapsedLabel(c('failed', 1500)), elapsedLabel(c('done', 0)), elapsedLabel(c('pending'))]).toEqual(['—', '00:01', '00:00', '—'])
})

// The pane's desktop width for 30..60 body columns, as the render computes it.
const WIDTHS = Array.from({ length: 31 }, (_, i) => Math.max(240, Math.min(900, (30 + i) * 8 - 8)))
const fits = (a: number, b: number) => expect(a).toBeLessThan(b + 0.001)

test('fitText cuts to the width with an ellipsis, or to nothing when even that does not fit', async () => {
  expect(fitText('short', 12, 200)).toBe('short')
  for (const s of ['Build the very long titled pane', 'W'.repeat(40), '漢字'.repeat(20)])
    for (const w of [10, 40, 90, 160]) {
      const out = fitText(s, 13, w)
      fits(textWidth(out, 13), w)
      expect(out === '' || out.endsWith('…')).toBe(true)
    }
  expect(fitText('abc', 13, 2)).toBe('')
})

test('card layout: at 30..60 columns every text stays in its slot, clear of the clock, the mark and the ↗ corner', async () => {
  const cases: Card[] = []
  for (const title of ['x', 'Build the very long titled pane with many words in it', 'W'.repeat(80), '漢字のタイトル'.repeat(6), ''])
    for (const status of ['running', 'done', 'failed'] as const)
      for (const ms of [0, 42_000, 263_000, 3_725_000, 36_000_000])
        for (const tier of ['careful', 'fable', undefined])
          cases.push({ key: 'k', depth: 0, ...(tier ? { tier } : {}), type: 'eyes-of-horus:horus', title, status, agentId: 'a', ms, tokens: 1_234_567 })
  for (const W of WIDTHS)
    for (const c of cases) {
      const L = cardLayout(W, c)
      fits(X0 + textWidth(L.title, 13), L.titleR) // title
      fits(L.titleR + 8, L.clockR - L.clock.w) // then the clock, at its widest
      fits(L.clockR, L.markX - 6) // then the status mark
      fits(L.markX + 6, W - OPEN_W) // and the ↗ Button's corner stays empty
      expect(L.title.length).toBeGreaterThan(0)
      fits(textWidth(L.who, 11) + 6 + textWidth(L.meta, 11), L.lineW) // second line, short of the corner too
      fits(X0 + textWidth(L.stats, 11), W - 10) // tokens, under the corner
    }
  for (const W of WIDTHS) {
    const p = plannedLayout(W, { key: 'p', depth: 0, tier: 'medium', type: 'medium', title: 'A planned task with a fairly long title that goes on', status: 'pending' })
    fits(X0 + textWidth(p.title, 13), W - 26)
    fits(textWidth(p.who, 11) + 6 + textWidth(p.meta, 11), p.lineW)
    const use = { contextPct: 0, contextUsed: 0, contextMax: 0, compactAt: 0, compactFor: '', limits: [], tokensTotal: 123_456_789, costUsd: 1234.5, agentTimeMs: 3_599_000, turns: 1 }
    const h = headerLayout(W, 'Gods pane overlap fix for the Eyes of Horus mod', use)
    fits(textWidth('Gods', 14) + textWidth(h.rest, 14), W - TOGGLE_W - 8) // left of the Collapse corner
    for (const v of h.values) fits(textWidth(v, 15), h.tw - 12)
  }
})

test('the running clock ticks inside the Svg: digit columns delayed by the elapsed time, each format in its window', async () => {
  const run = (ms: number): Card => ({ key: 'k', depth: 0, type: 'x', title: 't', status: 'running', ms })
  const fresh = clockSvg(100, 20, 12, run(42_000)).svg
  expect(fresh).toContain('animation-delay:-42s')
  expect(fresh).toContain('animation:eoh-off 1s 3558s forwards') // the mm:ss form leaves at an hour
  expect(fresh).toContain('<g style="animation:eoh-off 3558s">') // and the h:mm:ss form arrives then
  const later = clockSvg(100, 20, 12, run(263_000))
  expect(later.svg).not.toContain('eoh-off 1s -') // no window already past
  expect(later.svg).toContain('animation:eoh-off 1s 3337s forwards')
  expect(later.w).toBeGreaterThan(clockSvg(100, 20, 12, { ...run(0), status: 'done' }).w)
  expect(clockSvg(100, 20, 12, { ...run(0), status: 'failed' }).svg).toContain('>—<')
  // No dot grid behind the drawings.
  expect(rowSvg(240, 'Running · 1', 40)).not.toContain('<pattern')
})

test('header: the Time value starts at its tile edge in both formats, ticking or still', async () => {
  const use = { contextPct: 0, contextUsed: 0, contextMax: 0, compactAt: 0, compactFor: '', limits: [], tokensTotal: 0, costUsd: 0, agentTimeMs: 65_000, turns: 1 }
  const edge = 2 * (100 + 6) + 9 // the third tile of a 312 px header, plus the tiles' 9 px inset
  const svg = headerSvg(312, '', use, 0)
  expect(svg).toContain('height="90"')
  expect(svg).toContain(`<text x="${edge}" y="49"`) // the Time label
  const first = edge + (15 * 0.6) / 2 // a figure is centred in its 0.6 em cell
  const [, short = '', long = ''] = svg.split(/<g style="animation:eoh-off [^"]*">/)
  // Cells are written right to left, so a format's first figure is its last column (mm:ss) or last text (h:mm:ss).
  expect([...short.matchAll(/<text x="([\d.]+)"/g)].at(-1)?.[1]).toBe(String(first))
  expect([...long.matchAll(/<text x="([\d.]+)" y="68">1</g)].at(-1)?.[1]).toBe(String(first))
  expect([...long.matchAll(/<text x="([\d.]+)"/g)].at(-1)?.[1]).toBe(String(first))
  expect(svg).toContain(`<clipPath id="ck"><rect x="${edge - 2}" y="53" width="${15 * (5 * 0.6 + 2 * 0.36) + 4}"`) // room for h:mm:ss
  setMotion(false)
  try {
    expect(headerSvg(312, '', use, 0)).toMatch(new RegExp(`<text x="${edge}" y="68"[^>]* text-anchor="start"[^>]*>01:05</text>`))
  } finally {
    setMotion(true)
  }
})

test('card drawings: one well-formed Svg each, walking only while running, escaped titles', async () => {
  const [run, done] = buildCards(
    [{ ...A('a1', 'Fix <the> "bug" & more', 'running', undefined, 'eyes-of-horus:horus'), tokens: 12_400 }, A('a2', 'Done', 'done', 4000, 'eyes-of-horus:anubis')],
    null,
    9000,
  )
  const r = agentSvg(320, run!)
  expect(r.startsWith('<svg') && r.endsWith('</svg>')).toBe(true)
  expect(agentSvg(900, run!)).toContain('Fix &lt;the&gt; &quot;bug&quot; &amp; more') // escaped
  expect(r).toContain('Fix &lt;the&gt;') // and cut to its slot when narrow
  expect(r).toContain('eoh-walk') // the god walks
  expect(r).toContain('class="sheen"') // and the progress line runs
  expect(r).toContain('Horus · careful')
  expect(r).toContain('Opus · high')
  expect(r).toContain('12k tokens')
  expect(r).toContain('height="78"')
  const d = agentSvg(320, done!)
  expect(d).not.toContain('eoh-walk')
  expect(d).not.toContain('class="sheen"')
  expect(d).toContain('Anubis · heavy')
  expect(d).not.toContain('tokens') // none known
  const p = plannedSvg(320, { key: 'task:0', depth: 0, tier: 'light', type: 'light', title: 'Later', status: 'pending' })
  expect(p).toContain('Bastet · light')
  expect(p).toContain('planned')
  expect(p).not.toContain('eoh-walk')
  for (const s of [r, d, p]) expect(s.length).toBeLessThan(131072)
})

test('setBackdrop takes whichever call the engine has and never throws', async () => {
  const seen: string[] = []
  // As on 2.1.317: no theme noun, $.ui.backdrop works.
  const old = async (b: { glass: { tint: string; opacity: number } }) => void seen.push(`ui:${b.glass.tint}:${b.glass.opacity}`)
  await setBackdrop({ ui: { backdrop: old } } as unknown as BackdropApi)
  // As on 2.1.330: theme.set takes a scene, $.ui.backdrop is gone.
  const set = async (a: { backdrop: { scene: string } }) => void seen.push(`theme:${a.backdrop.scene}`)
  await setBackdrop({ ui: {}, theme: { set } } as unknown as BackdropApi)
  // Neither, or both refuse: nothing escapes.
  await setBackdrop({ ui: {} } as unknown as BackdropApi)
  await setBackdrop({ theme: { set: () => Promise.reject(new Error('no surface')) }, ui: {} } as unknown as BackdropApi)
  expect(seen).toEqual(['ui:#0c0816:0.78', 'theme:horus'])
})

const PANE = {
  plugin: 'eyes-of-horus',
  component: 'Pane',
  requestId: 'horus',
  props: {
    title: 'Gods',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

// The state beneath the plugin: seeded values (unwrapped); any other key (the pane's folds) is the kit's own store.
function seed(on: On, values: Record<string, unknown>) {
  const shapes: Record<string, string> = { agents: 'agents-2', progress: 'progress-2', sessionLog: 'log-2', usage: 'usage-2' }
  on('state.get', (_, e, next) => {
    const shape = shapes[e.key]
    // An unshaped key (phase, phaseSince) is seeded raw when given; otherwise the kit's store answers.
    if (shape === undefined) return e.key in values ? { value: { value: values[e.key], version: 1 } } : next(e)
    if (!(e.key in values)) return { value: { value: undefined, version: 0 } }
    return { value: { value: { shape, value: values[e.key] }, version: 1 } }
  })
  return mock.clock(on, { now: 66_000 })
}

const SEEDED = {
  agents: [
    { ...A('a1', 'Build the very long titled pane with many words', 'running', undefined, 'eyes-of-horus:horus'), tokens: 5000 },
    A('a2', 'Done task', 'done', 4000),
  ],
  progress: flow([{ title: 'Done task' }, { title: 'Planned task', tier: 'light' }]),
  sessionLog: [
    { id: 'prompt:1:1', at: 1, kind: 'prompt', label: 'make it so', turn: 1 },
    { id: 'tu1', at: 2, kind: 'tool', label: 'Read · a.ts', turn: 1, status: 'done', endedAt: 3 },
    { id: 'reply:1:3', at: 3, kind: 'reply', label: 'ok', turn: 1 },
  ],
  usage: { contextPct: 41.6, contextUsed: 0, contextMax: 0, tokensTotal: 12_400, costUsd: 0.42, agentTimeMs: 125_000, turns: 3 },
}

test('the pane draws cards and the rail, and a press opens the agent in the Temple, on every surface', async ($, on) => {
  seed(on, SEEDED)
  // ↗ now focuses the agent's chamber and opens the Temple pane (the transcript view moved to the Temple's own
  // Transcript Button, terminal only: temple.test.tsx); an open that is not placed is toasted.
  const opened: string[] = []
  const focused: unknown[] = []
  const toasts: string[] = []
  on('ui.open', (_, e) => {
    opened.push(`${e.id}:${e.title}`)
    return { value: { isPlaced: false, reason: 'no-surface' } }
  })
  on('state.set', (_, e, next) => {
    if (e.key === 'chamber') focused.push(e.value)
    return next(e)
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: '3 requests · 2 min · context 42% full' }))?.text).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '"make it so"' })).toBeDefined()
    // Compact rows: no │ connector rows between entries (there used to be 2 for these 3 entries).
    expect((await ui.findAll({ type: 'Text', text: '│' })).length).toBe(0)
    if (surface === 'terminal') {
      expect((await ui.find({ type: 'Text', text: /^00:03$/ }))?.text).toBe('00:03')
      // Running card ticks in its Client: 65s at render, then +2 ticks.
      expect((await ui.find({ type: 'Text', text: /01:05/, in: 'clock:a1' }))?.text).toBe('01:05')
      await ui.advance(2000)
      expect((await ui.find({ type: 'Text', text: /01:0\d/, in: 'clock:a1' }))?.text).toBe('01:07')
    } else {
      // The desktop card's clock is in its Svg (CSS-stepped from 65s), the time in its alt; no Text lies over the card.
      const alts = (await ui.findAll({ type: 'Svg' })).map(s => [String(s.props.alt), String(s.props.source)] as const)
      expect(alts.find(([a]) => a.startsWith('Done task'))?.[0]).toContain(', 00:03')
      expect(alts.find(([a]) => a.startsWith('Build the very long'))?.[1]).toContain('animation-delay:-65s')
      // The log's header and Read row carry their times in words as Text; the cards' (00:03, 01:05) stay in their Svgs.
      expect(await ui.find({ type: 'Text', text: /^\d\d:\d\d$/ })).toBeUndefined()
      expect((await ui.findAll({ type: 'Text', text: /^\d+s$/ })).map(t => t.text)).toEqual(['0s', '0s'])
      expect(await ui.find({ type: 'Client' })).toBeUndefined()
    }
    // The open control draws only its arrow (a desktop draws a Button's label as text).
    const button = (await ui.find({ key: 'agent:a1' }))?.text ?? ''
    if (surface === 'desktop') expect(button).toBe('↗')
    else expect(button.length).toBeLessThan(40)
    await ui.press({ key: 'agent:a1' })
    await ui.unmount()
  }
  expect(opened).toEqual(['horus-temple:The Temple', 'horus-temple:The Temple'])
  expect(focused).toEqual(['a1', 'a1'])
  expect(toasts).toEqual(['The Temple is not shown (no-surface)', 'The Temple is not shown (no-surface)'])
})

test('desktop: header tiles, one Svg per card, groups and a planned card; terminal: god glyphs', async ($, on) => {
  seed(on, SEEDED)
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const svgs = await desk.findAll({ type: 'Svg' })
  const alts = svgs.map(s => String(s.props.alt))
  expect(alts).toContain('Gods: ≈$0.42, 12k tokens, 02:05')
  expect(alts).toContain('Slaves')
  expect(alts.some(a => a.startsWith('Ra waiting') && a.includes('Horus running'))).toBe(true)
  expect(alts.some(a => a.includes('crab-designer waiting'))).toBe(true)
  expect(alts.some(a => a.startsWith('Build the very long') && a.includes('Horus · careful, running'))).toBe(true)
  expect(alts.some(a => a.startsWith('Done task') && a.includes('finished'))).toBe(true)
  expect(alts).toContain('Planned task: Bastet · light, planned')
  for (const s of svgs) expect(String(s.props.source).length).toBeLessThan(131072)
  for (const label of ['Running · 1', 'Finished · 1', 'Planned · 1']) expect(alts).toContain(label)
  // No drawing carries the old dot grid.
  for (const s of svgs) expect(String(s.props.source)).not.toContain('<pattern id="d"')
  expect(String(svgs.at(-1)?.props.alt)).toBe('Idle: waiting for you')
  await desk.unmount()

  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ type: 'Svg' })).toBeUndefined()
  expect(await term.find({ type: 'Text', text: '𓅃 ' })).toBeDefined() // Horus for the careful agent
  expect(await term.find({ type: 'Text', text: ' Planned task' })).toBeDefined()
  await term.unmount()
})

// On desktop a log Button holds only its mark (the native control ignores Text colour), the coloured Text beside it;
// these read the pair back as the one line the terminal draws.
type Finder = { find: (q: Record<string, unknown>) => Promise<{ text?: string } | undefined> }
const headOf = async (ui: Finder, surface: string, n: 1 | 2) =>
  surface === 'desktop'
    ? `${(await ui.find({ key: `turn:${n}` }))?.text}${(await ui.find({ type: 'Text', text: n === 2 ? ' ● ' : ' ✓ ' }))?.text}${(await ui.find({ type: 'Text', text: n === 2 ? '"go on"' : '"make it so"' }))?.text}`
    : (await ui.find({ key: `turn:${n}` }))?.text
const titleOf = async (ui: Finder, surface: string) =>
  surface === 'desktop'
    ? `${(await ui.find({ key: 'session-toggle' }))?.text}${(await ui.find({ type: 'Text', text: / Activity$/ }))?.text}`
    : (await ui.find({ key: 'session-toggle' }))?.text

test('Activity and Gods fold and unfold', async ($, on) => {
  seed(on, SEEDED)
  // Each step mounts afresh, so the check reads what the press wrote without leaning on redraw timing.
  for (const surface of ['terminal', 'desktop'] as const) {
    const press = async (key: string) => {
      const ui = await $.ui.mount({ ...PANE, surface })
      await ui.press({ key })
      await ui.unmount()
      return $.ui.mount({ ...PANE, surface })
    }
    let ui = await $.ui.mount({ ...PANE, surface })
    expect(await titleOf(ui, surface)).toBe('▾ Activity')
    expect((await ui.find({ key: 'agents-toggle' }))?.text).toBe('Collapse')
    await ui.unmount()

    ui = await press('session-toggle')
    expect(await titleOf(ui, surface)).toBe('▸ Activity')
    expect(await ui.find({ type: 'Text', text: /3 requests/ })).toBeDefined() // the one-line stats stay
    expect(await ui.find({ key: 'turn:1' })).toBeUndefined()
    await ui.unmount()

    ui = await press('agents-toggle')
    expect((await ui.find({ key: 'agents-toggle' }))?.text).toBe('Expand')
    expect(await ui.find({ key: 'agent:a1' })).toBeUndefined()
    // Folded: the summary line and one strip of every sprite.
    if (surface === 'desktop') expect((await ui.findAll({ type: 'Svg' })).some(s => String(s.props.source).includes('agents 2 · run 1'))).toBe(true)
    else expect(await ui.find({ type: 'Text', text: /agents 2 · run 1/ })).toBeDefined()
    if (surface === 'desktop') expect((await ui.findAll({ type: 'Svg' })).some(s => String(s.props.alt).startsWith('Ra waiting') && String(s.props.alt).includes('crab-designer'))).toBe(true)
    await ui.unmount()

    // Back open for the next surface.
    await (await press('session-toggle')).unmount()
    ui = await press('agents-toggle')
    expect(await ui.find({ type: 'Text', text: 'make it so' })).toBeDefined()
    expect(await ui.find({ key: 'agent:a1' })).toBeDefined()
    await ui.unmount()
  }
})

test('Running and Finished fold apart: a folded group keeps its head and count, its cards go', async ($, on) => {
  seed(on, SEEDED)
  for (const surface of ['terminal', 'desktop'] as const) {
    const press = async (key: string) => {
      const ui = await $.ui.mount({ ...PANE, surface })
      await ui.press({ key })
      await ui.unmount()
      return $.ui.mount({ ...PANE, surface })
    }
    const label = (open: boolean, s: string) => (surface === 'desktop' ? (open ? 'Collapse' : 'Expand') : `${open ? '▾' : '▸'} ${s}`)
    const heads = async (ui: Awaited<ReturnType<typeof press>>) =>
      surface === 'desktop'
        ? (await ui.findAll({ type: 'Svg' })).map(s => String(s.props.alt)).filter(a => /^(Running|Finished) · /.test(a))
        : ['running-toggle', 'finished-toggle']
    let ui = await press('running-toggle')
    expect((await ui.find({ key: 'running-toggle' }))?.text).toBe(label(false, 'Running · 1'))
    expect((await ui.find({ key: 'finished-toggle' }))?.text).toBe(label(true, 'Finished · 1'))
    expect(await heads(ui)).toEqual(surface === 'desktop' ? ['Running · 1', 'Finished · 1'] : ['running-toggle', 'finished-toggle'])
    expect(await ui.find({ key: 'agent:a1' })).toBeUndefined() // the running card
    expect(await ui.find({ key: 'agent:a2' })).toBeDefined() // the finished card stays
    await ui.unmount()

    ui = await press('finished-toggle')
    expect(await ui.find({ key: 'agent:a2' })).toBeUndefined()
    await ui.unmount()

    // Both open again for the next surface.
    await (await press('running-toggle')).unmount()
    ui = await press('finished-toggle')
    expect(await ui.find({ key: 'agent:a1' })).toBeDefined()
    expect(await ui.find({ key: 'agent:a2' })).toBeDefined()
    await ui.unmount()
  }
})

test('empty state, and other panes and backdrops go to the engine', async ($, on) => {
  seed(on, {})
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // No agents yet: the roster still shows every god and worker, waiting.
    if (surface === 'desktop') expect((await ui.findAll({ type: 'Svg' })).some(s => String(s.props.alt).startsWith('Ra waiting'))).toBe(true)
    else expect(await ui.find({ type: 'Text', text: '·Ra ' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Nothing yet/ })).toBeDefined()
    await ui.unmount()
    const other = await $.ui.mount({ ...PANE, requestId: 'other', surface })
    expect((await other.find({ type: 'Text' }))?.text).toBe('engine')
    await other.unmount()
  }
  const glass = { blur: 18, tint: '#0c0816', opacity: 0.78 }
  const mine = await $.ui.mount({ plugin: 'eyes-of-horus', component: 'Backdrop', requestId: 'backdrop', surface: 'desktop', props: { scene: 'horus', plugin: 'eyes-of-horus', glass } })
  expect(await mine.find({ type: 'Svg' })).toBeDefined()
  await mine.unmount()
  const theirs = await $.ui.mount({ plugin: 'eyes-of-horus', component: 'Backdrop', requestId: 'backdrop', surface: 'desktop', props: { scene: 'x', plugin: 'other', glass } })
  expect((await theirs.find({ type: 'Text' }))?.text).toBe('engine')
  await theirs.unmount()
})

// This engine (2.1.330) sets the backdrop with theme.set; the 2.1.317 path ($.ui.backdrop) is covered by the setBackdrop test.
test('session start sets the backdrop and opens the pane, and survives refusals', async ($, on) => {
  const calls: string[] = []
  // The 2.1.317 types (still laid by the desktop app) have no theme.set: a narrow cast keeps tsc clean under both.
  type OnThemeSet = (event: 'theme.set', hook: (_: unknown, e: { backdrop: { scene: string; glass?: false | { tint?: string } } }) => unknown) => void
  ;(on as unknown as OnThemeSet)('theme.set', (_, e) => {
    calls.push(`backdrop:${e.backdrop.scene}:${e.backdrop.glass === false ? '' : e.backdrop.glass?.tint}`)
    return { value: { isDrawn: false, reason: 'no-surface' } }
  })
  on('ui.open', (_, e) => {
    calls.push(`open:${e.id}:${e.title}`)
    return { deny: 'nope' }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // core's own session.start needs these answered too.
  mock.clock(on, { now: 1 })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1 }, rateLimits: [] } }))
  const r = await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(r.cwd).toBe('/')
  expect(calls).toEqual(['backdrop:horus:#0c0816', 'open:horus:The Field of Reeds (Aaru)'])
})

test('bars fill from step reports; the roster lists every god and worker', async () => {
  expect([
    barFill({ status: 'running', steps: { done: 3, total: 7, note: '' } }),
    barFill({ status: 'running' }),
    barFill({ status: 'done' }),
    barFill({ status: 'pending' }),
  ]).toEqual([3 / 7, undefined, 1, 0])
  const [c] = buildCards([{ ...A('a1', 'Tune', 'running', undefined, 'eyes-of-horus:horus'), steps: { done: 5, total: 7, note: 'Rewriting BALANCE.md' } }], null, 9000)
  const svg = agentSvg(400, c!)
  expect(svg).toContain('Tasks 5/7')
  expect(svg).toContain('71%')
  expect(svg).toContain('Rewriting BALANCE.md')
  const r = roster([A('x', 'look', 'running', undefined, 'Explore'), A('y', 'odd', 'done', 2, 'my-plugin:helper')])
  expect(r.gods.map(m => m.name)).toEqual(['Ra', 'Anubis', 'Horus', 'Thoth', 'Bastet'])
  expect(r.slaves.find(m => m.name === 'Explore')?.isRunning).toBe(true)
  expect(r.slaves.some(m => m.name === 'helper')).toBe(true) // a type seen this session joins the workers
})

const HALL = {
  ...SEEDED,
  phase: 'tool',
  phaseSince: 60_000,
  sessionLog: [
    ...SEEDED.sessionLog,
    { id: 'prompt:2:61000', at: 61_000, kind: 'prompt', label: 'go on', turn: 2 },
    { id: 'agent:a1', at: 61_500, kind: 'agent', label: 'Build', turn: 2, status: 'running', agentId: 'a1' },
    { id: 'sub1', at: 62_000, kind: 'tool', label: 'Read · Tasks-ToDo.md', turn: 2, status: 'done', endedAt: 64_000, agentId: 'a1' },
    { id: 'tu2', at: 63_000, kind: 'tool', label: 'Bash · List files', turn: 2, status: 'running' },
  ],
}

test('Activity: request headers, plain steps, Now line, filter chips and folds on both surfaces', async ($, on) => {
  seed(on, HALL)
  for (const surface of ['terminal', 'desktop'] as const) {
    // Tall enough that both turns, opened, fit the pane.
    const mount = () => $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 60, scroll: { offset: 0, bodyRows: 80 } }, surface })
    const press = async (key: string) => {
      const ui = await mount()
      await ui.press({ key })
      await ui.unmount()
      return mount()
    }
    let ui = await mount()
    // Turn 2 first and open (newest), with its running time (61s..66s), turn 1 folded below it.
    expect(await headOf(ui, surface, 1)).toBe('▸ ✓ "make it so"')
    expect(await headOf(ui, surface, 2)).toBe('▾ ● "go on"')
    expect((await ui.findAll({})).map(x => x.key).filter(k => k?.startsWith('turn:'))).toEqual(['turn:2', 'turn:1'])
    expect(await ui.find({ type: 'Text', text: /^5s$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '↳ ok' })).toBeUndefined()
    // Rows: the agent by its god's name with its step count (its step folded away), the running command's description.
    expect(await ui.find({ type: 'Text', text: 'Horus · ' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Build · 1 step' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Read Tasks-ToDo.md' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^List files$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '…' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '│' })).toBeUndefined()
    // Filter chips: plain Buttons whose text is the name, the chosen one in brackets.
    expect((await ui.find({ key: 'filter:all' }))?.text).toBe('[All]')
    expect((await ui.find({ key: 'filter:tools' }))?.text).toBe('Tools')
    // Now line: the main loop's running tool, ticking.
    if (surface === 'terminal') {
      expect(await ui.find({ type: 'Text', text: /● Working · List files/ })).toBeDefined()
      expect((await ui.find({ type: 'Text', text: /\d\d:\d\d/, in: 'clock:now' }))?.text).toBe('00:03')
      await ui.advance(2000)
      expect((await ui.find({ type: 'Text', text: /\d\d:\d\d/, in: 'clock:now' }))?.text).toBe('00:05')
    } else {
      const now = (await ui.findAll({ type: 'Svg' })).at(-1)
      expect(String(now?.props.alt)).toBe('● Working · List files · 00:03')
      expect(String(now?.props.source)).toContain('animation-delay:-3s')
      expect(await ui.find({ type: 'Client' })).toBeUndefined()
    }
    await ui.unmount()

    // Main hides the agent; Agents lists its steps under its tag and hides the main tool.
    ui = await press('filter:main')
    expect(await ui.find({ type: 'Text', text: 'Build · 1 step' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^List files$/ })).toBeDefined()
    await ui.unmount()
    ui = await press('filter:agents')
    expect(await ui.find({ type: 'Text', text: /^Horus $/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Read Tasks-ToDo.md' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^2s$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^List files/ })).toBeUndefined()
    expect(await ui.find({ key: 'turn:1' })).toBeUndefined() // turn 1 holds no agent entry
    await ui.unmount()
    await (await press('filter:all')).unmount()

    // Opening old turn 1 shows its rows; closing it again hides them.
    ui = await press('turn:1')
    expect(await headOf(ui, surface, 1)).toBe('▾ ✓ "make it so"')
    expect(await ui.find({ type: 'Text', text: '↳ ok' })).toBeDefined()
    await ui.unmount()
    ui = await press('turn:1')
    expect(await ui.find({ type: 'Text', text: '↳ ok' })).toBeUndefined()
    await ui.unmount()
  }
})

test('Now line in the pane: running agents by name, with their clock (phase and idle variants: hall.test.ts)', async ($, on) => {
  const log = HALL.sessionLog.filter(l => l.id !== 'tu2')
  seed(on, { ...HALL, sessionLog: log })
  // 60 columns: the Now line's text gets W less the clock and the Stop slot.
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 60 }, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /● 1 agent working · Horus/ })).toBeDefined()
  await ui.unmount()
  const app = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(String((await app.findAll({ type: 'Svg' })).at(-1)?.props.alt)).toBe('● 1 agent working · Horus · 00:04')
  await app.unmount()
})

const SURFACES = ['terminal', 'desktop'] as const
const TALL = { ...PANE.props, scroll: { offset: 0, bodyRows: 80 } }

test('request headers keep their duration but carry no bar strip, at any width, on both surfaces', async ($, on) => {
  seed(on, HALL)
  for (const surface of SURFACES)
    for (const bodyColumns of [40, 60, 120]) {
      const ui = await $.ui.mount({ ...PANE, props: { ...TALL, bodyColumns }, surface })
      expect(await headOf(ui, surface, 2)).toBe('▾ ● "go on"')
      expect(await ui.find({ type: 'Text', text: /^5s$/ })).toBeDefined() // turn 2's time, 61..66 s
      expect(await ui.find({ type: 'Text', text: /[━─]/ })).toBeUndefined()
      expect((await ui.findAll({ type: 'Svg' })).some(s => String(s.props.alt).endsWith('timeline'))).toBe(false)
      await ui.unmount()
    }
})

// What the log says at each width: every line of it fits, counts and times survive the cut, and no mark is colour alone.
const STORY = {
  ...HALL,
  phase: 'thinking',
  turnSeq: 4,
  agents: [A('a1', 'Rewrite', 'running', undefined, 'eyes-of-horus:horus')],
  sessionLog: [
    { id: 'p1', at: 1000, kind: 'prompt', label: 'need some head space above the gods in the pane please', turn: 1 },
    { id: 'f1', at: 2000, kind: 'tool', label: 'Bash · Run the tests', turn: 1, status: 'failed', endedAt: 3000 },
    { id: 'r1', at: 1000, kind: 'reply', label: '**Task:** Add head space', turn: 1, status: 'done', endedAt: 5000 },
    { id: 'r2', at: 6000, kind: 'reply', label: 'Noted.', turn: 2, status: 'done', endedAt: 30_000 },
    { id: 'p3', at: 31_000, kind: 'prompt', label: 'stop', turn: 3 },
    { id: 'r3', at: 31_000, kind: 'reply', label: '', turn: 3, status: 'failed', endedAt: 32_000 },
    { id: 'p4', at: 40_000, kind: 'prompt', label: 'make the log readable for an ordinary person, all of it', turn: 4 },
    ...['a.ts', 'b.ts'].map((f, i) => ({ id: f, at: 41_000 + i, kind: 'tool', label: `Read · ${f}`, turn: 4, status: 'done', endedAt: 42_000 })),
    { id: 'agent:a1', at: 43_000, kind: 'agent', label: 'Rewrite the whole of the log', turn: 4, status: 'running', agentId: 'a1' },
    ...Array.from({ length: 24 }, (_, i) => ({ id: `s${i}`, at: 44_000, kind: 'tool', label: `Grep · ${i}`, turn: 4, status: 'done', endedAt: 44_000, agentId: 'a1' })),
  ],
}
test('Activity as drawn: newest first, marks, counts and quotes, every line within the width, on both surfaces', async ($, on) => {
  seed(on, STORY)
  for (const surface of SURFACES)
    for (const bodyColumns of [24, 46, 60]) {
      const ui = await $.ui.mount({ ...PANE, props: { ...TALL, bodyColumns }, surface })
      const all = await ui.findAll({})
      // The header and row Boxes, and the loose lines between them: a request's counts and the gap after an open one.
      const lines = all
        .slice(all.findIndex(x => x.key === 'head:4'))
        .filter(x => /^(head|row):/.test(x.key ?? '') || (x.type === 'Text' && /^( | {5}\d.*)$/.test(x.text)))
        .map(x => x.text)
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(bodyColumns)
      expect(lines.map(l => l.trim().slice(0, 3))).toEqual(['▾ ●', 'Rea', '● H', '', '▸ ✗', '▸ ✓', '▸ ✓', '1 s'])
      const text = lines.join('\n')
      expect(text).not.toContain('·  ·') // narrow, an agent's count goes before its title does
      if (bodyColumns > 24) for (const s of ['…"', 'Read 2 files1s', ' · 24 steps', '"stop"1s', 'Background update24s', '1 step failed']) expect(text).toContain(s)
      await ui.unmount()
    }
})

// 150 tool rows in one (open) turn: far more than the 20 body rows the pane has. The log draws them all and the pane
// scrolls natively; no "older"/"newer" counts are left in the stats line.
const MANY = {
  ...HALL,
  sessionLog: Array.from({ length: 150 }, (_, i) => ({
    id: `m${i}`,
    at: 1000 + i,
    kind: 'tool',
    label: `Edit · file${i}.ts`,
    turn: 1,
    status: 'done',
    endedAt: 1001 + i,
  })),
}

test('Activity draws every process in the log, not a window of it, on both surfaces', async ($, on) => {
  seed(on, MANY)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 60 }, surface })
    for (let i = 0; i < 150; i++) expect(await ui.find({ type: 'Text', text: `Edited file${i}.ts` })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /older|newer/ })).toBeUndefined()
    await ui.unmount()
  }
})

for (const [name, values] of [
  ['idle with a turn id', { ...HALL, phase: 'idle', turnId: 't9' }],
  ['running without a turn id', HALL],
] as const) {
  test(`no Stop turn while ${name}`, async ($, on) => {
    seed(on, values)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await ui.find({ key: 'stop:turn' })).toBeUndefined()
      await ui.unmount()
    }
  })
}

test('Stop turn: one press arms it (Sure?), a second aborts the running turn, and 3 s unpressed disarm it', async ($, on) => {
  const clock = seed(on, { ...HALL, turnId: 't9' })
  const aborted: string[] = []
  on('turn.abort', (_, e) => {
    aborted.push(e.turnId)
    return { value: undefined }
  })
  for (const surface of SURFACES) {
    aborted.length = 0
    const mount = () => $.ui.mount({ ...PANE, surface })
    const label = async () => {
      const ui = await mount()
      const text = (await ui.find({ key: 'stop:turn' }))?.text
      await ui.unmount()
      return text
    }
    const press = async () => {
      const ui = await mount()
      await ui.press({ key: 'stop:turn' })
      await ui.unmount()
    }
    expect(await label()).toBe('Stop turn')
    await press()
    expect(await label()).toBe('Sure?')
    expect(aborted).toEqual([])
    await clock.advance(3000)
    expect(await label()).toBe('Stop turn')
    await press()
    await press()
    expect(aborted).toEqual(['t9'])
    expect(await label()).toBe('Stop turn')
  }
})

test('a Stop turn whose turn already ended toasts instead of failing', async ($, on) => {
  seed(on, { ...HALL, turnId: 't9' })
  on('turn.abort', () => ({ deny: 'turn t9 is not the running turn t10' }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'stop:turn' })
    await ui.press({ key: 'stop:turn' })
    await ui.unmount()
  }
  expect(toasts).toEqual(['The Field of Reeds (Aaru): that turn is no longer running', 'The Field of Reeds (Aaru): that turn is no longer running'])
})

test('Stop on running agent rows only: two presses call TaskStop with its id, toasting the answer or the refusal', async ($, on) => {
  const done = { id: 'agent:a2', at: 61_600, kind: 'agent', label: 'Done task', turn: 2, status: 'done', endedAt: 62_000, agentId: 'a2' }
  seed(on, { ...HALL, sessionLog: [...HALL.sessionLog, done], turnId: 't9' })
  const calls: string[] = []
  const toasts: string[] = []
  let refuse = false
  on('tool.call', (_, e) => {
    calls.push(`${e.tool}:${(e as unknown as { task_id?: string }).task_id}`)
    return refuse ? { deny: 'not a background task' } : { result: { message: 'Successfully stopped task: a1', task_id: 'a1', task_type: 'local_agent' } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  for (const surface of SURFACES) {
    calls.length = 0
    toasts.length = 0
    refuse = false
    const mount = () => $.ui.mount({ ...PANE, props: TALL, surface })
    const press = async (key: string) => {
      const ui = await mount()
      await ui.press({ key })
      await ui.unmount()
    }
    const labels = async () => {
      const ui = await mount()
      const out = [(await ui.find({ key: 'stop:turn' }))?.text, (await ui.find({ key: 'stop:agent:a1' }))?.text, (await ui.find({ key: 'stop:agent:a2' }))?.text]
      await ui.unmount()
      return out
    }
    // Only the running agent's row has one (the finished agent and the tools have none).
    expect(await labels()).toEqual(['Stop turn', 'Stop', undefined])
    await press('stop:agent:a1')
    expect(await labels()).toEqual(['Stop turn', 'Sure?', undefined])
    // Another Stop re-arms that one; a press back on the agent arms it again, and only the next one stops it.
    await press('stop:turn')
    expect(await labels()).toEqual(['Sure?', 'Stop', undefined])
    await press('stop:agent:a1')
    expect(calls).toEqual([])
    await press('stop:agent:a1')
    expect(calls).toEqual(['TaskStop:a1'])
    expect(toasts).toEqual(['The Field of Reeds (Aaru): Successfully stopped task: a1'])
    refuse = true
    await press('stop:agent:a1')
    await press('stop:agent:a1')
    expect(calls).toEqual(['TaskStop:a1', 'TaskStop:a1'])
    expect(toasts.at(-1)).toBe('The Field of Reeds (Aaru): cannot stop that agent (not a background task)')
    expect(await labels()).toEqual(['Stop turn', 'Stop', undefined])
  }
})

// Pins the outcome only: the kit already keeps the plugin's own tool.call hook out of its own press's call, so core's
// origin guard (for an engine that does run it) is not what this exercises.
test("the Stop Button's own TaskStop call is not logged and leaves the phase alone, its answer still coming back", async ($, on) => {
  seed(on, { ...HALL, turnId: 't9' })
  const calls: string[] = []
  const written: string[] = []
  const toasts: string[] = []
  on('state.set', (_, e, next) => {
    written.push(e.key)
    return next(e)
  })
  on('tool.call', (_, e) => {
    calls.push(String(e.tool))
    return { result: { message: 'Successfully stopped task: a1', task_id: 'a1', task_type: 'local_agent' } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const ui = await $.ui.mount({ ...PANE, props: TALL, surface: 'terminal' })
  await ui.press({ key: 'stop:agent:a1' })
  await ui.press({ key: 'stop:agent:a1' })
  await ui.unmount()
  expect(calls).toEqual(['TaskStop'])
  expect(toasts).toEqual(['The Field of Reeds (Aaru): Successfully stopped task: a1'])
  for (const k of ['sessionLog', 'phase', 'phaseSince', 'inflight', 'terminalBusy']) expect(written).not.toContain(k)
})

test('an agent row and its tools in Activity open that agent in the Temple, as ↗ does; other rows stay plain', async ($, on) => {
  seed(on, {
    agents: [A('a1', 'Worker', 'running')],
    sessionLog: [
      { id: 'prompt:1:1', at: 1, kind: 'prompt', label: 'make it so', turn: 1 },
      { id: 'agent:a1', at: 2, kind: 'agent', label: 'Worker', turn: 1, status: 'running', agentId: 'a1' },
      { id: 'tu1', at: 3, kind: 'tool', label: 'Read · a.ts', turn: 1, status: 'done', endedAt: 4, agentId: 'a1' },
      { id: 'tu2', at: 5, kind: 'tool', label: 'Grep · main', turn: 1, status: 'done', endedAt: 6 },
    ],
  })
  const opened: string[] = []
  const focused: unknown[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('state.set', (_, e, next) => {
    if (e.key === 'chamber') focused.push(e.value)
    return next(e)
  })
  // All holds the agent's row alone and the main loop's plain one; Agents lists the agent's steps too.
  const chips = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await chips.findAll({ type: 'Button' })).map(x => x.key).filter(k => k?.startsWith('hall-agent:'))).toEqual(['hall-agent:1:agent:a1'])
  expect(await chips.find({ type: 'Text', text: 'Searched for main' })).toBeDefined()
  await chips.press({ key: 'filter:agents' })
  await chips.unmount()
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const keys = (await ui.findAll({})).map(x => x.key).filter((k): k is string => k?.startsWith('hall-agent:') === true)
    expect(keys.map(k => k.split(':').slice(2).join(':'))).toEqual(['agent:a1', 'tu1'])
    // The Button holds the row's own label as its child text (no `label` prop), so the row reads as before.
    // Desktop: the Button is a ↗ mark and the label a coloured Text beside it; terminal: the label is the Button's text.
    if (surface === 'desktop') {
      expect([(await ui.find({ key: keys[0]! }))?.text, (await ui.find({ key: keys[1]! }))?.text]).toEqual(['↗', '↗'])
      expect(await ui.find({ type: 'Text', text: 'Worker · 1 step' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Read a.ts' })).toBeDefined()
    } else {
      expect((await ui.find({ key: keys[0]! }))?.text).toBe('Worker · 1 step')
      expect((await ui.find({ key: keys[1]! }))?.text).toBe('Read a.ts')
    }
    for (const k of keys) await ui.press({ key: k })
    await ui.unmount()
  }
  expect(opened).toEqual(Array(4).fill('horus-temple'))
  expect(focused).toEqual(['a1', 'a1', 'a1', 'a1'])
})

// --- keys, and a person scrolled into the log. `log` below is a session's, in order; a test adds to it between redraws.
const step = (turn: number, n: number, extra: object = {}) =>
  ({ id: `t${turn}-${n}`, at: turn * 1000 + n, kind: 'tool', label: `Edit · f${turn}-${n}.ts`, turn, status: 'done', endedAt: turn * 1000 + n + 1, ...extra }) as const
const ask = (turn: number) => ({ id: `p${turn}`, at: turn * 1000, kind: 'prompt', label: `ask ${turn}`, turn }) as const
const answer = (turn: number) => ({ id: `r${turn}`, at: turn * 1000, kind: 'reply', label: `answer ${turn}`, turn, status: 'done', endedAt: turn * 1000 + 900 }) as const
const request = (turn: number, steps: number) => [ask(turn), ...Array.from({ length: steps }, (_, i) => step(turn, i)), answer(turn)]

type Surface = Extract<RenderSurface, 'terminal' | 'desktop'>
// The pane of a live session, mounted once: `values` is what its state holds now, `at` scrolls (and draws what changed).
async function livePane($: Engine, on: On, surface: Surface, values: { sessionLog: object[]; [key: string]: unknown }) {
  seed(on, values)
  const asked: string[] = []
  on('ui.scroll', () => (asked.push('ui.scroll'), {}))
  on('state.set', (_, e, next) => (asked.push(e.key), next(e)))
  const props = (offset: number) => ({ ...PANE.props, bodyColumns: 60, scroll: { offset, bodyRows: 12 } })
  const ui = await $.ui.mount({ ...PANE, props: props(0), surface })
  // The terminal tree as the rows it lays out to: a column stacks its children, anything else is one row.
  type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }
  const words = (n: unknown): string => (typeof n === 'string' ? n : ((n as Node).children ?? []).map(words).join(''))
  const rowsOf = (n: Node): string[] => (n.type === 'Box' && n.props?.flexDirection === 'column' ? (n.children ?? []).flatMap(c => rowsOf(c as Node)) : [words(n)])
  const keys = async (what: RegExp) => (await ui.findAll({})).flatMap(x => (x.key !== undefined && what.test(x.key) ? [x.key] : []))
  return {
    ui,
    asked,
    keys,
    at: (offset: number) => ui.redraw(props(offset)),
    rows: async () => rowsOf((await ui.drawn()) as Node),
    has: async (text: string | RegExp) => (await ui.find({ type: 'Text', text })) !== undefined,
  }
}

for (const surface of SURFACES) {
  test(`Activity keys are unique, and the same after a step or a request is added (${surface})`, async ($, on) => {
    const bare = (turn: number) => step(turn, 90, { agentId: 'gone' }) // an agent whose own row aged out: a bare one in each request
    const values = {
      agents: [A('a1', 'Build')],
      sessionLog: [...request(1, 3), bare(1), ...request(2, 3), bare(2), step(2, 1), { ...step(2, 91), id: 'agent:a1', kind: 'agent', status: 'running', agentId: 'a1' }, ask(3), step(3, 0)] as object[],
    }
    const pane = await livePane($, on, surface, values)
    for (const turn of [1, 2]) if (!(await pane.keys(/^row:/)).some(k => k.startsWith(`row:${turn}:`))) await pane.ui.press({ key: `turn:${turn}` })
    for (const filter of ['all', 'agents', 'tools', 'main']) {
      await pane.ui.press({ key: `filter:${filter}` })
      const before = await pane.keys(/^(row|head|note|gap|hall-agent|turn):/)
      expect(before.filter(k => k.startsWith('row:')).length).toBeGreaterThan(1)
      expect(new Set(before).size).toBe(before.length)
      values.sessionLog = [...values.sessionLog, step(3, values.sessionLog.length, { agentId: 'a1' }), step(3, values.sessionLog.length + 1)]
      await pane.at(0)
      const after = await pane.keys(/^(row|head|note|gap|hall-agent|turn):/)
      expect(new Set(after).size).toBe(after.length)
      expect(before.filter(k => !after.includes(k))).toEqual([])
    }
    const open = (await pane.keys(/^row:[12]:/)).length
    values.sessionLog = [...values.sessionLog, ask(4), step(4, 0)]
    const before = await pane.keys(/^row:[12]:/)
    await pane.at(0)
    expect(await pane.keys(/^row:[12]:/)).toEqual(before)
    expect(open).toBeGreaterThan(1)
    await pane.ui.unmount()
  })
}

const READING = () => ({ agents: [A('a1', 'Build', 'done', 5000)], turnSeq: 3, sessionLog: [...request(1, 4), ...request(2, 4), ask(3), ...[0, 1, 2, 3].map(n => step(3, n))] as object[] })

test('scrolled into the log, what the person reads stays on its row whatever arrives above; back at the top it is all there', async ($, on) => {
  const values: ReturnType<typeof READING> & Record<string, unknown> = READING()
  const pane = await livePane($, on, 'terminal', values)
  await pane.ui.press({ key: 'turn:2' })
  const still = await pane.rows()
  const list = still.findIndex(r => r.includes('ask 3'))
  const older = still.findIndex((r, i) => i > list && r.includes('ask 2')) - 1 // its blank row
  const agents = values.agents
  const arrivals = [
    (log: object[]) => ({ sessionLog: [...log, step(3, 4), step(3, 5)] }), // steps of the open request
    (log: object[]) => ({ sessionLog: [...log, answer(3), ask(4), step(4, 0)], turnSeq: 4 }), // it ends, the next one starts
    (log: object[]) => ({ sessionLog: [...log, { ...step(4, 1), id: 'agent:a2', kind: 'agent', status: 'running', agentId: 'a2' }], agents: [...agents, A('a2', 'Look', 'running', undefined, 'Explore')] }), // and a card
  ]
  pane.asked.length = 0
  for (let at = list + 1; at < still.length - 1; at++) {
    await pane.at(0)
    await pane.at(at)
    for (const arrive of arrivals) {
      Object.assign(values, arrive(values.sessionLog))
      await pane.at(at)
      const now = await pane.rows()
      // The hint takes the blank rows, so it moves nothing. Past the newest request no row at all moves.
      const held = still.slice(at, at < older ? at + 1 : undefined).map(r => (r === ' ' ? BEHIND : r))
      expect(now.slice(at, at < older ? at + 1 : undefined)).toEqual(held)
    }
    // In the newest request its own steps still come in, below; the request after it waits.
    expect((await pane.rows()).some(r => r.includes('f3-5.ts'))).toBe(at < older)
    expect((await pane.rows()).some(r => r.includes('ask 4'))).toBe(false)
    Object.assign(values, READING())
  }
  // Reading asked for nothing: no scroll of ours, no state written, so no draw can lead to another.
  expect(pane.asked).toEqual([])

  // On the way up the stats row says what waits; with Activity's title back in view it comes in, and at the top all is live.
  await pane.at(0)
  await pane.at(older + 2)
  Object.assign(values, arrivals[0]!(values.sessionLog))
  Object.assign(values, arrivals[1]!(values.sessionLog))
  await pane.at(list - 3)
  expect((await pane.rows())[list - 1]).toBe(BEHIND)
  for (const at of [list - 4, 0]) {
    await pane.at(at)
    expect(await pane.has('"ask 4"')).toBe(true)
    expect(await pane.has(BEHIND)).toBe(false)
  }
  values.sessionLog = [...values.sessionLog, step(4, 7)]
  await pane.at(0)
  expect(await pane.has('Edited f4-7.ts')).toBe(true)
  await pane.ui.unmount()
})

test('the desktop log holds too while the window is inside it; the Now line stays live', async ($, on) => {
  const values = { ...READING(), phase: 'tool', phaseSince: 1 }
  const pane = await livePane($, on, 'desktop', values)
  await pane.at(60) // past the newest request, whatever a row measures there
  const before = await pane.keys(/^(row|head|gap|note):/)
  values.sessionLog = [...values.sessionLog, ask(4), step(4, 0, { status: 'running', endedAt: undefined })]
  await pane.at(60)
  expect(await pane.keys(/^(row|head|gap|note):/)).toEqual(before)
  expect(await pane.has(BEHIND)).toBe(true)
  expect(String((await pane.ui.findAll({ type: 'Svg' })).at(-1)?.props.alt)).toContain('● Working · Edited f4-0.ts')
  await pane.at(0)
  expect((await pane.keys(/^head:/))[0]).toBe('head:4')
  expect(await pane.has(BEHIND)).toBe(false)
  await pane.ui.unmount()
})

for (const surface of SURFACES) {
  test(`a held log answers at once to a fold, a filter and /clear, and its Stop is the row's own agent (${surface})`, async ($, on) => {
    const agent = (id: string, turn: number, extra: object = {}) => ({ id: `agent:${id}`, at: turn * 1000, kind: 'agent', label: `job ${id}`, turn, status: 'running', agentId: id, ...extra })
    const values = { agents: [A('a1', 'one'), A('a2', 'two')] as HorusAgent[], sessionLog: [...request(1, 2), ask(2), agent('a1', 2), agent('a2', 2), ask(3), step(3, 0)] as object[] }
    const calls: unknown[] = []
    on('ui.toast', () => ({ value: undefined }))
    on('tool.call', (_, e) => {
      calls.push((e as unknown as { task_id?: string }).task_id)
      return { result: { message: 'stopped' } }
    })
    const pane = await livePane($, on, surface, values)
    await pane.at(60)
    // A request with its own agent arrives above, and one of the agents being read ends.
    values.agents = [A('a1', 'one', 'done', 9000), A('a2', 'two'), A('a3', 'three')]
    values.sessionLog = [...values.sessionLog.map(e => ((e as { id: string }).id === 'agent:a1' ? { ...e, status: 'done', endedAt: 7000 } : e)), ask(4), agent('a3', 4)]
    await pane.at(60)
    expect(await pane.keys(/^stop:agent:/)).toEqual(['stop:agent:a2']) // a1 has ended; a3 is not drawn yet
    expect(await pane.has(/^5s$/)).toBe(true) // and a1's row says how long it took
    await pane.ui.press({ key: 'stop:agent:a2' })
    await pane.ui.press({ key: 'stop:agent:a2' })
    expect(calls).toEqual(['a2'])

    await pane.ui.press({ key: 'turn:1' })
    expect(await pane.has('Edited f1-0.ts')).toBe(true)
    expect(await pane.has(BEHIND)).toBe(true) // still held
    await pane.ui.press({ key: 'filter:agents' })
    expect((await pane.keys(/^head:/))[0]).toBe('head:4') // a new filter is a new list
    await pane.ui.press({ key: 'filter:all' })
    await pane.at(60)
    values.sessionLog = []
    values.agents = []
    await pane.at(60)
    expect(await pane.has(/Nothing yet/)).toBe(true)
    expect(await pane.keys(/^(row|stop:agent|agent):/)).toEqual([])
    await pane.ui.unmount()
  })
}
