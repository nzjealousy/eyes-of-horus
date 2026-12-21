import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderElement } from 'claude-code'

import type { HorusAgent, HorusLogEntry, HorusProgress, HorusTaskStatus, HorusUsage } from '../types'
import { fmtElapsed } from './clients/agent-clock'
import * as core from './core'
import { GOD_H, GOD_TIERS, GOD_W, godGlyph, godName, godSvg, slaveKey, tierOf } from './gods'
import { FILTER_LABEL, fmtSpan, HALL_FILTERS, hallLines, nowLine, statsLine, toggleTurn } from './hall'
import type { HallHead, HallRow } from './hall'
import { motionCss, motionOn, setMotion } from './motion'
import { openChamber, stopControls } from './stop'
import * as T from './theme'
import { eyeCells, H as EYE_H, merge, mix, W as EYE_W } from './clients/eye-view'

const PANE = 'horus'

// validate refuses `read` of an atom made in another file (its scan needs the literal ref here), so the
// refs are restated; initial values and shape tags still come from core's atoms, the one place they live.
const agents = atom({ plugin: 'eyes-of-horus', key: 'agents' } as const, core.agents.initial, { shape: core.agents.shape! })
const progress = atom({ plugin: 'eyes-of-horus', key: 'progress' } as const, core.progress.initial, { shape: core.progress.shape! })
const sessionLog = atom({ plugin: 'eyes-of-horus', key: 'sessionLog' } as const, core.sessionLog.initial, { shape: core.sessionLog.shape! })
const usage = atom({ plugin: 'eyes-of-horus', key: 'usage' } as const, core.usage.initial, { shape: core.usage.shape! })
const paneCollapsed = atom({ plugin: 'eyes-of-horus', key: 'paneCollapsed' } as const, core.paneCollapsed.initial, {
  shape: core.paneCollapsed.shape!,
})
const motion = atom({ plugin: 'eyes-of-horus', key: 'motion' } as const, core.motion.initial)
const phase = atom({ plugin: 'eyes-of-horus', key: 'phase' } as const, core.phase.initial)
const phaseSince = atom({ plugin: 'eyes-of-horus', key: 'phaseSince' } as const, core.phaseSince.initial)
const hallFilter = atom({ plugin: 'eyes-of-horus', key: 'hallFilter' } as const, core.hallFilter.initial)
const hallOpen = atom({ plugin: 'eyes-of-horus', key: 'hallOpen' } as const, core.hallOpen.initial, { shape: core.hallOpen.shape! })
const turnSeq = atom({ plugin: 'eyes-of-horus', key: 'turnSeq' } as const, core.turnSeq.initial)
const turnId = atom({ plugin: 'eyes-of-horus', key: 'turnId' } as const, core.turnId.initial)
const armedStop = atom({ plugin: 'eyes-of-horus', key: 'armedStop' } as const, core.armedStop.initial)
const panePresses = atom({ plugin: 'eyes-of-horus', key: 'panePresses' } as const, core.panePresses.initial)

export const PANE_TITLE = 'The Field of Reeds (Aaru)'
export const GODS_LABEL = 'Gods'
export const SLAVES_LABEL = 'Slaves'
export const HALL_LABEL = 'Activity'

export type Card = {
  key: string
  depth: number
  tier?: string
  type: string
  title: string
  status: HorusTaskStatus
  agentId?: string
  ms?: number
  tokens?: number
  steps?: { done: number; total: number; note: string }
}

export const trunc = (s: string, n: number) => (n <= 0 ? '' : s.length <= n ? s : s.slice(0, n - 1) + '…')

// What each tier runs on (agents/*.md), for the `tier · model · effort` line.
const TIER_MODEL: Record<string, string> = {
  fable: 'Fable · high',
  heavy: 'Opus · xhigh',
  careful: 'Opus · high',
  medium: 'Opus · medium',
  light: 'Opus · low',
}

const modelOf = (tier: string) => (Object.hasOwn(TIER_MODEL, tier) ? TIER_MODEL[tier] : '')

export const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`)
export const fmtCost = (usd: number) => `≈$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`

// Agents joined with the flow's tasks: a task sits under its latest earlier dependency (`after` is 1-based);
// forward or self references are ignored, so there are no cycles. Agents matching no task follow, flat.
export function buildCards(list: readonly HorusAgent[], p: HorusProgress | null, now: number): Card[] {
  const fromAgent = (a: HorusAgent, depth: number, taskTier?: string): Card => {
    const tier = taskTier ?? tierOf(a.type)
    return {
      key: a.id,
      depth,
      ...(tier === undefined ? {} : { tier }),
      type: a.type,
      title: a.title,
      status: a.status,
      agentId: a.id,
      ms: Math.max(0, (a.endedAt ?? now) - a.startedAt),
      ...(a.tokens === undefined ? {} : { tokens: a.tokens }),
      ...(a.steps === undefined ? {} : { steps: a.steps }),
    }
  }
  const tasks = p?.tasks ?? []
  if (tasks.length === 0) return list.map(a => fromAgent(a, 0))
  const parent = tasks.map((t, i) => Math.max(-1, ...t.after.map(n => n - 1).filter(j => j >= 0 && j < i)))
  const used = new Set<string>()
  const out: Card[] = []
  const visit = (i: number, depth: number) => {
    const t = tasks[i]!
    const a = list.findLast(x => x.title === t.title && !used.has(x.id))
    if (a) {
      used.add(a.id)
      out.push(fromAgent(a, depth, t.tier))
    } else {
      out.push({ key: `task:${i}`, depth, tier: t.tier, type: t.tier, title: t.title, status: t.status })
    }
    parent.forEach((pi, j) => pi === i && visit(j, depth + 1))
  }
  parent.forEach((pi, i) => pi < 0 && visit(i, 0))
  return [...out, ...list.filter(a => !used.has(a.id)).map(a => fromAgent(a, 0))]
}

/** Desktop groups: running agents, finished ones newest first, and planned tasks no agent has taken yet. */
export const groupCards = (cards: readonly Card[]) => ({
  running: cards.filter(c => c.agentId !== undefined && c.status === 'running'),
  finished: cards.filter(c => c.agentId !== undefined && c.status !== 'running').reverse(),
  planned: cards.filter(c => c.agentId === undefined),
})

export const GLYPH: Record<HorusTaskStatus, string> = { running: '●', done: '✓', failed: '✗', pending: '○' }
export const STATUS_COLOR: Record<HorusTaskStatus, string> = { running: T.aqua, done: T.ok, failed: T.err, pending: T.dim }

// The title scene as vector art (Backdrop embeds no images): gold ASCII frame, brackets, pyramids, a dotted ring
// round the still ASCII eye, and the title, all sunk toward the background. Rows use textLength so fonts cannot skew them.
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const BACKDROP_SVG = (() => {
  const g = mix(T.gold, T.bg, 0.55)
  const row = (x: number, y: number, w: number, t: string, size = 14, fill = g) =>
    `<text x="${x}" y="${y}" font-size="${size}" textLength="${w}" lengthAdjust="spacingAndGlyphs" fill="${fill}">${esc(t)}</text>`
  const out: string[] = []
  // Frame: dashed rules with a dotted row inside, top and bottom.
  for (const [y, d] of [[40, 62], [1048, 1026]] as const) {
    out.push(row(100, y, 1720, '+' + '-='.repeat(85) + '+'), row(100, d, 1720, ': ' + '. '.repeat(85) + ':'))
  }
  // Side brackets ending in [o], mirrored.
  for (const [y, w] of [[340, 300], [430, 220], [520, 300]] as const) {
    out.push(row(50, y - 45, 120, '----------+'), row(160, y, w, '+' + '-'.repeat(Math.round(w / 12)) + '[o]'))
    out.push(row(1750, y - 45, 120, '+----------'), row(1920 - 160 - w, y, w, '[o]' + '-'.repeat(Math.round(w / 12)) + '+'))
  }
  // Pyramids over water at both corners.
  const pyr = ['    /\\    ', '   /  \\   ', '  /    \\  ', ' /      \\ ', '/________\\']
  for (const x of [130, 1530]) {
    pyr.forEach((l, i) => out.push(row(x, 690 + i * 28, 260, l, 26)))
    out.push(row(x - 40, 832, 340, '~'.repeat(30)))
  }
  // Dotted ring.
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2
    out.push(`<text x="${(960 + 470 * Math.cos(a)).toFixed(0)}" y="${(440 + 345 * Math.sin(a)).toFixed(0)}" font-size="14" fill="${g}">${i % 8 ? '.' : '+'}</text>`)
  }
  // The still ASCII eye, centred in the ring.
  const [cw, ch] = [0.6, 1.2]
  const eye = eyeCells(EYE_W, EYE_H, { ox: 0, oy: 0, open: 1 })
    .map(merge)
    .map((r, i) =>
      `<text x="0" y="${((i + 0.8) * ch).toFixed(1)}" font-size="1" textLength="${EYE_W * cw}" lengthAdjust="spacingAndGlyphs">` +
      r.map(([t, c]) => `<tspan fill="${mix(c, T.bg, 0.5)}">${esc(t)}</tspan>`).join('') + '</text>')
    .join('')
  out.push(`<svg x="660" y="200" width="600" height="480" viewBox="0 0 ${EYE_W * cw} ${EYE_H * ch}">${eye}</svg>`)
  // Title.
  out.push(`<text x="960" y="950" font-size="120" font-weight="bold" text-anchor="middle" letter-spacing="24" fill="${mix(T.gold, T.bg, 0.4)}">EYES OF HORUS</text>`)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice">` +
    `<defs><radialGradient id="glow" cx="50%" cy="42%" r="60%"><stop offset="0" stop-color="${mix('#1c2a55', T.bg, 0.3)}"/><stop offset="1" stop-color="${T.bg}"/></radialGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#glow)"/>` +
    `<g font-family="monospace" xml:space="preserve">${out.join('')}</g></svg>`
  )
})()

// The spec's obsidian-purple glass; no theme key holds this tint.
const BACKDROP = { id: 'horus', glass: { blur: 18, tint: '#0c0816', opacity: 0.78 } }
type Backdrop = typeof BACKDROP
// 2.1.319 replaced $.ui.backdrop({ id, glass }) with $.theme.set({ backdrop }), where 2.1.330 takes { scene, glass } and
// refuses an `id` alone. Either call may be missing from the types and the engine at hand, hence this narrow local view
// of `$`. The loader refuses reading a noun of `$` as a value, so nothing is probed: the new call is tried, then the old one.
export type BackdropApi = {
  theme: { set: (a: { backdrop: { scene: string; glass: Backdrop['glass'] } }) => Promise<unknown> }
  ui: { backdrop: (b: Backdrop) => Promise<unknown> }
}
export async function setBackdrop($: BackdropApi): Promise<void> {
  try {
    try {
      await $.theme.set({ backdrop: { scene: BACKDROP.id, glass: BACKDROP.glass } })
    } catch {
      await $.ui.backdrop(BACKDROP)
    }
  } catch {
    // A surface that draws no backdrop, or an engine without either call, must not stop the session.
  }
}

// --- desktop drawings: every row of the Gods section is one Svg of known pixel height (header, group heads,
// cards), so nothing is laid over anything but the two Buttons, which
// sit at offset 0 in corners each drawing keeps empty (offset 0 needs no cell-to-pixel guess).

const FONT = "'Segoe UI',-apple-system,BlinkMacSystemFont,sans-serif"
export const PLAN_H = 46
export const HEAD_H = 90 // the tiles end at 75; the rest is head space for the gods below
export const ROW_H = 24
export const X0 = 54 // text starts right of the god (drawn 4..46)
export const OPEN_W = 40 // top-right corner of a card kept clear for the ↗ Button laid over it
export const TOGGLE_W = 96 // top-right corner of the header kept clear for the Collapse/Expand Button
const SEP = 6 // gap between the god/tier and the model/effort parts of the second line

export const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
// Advance of UI text in em: each class takes the widest of its glyphs in Segoe UI (regular or semibold, measured),
// plus 6% for other UI fonts and hinting, so a fitted string never reaches the next slot.
const em = (ch: string) => {
  const cp = ch.codePointAt(0) ?? 0
  if (/[&…✗%→○mM@W—Ææ×÷]/.test(ch)) return 1
  if (/[VAÄ+<=>G^~≈UÜDHOQNw✓↗À-ÖØ-Þ]/.test(ch)) return 0.78
  if (/[()[\]{}ftr\-J\\/_*s"?zc]/.test(ch)) return 0.48
  if (/[\s.,:;·'ijl|I`!]/.test(ch)) return 0.32
  return cp > 0xffff ? 1.4 : cp >= 0x2000 ? 1.05 : 0.63
}
export const textWidth = (s: string, size: number) => [...s].reduce((w, ch) => w + size * em(ch), 0) * 1.06
/** `s`, cut with an ellipsis to at most `maxW` px by textWidth; '' when not even the ellipsis fits. */
export const fitText = (s: string, size: number, maxW: number) => {
  if (textWidth(s, size) <= maxW) return s
  const room = maxW - textWidth('…', size)
  if (room < 0) return ''
  let out = ''
  let w = 0
  for (const ch of s) {
    w += textWidth(ch, size)
    if (w > room) break
    out += ch
  }
  return out.trimEnd() + '…'
}

const CSS =
  `<style>.t{fill:${T.text}}.s{fill:${T.dim}}.k{fill:${T.panelHi}}.ln{stroke:${T.panelHi}}` +
  '.live{animation:eoh-live 1.6s ease-in-out infinite}@keyframes eoh-live{50%{opacity:.3}}</style>'
export const svgDoc = (W: number, H: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" class="eoh-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${CSS}${motionCss('eoh-svg')}${body}</svg>`
export const text = (x: number, y: number, size: number, body: string, attrs = '') =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}"${attrs}>${body}</text>`
export const r1 = (n: number) => Math.round(n * 10) / 10

export const statusMark = (x: number, y: number, status: HorusTaskStatus) => {
  if (status === 'running') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${T.aqua}"/>`
  if (status === 'done')
    return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="${T.ok}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'failed') return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="${T.err}" stroke-width="1.8" stroke-linecap="round"/>`
  return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="${T.dim}" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="${T.dim}" stroke-width="1.4" stroke-linecap="round"/>`
}

// The pixel bar: a rounded track edged in the accent, the filled part a 2 px checker of the accent, a tick at
// each step boundary, a "Tasks d/t" pill riding the fill's end. Running with no step report: a checker block sweeps.
/** How full a card's bar is, 0..1; undefined while running with no step report (indeterminate). */
export const barFill = (c: Pick<Card, 'status' | 'steps'>): number | undefined => {
  if (c.steps && c.steps.total > 0) return Math.min(1, Math.max(0, c.steps.done / c.steps.total))
  if (c.status === 'done' || c.status === 'failed') return 1
  return c.status === 'running' ? undefined : 0
}
export const BAR_H = 14
export const pixelBar = (x: number, y: number, w: number, c: Pick<Card, 'status' | 'steps'>, color: string) => {
  const fill = barFill(c)
  const ink = c.status === 'failed' ? T.err : color
  const box = `x="${x}" y="${y}" width="${r1(w)}" height="${BAR_H}" rx="4"`
  const defs =
    `<defs><pattern id="px" x="${x}" y="${y}" width="4" height="4" patternUnits="userSpaceOnUse">` +
    `<rect width="2" height="2" fill="${ink}"/><rect x="2" y="2" width="2" height="2" fill="${ink}"/>` +
    `<rect x="2" width="2" height="2" fill="${ink}" opacity=".5"/><rect y="2" width="2" height="2" fill="${ink}" opacity=".5"/></pattern>` +
    `<clipPath id="bc"><rect ${box}/></clipPath></defs>`
  const track = `<rect ${box} fill="${T.panel}" stroke="${ink}" stroke-opacity=".35"/>`
  let body: string
  if (fill === undefined) {
    const seg = Math.round(w * 0.3)
    // Motion off, the sweeping block rests at the bar's start, so the bar still reads as running.
    body =
      `<style>.sheen{animation:eoh-sheen 1.6s linear infinite}@keyframes eoh-sheen{to{transform:translateX(${r1(w + seg)}px)}}</style>` +
      `<g clip-path="url(#bc)"><rect class="sheen" x="${r1(motionOn() ? x - seg : x)}" y="${y}" width="${seg}" height="${BAR_H}" fill="url(#px)"/></g>`
  } else {
    body = fill > 0 ? `<g clip-path="url(#bc)"><rect x="${x}" y="${y}" width="${r1(w * fill)}" height="${BAR_H}" fill="url(#px)"/></g>` : ''
  }
  const total = c.steps?.total ?? 0
  const ticks =
    total > 1 && total <= 40
      ? Array.from({ length: total - 1 }, (_, k) => {
          const tx = r1(x + (w * (k + 1)) / total)
          return `<line x1="${tx}" y1="${y + 2}" x2="${tx}" y2="${y + BAR_H - 2}" stroke="${T.bg}" stroke-opacity=".85"/>`
        }).join('')
      : ''
  let pill = ''
  if (c.steps && c.steps.total > 0) {
    const label = `Tasks ${c.steps.done}/${c.steps.total}`
    const pw = r1(textWidth(label, 9) + 10)
    const px = r1(Math.min(x + w - pw, Math.max(x, x + w * (fill ?? 0) - pw / 2)))
    pill =
      `<rect x="${px}" y="${y + 1}" width="${pw}" height="${BAR_H - 2}" rx="${(BAR_H - 2) / 2}" fill="${ink}"/>` +
      text(r1(px + pw / 2), y + BAR_H - 4, 9, xml(label), ` fill="${T.bg}" font-weight="600" text-anchor="middle"`)
  }
  const pct = fill === undefined ? '' : text(r1(x + w + 6), y + BAR_H - 3, 11, `${Math.round(fill * 100)}%`, ' class="s" font-variant-numeric="tabular-nums"')
  return defs + track + body + ticks + pill + pct
}

/** What a card says for its time: a refused run (failed under a second) or one with no start reads '—'. */
export const elapsedLabel = (c: Pick<Card, 'status' | 'ms'>) => (c.ms === undefined || (c.status === 'failed' && c.ms < 1000) ? '—' : fmtElapsed(c.ms))

// A running clock ticks inside its Svg (a Client cannot draw into one): each figure is a column of digits stepped by
// a CSS animation whose negative delay is the elapsed time, and each of fmtElapsed's two formats (mm:ss, h:mm:ss)
// shows in its own time window. A cell is a fixed glyph or [period in s, the glyphs it steps through].
type ClockCell = string | readonly [number, string]
const DIGITS = '0123456789'
const MMSS: ClockCell[] = [[3600, '012345'], [600, DIGITS], ':', [60, '012345'], [10, DIGITS]]
const clockGroups = (s: number): { from: number; to: number; cells: ClockCell[] }[] =>
  [
    { from: 0, to: 3600, cells: MMSS },
    // shortcut: the hour figure is fixed at render time, stale past the next hour until the pane redraws.
    { from: 3600, to: Infinity, cells: [...String(Math.max(1, Math.floor(s / 3600))), ':', ...MMSS] as ClockCell[] },
  ].filter(g => g.to > s)

/** The elapsed time `ms` right-aligned at `edge` (or, with `left`, starting there), ticking while `running` and motion is on: its markup and the widest it gets (`w`). */
export const clockSvg = (edge: number, y: number, size: number, c: Pick<Card, 'status' | 'ms'>, color: string = T.aqua, left = false) => {
  if (c.status !== 'running' || c.ms === undefined || !motionOn()) {
    // Motion off, a running clock shows its time at this draw, in its own colour.
    const label = elapsedLabel(c)
    const ink = c.status === 'running' && c.ms !== undefined ? ` fill="${color}"` : ' class="s"'
    return { svg: text(edge, y, size, xml(label), `${ink} text-anchor="${left ? 'start' : 'end'}" font-variant-numeric="tabular-nums"`), w: textWidth(label, size) }
  }
  const s = c.ms / 1000
  const lh = size * 2
  // Segoe UI's own advances (tabular digits ≤ 0.58 em), rounded up: wider cells would leave gaps between figures.
  const cellW = (cell: ClockCell) => size * (cell === ':' ? 0.36 : 0.6)
  let w = 0
  const groups = clockGroups(s).map(g => {
    const right = left ? edge + g.cells.reduce((sum, cell) => sum + cellW(cell), 0) : edge
    let x = right
    const cells = [...g.cells].reverse().map(cell => {
      const cw = cellW(cell)
      x -= cw
      const cx = r1(x + cw / 2)
      if (typeof cell === 'string') return `<text x="${cx}" y="${y}">${xml(cell)}</text>`
      const [period, steps] = cell
      const col = [...steps].map((ch, k) => `<text x="${cx}" y="${r1(y + k * lh)}">${ch}</text>`).join('')
      return `<g style="animation:eoh-k${steps.length} ${period}s steps(${steps.length}) infinite;animation-delay:${-r1(s)}s">${col}</g>`
    })
    w = Math.max(w, right - x)
    const from = r1(g.from - s)
    const to = r1(g.to - s)
    const body = Number.isFinite(to) ? `<g style="animation:eoh-off 1s ${to}s forwards">${cells.join('')}</g>` : cells.join('')
    return from > 0 ? `<g style="animation:eoh-off ${from}s">${body}</g>` : body
  })
  const css =
    `<style>@keyframes eoh-off{from,to{opacity:0}}@keyframes eoh-k10{to{transform:translateY(-${10 * lh}px)}}` +
    `@keyframes eoh-k6{to{transform:translateY(-${6 * lh}px)}}</style>`
  const clip = `<clipPath id="ck"><rect x="${r1((left ? edge : edge - w) - 2)}" y="${y - size}" width="${r1(w + 4)}" height="${r1(size * 1.4)}"/></clipPath>`
  const attrs = `font-family="${FONT}" font-size="${size}" font-variant-numeric="tabular-nums" text-anchor="middle"`
  return { svg: `${css}${clip}<g class="clk" clip-path="url(#ck)" fill="${color}" ${attrs}>${groups.join('')}</g>`, w }
}

export const tierColorOf = (tier: string | undefined) => (tier !== undefined && Object.hasOwn(T.tierColor, tier) && T.tierColor[tier]) || T.dim
/** Slaves share one accent: linen gold, so their bars read apart from the gods' tier colours. */
export const SLAVE_COLOR = '#c9b27c'
const accentOf = (c: Card) => (c.tier === undefined ? SLAVE_COLOR : tierColorOf(c.tier))
/** `my-plugin:helper` -> `helper`, `general-purpose` stays. */
export const shortType = (type: string) => type.split(':').pop() ?? type
export const whoOf = (c: Pick<Card, 'tier' | 'type'>) => (c.tier === undefined ? `Slave · ${shortType(c.type)}` : `${godName(c.tier)} · ${c.tier}`)
const spriteOf = (c: Card) => (c.tier === undefined ? slaveKey(c.type) : c.tier)

export const CARD_H = 78
const BAR_Y = 45
export const PCT_W = 36 // room right of the bar for its percentage

/** Where each part of a card goes at width W: every text is cut to its own slot, none reaching the next one. */
export const cardLayout = (W: number, c: Card) => {
  const right = W - OPEN_W // the ↗ Button's corner starts here
  const markX = right - 9 // status mark, ±6 px
  const clockR = markX - 12
  const clock = clockSvg(clockR, 20, 12, c)
  const titleR = clockR - clock.w - 8
  const lineW = right - X0
  const who = fitText(whoOf(c), 11, lineW * 0.6)
  const meta = [c.tier === undefined ? '' : modelOf(c.tier), c.status === 'failed' ? 'failed' : ''].filter(Boolean).join(' · ')
  // ctx and cost per agent are not in state; tokens are, once the agent finishes a turn.
  const stats = c.tokens ? `${fmtTokens(c.tokens)} tokens` : ''
  const statsW = textWidth(stats, 11)
  return {
    right,
    markX,
    clockR,
    clock,
    titleR,
    title: fitText(c.title || c.type, 13, titleR - X0),
    lineW,
    who,
    meta: meta ? fitText(meta, 11, lineW - textWidth(who, 11) - SEP) : '',
    barW: Math.max(20, W - 10 - X0 - PCT_W),
    stats: fitText(stats, 11, W - 10 - X0),
    note: fitText(c.steps?.note ?? '', 11, W - 10 - X0 - statsW - 12),
  }
}

const twoParts = (x: number, y: number, who: string, color: string, meta: string, opacity = '') =>
  text(x, y, 11, `<tspan fill="${color}"${opacity}>${xml(who)}</tspan>${meta ? `<tspan class="s" dx="${SEP}">${xml(meta)}</tspan>` : ''}`)

export const agentSvg = (W: number, c: Card) => {
  const color = accentOf(c)
  const L = cardLayout(W, c)
  return svgDoc(
    W,
    CARD_H,
    godSvg(spriteOf(c), 4, 7, 1.75, c.status === 'running', c.status !== 'running') +
      text(X0, 20, 13, xml(L.title), ' class="t" font-weight="600"') +
      L.clock.svg +
      twoParts(X0, 36, L.who, color, L.meta) +
      pixelBar(X0, BAR_Y, L.barW, c, color) +
      (L.note ? text(X0, 72, 11, xml(L.note), ' class="s"') : '') +
      (L.stats ? text(W - 10, 72, 11, xml(L.stats), ' class="s" text-anchor="end" font-variant-numeric="tabular-nums"') : '') +
      `<g class="mark">${statusMark(L.markX, 16, c.status)}</g>` +
      `<line class="ln" x1="0" y1="${CARD_H - 0.5}" x2="${W}" y2="${CARD_H - 0.5}"/>`,
  )
}

// A planned task: smaller, faded, a grey ("hollow") god that does not walk. No Button lies over it.
export const plannedLayout = (W: number, c: Card) => {
  const lineW = W - 10 - X0
  const who = fitText(whoOf(c), 11, lineW * 0.6)
  const meta = [c.tier === undefined ? '' : modelOf(c.tier), 'planned'].filter(Boolean).join(' · ')
  return { lineW, title: fitText(c.title, 13, W - 26 - X0), who, meta: fitText(meta, 11, lineW - textWidth(who, 11) - SEP) }
}
export const plannedSvg = (W: number, c: Card) => {
  const L = plannedLayout(W, c)
  return svgDoc(
    W,
    PLAN_H,
    `<g opacity="0.5">${godSvg(spriteOf(c), 10, 3, 1.25, false)}</g>` +
      text(X0, 18, 13, xml(L.title), ' class="s" font-weight="600"') +
      twoParts(X0, 34, L.who, tierColorOf(c.tier), L.meta, ' opacity="0.7"') +
      `<g class="mark">${statusMark(W - 11, 16, 'pending')}</g>` +
      `<line class="ln" x1="0" y1="${PLAN_H - 0.5}" x2="${W}" y2="${PLAN_H - 0.5}"/>`,
  )
}

/** The session's clock: wall time since it started, else (an old value without `startedAt`) the main turns' time. */
export const sessionMs = (use: HorusUsage, now: number) => (use.startedAt ? Math.max(0, now - use.startedAt) : use.agentTimeMs)
/** The one-line summary of the collapsed section (the first picture's style). */
export const summaryLine = (cards: readonly Card[], use: HorusUsage) => {
  const n = cards.filter(c => c.agentId !== undefined)
  const run = n.filter(c => c.status === 'running').length
  return `agents ${n.length} · run ${run} · ${fmtCost(use.costUsd)} · ${fmtTokens(use.tokensTotal)}`
}

// "Gods · flow" (left of the Collapse Button's corner). Expanded: three tiles, Cost, Tokens and Time (the session's,
// the Time ticking). Collapsed: one summary line with the ticking time at its right end.
export const HEAD_FOLD_H = 44
export const headerLayout = (W: number, title: string, use: HorusUsage) => {
  const tw = (W - 12) / 3
  const values = [fmtCost(use.costUsd), fmtTokens(use.tokensTotal)].map(v => fitText(v, 15, tw - 12))
  const rest = title ? fitText(` · ${title}`, 14, W - TOGGLE_W - 8 - textWidth(GODS_LABEL, 14)) : ''
  return { tw, values, rest }
}
export const headerSvg = (W: number, title: string, use: HorusUsage, now: number, folded = false, summary = '') => {
  const L = headerLayout(W, title, use)
  const ms = sessionMs(use, now)
  const ticking = { status: 'running' as const, ms }
  const head = text(0, 18, 14, `<tspan fill="${T.gold}">${GODS_LABEL}</tspan>${L.rest ? `<tspan class="s">${xml(L.rest)}</tspan>` : ''}`, ' font-weight="600"')
  if (folded) {
    const clock = clockSvg(W - 4, 37, 12, ticking, T.goldBright)
    const line = fitText(summary, 12, W - 4 - clock.w - 10)
    return svgDoc(W, HEAD_FOLD_H, head + text(0, 37, 12, xml(line), ' class="s"') + clock.svg)
  }
  const tile = (i: number, k: string, value: string) => {
    const x = Math.round(i * (L.tw + 6))
    return (
      `<rect x="${x + 0.5}" y="34.5" width="${Math.round(L.tw) - 1}" height="40" rx="8" fill="${T.panel}" stroke="${T.goldDim}" stroke-opacity="0.45"/>` +
      text(x + 9, 49, 11, k, ' class="s"') +
      value
    )
  }
  const valueAt = (i: number, v: string) =>
    text(Math.round(i * (L.tw + 6)) + 9, 68, 15, xml(v), ` fill="${T.goldBright}" font-weight="600" font-variant-numeric="tabular-nums"`)
  const time = clockSvg(Math.round(2 * (L.tw + 6)) + 9, 68, 15, ticking, T.goldBright, true).svg
  return svgDoc(
    W,
    HEAD_H,
    head + tile(0, 'Cost', valueAt(0, L.values[0] ?? '')) + tile(1, 'Tokens', valueAt(1, L.values[1] ?? '')) + tile(2, 'Time', time),
  )
}

/**
 * A one-line label row of the section ("Running · 2", "No agents yet."); `isTitle` draws it as a gold section name.
 * `clear` px at the right are kept free for a Button laid over the row (a group's Collapse/Expand).
 */
export const rowSvg = (W: number, label: string, isTitle = false, clear = 0) =>
  svgDoc(
    W,
    ROW_H,
    isTitle
      ? text(0, 17, 14, xml(fitText(label, 14, W - clear)), ` fill="${T.gold}" font-weight="600"`)
      : text(0, 16, 12, xml(fitText(label, 12, W - clear)), ' class="s"'),
  )

// --- the roster: every god tier and every known worker type, waiting (breathing) or running (walking).
// shortcut: the engine lists no agent types, so the workers are the types this setup has (from its agent list) plus
// any other type seen this session; add a name here when a new agent type is installed.
export const SLAVE_TYPES = [
  'general-purpose',
  'Explore',
  'Plan',
  'claude',
  'claude-code-guide',
  'statusline-setup',
  'crab-designer',
  'crab-developer',
  'crab-organizer',
  'crab-project-manager',
]
export type Member = { key: string; name: string; isRunning: boolean; color: string }
export function roster(list: readonly HorusAgent[]): { gods: Member[]; slaves: Member[] } {
  const isRunning = (f: (a: HorusAgent) => boolean) => list.some(a => a.status === 'running' && f(a))
  const gods = GOD_TIERS.map(t => ({ key: t, name: godName(t), isRunning: isRunning(a => tierOf(a.type) === t), color: tierColorOf(t) }))
  const seen = list.map(a => a.type).filter(t => tierOf(t) === undefined)
  const types = [...new Set([...SLAVE_TYPES, ...seen])]
  const slaves = types.map(t => ({ key: slaveKey(t), name: shortType(t), isRunning: isRunning(a => a.type === t), color: SLAVE_COLOR }))
  return { gods, slaves }
}

/** A strip of sprites, wrapping onto more rows when narrow; `small` (the folded view) drops the names. */
export function rosterSvg(W: number, members: readonly Member[], small = false) {
  const scale = small ? 1 : 1.25
  const cellW = small ? 30 : 60
  const rowH = small ? GOD_H * scale + 4 : GOD_H * scale + 20
  const per = Math.max(1, Math.floor(W / cellW))
  const h = Math.max(1, Math.ceil(members.length / per)) * rowH
  const body = members.map((m, i) => {
    const cx = (i % per) * cellW
    const cy = Math.floor(i / per) * rowH
    const sprite = godSvg(m.key, r1(cx + (cellW - GOD_W * scale) / 2), cy + 2, scale, m.isRunning, false, !m.isRunning)
    if (small) return sprite
    const name = xml(fitText(m.name, 10, cellW - 4))
    return sprite + text(r1(cx + cellW / 2), cy + GOD_H * scale + 14, 10, name, ` text-anchor="middle" fill="${m.isRunning ? m.color : T.dim}"`)
  })
  return { svg: svgDoc(W, h, body.join('')), h }
}

// A desktop row is taken as ~20 px tall: the desktop Now line is drawn exactly one such row tall.
export const DESKTOP_ROW_PX = 20

/** The desktop Gods' drawing width for `cols` body columns. */
export const svgWidth = (cols: number) => Math.max(240, Math.min(900, cols * 8 - 8))
/** Terminal columns and desktop pixels kept free at the Now line's right end for its "Stop turn" Button. */
export const STOP_COLS = 11
export const STOP_PX = 88
/** The desktop Now line: its text, then its clock (ticking from `ms` when given), clear of the Stop corner. */
export const nowSvg = (W: number, label: string, ms?: number) => {
  const H = DESKTOP_ROW_PX
  const clock = ms === undefined ? { svg: '', w: 0 } : clockSvg(W - STOP_PX, 14, 12, { status: 'running', ms }, T.aqua)
  const line = fitText(label, 12, W - STOP_PX - clock.w - (clock.w > 0 ? 8 : 0))
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${CSS}` +
    text(0, 14, 12, xml(line), ` fill="${T.aqua}"`) +
    clock.svg +
    '</svg>'
  )
}

// shortcut: whether the pane was placed is module state; a reload asks again at the next turn.
let isOpen = false
async function openPane($: EngineInterface) {
  const r = await $.ui.open({ id: PANE, title: PANE_TITLE }).catch(() => undefined)
  isOpen = r?.isPlaced ?? isOpen
}

// --- every step of a scroll asks for the pane again, and a slow answer lets the desktop snap the pane back to where it was.
// So each surface's last tree is kept, and handed back while nothing but the scroll differs from what it was drawn from.
type Drawn = { from: string; offset: number; bodyRows: number; tree: RenderElement }
// shortcut: module state, lost on a hot reload (the next draw is fresh), and one per surface: two desktop windows on one
// session would share it.
const drawn: { terminal?: Drawn; desktop?: Drawn } = {}

export const registerPane = (on: On) => {
  // core.ts holds the module's one unmatched session.start (validate refuses a second), so this hook is
  // registered under both values of a matcher key, which together cover every session.
  for (const isInteractive of [true, false] as const) {
    on('session.start', { isInteractive }, async ($, e, next) => {
      // Neither may stop the session: a surface that draws no backdrop or pane answers isDrawn/isPlaced false.
      await setBackdrop($ as unknown as BackdropApi)
      await openPane($)
      return next(e)
    })
  }

  // The pane opens by itself: a session that started before a surface attached opens it at the first turn.
  on('turn.start', { turnId: /^/ }, async ($, e, next) => {
    if (e.agentId === undefined && !isOpen) await openPane($)
    return next(e)
  })

  on('ui.render', { component: 'Backdrop' }, ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.plugin !== 'eyes-of-horus') return next(e)
    const { Svg } = $.ui.resolve(e)
    return <Svg source={BACKDROP_SVG} alt="Dimmed Eyes of Horus title scene: gold ASCII frame, pyramids and the eye" />
  })

  // A pane opened again starts its clocks from the tree it gets, so that one must be new.
  on('ui.close', { id: PANE }, ($, e, next) => {
    delete drawn.terminal
    delete drawn.desktop
    return next(e)
  })

  // While a Button holds the focus, the desktop pulls every scroll of the pane back. So a press there re-keys the
  // Buttons (keyOf below): the pressed one is gone from the next drawing, and the focus goes to the pane itself.
  on('ui.press', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const r = await next(e)
    if (e.surface === 'desktop') await update($, panePresses, n => n + 1)
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Client } = ui
    const W = Math.max(20, e.props.bodyColumns)
    const now = await $.clock.now()
    // Read on every draw, also one that hands back the kept tree: these reads are what redraws the pane on a change.
    const state = await Promise.all([
      read($, agents),
      read($, progress),
      read($, sessionLog),
      read($, usage),
      read($, paneCollapsed),
      read($, motion),
      read($, phase),
      read($, phaseSince),
      read($, hallFilter),
      read($, hallOpen),
      read($, turnSeq),
      read($, turnId),
      read($, armedStop),
      read($, panePresses),
    ])
    const [list, flow, log, use, folded, moving, ph, phSince, filter, marks, seq, tid, armed, presses] = state
    setMotion(moving) // before any drawing is built
    const { scroll, ...props } = e.props
    // The clocks in a kept tree tick by themselves, but for the session clock's hour figure (clockGroups).
    const from = JSON.stringify([props, state, Math.floor(sessionMs(use, now) / 3_600_000)])
    const last = drawn[e.surface]
    if (last?.from === from && (last.offset !== scroll.offset || last.bodyRows !== scroll.bodyRows)) {
      drawn[e.surface] = { ...last, ...scroll }
      return last.tree
    }
    const keyOf = (key: string) => (e.surface === 'desktop' && presses > 0 ? `${key}~${presses}` : key)
    const cards = buildCards(list, flow, now)
    const godCards = cards.filter(c => c.tier !== undefined)
    const slaveCards = cards.filter(c => c.tier === undefined)
    const { gods, slaves } = roster(list)
    const summary = summaryLine(cards, use)
    const fold = (k: 'session' | 'agents' | 'running' | 'finished') => update($, paneCollapsed, p => ({ ...p, [k]: !p[k] }))
    // A folded group keeps its head and count and hides its cards.
    const groupToggle = (k: 'running' | 'finished', text: string) => (
      <Button key={keyOf(`${k}-toggle`)} plain dimColor onPress={() => fold(k)}>
        {text}
      </Button>
    )

    // ↗ (and an Activity agent row) focuses the agent's chamber and opens the Temple (stop.tsx openChamber).
    const open = (agentId: string) => openChamber($, agentId)
    const agentsToggle = (
      <Button key={keyOf('agents-toggle')} plain dimColor onPress={() => fold('agents')}>
        {folded.agents ? 'Expand' : 'Collapse'}
      </Button>
    )

    // --- Gods and Slaves, desktop: a stack of Svgs of known height (header, roster strips, group heads, cards).
    // The Buttons sit at offset 0 in the top-right corner their drawing keeps clear, each in a Box
    // hugging the drawing (alignSelf), so that corner is the drawing's own whatever a cell measures in pixels.
    const desktopTop = () => {
      if (e.surface !== 'desktop' || !('Svg' in ui)) return undefined
      const { Svg } = ui
      const SW = svgWidth(W)
      const headH = folded.agents ? HEAD_FOLD_H : HEAD_H
      const header = (
        <Box key="agents-head" flexDirection="column" alignSelf="flex-start">
          <Svg
            source={headerSvg(SW, flow?.title ?? '', use, now, folded.agents, summary)}
            alt={`${GODS_LABEL}: ${fmtCost(use.costUsd)}, ${fmtTokens(use.tokensTotal)} tokens, ${fmtElapsed(sessionMs(use, now))}`}
            width={SW}
            height={headH}
          />
          <Box position="absolute" top={0} right={0}>
            {agentsToggle}
          </Box>
        </Box>
      )
      const head = (key: string, s: string, isTitle = false) => (
        <Svg key={key} source={rowSvg(SW, s, isTitle)} alt={s} width={SW} height={ROW_H} />
      )
      const strip = (key: string, members: readonly Member[], small = false) => {
        const r = rosterSvg(SW, members, small)
        const alt = members.map(m => `${m.name} ${m.isRunning ? 'running' : 'waiting'}`).join(', ')
        return <Svg key={key} source={r.svg} alt={alt} width={SW} height={r.h} />
      }
      const card = (c: Card) => {
        const agentId = c.agentId
        const state = c.status === 'running' ? 'running' : c.status === 'done' ? 'finished' : 'failed'
        return (
          <Box key={`card:${c.key}`} flexDirection="column" alignSelf="flex-start">
            <Svg source={agentSvg(SW, c)} alt={`${c.title || c.type}: ${whoOf(c)}, ${state}, ${elapsedLabel(c)}`} width={SW} height={CARD_H} />
            {agentId !== undefined && (
              <Box position="absolute" top={0} right={0}>
                {/* No `label`: a desktop draws a Button's label as its text, so the ↗ alone is drawn and names it. */}
                <Button key={keyOf(`agent:${agentId}`)} plain onPress={open(agentId)}>
                  <Text color={T.gold}>↗</Text>
                </Button>
              </Box>
            )}
          </Box>
        )
      }
      const planned = (c: Card) => (
        <Svg key={`plan:${c.key}`} source={plannedSvg(SW, c)} alt={`${c.title}: ${whoOf(c)}, planned`} width={SW} height={PLAN_H} />
      )
      // A group head with its Collapse/Expand Button over the corner the row keeps clear (as the header's).
      const groupHead = (key: string, k: 'running' | 'finished', s: string) => (
        <Box key={key} flexDirection="column" alignSelf="flex-start">
          <Svg source={rowSvg(SW, s, false, TOGGLE_W)} alt={s} width={SW} height={ROW_H} />
          <Box position="absolute" top={0} right={0}>
            {groupToggle(k, folded[k] ? 'Expand' : 'Collapse')}
          </Box>
        </Box>
      )
      const g = groupCards(godCards)
      const s = groupCards(slaveCards)
      const body = folded.agents
        ? [strip('roster-all', [...gods, ...slaves], true)]
        : [
            strip('roster-gods', gods),
            ...(g.running.length > 0
              ? [groupHead('h-run', 'running', `Running · ${g.running.length}`), ...(folded.running ? [] : g.running.map(card))]
              : []),
            ...(g.finished.length > 0
              ? [groupHead('h-done', 'finished', `Finished · ${g.finished.length}`), ...(folded.finished ? [] : g.finished.map(card))]
              : []),
            ...(g.planned.length > 0 ? [head('h-plan', `Planned · ${g.planned.length}`), ...g.planned.map(planned)] : []),
            head('h-slaves', SLAVES_LABEL, true),
            strip('roster-slaves', slaves),
            ...s.running.map(card),
            ...s.finished.map(card),
          ]
      return (
        <Box key="agents" flexDirection="column">
          {header}
          {body}
        </Box>
      )
    }

    // --- Gods and Slaves, terminal: one row each, so the section's height is the list's length.
    const terminalTop = () => {
      const elapsed = (c: Card, color: string) =>
        c.status === 'running' && c.ms !== undefined ? (
          <Client key={`clock:${c.key}`} module="./clients/agent-clock.tsx" props={{ ms: c.ms, at: now, color }} />
        ) : (
          <Text dimColor>{elapsedLabel(c)}</Text>
        )
      const terminalCard = (c: Card) => {
        const indent = '  '.repeat(Math.min(c.depth, 4))
        const room = W - 1 - indent.length - 4 - 8
        const type = trunc(c.tier ?? shortType(c.type), Math.min(14, Math.floor(room / 3)))
        const title = trunc(c.title, room - type.length - 1)
        const edge = accentOf(c)
        const label = [
          <Text color={edge}>{c.tier === undefined ? '⚒' : godGlyph(c.tier)} </Text>,
          <Text color={STATUS_COLOR[c.status]}>{GLYPH[c.status]} </Text>,
          <Text color={edge}>{type}</Text>,
          <Text color={c.agentId === undefined ? T.dim : T.text}> {title}</Text>,
        ]
        const agentId = c.agentId
        return (
          <Box key={`card:${c.key}`} flexDirection="row" width={W}>
            <Text color={edge}>▌{indent}</Text>
            <Box flexGrow={1} flexDirection="row">
              {agentId === undefined ? (
                label
              ) : (
                <Button key={keyOf(`agent:${agentId}`)} plain onPress={open(agentId)}>
                  {label}
                </Button>
              )}
            </Box>
            {elapsed(c, T.aqua)}
          </Box>
        )
      }
      const names = (members: readonly Member[], key: string) => (
        <Box key={key} flexDirection="row" width={W}>
          <Text wrap="truncate-end">
            {members.map(m => (
              <Text color={m.isRunning ? m.color : T.dim} bold={m.isRunning}>
                {`${m.isRunning ? '▸' : '·'}${m.name} `}
              </Text>
            ))}
          </Text>
        </Box>
      )
      // The terminal list has no group rows: one row of the two group toggles, and a folded group's cards drop out.
      const tg = groupCards(godCards)
      const isShown = (c: Card) =>
        c.agentId === undefined || !(c.status === 'running' ? folded.running : folded.finished)
      const groupRow =
        tg.running.length + tg.finished.length > 0 ? (
          <Box key="agents-groups" flexDirection="row" width={W}>
            {groupToggle('running', `${folded.running ? '▸' : '▾'} Running · ${tg.running.length}`)}
            <Text> </Text>
            {groupToggle('finished', `${folded.finished ? '▸' : '▾'} Finished · ${tg.finished.length}`)}
          </Box>
        ) : null
      const rows = [
        <Box key="agents-head" flexDirection="row" width={W}>
          <Box flexGrow={1}>
            <Text bold color={T.gold}>
              {trunc(`${folded.agents ? '▸' : '▾'} ${GODS_LABEL}${flow?.title ? ' · ' + flow.title : ''}`, W - 10)}
            </Text>
          </Box>
          {agentsToggle}
        </Box>,
        <Box key="agents-sum" flexDirection="row" width={W}>
          <Box flexGrow={1}>
            <Text dimColor wrap="truncate-end">
              {trunc(summary + ' · ', W - 9)}
            </Text>
          </Box>
          <Client key="clock:session" module="./clients/agent-clock.tsx" props={{ ms: sessionMs(use, now), at: now, color: T.goldBright }} />
        </Box>,
        ...(folded.agents
          ? [names([...gods, ...slaves], 'roster-all')]
          : [
              names(gods, 'roster-gods'),
              ...(groupRow ? [groupRow] : []),
              ...godCards.filter(isShown).map(terminalCard),
              <Text key="h-slaves" bold color={T.gold}>
                {SLAVES_LABEL}
              </Text>,
              names(slaves, 'roster-slaves'),
              ...slaveCards.map(terminalCard),
            ]),
      ]
      return (
        <Box key="agents" flexDirection="column">
          {rows}
        </Box>
      )
    }

    // --- Activity: a folding header, the Now line, the filter chips, the one-line stats, and every display
    // line (request headers and their rows; the log holds core.LOG_CAP entries at most), scrolled by the pane itself.
    const top = desktopTop() ?? terminalTop()
    const lines = hallLines(log, filter, marks, now, ph === 'idle' ? undefined : seq)

    // An agent's tag: its god's name, else its short type; undefined for an id the agents list no longer holds.
    const agentType = (id: string) => list.find(a => a.id === id)?.type
    const tagOf = (id: string) => {
      const type = agentType(id)
      const tier = type === undefined ? undefined : tierOf(type)
      return type === undefined ? undefined : tier === undefined ? shortType(type) : godName(tier)
    }
    const tagColor = (id: string) => {
      const type = agentType(id)
      const tier = type === undefined ? undefined : tierOf(type)
      return tier === undefined ? SLAVE_COLOR : tierColorOf(tier)
    }
    // Two-step Stop Buttons (stop.tsx): a first press arms the Button (it reads Sure?), a second runs the stop.
    const { stopButton, stopAgent } = stopControls($, ui, armed, PANE_TITLE, keyOf)
    // Rejects when `tid` is no longer the running turn's (it ended between the draw and the press).
    const stopTurn = () => $.turn.abort({ turnId: tid }).catch(() => $.ui.toast(`${PANE_TITLE}: that turn is no longer running`))
    const canStopTurn = ph !== 'idle' && tid !== ''

    const nowInfo = nowLine(log, ph, phSince, tagOf)
    const nowMs = nowInfo.since === undefined ? undefined : Math.max(0, now - nowInfo.since)
    const nowRow =
      e.surface === 'desktop' && 'Svg' in ui ? (
        // The "Stop turn" Button lies over the drawing's right STOP_PX, kept clear, as the Gods header's Collapse does.
        <Box key="hall-now" flexDirection="column" alignSelf="flex-start">
          <ui.Svg
            key="now-line"
            source={nowSvg(svgWidth(W), nowInfo.text, nowMs)}
            alt={nowMs === undefined ? nowInfo.text : `${nowInfo.text} · ${fmtElapsed(nowMs)}`}
            width={svgWidth(W)}
            height={DESKTOP_ROW_PX}
          />
          {canStopTurn && (
            <Box position="absolute" top={0} right={0}>
              {stopButton('turn', 'Stop turn', stopTurn)}
            </Box>
          )}
        </Box>
      ) : (
        <Box key="hall-now" flexDirection="row" width={W}>
          <Box flexGrow={1}>
            <Text color={T.aqua} wrap="truncate-end">
              {trunc(nowInfo.text + (nowMs === undefined ? '' : ' · '), W - STOP_COLS - (nowMs === undefined ? 0 : 8))}
            </Text>
          </Box>
          {nowMs !== undefined && <Client key="clock:now" module="./clients/agent-clock.tsx" props={{ ms: nowMs, at: now, color: T.aqua }} />}
          <Box key="stop-slot" width={STOP_COLS} justifyContent="flex-end">
            {canStopTurn ? stopButton('turn', 'Stop turn', stopTurn) : null}
          </Box>
        </Box>
      )

    // The desktop draws a Button as its own native control and ignores the colour of the Text inside it (the Hall read
    // white). So there a Button carries only a mark or a dim/bright label, and the coloured Text sits beside it.
    const desk = e.surface === 'desktop'
    const setFilter = (f: typeof filter) => update($, hallFilter, () => f)
    const filters = (
      <Box key="hall-filters" flexDirection="row">
        {HALL_FILTERS.flatMap((f, i) => [
          ...(i > 0 ? [<Text key={`sep:${f}`} mono>{'  '}</Text>] : []),
          desk ? (
            <Button key={keyOf(`filter:${f}`)} plain dimColor={f !== filter} onPress={() => setFilter(f)}>
              {f === filter ? `[${FILTER_LABEL[f]}]` : FILTER_LABEL[f]}
            </Button>
          ) : (
            <Button key={keyOf(`filter:${f}`)} plain onPress={() => setFilter(f)}>
              <Text color={f === filter ? T.gold : T.dim} bold={f === filter}>
                {f === filter ? `[${FILTER_LABEL[f]}]` : FILTER_LABEL[f]}
              </Text>
            </Button>
          ),
        ])}
      </Box>
    )

    const newest = lines[0]?.kind === 'head' ? lines[0].turn : -1
    const headNode = (hd: HallHead) => {
      const dur = fmtSpan(hd.ms)
      const toggle = () => update($, hallOpen, m => toggleTurn(m, hd.turn, newest))
      const arrow = hd.open ? '▾' : '▸'
      const mark = <Text mono color={hd.mark && STATUS_COLOR[hd.mark]}>{`${desk ? ' ' : ''}${hd.mark ? GLYPH[hd.mark] : ' '} `}</Text>
      const room = W - dur.length - (desk ? 7 : 5)
      const title = hd.prompt === undefined ? trunc('Background update', room) : `"${trunc(hd.prompt, room - 2)}"`
      return (
        <Box key={`head:${hd.turn}`} flexDirection="row" width={W}>
          <Box flexGrow={1} flexDirection="row">
            {desk ? (
              <Button key={keyOf(`turn:${hd.turn}`)} plain onPress={toggle}>
                {arrow}
              </Button>
            ) : (
              <Button key={keyOf(`turn:${hd.turn}`)} plain onPress={toggle}>
                <Text color={T.text}>{`${arrow} `}</Text>
                {mark}
                <Text color={T.text}>{title}</Text>
              </Button>
            )}
            {desk ? mark : null}
            {desk ? <Text mono color={T.text}>{title}</Text> : null}
          </Box>
          <Text mono dimColor>{dur}</Text>
        </Box>
      )
    }
    const keys = new Map<string, number>()
    // No list index in a key: a line added above would re-key every row under it. An id seen before (none should be) is numbered.
    const rowKey = ({ turn, id }: HorusLogEntry) => {
      const key = `${turn}:${id}`
      const n = keys.get(key) ?? 0
      keys.set(key, n + 1)
      return n === 0 ? key : `${key}#${n}`
    }
    const rowNode = (r: HallRow) => {
      const x = r.entry
      const key = rowKey(x)
      const tag = x.agentId === undefined ? undefined : tagOf(x.agentId)
      // Only a step that runs or failed is marked: the rest are done.
      const isPlain = x.kind === 'reply' || x.status === undefined || x.status === 'done'
      const lead = `${r.sub ? '    ' : '  '}${isPlain ? ' ' : GLYPH[x.status!]} `
      const tagText = tag === undefined ? '' : `${trunc(tag, Math.min(10, Math.floor(W / 4)))}${r.sub ? ' ' : ' · '}`
      // A running agent's row ends in its Stop Button (a lone tool call has no stop of its own).
      const stopId = x.kind === 'agent' && x.status === 'running' ? x.agentId : undefined
      const room = W - lead.length - tagText.length - (r.dur ? r.dur.length + 1 : 0) - (stopId === undefined ? 0 : 6)
      // The count gives way where it would leave the step itself under 8 columns.
      const words = (n: number) => (r.text !== '' && n - r.tail.length < 8 ? trunc(r.text, n) : trunc(r.text, n - r.tail.length) + r.tail)
      return (
        <Box key={`row:${key}`} flexDirection="row" width={W}>
          <Text mono color={isPlain ? T.text : STATUS_COLOR[x.status!]}>{lead}</Text>
          {tagText === '' ? null : <Text mono color={tagColor(x.agentId!)}>{tagText}</Text>}
          <Box flexGrow={1} flexDirection="row">
            {/* An agent's row, or a subagent's tool, opens that agent's chamber, as a card's ↗ does (children, no `label`). */}
            {x.agentId === undefined ? (
              <Text mono color={x.kind === 'reply' ? T.orbCore : T.text}>{words(room)}</Text>
            ) : desk ? (
              <Text mono color={T.text}>{words(room - 2)}</Text>
            ) : (
              <Button key={keyOf(`hall-agent:${key}`)} plain onPress={open(x.agentId)}>
                <Text color={T.text}>{words(room)}</Text>
              </Button>
            )}
            {desk && x.agentId !== undefined ? (
              <Box marginLeft={1}>
                <Button key={keyOf(`hall-agent:${key}`)} plain onPress={open(x.agentId)}>
                  ↗
                </Button>
              </Box>
            ) : null}
          </Box>
          {r.dur === '' ? null : <Text mono dimColor>{r.dur}</Text>}
          {stopId === undefined ? null : <Box marginLeft={1}>{stopButton(`agent:${stopId}`, 'Stop', stopAgent(stopId))}</Box>}
        </Box>
      )
    }
    const stats = trunc(statsLine(use.turns, sessionMs(use, now), use.contextPct, W), W)
    // A closed request's line of counts; a blank line sets an open request off from the next one.
    const lineNodes = lines.flatMap((l, i) => {
      if (l.kind === 'row') return [rowNode(l)]
      const before = lines[i - 1]
      const isAfterOpen = before !== undefined && (before.kind === 'row' || before.open)
      return [
        ...(isAfterOpen ? [<Text key={`gap:${l.turn}`} mono> </Text>] : []),
        headNode(l),
        ...(l.note === '' ? [] : [<Text key={`note:${l.turn}`} mono dimColor>{`     ${trunc(l.note, W - 5)}`}</Text>]),
      ]
    })

    const tree = (
      <Box flexDirection="column" width={W}>
        {top}
        <Text> </Text>
        <Box flexDirection="column" width={W}>
          {desk ? (
            <Box flexDirection="row">
              <Button key={keyOf('session-toggle')} plain onPress={() => fold('session')}>
                {folded.session ? '▸' : '▾'}
              </Button>
              <Text mono bold color={T.gold}>{` ${HALL_LABEL}`}</Text>
            </Box>
          ) : (
            <Button key={keyOf('session-toggle')} plain onPress={() => fold('session')}>
              <Text bold color={T.gold}>
                {folded.session ? '▸' : '▾'} {HALL_LABEL}
              </Text>
            </Button>
          )}
          {nowRow}
          {folded.session ? null : filters}
          <Text mono dimColor>{stats}</Text>
          {folded.session
            ? null
            : log.length === 0
              ? <Text mono dimColor>Nothing yet: send a prompt.</Text>
              : lines.length === 0
                ? <Text mono dimColor>Nothing under this filter.</Text>
                : lineNodes}
        </Box>
      </Box>
    )
    drawn[e.surface] = { from, ...scroll, tree }
    return tree
  })
}
