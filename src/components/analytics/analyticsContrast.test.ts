import { describe, expect, it } from 'vitest'
import base from '../../index.css?raw'
import own from './analytics.css?raw'

// Contraste WCAG dos estados da BI-01 no tema escuro, calculado a partir dos tokens reais
// (src/index.css + analytics.css). Texto precisa de 4,5:1 e marcas gráficas de 3:1.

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

const tokens = { ...parseBlock(base, ':root'), ...parseBlock(own, ':root') }

describe('contraste dos estados da BI-01 · tema escuro', () => {
  const color = (name: string): Rgba => {
    const value = tokens[name]!
    const alias = /^var\((--[\w-]+)\)$/.exec(value)
    return alias ? color(alias[1]!) : parseColor(value)
  }
  const surface = color('--hm-surface')
  const subtle = over(color('--hm-surface-subtle'), surface)
  const selected = over(color('--hm-action-soft'), surface)

  const textPairs: readonly [string, string, Rgba][] = [
    ['texto principal', '--hm-text', surface],
    ['texto principal em fundo sutil', '--hm-text', subtle],
    ['texto secundário', '--hm-text-secondary', surface],
    ['texto secundário em fundo sutil', '--hm-text-secondary', subtle],
    ['texto secundário no mês selecionado', '--hm-text-secondary', selected],
    ['texto principal no mês selecionado', '--hm-text', selected],
    ['botão principal (ação)', '--hm-action-text', color('--hm-action')],
    ['ganho sobre a superfície', '--hm-gain', surface],
    ['prejuízo sobre a superfície', '--hm-bi-loss', surface],
    ['prejuízo em fundo sutil', '--hm-bi-loss', subtle],
    ['atenção sobre a superfície', '--hm-attention', surface],
    ['atenção em fundo sutil', '--hm-attention', subtle],
  ]
  it.each(textPairs)('%s atinge 4,5:1', (_name, token, background) => {
    expect(ratio(color(token), background)).toBeGreaterThanOrEqual(4.5)
  })

  const badges: readonly [string, string, string][] = [
    ['etiqueta de ganho (Fechado)', '--hm-gain', '--hm-gain-soft'],
    ['etiqueta de atenção (parcial, pendente)', '--hm-attention', '--hm-attention-soft'],
    ['etiqueta de prejuízo', '--hm-bi-loss', '--hm-bi-loss-soft'],
    ['etiqueta de ação (zero confirmado)', '--hm-action-soft-text', '--hm-action-soft'],
  ]
  it.each(badges)('%s atinge 4,5:1', (_name, text, background) => {
    expect(ratio(color(text), over(color(background), surface))).toBeGreaterThanOrEqual(4.5)
  })

  const marks: readonly [string, string, Rgba][] = [
    ['barra de lucro', '--hm-gain', surface],
    ['barra de prejuízo', '--hm-bi-loss', surface],
    ['contorno do faturamento', '--hm-action', surface],
    ['marcador de caixa', '--hm-text', surface],
    ['contorno de controle', '--hm-control-border', surface],
    ['barra neutra do Início', '--hm-chart-bar', surface],
    ['tracejado de sem dados', '--hm-text-muted', surface],
    ['barra de lucro sobre o mês selecionado', '--hm-gain', selected],
    ['barra de prejuízo sobre o mês selecionado', '--hm-bi-loss', selected],
  ]
  it.each(marks)('%s atinge 3:1 contra o fundo', (_name, token, background) => {
    expect(ratio(color(token), background)).toBeGreaterThanOrEqual(3)
  })

  it('ganho e prejuízo se distinguem também sem cor, por rótulo e padrão', () => {
    expect(own).toContain('.hm-bi-bar-profit[data-partial="true"]')
    expect(own).toContain('.hm-bi-bar-profit[data-tone="loss"]')
  })
})
