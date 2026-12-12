import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import type { InventoryItemEventRecord, ItemOperationalStatus } from '../../domain/contracts'
import type { InventoryCycleRecord, InventoryItemDetail, RecordDisposalResult } from '../../inventory/types'
import { inventoryRow } from '../sales/saleTestFixtures'
import {
  describeDisposalOutcome,
  initialDisposalDraft,
  operationFromInventoryError,
  prepareDisposal,
  toDisposalPieceView,
  toReturnedPieceView,
} from './inventoryAdjustmentAdapter'

const cents = (value: number) => parseMoneyCents(value)

function event(type: InventoryItemEventRecord['event_type'], recordedAt: string, summary = 'Resumo'): InventoryItemEventRecord {
  return {
    id: `ev-${type}-${recordedAt}`,
    company_id: 'comp-1',
    item_id: 'item-1',
    acquisition_id: null,
    event_type: type,
    previous_status: null,
    new_status: null,
    business_date: recordedAt.slice(0, 10),
    recorded_at: recordedAt,
    actor_user_id: null,
    actor_source: 'user',
    command_execution_id: null,
    summary,
    details: {},
  }
}

function cycle(patch: Partial<InventoryCycleRecord> = {}): InventoryCycleRecord {
  return {
    id: 'cyc-2',
    cycleNumber: 2,
    entryDate: '2026-12-01',
    originSaleId: 'sale-1',
    baseCostState: 'known',
    baseCostCents: cents(40000),
    baseAllocatedCostCents: cents(40000),
    baseDirectCostCents: cents(0),
    baseDirectCostEntryCount: 0,
    baseCostOrigin: 'sale_line',
    previousItemVersion: 5,
    actorUserId: 'user-1',
    recordedAt: '2026-12-01T10:00:00Z',
    ...patch,
  } as InventoryCycleRecord
}

interface DetailOptions {
  readonly status?: ItemOperationalStatus
  readonly total?: number | null
  readonly cycleBase?: number | null
  readonly cycleNumber?: number
  readonly events?: readonly InventoryItemEventRecord[]
  readonly cycles?: readonly InventoryCycleRecord[]
}

function detail(options: DetailOptions = {}): InventoryItemDetail {
  const base = inventoryRow('item-1', 'SKU-0001', 6, { cost: 60000 })
  const total = options.total === undefined ? 45000 : options.total
  const row = {
    ...base,
    item: { ...base.item, operational_status: options.status ?? 'returned_for_inspection', serial_number: 'SN-1' },
    cycleNumber: options.cycleNumber ?? 2,
    cycleEntryDate: '2026-12-01',
    cycleBaseCostCents: options.cycleBase === undefined ? cents(40000) : options.cycleBase === null ? null : cents(options.cycleBase),
    directCostCents: cents(5000),
    totalCostCents: total === null ? null : cents(total),
  } as InventoryItemDetail['row']
  return {
    row,
    origin: null,
    events: options.events ?? [],
    cycles: options.cycles ?? [cycle()],
    disposal: null,
    businessDate: '2026-12-11',
    timezone: 'America/Sao_Paulo',
  }
}

const baseDraft = { date: '2026-12-10', reasonCode: 'irreparable_defect', reasonNote: '' }

describe('toReturnedPieceView', () => {
  it('descreve a peça devolvida sem liberar a devolução ao estoque disponível', () => {
    const view = toReturnedPieceView(detail(), 'Venda de 20/11/2026 · Cliente')
    expect(view).toMatchObject({
      itemId: 'item-1',
      cycleNumber: 2,
      status: 'returned_for_inspection',
      returnedOn: '2026-12-01',
      originalSaleCode: 'Venda de 20/11/2026 · Cliente',
      version: 6,
      serial: 'SN-1',
      canReturnToAvailable: false,
    })
    expect(view.blockedReason).toContain('avaliação aprovada')
    expect(view.baseCostCents).toBe(40000)
    expect(view.cycleDirectCostCents).toBe(5000)
    expect(view.totalCostCents).toBe(45000)
  })

  it('custo desconhecido continua nulo, nunca zero', () => {
    const view = toReturnedPieceView(detail({ cycleBase: null, total: null }), 'Venda')
    expect(view.baseCostCents).toBeNull()
    expect(view.totalCostCents).toBeNull()
  })

  it('no ciclo 1 a base é o custo atribuído da unidade', () => {
    const view = toReturnedPieceView(detail({ cycleNumber: 1, cycles: [] }), 'Venda')
    expect(view.baseCostCents).toBe(60000)
  })

  it('sem eventos técnicos a avaliação não foi iniciada', () => {
    expect(toReturnedPieceView(detail(), 'Venda').inspection).toEqual({ status: 'not_started' })
  })

  it('usa o evento técnico mais recente do ciclo e ignora eventos anteriores à devolução', () => {
    const view = toReturnedPieceView(
      detail({
        events: [
          event('inspected', '2026-11-20T10:00:00Z', 'Inspeção do ciclo anterior'),
          event('maintenance_started', '2026-12-02T10:00:00Z', 'Limpeza iniciada'),
        ],
      }),
      'Venda',
    )
    expect(view.inspection).toEqual({ status: 'in_progress', summary: 'Limpeza iniciada', updatedAt: '2026-12-02T10:00:00Z' })

    const done = toReturnedPieceView(
      detail({ events: [event('maintenance_started', '2026-12-02T10:00:00Z'), event('inspected', '2026-12-03T10:00:00Z', 'Teste de bancada ok')] }),
      'Venda',
    )
    expect(done.inspection).toMatchObject({ status: 'completed', summary: 'Teste de bancada ok' })

    const onlyOld = toReturnedPieceView(detail({ events: [event('inspected', '2026-11-20T10:00:00Z')] }), 'Venda')
    expect(onlyOld.inspection).toEqual({ status: 'not_started' })
  })
})

describe('toDisposalPieceView', () => {
  it('mostra o custo do ciclo quando apurado', () => {
    const view = toDisposalPieceView(detail())
    expect(view).toMatchObject({ itemId: 'item-1', cycleNumber: 2, version: 6, cycleEntryDate: '2026-12-01', remainingCostCents: 45000 })
    expect(view.costNote).toBeUndefined()
  })

  it('custo não apurado vira nota explícita, não zero', () => {
    const view = toDisposalPieceView(detail({ total: null }))
    expect(view.remainingCostCents).toBeNull()
    expect(view.costNote).toBe('Custo do ciclo não apurado')
  })

  it('custo zero confirmado continua zero', () => {
    expect(toDisposalPieceView(detail({ total: 0 })).remainingCostCents).toBe(0)
  })
})

describe('prepareDisposal', () => {
  const run = (options: DetailOptions, draft = baseDraft) =>
    prepareDisposal({ companyId: 'comp-1', detail: detail(options), draft, newKey: () => 'key-1' })

  it('monta a revisão e o comando com a versão e o custo conhecidos', () => {
    const { review, input } = run({})
    expect(review.blockers).toEqual([])
    expect(review.warnings).toEqual([])
    expect(review.coverage).toBe('complete')
    expect(review.remainingCostCents).toBe(45000)
    expect(review.baseVersion).toBe(6)
    expect(review.forDraft).toBe(baseDraft)
    expect(review.effects).toHaveLength(1)
    expect(review.effects[0]).toMatchObject({ kind: 'disposal_loss', amountCents: 45000, cashMovement: 'none', competenceMonth: '2026-12' })
    expect(input).toEqual({
      companyId: 'comp-1',
      idempotencyKey: 'key-1',
      itemId: 'item-1',
      expectedVersion: 6,
      disposalDate: '2026-12-10',
      reasonCode: 'irreparable_defect',
      reasonNote: null,
    })
  })

  it('custo desconhecido mantém a perda sem valor, com aviso e cobertura parcial', () => {
    const { review, input } = run({ total: null })
    expect(input).not.toBeNull()
    expect(review.coverage).toBe('partial')
    expect(review.effects[0]!.amountCents).toBeNull()
    expect(review.effects[0]!.note).toContain('nunca R$ 0,00')
    expect(review.facts.find((fact) => fact.key === 'loss')).toMatchObject({ cents: null, emptyLabel: 'Perda sem valor apurado' })
    expect(review.warnings[0]).toContain('cobertura parcial')
  })

  it('custo zero confirmado é uma perda de zero com cobertura completa', () => {
    const { review } = run({ total: 0 })
    expect(review.coverage).toBe('complete')
    expect(review.effects[0]!.amountCents).toBe(0)
    expect(review.warnings).toEqual([])
  })

  it('aparar a observação e exigir descrição no motivo "outro"', () => {
    const ok = run({}, { ...baseDraft, reasonCode: 'other', reasonNote: '  Peça quebrou na bancada  ' })
    expect(ok.input?.reasonNote).toBe('Peça quebrou na bancada')
    const missing = run({}, { ...baseDraft, reasonCode: 'other', reasonNote: '   ' })
    expect(missing.input).toBeNull()
    expect(missing.review.blockers[0]).toContain('Descreva o motivo')
  })

  it.each([
    ['sem motivo', { ...baseDraft, reasonCode: '' }, 'Escolha o motivo'],
    ['data no futuro', { ...baseDraft, date: '2026-12-12' }, 'futuro'],
    ['data anterior à entrada do ciclo', { ...baseDraft, date: '2026-11-30' }, ''],
    ['data inválida', { ...baseDraft, date: '' }, 'Informe a data'],
  ])('bloqueia %s sem gerar comando', (_name, draft, text) => {
    const { review, input } = run({}, draft)
    expect(input).toBeNull()
    expect(review.blockers).toHaveLength(1)
    expect(review.blockers[0]).toContain(text)
    expect(review.facts).toEqual([])
    expect(review.baseVersion).toBe(6)
  })

  it.each<ItemOperationalStatus>(['sold', 'discarded'])('bloqueia peça no estado %s', (status) => {
    const { review, input } = run({ status })
    expect(input).toBeNull()
    expect(review.blockers[0]).toContain('não pode ser descartada')
  })

  it('gera a chave de idempotência por revisão quando não é injetada', () => {
    const first = prepareDisposal({ companyId: 'comp-1', detail: detail(), draft: baseDraft }).input
    const second = prepareDisposal({ companyId: 'comp-1', detail: detail(), draft: baseDraft }).input
    expect(first?.idempotencyKey).toBeTruthy()
    expect(first?.idempotencyKey).not.toBe(second?.idempotencyKey)
  })
})

describe('initialDisposalDraft', () => {
  it('começa na data de negócio, sem motivo escolhido', () => {
    expect(initialDisposalDraft('2026-12-11')).toEqual({ date: '2026-12-11', reasonCode: '', reasonNote: '' })
  })
})

describe('describeDisposalOutcome', () => {
  const result = (patch: Partial<RecordDisposalResult> = {}): RecordDisposalResult => ({
    replayed: false,
    executionId: 'exec-1',
    itemId: 'item-1',
    sku: 'SKU-0001',
    cycleNumber: 2,
    eventId: 'ev-1',
    disposalId: 'disp-1',
    disposalDate: '2026-12-10',
    competenceYear: 2026,
    competenceMonth: 12,
    reasonCode: 'irreparable_defect',
    reasonNote: null,
    previousStatus: 'returned_for_inspection',
    newStatus: 'discarded',
    previousVersion: 6,
    version: 7,
    costState: 'known',
    baseCostCents: cents(40000),
    directCostCents: cents(5000),
    directCostEntryCount: 1,
    managementLossCents: cents(45000),
    lossState: 'recognized',
    cashMovementCents: 0,
    recordedAt: '2026-12-10T12:00:00Z',
    ...patch,
  })

  it('informa data, motivo e perda reconhecida', () => {
    const text = describeDisposalOutcome(result(), false)
    expect(text).toContain('Descarte registrado em 10/12/2026')
    expect(text).toMatch(/R\$\s450,00/)
  })

  it('distingue a recuperação sem duplicação', () => {
    expect(describeDisposalOutcome(result({ replayed: true }), true)).toContain('recuperado sem duplicação')
  })

  it('perda indisponível não vira zero', () => {
    const text = describeDisposalOutcome(result({ costState: 'unknown', baseCostCents: null, managementLossCents: null, lossState: 'unavailable' }), false)
    expect(text).not.toMatch(/R\$\s0,00/)
  })
})

describe('operationFromInventoryError', () => {
  it('mapeia conflito, resultado incerto e falha definitiva', () => {
    expect(operationFromInventoryError('version_conflict', 'x')).toEqual({ status: 'version_conflict' })
    expect(operationFromInventoryError('network', 'x')).toEqual({ status: 'uncertain' })
    expect(operationFromInventoryError('unknown', 'x')).toEqual({ status: 'uncertain' })
    expect(operationFromInventoryError('forbidden', 'Sem acesso.')).toEqual({ status: 'failed', message: 'Sem acesso.' })
  })
})
