import { describe, expect, it } from 'vitest'
import base from '../../index.css?raw'
import own from './alerts.css?raw'

// Contraste WCAG das faixas da ALT-01 nos dois temas, calculado a partir dos tokens reais
// (src/index.css + alerts.css). Texto precisa de 4,5:1 contra a própria superfície do selo.

type Rgba = readonly [number, number, number, number]
type Tokens = Record<string, string>

function parseBlock(css: string, selector: string): Tokens {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Bloco ausente: ${selector}`)
  const body = css.slice(start, css.indexOf('}', start))
  const tokens: Tokens = {}
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) tokens[match[1]!] = match[2]!.trim()
  return tokens
}

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const n = parseInt(hex[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value)
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1]!.split(',').map((part) => part.trim())
    return [Number(r), Number(g), Number(b), Number(a)]
  }
  throw new Error(`Cor não reconhecida: ${value}`)
}

function over(foreground: Rgba, background: Rgba): Rgba {
  const a = foreground[3]
  return [0, 1, 2].map((i) => foreground[i]! * a + background[i]! * (1 - a)).concat(1) as unknown as Rgba
}

function luminance([r, g, b]: Rgba): number {
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

const THEMES = {
  claro: { ...parseBlock(base, ':root'), ...parseBlock(own, ':root') },
  escuro: { ...parseBlock(base, ':root[data-theme="dark"]'), ...parseBlock(own, ':root[data-theme="dark"]') },
} as const

describe.each(Object.entries(THEMES))('contraste das faixas da ALT-01 · tema %s', (_theme, tokens) => {
  const color = (name: string) => parseColor(tokens[name]!)
  const surface = color('--hm-surface')
  const subtle = over(color('--hm-surface-subtle'), surface)

  const pairs: readonly [string, string, Rgba][] = [
    ['faixa parado', '--hm-alt-stalled', over(color('--hm-alt-stalled-soft'), surface)],
    ['faixa parado sobre fundo sutil', '--hm-alt-stalled', over(color('--hm-alt-stalled-soft'), subtle)],
    ['faixa crítico', '--hm-alt-critical', over(color('--hm-alt-critical-soft'), surface)],
    ['faixa crítico sobre fundo sutil', '--hm-alt-critical', over(color('--hm-alt-critical-soft'), subtle)],
    ['faixa atenção', '--hm-attention', over(color('--hm-attention-soft'), surface)],
    ['faixa saudável', '--hm-gain', over(color('--hm-gain-soft'), surface)],
    ['selo neutro', '--hm-text-secondary', subtle],
    ['lacuna de dado', '--hm-text-secondary', surface],
    ['seleção da aba', '--hm-action-soft-text', over(color('--hm-action-soft'), surface)],
  ]

  it.each(pairs)('%s tem contraste de texto (4,5:1)', (_name, foreground, background) => {
    expect(ratio(color(foreground), background)).toBeGreaterThanOrEqual(4.5)
  })

  it('a faixa lateral crítica é visível contra a superfície (3:1)', () => {
    expect(ratio(color('--hm-alt-critical'), surface)).toBeGreaterThanOrEqual(3)
  })

  it('as faixas parado e crítico se distinguem entre si e de atenção por texto e largura, não só por cor', () => {
    expect(tokens['--hm-alt-stalled']).not.toBe(tokens['--hm-alt-critical'])
    expect(own).toMatch(/\[data-band="attention"\][^}]*4px/)
    expect(own).toMatch(/\[data-band="stalled"\][^}]*6px/)
    expect(own).toMatch(/\[data-band="critical"\][^}]*8px/)
  })
})
