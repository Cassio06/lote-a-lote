import { describe, expect, it } from 'vitest'
import { parseMoneyCents, type InventoryItemEventRecord } from './contracts'
import {
  describeCycleUnitCost,
  describeDirectCosts,
  describeTotalUnitCost,
  extractTrackedDefects,
  isApprovedEvaluation,
  isEligibleForTechnicalWorkflow,
  parseOptionalDirectCostInput,
  parseOptionalDurationMinutes,
  parseOptionalTemperatureCelsius,
  requiresApprovedEvaluation,
} from './technicalEvents'

function makeEvent(overrides: Partial<InventoryItemEventRecord>): InventoryItemEventRecord {
  return {
    id: 'evt-1',
    company_id: 'comp-1',
    item_id: 'item-1',
    acquisition_id: 'acq-1',
    event_type: 'inspected',
    previous_status: 'pending_inspection',
    new_status: 'pending_inspection',
    business_date: '2026-12-10',
    recorded_at: '2026-12-10T10:00:00Z',
    actor_user_id: 'user-1',
    actor_source: 'user',
    command_execution_id: 'cmd-1',
    summary: 'Evento técnico',
    details: {},
    ...overrides,
  }
}

describe('domain/technicalEvents — regras puras da EST-03 (RF-03 / D-05 / CA-04)', () => {
  it('restringe elegibilidade do fluxo técnico às situações físicas não reservadas', () => {
    expect(isEligibleForTechnicalWorkflow('pending_inspection')).toBe(true)
    expect(isEligibleForTechnicalWorkflow('returned_for_inspection')).toBe(true)
    expect(isEligibleForTechnicalWorkflow('available')).toBe(true)
    expect(isEligibleForTechnicalWorkflow('in_maintenance')).toBe(true)

    expect(isEligibleForTechnicalWorkflow('reserved')).toBe(false)
    expect(isEligibleForTechnicalWorkflow('sold')).toBe(false)
    expect(isEligibleForTechnicalWorkflow('traded')).toBe(false)
    expect(isEligibleForTechnicalWorkflow('discarded')).toBe(false)
  })

  it('distingue ausência de custos diretos, zero declarado e custo positivo', () => {
    expect(describeDirectCosts(null, 0)).toEqual({
      value: 'Sem custos diretos',
      note: 'Nenhum gasto pré-venda registrado',
      tone: 'muted',
    })
    expect(describeDirectCosts(parseMoneyCents(0), 1)).toEqual({
      value: 'R$\u00A00,00',
      note: 'Zero declarado (1 registro)',
      tone: 'normal',
    })
    expect(describeDirectCosts(parseMoneyCents(5000), 1)).toEqual({
      value: 'R$\u00A050,00',
      note: '1 lançamento direto pré-venda',
      tone: 'normal',
    })
  })

  it('calcula custo total apenas com base completa de compra e mantém indisponível quando pendente ou desconhecida (CA-04/CA-14)', () => {
    expect(
      describeTotalUnitCost(
        'declared',
        parseMoneyCents(60000),
        parseMoneyCents(5000),
        parseMoneyCents(65000),
      ),
    ).toEqual({
      available: true,
      value: 'R$\u00A0650,00',
      note: 'Compra R$\u00A0600,00 + diretos R$\u00A050,00',
      tone: 'normal',
    })

    expect(
      describeTotalUnitCost('pending', null, parseMoneyCents(5000), null),
    ).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'Custo de aquisição pendente de alocação · custos diretos (R$\u00A050,00) registrados à parte',
      tone: 'attention',
    })

    expect(describeTotalUnitCost('unknown', null, null, null)).toEqual({
      available: false,
      value: 'Indisponível',
      note: 'Custo de aquisição desconhecido',
      tone: 'attention',
    })
  })

  it('valida custo direto opcional, duração e temperatura de testes', () => {
    expect(parseOptionalDirectCostInput('')).toEqual({ ok: true, value: null })
    expect(parseOptionalDirectCostInput('0,00')).toEqual({ ok: true, value: parseMoneyCents(0) })
    expect(parseOptionalDirectCostInput('50,00')).toEqual({ ok: true, value: parseMoneyCents(5000) })
    expect(parseOptionalDirectCostInput('-5,00').ok).toBe(false)

    expect(parseOptionalDurationMinutes('')).toEqual({ ok: true, value: null })
    expect(parseOptionalDurationMinutes('30')).toEqual({ ok: true, value: 30 })
    expect(parseOptionalDurationMinutes('12.5').ok).toBe(false)

    expect(parseOptionalTemperatureCelsius('')).toEqual({ ok: true, value: null })
    expect(parseOptionalTemperatureCelsius('71,5')).toEqual({ ok: true, value: 71.5 })
    expect(parseOptionalTemperatureCelsius('250').ok).toBe(false)
  })

  it('reconstrói avarias ligando reclassificação e resolução ao evento original sem apagá-lo', () => {
    const events: InventoryItemEventRecord[] = [
      makeEvent({
        id: 'evt-def-1',
        recorded_at: '2026-12-08T10:00:00Z',
        business_date: '2026-12-08',
        summary: 'Ruído no fan esquerdo',
        details: {
          kind: 'defect_reported',
          defect_category: 'functional',
          defect_severity: 'high',
          defect_description: 'Fan esquerdo raspando acima de 60%',
          pricing_impact: 'Desconto R$ 80',
        },
      }),
      makeEvent({
        id: 'evt-def-upd-1',
        event_type: 'adjustment_note',
        recorded_at: '2026-12-09T11:00:00Z',
        business_date: '2026-12-09',
        summary: 'Reclassificada após teste',
        details: {
          kind: 'defect_update',
          related_event_id: 'evt-def-1',
          resolution_action: 'reclassified',
          defect_category: 'aesthetic',
          defect_severity: 'low',
          resolution_note: 'Apenas vibração leve na carenagem',
        },
      }),
      makeEvent({
        id: 'evt-def-upd-2',
        event_type: 'adjustment_note',
        recorded_at: '2026-12-10T15:00:00Z',
        business_date: '2026-12-10',
        summary: 'Parafuso reapertado',
        details: {
          kind: 'defect_update',
          related_event_id: 'evt-def-1',
          resolution_action: 'resolved',
          resolution_note: 'Sem vibração após 30 min em bancada',
        },
      }),
    ]

    const defects = extractTrackedDefects(events)
    expect(defects).toHaveLength(1)
    expect(defects[0]).toMatchObject({
      eventId: 'evt-def-1',
      status: 'resolved',
      initialCategory: 'functional',
      initialSeverity: 'high',
      currentCategory: 'aesthetic',
      currentSeverity: 'low',
      pricingImpact: 'Desconto R$ 80',
    })
    expect(defects[0]?.updates).toHaveLength(2)
    expect(defects[0]?.updates[0]?.action).toBe('reclassified')
    expect(defects[0]?.updates[1]?.action).toBe('resolved')
  })
})

describe('domain/technicalEvents — custo e disponibilidade por ciclo (NEG-04)', () => {
  it('ciclo 1 mantém a descrição anterior de custo total', () => {
    const cycleOne = describeCycleUnitCost(
      'declared',
      1,
      parseMoneyCents(60000),
      parseMoneyCents(60000),
      parseMoneyCents(5000),
      parseMoneyCents(65000),
    )
    expect(cycleOne).toEqual(
      describeTotalUnitCost(
        'declared',
        parseMoneyCents(60000),
        parseMoneyCents(5000),
        parseMoneyCents(65000),
      ),
    )
  })

  it('ciclo 2 soma a base preservada da venda com os gastos do ciclo (650 + 40 = 690)', () => {
    const description = describeCycleUnitCost(
      'declared',
      2,
      parseMoneyCents(65000),
      parseMoneyCents(65000),
      parseMoneyCents(4000),
      parseMoneyCents(69000),
    )
    expect(description.available).toBe(true)
    expect(description.value).toContain('690,00')
    expect(description.note).toContain('650,00')
    expect(description.note).toContain('40,00')
  })

  it('ciclo 2 sem gastos novos preserva a base e com base desconhecida o total fica indisponível', () => {
    const withoutSpend = describeCycleUnitCost(
      'declared',
      2,
      parseMoneyCents(65000),
      parseMoneyCents(65000),
      null,
      parseMoneyCents(65000),
    )
    expect(withoutSpend.available).toBe(true)
    expect(withoutSpend.value).toContain('650,00')

    const zeroBase = describeCycleUnitCost(
      'declared',
      2,
      parseMoneyCents(0),
      parseMoneyCents(0),
      null,
      parseMoneyCents(0),
    )
    expect(zeroBase.available).toBe(true)
    expect(zeroBase.value).toContain('0,00')

    const unknown = describeCycleUnitCost('unknown', 2, null, null, parseMoneyCents(4000), null)
    expect(unknown).toMatchObject({ available: false, value: 'Indisponível', tone: 'attention' })
    expect(unknown.note).toContain('40,00')
  })

  it('exige avaliação aprovada para ficar disponível somente após devolução', () => {
    expect(requiresApprovedEvaluation(2, 'returned_for_inspection', 'available')).toBe(true)
    expect(requiresApprovedEvaluation(3, 'in_maintenance', 'available')).toBe(true)
    expect(requiresApprovedEvaluation(2, 'available', 'available')).toBe(false)
    expect(requiresApprovedEvaluation(2, 'returned_for_inspection', 'in_maintenance')).toBe(false)
    expect(requiresApprovedEvaluation(2, 'returned_for_inspection', null)).toBe(false)
    expect(requiresApprovedEvaluation(1, 'pending_inspection', 'available')).toBe(false)

    expect(isApprovedEvaluation('inspection', 'approved')).toBe(true)
    expect(isApprovedEvaluation('maintenance_complete', 'approved')).toBe(true)
    expect(isApprovedEvaluation('inspection', 'rejected')).toBe(false)
    expect(isApprovedEvaluation('inspection', null)).toBe(false)
    expect(isApprovedEvaluation('defect_reported', 'approved')).toBe(false)
    expect(isApprovedEvaluation('maintenance_start', 'approved')).toBe(false)
  })
})
