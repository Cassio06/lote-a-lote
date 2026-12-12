import { describe, expect, it } from 'vitest'
import { coverage, buildPolicy, buildAlert } from './alertsFixtures'
import {
  addDaysToBusinessDate,
  alertStateTags,
  describeCoverage,
  describeDraftDifferences,
  describeEvaluation,
  draftFromRecord,
  emptyPolicyDraft,
  formatBasisPoints,
  mergeCategories,
  snoozeBounds,
  validatePolicyDraft,
  validateResolutionNote,
  validateSnoozeDate,
} from './alertsModel'

describe('datas de negócio', () => {
  it('soma dias de calendário sem passar pelo fuso do computador', () => {
    expect(addDaysToBusinessDate('2026-12-12', 1)).toBe('2026-12-13')
    expect(addDaysToBusinessDate('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysToBusinessDate('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDaysToBusinessDate('2026-12-12', 365)).toBe('2027-12-12')
    expect(addDaysToBusinessDate('invalida', 3)).toBe('invalida')
  })

  it('aceita adiamento do dia seguinte até 365 dias', () => {
    expect(snoozeBounds('2026-12-12')).toEqual({ min: '2026-12-13', max: '2027-12-12' })
    expect(validateSnoozeDate('2026-12-13', '2026-12-12')).toBeNull()
    expect(validateSnoozeDate('2027-12-12', '2026-12-12')).toBeNull()
    expect(validateSnoozeDate('2026-12-12', '2026-12-12')).toMatch(/depois de hoje/)
    expect(validateSnoozeDate('2027-12-13', '2026-12-12')).toMatch(/até 12\/12\/2027/)
    expect(validateSnoozeDate('', '2026-12-12')).toMatch(/Escolha/)
    expect(validateSnoozeDate('2026-02-31', '2026-12-12')).toMatch(/data válida/)
  })

  it('limita a observação a 240 caracteres depois de aparar', () => {
    expect(validateResolutionNote('x'.repeat(240))).toBeNull()
    expect(validateResolutionNote(`  ${'x'.repeat(240)}  `)).toBeNull()
    expect(validateResolutionNote('x'.repeat(241))).toMatch(/240/)
  })
})

describe('cobertura monetária', () => {
  it('mostra o total só quando a cobertura é completa', () => {
    const display = describeCoverage(coverage({ itemCount: 3, known: 3, totalCents: 150000n }), 'cost')
    expect(display).toMatchObject({ state: 'complete', headline: 'R$\u00A01.500,00', headlineLabel: 'Total', gapNote: null, zeroNote: null })
  })

  it('mostra o subtotal conhecido e diz que não é o total quando a cobertura é parcial', () => {
    const display = describeCoverage(coverage({ itemCount: 8, known: 5, declaredZero: 1, totalCents: 480000n }), 'cost')
    expect(display.state).toBe('partial')
    expect(display.headline).toBe('R$\u00A04.800,00')
    expect(display.headlineLabel).toBe('Subtotal conhecido')
    expect(display.detail).toContain('5 de 8 unidades com custo conhecido (62,5%)')
    expect(display.detail).toContain('Não é o total do recorte')
    expect(display.gapNote).toBe('3 unidades sem custo conhecido')
    expect(display.zeroNote).toBe('1 unidade com custo zero declarado')
  })

  it('não transforma ausência em zero quando nada é conhecido', () => {
    const display = describeCoverage(coverage({ itemCount: 2, known: 0, totalCents: null }), 'sale')
    expect(display.headline).toBe('Indisponível')
    expect(display.headline).not.toContain('R$')
    expect(display.gapNote).toBe('2 unidades sem preço anunciado')
  })

  it('trata zero declarado como valor conhecido e vazio como vazio', () => {
    const zero = describeCoverage(coverage({ itemCount: 2, known: 2, declaredZero: 2, totalCents: 0n }), 'cost')
    expect(zero.state).toBe('complete')
    expect(zero.headline).toBe('R$\u00A00,00')
    expect(zero.zeroNote).toBe('2 unidades com custo zero declarado')
    expect(zero.gapNote).toBeNull()
    expect(describeCoverage(coverage({ itemCount: 0, known: 0, totalCents: 0n }), 'cost')).toMatchObject({ state: 'empty', headline: '—' })
  })

  it('formata a cobertura em pontos-base sem recalcular dinheiro', () => {
    expect(formatBasisPoints(6250)).toBe('62,5%')
    expect(formatBasisPoints(10000)).toBe('100%')
    expect(formatBasisPoints(0)).toBe('0%')
  })

  it('formata valores além do limite seguro de número com precisão de centavo', () => {
    const display = describeCoverage(coverage({ itemCount: 1, known: 1, totalCents: 9007199254740993n }), 'cost')
    expect(display.headline).toBe('R$\u00A090.071.992.547.409,93')
  })
})

describe('estado do aviso', () => {
  it('mostra a suspensão como estado derivado e nunca como resolução', () => {
    const tags = alertStateTags(buildAlert({ id: 'a-1', suspensionReason: 'reserved', isActionable: false }))
    expect(tags.map((tag) => tag.id)).toEqual(['unread', 'suspended'])
    expect(tags.find((tag) => tag.id === 'suspended')?.label).toBe('Suspenso: reservada')
    expect(tags.some((tag) => tag.id === 'resolved')).toBe(false)
  })

  it('aviso resolvido só mostra resolvido', () => {
    const tags = alertStateTags(buildAlert({ id: 'a-2', status: 'resolved', resolutionReason: 'sold', suspensionReason: null }))
    expect(tags.map((tag) => tag.id)).toEqual(['resolved'])
  })

  it('resume a verificação com contagens no singular e no plural', () => {
    expect(describeEvaluation({ createdCount: 1, resolvedCount: 2, reopenedCount: 0 })).toBe('1 aviso novo · 2 encerrados · 0 reabertos')
  })
})

describe('política de categoria', () => {
  const valid = { ...emptyPolicyDraft('SSD'), attention: '7', stalled: '14', critical: '21' }

  it('aceita limites crescentes', () => {
    const result = validatePolicyDraft(valid)
    expect(result.errors).toEqual({})
    expect(result.thresholds).toEqual({ attentionMinDays: 7, stalledMinDays: 14, criticalMinDays: 21 })
    expect(result.category).toBe('SSD')
  })

  it.each([
    ['categoria vazia', { category: '  ' }, 'category'],
    ['categoria longa', { category: 'x'.repeat(81) }, 'category'],
    ['decimal', { stalled: '1,5' }, 'stalled'],
    ['negativo', { attention: '-1' }, 'attention'],
    ['zero', { attention: '0' }, 'attention'],
    ['acima do máximo', { critical: '36501' }, 'critical'],
    ['atenção igual a parado', { attention: '14' }, 'stalled'],
    ['parado igual a crítico', { critical: '14' }, 'critical'],
  ] as const)('rejeita %s', (_name, patch, field) => {
    const result = validatePolicyDraft({ ...valid, ...patch })
    expect(result.errors[field]).toBeTruthy()
    expect(result.thresholds).toBeNull()
  })

  it('rejeita categoria que já tem política só ao criar', () => {
    expect(validatePolicyDraft({ ...valid, category: ' ssd ' }, { existingCategories: ['SSD'], isNew: true }).errors.category).toMatch(/já tem política/)
    expect(validatePolicyDraft({ ...valid, category: ' ssd ' }, { existingCategories: ['SSD'], isNew: false }).errors).toEqual({})
  })

  it('lista só o que mudou entre o rascunho e a versão atual', () => {
    const record = buildPolicy({ category: 'GPU', version: 2, thresholds: { attentionMinDays: 12, stalledMinDays: 24, criticalMinDays: 45 }, alertOnReserved: true })
    const draft = { ...draftFromRecord(buildPolicy({ category: 'GPU' })), critical: '60' }
    expect(describeDraftDifferences(draft, record).map((row) => row.field)).toEqual([
      'Atenção (dias)',
      'Parado (dias)',
      'Crítico (dias)',
      'Unidade reservada',
    ])
    expect(describeDraftDifferences(draftFromRecord(record), record)).toEqual([])
  })
})

describe('categorias conhecidas', () => {
  it('une as listas sem repetir a mesma categoria em caixa diferente', () => {
    expect(mergeCategories(['GPU', 'ssd'], ['gpu', ' SSD ', 'Fonte'], ['', 'Fonte'])).toEqual(['Fonte', 'GPU', 'ssd'])
  })
})
