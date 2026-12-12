import { describe, expect, it } from 'vitest'
import { formatBrlCents } from '../../../domain/acquisitions'
import {
  BI02_UNAVAILABLE_REASON_LABELS,
  buildBi02Rankings,
  type Bi02RankingsReport,
  type Bi02UnavailableReason,
} from '../../../analytics'
import {
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_DEFAULT_QUERY,
  LEGACY_BI02_DATASET,
  OPERATIONAL_BI02_DATASET,
} from './rankingsFixtures'
import {
  RANKING_DEFINITIONS,
  RANKING_ORDER,
  SHORT_BI02_REASON_LABELS,
  bi02ReasonLabel,
  coverageTag,
  createDefaultBi02Query,
  describeBi02Money,
  describeCoverage,
  describeRankingsWindow,
  rankingsWindowPresets,
  unattributedGapMessage,
  unrankedReasonLabels,
} from './rankingsModel'

const money = (cents: bigint) => formatBrlCents(cents)

function report(query = FIXTURE_DEFAULT_QUERY): Bi02RankingsReport {
  const response = buildBi02Rankings({
    companyId: FIXTURE_COMPANY_ID,
    query,
    operational: { ...OPERATIONAL_BI02_DATASET, coverage: { declared: 'complete' } },
    legacy: { ...LEGACY_BI02_DATASET, coverage: { declared: 'complete' } },
  })
  if (!response.available) throw new Error('fixture indisponível')
  return response
}

describe('rankingsModel · janelas e consulta padrão', () => {
  it('monta os intervalos rápidos a partir da data de negócio, sem usar o relógio do computador', () => {
    const presets = rankingsWindowPresets(FIXTURE_BUSINESS_DATE)
    expect(presets.last30).toEqual({ startDate: '2026-06-13', endDate: '2026-07-12' })
    expect(presets.last90).toEqual({ startDate: '2026-04-14', endDate: '2026-07-12' })
    expect(presets.currentMonth).toEqual({ startDate: '2026-07-01', endDate: '2026-07-12' })
    expect(presets.previousMonth).toEqual({ startDate: '2026-06-01', endDate: '2026-06-30' })
  })

  it('cruza a virada de ano no mês anterior', () => {
    expect(rankingsWindowPresets('2026-01-10').previousMonth).toEqual({
      startDate: '2025-12-01',
      endDate: '2025-12-31',
    })
  })

  it('a consulta padrão é operacional, por categoria, sem filtros e sem sobrescrever a amostra do contrato', () => {
    const query = createDefaultBi02Query(FIXTURE_BUSINESS_DATE)
    expect(query).toMatchObject({ source: 'operational', groupBy: 'category', startDate: '2026-06-13', endDate: '2026-07-12' })
    expect(query.filters).toEqual({ category: null, brand: null, condition: 'all', salesChannel: 'all' })
    expect(query.minSample).toBeUndefined()
  })

  it('descreve a janela em dd/mm/aaaa', () => {
    expect(describeRankingsWindow('2026-06-13', '2026-07-12')).toBe('13/06/2026 a 12/07/2026')
    expect(describeRankingsWindow('2026-06-13', '2026-06-13')).toBe('13/06/2026')
  })
})

describe('rankingsModel · rótulos de indisponibilidade respeitam o contrato', () => {
  const reasons = Object.keys(BI02_UNAVAILABLE_REASON_LABELS) as Bi02UnavailableReason[]

  it('cada motivo do contrato tem rótulo curto e o texto completo é o do contrato', () => {
    for (const reason of reasons) {
      expect(SHORT_BI02_REASON_LABELS[reason], reason).toBeTruthy()
      expect(bi02ReasonLabel(reason)).toBe(BI02_UNAVAILABLE_REASON_LABELS[reason])
      expect(unrankedReasonLabels(reason).full).toBe(BI02_UNAVAILABLE_REASON_LABELS[reason])
    }
  })

  it('o resultado parcial não comparável é o único rótulo acrescentado localmente', () => {
    const partial = unrankedReasonLabels('partial_result_not_comparable')
    expect(partial.short).toBe('Resultado parcial')
    expect(partial.full).toMatch(/não é comparável/)
  })

  it('o motivo de cada fora de ranking das fixtures tem rótulo próprio, sem texto genérico', () => {
    const current = report()
    for (const ranking of Object.values(current.rankings)) {
      for (const entry of ranking.unranked) {
        expect(unrankedReasonLabels(entry.reason).short).not.toBe('')
      }
    }
  })
})

describe('rankingsModel · valores do contrato aparecem sem virar zero', () => {
  it('dinheiro disponível, negativo, zero, parcial e indisponível são estados distintos', () => {
    expect(describeBi02Money({ status: 'available', value: 12345n })).toMatchObject({ tone: 'value', text: money(12345n) })
    expect(describeBi02Money({ status: 'available', value: -5000n })).toMatchObject({ tone: 'negative', text: money(-5000n) })
    expect(describeBi02Money({ status: 'available', value: 0n })).toMatchObject({ tone: 'zero', text: money(0n) })

    const partial = describeBi02Money({
      status: 'partial',
      knownValue: 7000n,
      knownRecordCount: 2,
      unavailableRecordCount: 1,
      reason: 'cost_unknown',
    })
    expect(partial.tone).toBe('partial')
    expect(partial.text).toBe(money(7000n))
    expect(partial.note).toContain('2 de 3')

    const unavailable = describeBi02Money({ status: 'unavailable', value: null, reason: 'no_data' })
    expect(unavailable.tone).toBe('unavailable')
    expect(unavailable.text).not.toContain('R$')
    expect(unavailable.note).toContain(BI02_UNAVAILABLE_REASON_LABELS.no_data)
  })

  it('a cobertura verificada, parcial e ausente têm etiquetas e descrições diferentes', () => {
    const verified = coverageTag({ declared: 'complete', verified: true, reason: null })
    const partial = coverageTag({ declared: 'partial', verified: false, reason: 'partial_period_coverage' })
    const absent = coverageTag({ declared: 'not_provided', verified: false, reason: 'missing_period_coverage_evidence' })
    expect(new Set([verified.id, partial.id, absent.id]).size).toBe(3)
    expect(verified.label).toBe('Cobertura verificada')
    expect(partial.label).toBe('Cobertura parcial')
    expect(absent.label).toBe('Cobertura não verificada')
    expect(describeCoverage({ declared: 'not_provided', verified: false, reason: 'missing_period_coverage_evidence' })).toMatch(
      /Nenhuma evidência/,
    )
  })

  it('cada ranking do contrato tem unidade, base e regra de amostra declaradas', () => {
    expect(RANKING_ORDER).toHaveLength(7)
    for (const metric of RANKING_ORDER) {
      const definition = RANKING_DEFINITIONS[metric]
      expect(definition.metric).toBe(metric)
      expect(definition.unit).toBeTruthy()
      expect(definition.baseNote).toBeTruthy()
    }
    expect(RANKING_DEFINITIONS.total_profit.base).toBe('competence')
    expect(RANKING_DEFINITIONS.average_profit_per_unit.base).toBe('sales_cohort')
    expect(RANKING_DEFINITIONS.sell_through.base).toBe('stock_cohort')
    expect(RANKING_DEFINITIONS.volume.sampleRule).toBe('not_applicable')
    expect(RANKING_DEFINITIONS.total_profit.sampleRule).toBe('not_applicable')
    expect(RANKING_DEFINITIONS.margin.sampleRule).toBe('applies')
  })
})

describe('rankingsModel · rótulo da lacuna de atribuição', () => {
  it('sem filtro estreito, a lacuna é da empresa e não pertence a nenhum grupo', () => {
    const current = report()
    expect(current.profitCoverage.status).toBe('partial_unattributed_adjustments')
    expect(current.profitCoverage.narrowFilterActive).toBe(false)
    const message = unattributedGapMessage(current)
    expect(message).toMatch(/pode estar incompleto/)
    expect(message).toMatch(/não foi somado a nenhum grupo/)
    expect(message).not.toMatch(/recorte filtrado/)
  })

  it('com filtro estreito, o rótulo diz que não é possível afirmar a que corte pertencem', () => {
    const narrow = report({
      ...FIXTURE_DEFAULT_QUERY,
      filters: { ...FIXTURE_DEFAULT_QUERY.filters, category: 'GPU' },
    })
    expect(narrow.profitCoverage.narrowFilterActive).toBe(true)
    const message = unattributedGapMessage(narrow)
    expect(message).toMatch(/não é possível dizer se pertencem ao recorte filtrado/)
    expect(message).toMatch(/empresa inteira/)
  })

  it('o legado não tem ajustes posteriores e não ganha lacuna inventada', () => {
    const legacy = report({ ...FIXTURE_DEFAULT_QUERY, source: 'legacy', startDate: '2026-05-01', endDate: '2026-06-30' })
    expect(unattributedGapMessage(legacy)).toMatch(/legado não tem ajustes/)
  })
})
