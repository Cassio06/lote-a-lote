import { describe, expect, it } from 'vitest'
import { parseMoneyCents, type ItemOperationalStatus } from '../domain/contracts'
import type { InventoryListItem } from '../inventory/types'
import {
  aggregateMonetaryCoverage,
  alertCandidateFromInventoryListItem,
  classifyAgingBand,
  evaluateCycleAge,
  evaluateStockAgingAlerts,
  formatStockAlertDeduplicationKey,
  markStockAlertRead,
  monetaryCoverageFromTotals,
  resolveCategoryAgingPolicy,
  resolveStockAlertManually,
  snoozeStockAlert,
  validateAgingThresholds,
} from './domain'
import {
  ALT01_DELIVERY_CAPABILITIES,
  DEFAULT_AGING_THRESHOLDS,
  StockAlertValidationError,
  type CategoryAgingPolicy,
  type StockAgingAlertCandidate,
  type StockAlertRecord,
} from './types'

const COMPANY = 'comp-1'
const SP = 'America/Sao_Paulo'

/** 2026-12-12 12:00 em São Paulo (15:00Z), longe de qualquer virada de dia. */
const NOON_SP = new Date('2026-12-12T15:00:00Z')

function daysBefore(businessDate: string, days: number): string {
  const [y, m, d] = businessDate.split('-').map(Number)
  const date = new Date(Date.UTC(y!, m! - 1, d!))
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

const TODAY = '2026-12-12'

function candidate(overrides: Partial<StockAgingAlertCandidate> = {}): StockAgingAlertCandidate {
  return {
    companyId: COMPANY,
    itemId: 'item-1',
    sku: 'GPU-0001',
    title: 'RTX 3060 12 GB',
    category: 'GPU',
    condition: 'used',
    operationalStatus: 'available',
    cycleNumber: 1,
    cycleEntryDate: daysBefore(TODAY, 10),
    cycleExitDate: null,
    currencyCode: 'BRL',
    costState: 'declared',
    totalCostCents: parseMoneyCents(100_000),
    listedPriceCents: parseMoneyCents(150_000),
    ...overrides,
  }
}

function aged(days: number, overrides: Partial<StockAgingAlertCandidate> = {}) {
  return candidate({ cycleEntryDate: daysBefore(TODAY, days), ...overrides })
}

function evaluate(
  candidates: readonly StockAgingAlertCandidate[],
  existingAlerts: readonly StockAlertRecord[] = [],
  extra: { now?: Date; timezone?: string | null; categoryPolicies?: readonly CategoryAgingPolicy[] } = {},
) {
  return evaluateStockAgingAlerts({
    companyId: COMPANY,
    timezone: extra.timezone ?? SP,
    now: extra.now ?? NOON_SP,
    candidates,
    existingAlerts,
    categoryPolicies: extra.categoryPolicies,
  })
}

describe('ALT-01 — contrato e constantes', () => {
  it('registra v1 sem rotina de segundo plano nem push', () => {
    expect(ALT01_DELIVERY_CAPABILITIES.triggerMode).toBe('app_open_and_on_demand')
    expect(ALT01_DELIVERY_CAPABILITIES.backgroundSchedulerStatus).toBe('out_of_checkpoint')
    expect(ALT01_DELIVERY_CAPABILITIES.externalPushNotificationsStatus).toBe('out_of_checkpoint_p1_d15')
    expect(ALT01_DELIVERY_CAPABILITIES.durableDeduplicationTuple).toEqual([
      'companyId',
      'itemId',
      'cycleNumber',
      'band',
    ])
    expect(ALT01_DELIVERY_CAPABILITIES.bi02RankingsCoupling).toBe('independent_track')
  })

  it('chave de deduplicação inclui empresa, unidade, ciclo e faixa', () => {
    expect(
      formatStockAlertDeduplicationKey({
        companyId: 'c',
        itemId: 'i',
        cycleNumber: 2,
        band: 'stalled',
      }),
    ).toBe('c:i:c2:stalled')
    expect(() =>
      formatStockAlertDeduplicationKey({ companyId: 'c', itemId: 'i', cycleNumber: 0, band: 'critical' }),
    ).toThrow(StockAlertValidationError)
  })
})

describe('ALT-01 — faixas padrão e limites por categoria (RF-09, D-08, CA-13)', () => {
  it.each([
    [0, 'healthy'],
    [15, 'healthy'],
    [16, 'attention'],
    [30, 'attention'],
    [31, 'stalled'],
    [45, 'stalled'],
    [46, 'critical'],
    [400, 'critical'],
  ] as const)('classifica %i dias como %s', (days, band) => {
    expect(classifyAgingBand(days)).toBe(band)
  })

  it('não força idade indisponível ou negativa para saudável', () => {
    expect(classifyAgingBand(null)).toBeNull()
    expect(classifyAgingBand(-1)).toBeNull()
    expect(classifyAgingBand(10.5)).toBeNull()
  })

  it('fronteira 15/16: 15 dias sem aviso, 16 dias gera atenção', () => {
    const at15 = evaluate([aged(15)])
    expect(at15.createdAlerts).toHaveLength(0)
    expect(at15.unitEvaluations[0]!.band).toBe('healthy')
    expect(at15.unitEvaluations[0]!.disposition).toBe('healthy')

    const at16 = evaluate([aged(16)])
    expect(at16.createdAlerts.map((alert) => alert.band)).toEqual(['attention'])
    expect(at16.createdAlerts[0]!.triggeredAgeDays).toBe(16)
  })

  it('fronteira 30/31: 30 dias segue em atenção, 31 dias vira parado', () => {
    expect(evaluate([aged(30)]).createdAlerts.map((alert) => alert.band)).toEqual(['attention'])
    expect(evaluate([aged(31)]).createdAlerts.map((alert) => alert.band)).toEqual(['stalled'])
  })

  it('fronteira 45/46: 45 dias segue parado, 46 dias vira crítico', () => {
    expect(evaluate([aged(45)]).createdAlerts.map((alert) => alert.band)).toEqual(['stalled'])
    expect(evaluate([aged(46)]).createdAlerts.map((alert) => alert.band)).toEqual(['critical'])
  })

  it('aplica limites crescentes configurados por categoria sem afetar as demais', () => {
    const policies: CategoryAgingPolicy[] = [
      {
        category: 'Monitores',
        thresholds: { attentionMinDays: 30, stalledMinDays: 60, criticalMinDays: 90 },
        alertOnReserved: false,
        alertOnInMaintenance: false,
      },
    ]
    const result = evaluate(
      [
        aged(40, { itemId: 'mon-1', category: ' monitores ' }),
        aged(40, { itemId: 'gpu-1', category: 'GPU' }),
      ],
      [],
      { categoryPolicies: policies },
    )
    const byItem = new Map(result.unitEvaluations.map((unit) => [unit.itemId, unit]))
    expect(byItem.get('mon-1')!.band).toBe('attention')
    expect(byItem.get('mon-1')!.policy.policySource).toBe('category')
    expect(byItem.get('gpu-1')!.band).toBe('stalled')
    expect(byItem.get('gpu-1')!.policy.policySource).toBe('default')
    expect(result.createdAlerts.find((alert) => alert.itemId === 'mon-1')!.policySnapshot.thresholds).toEqual({
      attentionMinDays: 30,
      stalledMinDays: 60,
      criticalMinDays: 90,
    })
  })

  it('rejeita limites não crescentes, fracionários ou fora do intervalo', () => {
    expect(() => validateAgingThresholds({ attentionMinDays: 16, stalledMinDays: 16, criticalMinDays: 46 })).toThrow(
      StockAlertValidationError,
    )
    expect(() => validateAgingThresholds({ attentionMinDays: 0, stalledMinDays: 31, criticalMinDays: 46 })).toThrow(
      StockAlertValidationError,
    )
    expect(() => validateAgingThresholds({ attentionMinDays: 16.5, stalledMinDays: 31, criticalMinDays: 46 })).toThrow(
      StockAlertValidationError,
    )
    expect(validateAgingThresholds(DEFAULT_AGING_THRESHOLDS)).toEqual(DEFAULT_AGING_THRESHOLDS)
    expect(() =>
      resolveCategoryAgingPolicy('GPU', [
        { category: 'GPU', thresholds: DEFAULT_AGING_THRESHOLDS, alertOnReserved: false, alertOnInMaintenance: false },
        { category: ' gpu ', thresholds: DEFAULT_AGING_THRESHOLDS, alertOnReserved: false, alertOnInMaintenance: false },
      ]),
    ).toThrow(/duplicada/i)
  })
})

describe('ALT-01 — idade por ciclo, data inválida/futura e fuso (CA-14)', () => {
  it.each([
    [null, 'no_entry_date'],
    ['', 'no_entry_date'],
    ['not-a-date', 'invalid_entry_date'],
    ['2026-02-30', 'invalid_entry_date'],
    ['12/12/2026', 'invalid_entry_date'],
    ['2026-12-13', 'future_entry_date'],
  ] as const)('entrada %j sinaliza idade indisponível (%s) e não gera aviso', (entry, state) => {
    const result = evaluate([candidate({ cycleEntryDate: entry })])
    const unit = result.unitEvaluations[0]!
    expect(unit.age.ageState).toBe(state)
    expect(unit.age.ageDays).toBeNull()
    expect(unit.age.isAvailable).toBe(false)
    expect(unit.age.unavailableReason).not.toBeNull()
    expect(unit.band).toBeNull()
    expect(unit.disposition).toBe('age_unavailable')
    expect(result.createdAlerts).toHaveLength(0)
    expect(result.report.unavailableAge.itemCount).toBe(1)
    expect(result.report.unavailableAge.countsByReason[state]).toBe(1)
    // Unidade continua no estoque físico, sem entrar em nenhuma faixa.
    expect(result.report.allPhysical.itemCount).toBe(1)
    expect(result.report.byBand.every((row) => row.itemCount === 0)).toBe(true)
  })

  it('saída futura, anterior à entrada ou sem data sinaliza indisponível', () => {
    const base = { operationalStatus: 'sold' as ItemOperationalStatus, cycleNumber: 1, businessDate: TODAY }
    expect(evaluateCycleAge({ ...base, cycleEntryDate: '2026-11-01', cycleExitDate: '2026-12-20' }).ageState).toBe(
      'future_exit_date',
    )
    expect(evaluateCycleAge({ ...base, cycleEntryDate: '2026-11-10', cycleExitDate: '2026-11-01' }).ageState).toBe(
      'invalid_exit_date',
    )
    expect(evaluateCycleAge({ ...base, cycleEntryDate: '2026-11-10', cycleExitDate: null }).ageState).toBe(
      'exit_not_recorded',
    )
    const valid = evaluateCycleAge({ ...base, cycleEntryDate: '2026-11-01', cycleExitDate: '2026-11-21' })
    expect(valid.ageState).toBe('known')
    expect(valid.ageDays).toBe(20)
  })

  it('usa o dia de negócio do fuso da empresa e não o dia UTC', () => {
    // 02:30Z de 12/12 ainda é 23:30 de 11/12 em São Paulo.
    const lateNight = new Date('2026-12-12T02:30:00Z')
    const entry = '2026-11-26' // 15 dias até 11/12 e 16 dias até 12/12.
    const inSaoPaulo = evaluate([candidate({ cycleEntryDate: entry })], [], { now: lateNight, timezone: SP })
    expect(inSaoPaulo.businessDate).toBe('2026-12-11')
    expect(inSaoPaulo.unitEvaluations[0]!.age.ageDays).toBe(15)
    expect(inSaoPaulo.createdAlerts).toHaveLength(0)

    const inUtc = evaluate([candidate({ cycleEntryDate: entry })], [], { now: lateNight, timezone: 'UTC' })
    expect(inUtc.businessDate).toBe('2026-12-12')
    expect(inUtc.unitEvaluations[0]!.age.ageDays).toBe(16)
    expect(inUtc.createdAlerts.map((alert) => alert.band)).toEqual(['attention'])
  })

  it('fuso ausente ou inválido cai em America/Sao_Paulo', () => {
    expect(evaluate([aged(1)], [], { timezone: 'Marte/Olympus' }).timezone).toBe(SP)
    expect(evaluate([aged(1)], [], { timezone: null }).timezone).toBe(SP)
  })

  it('cada ciclo usa a data de entrada do próprio ciclo, não a da primeira aquisição', () => {
    const result = evaluate([aged(5, { cycleNumber: 2 })])
    expect(result.unitEvaluations[0]!.age.ageDays).toBe(5)
    expect(result.createdAlerts).toHaveLength(0)
  })
})

describe('ALT-01 — deduplicação, repetição e ausência longa', () => {
  it('verificação repetida no mesmo dia não duplica nem altera avisos', () => {
    const first = evaluate([aged(31)])
    expect(first.createdAlerts).toHaveLength(1)
    const second = evaluate([aged(31)], first.alerts)
    expect(second.createdAlerts).toHaveLength(0)
    expect(second.alerts).toEqual(first.alerts)
    expect(second.unitEvaluations[0]!.disposition).toBe('alert_active_deduplicated')
    expect(second.unitEvaluations[0]!.activeAlertId).toBe(first.alerts[0]!.id)
    const third = evaluate([aged(31)], second.alerts)
    expect(third.alerts).toEqual(first.alerts)
  })

  it('preserva a chave única empresa/unidade/ciclo/faixa e rejeita duplicata na entrada', () => {
    const first = evaluate([aged(31)])
    const alert = first.alerts[0]!
    expect(alert.deduplicationKey).toBe(`${COMPANY}:item-1:c1:stalled`)
    expect(() => evaluate([aged(31)], [alert, { ...alert, id: 'outro-id' }])).toThrow(StockAlertValidationError)
    expect(() => evaluate([aged(31)], [{ ...alert, deduplicationKey: 'adulterada' }])).toThrow(
      StockAlertValidationError,
    )
  })

  it('ausência longa destaca somente a faixa atual, sem sequência retroativa', () => {
    const result = evaluate([aged(60)])
    expect(result.createdAlerts).toHaveLength(1)
    const alert = result.createdAlerts[0]!
    expect(alert.band).toBe('critical')
    expect(alert.triggeredAgeDays).toBe(60)
    expect(alert.skippedLowerBands).toEqual(['attention', 'stalled'])
    expect(result.alerts.filter((a) => a.band !== 'critical')).toHaveLength(0)
  })

  it('escalada de faixa no mesmo ciclo substitui o aviso aberto de faixa inferior e mantém o histórico', () => {
    const atAttention = evaluate([aged(20)])
    const escalated = evaluate([aged(31)], atAttention.alerts)
    expect(escalated.alerts).toHaveLength(2)
    const attention = escalated.alerts.find((a) => a.band === 'attention')!
    const stalled = escalated.alerts.find((a) => a.band === 'stalled')!
    expect(attention.status).toBe('resolved')
    expect(attention.resolutionReason).toBe('superseded_by_higher_band')
    expect(stalled.status).toBe('unread')
    expect(stalled.skippedLowerBands).toEqual([])
    expect(escalated.actionableAlerts.map((a) => a.band)).toEqual(['stalled'])
  })

  it('aviso resolvido na faixa não é recriado na mesma faixa e ciclo', () => {
    const created = evaluate([aged(31)])
    const resolved = resolveStockAlertManually(created.alerts[0]!, {
      businessDate: TODAY,
      actedAt: NOON_SP.toISOString(),
      note: 'Preço revisado',
    })
    if (!resolved.ok) throw new Error('resolução esperada')
    const again = evaluate([aged(32)], [resolved.alert])
    expect(again.createdAlerts).toHaveLength(0)
    expect(again.unitEvaluations[0]!.disposition).toBe('alert_already_resolved_in_cycle')
    expect(again.actionableAlerts).toHaveLength(0)
    expect(again.alerts[0]!.resolutionNote).toBe('Preço revisado')
  })

  it('troca de ciclo encerra o aviso do ciclo anterior e recomeça a avaliação', () => {
    const cycle1 = evaluate([aged(50, { cycleNumber: 1 })])
    expect(cycle1.createdAlerts[0]!.band).toBe('critical')

    // Unidade devolvida (NEG-04): ciclo 2 entrou há 3 dias.
    const cycle2Young = evaluate([aged(3, { cycleNumber: 2 })], cycle1.alerts)
    const oldAlert = cycle2Young.alerts.find((a) => a.cycleNumber === 1)!
    expect(oldAlert.status).toBe('resolved')
    expect(oldAlert.resolutionReason).toBe('superseded_by_new_cycle')
    expect(cycle2Young.createdAlerts).toHaveLength(0)
    expect(cycle2Young.unitEvaluations[0]!.band).toBe('healthy')
    expect(cycle2Young.actionableAlerts).toHaveLength(0)

    // Mesmo ciclo 2 envelhecendo: cria novo aviso crítico com chave própria; ciclo 1 permanece no histórico.
    const cycle2Old = evaluate([aged(47, { cycleNumber: 2 })], cycle2Young.alerts)
    expect(cycle2Old.createdAlerts).toHaveLength(1)
    expect(cycle2Old.createdAlerts[0]!.deduplicationKey).toBe(`${COMPANY}:item-1:c2:critical`)
    expect(cycle2Old.alerts).toHaveLength(2)
  })
})

describe('ALT-01 — leitura, adiamento e resolução preservam histórico', () => {
  it('leitura marca lido sem perder o histórico e é idempotente', () => {
    const created = evaluate([aged(31)]).alerts[0]!
    const read = markStockAlertRead(created, '2026-12-12T15:05:00Z')
    if (!read.ok) throw new Error('leitura esperada')
    expect(read.alert.status).toBe('read')
    expect(read.alert.readAt).toBe('2026-12-12T15:05:00Z')
    expect(read.alert.triggeredAgeDays).toBe(created.triggeredAgeDays)
    const again = markStockAlertRead(read.alert, '2026-12-12T16:00:00Z')
    expect(again.ok && again.changed).toBe(false)
  })

  it('adiamento exige data futura em janela limitada; aviso adiado fica fora do acionável e é deduplicado', () => {
    const created = evaluate([aged(31)]).alerts[0]!
    const ctx = { businessDate: TODAY, actedAt: NOON_SP.toISOString() }
    for (const bad of ['2026-12-12', '2026-12-01', 'xx', '2030-01-01']) {
      expect(snoozeStockAlert(created, { ...ctx, snoozedUntilBusinessDate: bad }).ok).toBe(false)
    }
    const snoozed = snoozeStockAlert(created, { ...ctx, snoozedUntilBusinessDate: '2026-12-15' })
    if (!snoozed.ok) throw new Error('adiamento esperado')
    expect(snoozed.alert.snoozeCount).toBe(1)

    const stillSnoozed = evaluate([aged(31)], [snoozed.alert])
    expect(stillSnoozed.createdAlerts).toHaveLength(0)
    expect(stillSnoozed.actionableAlerts).toHaveLength(0)
    expect(stillSnoozed.unitEvaluations[0]!.disposition).toBe('alert_snoozed_deduplicated')

    // Três dias depois, o adiamento vence e o mesmo aviso reabre, sem criar duplicata.
    const later = evaluateStockAgingAlerts({
      companyId: COMPANY,
      timezone: SP,
      now: new Date('2026-12-15T15:00:00Z'),
      candidates: [candidate({ cycleEntryDate: daysBefore(TODAY, 31) })],
      existingAlerts: [snoozed.alert],
    })
    expect(later.reopenedAlerts).toHaveLength(1)
    expect(later.alerts).toHaveLength(1)
    expect(later.alerts[0]!.status).toBe('unread')
    expect(later.alerts[0]!.snoozeCount).toBe(1)
    expect(later.actionableAlerts).toHaveLength(1)
  })

  it.each([
    ['sold', 'sold'],
    ['traded', 'traded_out'],
    ['discarded', 'discarded'],
  ] as const)('saída por %s resolve avisos ativos, inclusive lidos e adiados', (status, reason) => {
    const created = evaluate([aged(31)]).alerts[0]!
    const read = markStockAlertRead(created, '2026-12-12T15:05:00Z')
    if (!read.ok) throw new Error('leitura esperada')
    const snoozed = snoozeStockAlert(read.alert, {
      businessDate: TODAY,
      snoozedUntilBusinessDate: '2026-12-20',
      actedAt: '2026-12-12T15:06:00Z',
    })
    if (!snoozed.ok) throw new Error('adiamento esperado')

    const exited = evaluate(
      [
        aged(31, {
          operationalStatus: status,
          cycleExitDate: TODAY,
        }),
      ],
      [snoozed.alert],
    )
    expect(exited.resolvedAlerts).toHaveLength(1)
    const resolved = exited.alerts[0]!
    expect(resolved.status).toBe('resolved')
    expect(resolved.resolutionReason).toBe(reason)
    expect(resolved.resolvedBusinessDate).toBe(TODAY)
    // Histórico de leitura e adiamento preservado.
    expect(resolved.readAt).toBe('2026-12-12T15:05:00Z')
    expect(resolved.snoozeCount).toBe(1)
    expect(exited.actionableAlerts).toHaveLength(0)
    expect(exited.unitEvaluations[0]!.disposition).toBe('exited_resolved')
    // Saída não entra no estoque físico.
    expect(exited.report.allPhysical.itemCount).toBe(0)
  })

  it('resolução manual valida a observação e não reabre alerta resolvido', () => {
    const created = evaluate([aged(31)]).alerts[0]!
    const tooLong = resolveStockAlertManually(created, {
      businessDate: TODAY,
      actedAt: NOON_SP.toISOString(),
      note: 'x'.repeat(241),
    })
    expect(tooLong.ok).toBe(false)
    const ok = resolveStockAlertManually(created, { businessDate: TODAY, actedAt: NOON_SP.toISOString() })
    if (!ok.ok) throw new Error('resolução esperada')
    expect(ok.alert.resolutionReason).toBe('manual')
    expect(resolveStockAlertManually(ok.alert, { businessDate: TODAY, actedAt: NOON_SP.toISOString() }).ok).toBe(false)
    expect(markStockAlertRead(ok.alert, NOON_SP.toISOString()).ok).toBe(false)
  })
})

describe('ALT-01 — reservadas e em manutenção (D-08)', () => {
  it.each(['reserved', 'in_maintenance'] as const)(
    '%s permanece no estoque físico e na idade, mas suspende novos avisos por padrão',
    (status) => {
      const result = evaluate([aged(50, { operationalStatus: status })])
      const unit = result.unitEvaluations[0]!
      expect(unit.disposition).toBe('suspended_by_status')
      expect(unit.eligibility).toBe(status === 'reserved' ? 'suspended_reserved' : 'suspended_in_maintenance')
      // Idade e faixa continuam apuradas para o relatório físico.
      expect(unit.age.ageDays).toBe(50)
      expect(unit.band).toBe('critical')
      expect(result.createdAlerts).toHaveLength(0)
      expect(result.report.allPhysical.itemCount).toBe(1)
      expect(result.report.criticalOnly.itemCount).toBe(1)
      expect(result.report.suspendedByStatus.itemCount).toBe(1)
      expect(result.report.allPhysical.countsByStatus[status]).toBe(1)
    },
  )

  it('política da categoria pode habilitar reservadas e manutenção', () => {
    const policies: CategoryAgingPolicy[] = [
      { category: 'GPU', thresholds: DEFAULT_AGING_THRESHOLDS, alertOnReserved: true, alertOnInMaintenance: false },
    ]
    const result = evaluate(
      [
        aged(31, { itemId: 'r', operationalStatus: 'reserved' }),
        aged(31, { itemId: 'm', operationalStatus: 'in_maintenance' }),
      ],
      [],
      { categoryPolicies: policies },
    )
    expect(result.createdAlerts.map((alert) => alert.itemId)).toEqual(['r'])
    expect(result.report.suspendedByStatus.itemCount).toBe(1)
  })

  it('ao voltar a disponível reavalia a faixa atual e respeita a deduplicação', () => {
    // Atenção criada enquanto disponível; reserva suspende; ao voltar, a faixa atual já é crítica.
    const initial = evaluate([aged(20)])
    expect(initial.alerts.map((a) => a.band)).toEqual(['attention'])

    const reservedLater = evaluate([aged(50, { operationalStatus: 'reserved' })], initial.alerts)
    expect(reservedLater.createdAlerts).toHaveLength(0)
    expect(reservedLater.alerts).toEqual(initial.alerts) // histórico intacto
    expect(reservedLater.unitEvaluations[0]!.suspendedExistingAlertIds).toEqual([initial.alerts[0]!.id])
    expect(reservedLater.actionableAlerts).toHaveLength(0)

    const backAvailable = evaluate([aged(51)], reservedLater.alerts)
    expect(backAvailable.createdAlerts.map((a) => a.band)).toEqual(['critical'])
    expect(backAvailable.createdAlerts[0]!.skippedLowerBands).toEqual(['stalled'])
    expect(backAvailable.alerts.find((a) => a.band === 'attention')!.resolutionReason).toBe(
      'superseded_by_higher_band',
    )

    // Nova passagem não cria duplicata.
    const repeated = evaluate([aged(51)], backAvailable.alerts)
    expect(repeated.createdAlerts).toHaveLength(0)
    expect(repeated.alerts).toEqual(backAvailable.alerts)
  })

  it('aviso existente na mesma faixa volta a ser acionável sem duplicar', () => {
    const initial = evaluate([aged(32)])
    const reserved = evaluate([aged(33, { operationalStatus: 'reserved' })], initial.alerts)
    expect(reserved.actionableAlerts).toHaveLength(0)
    const back = evaluate([aged(34)], reserved.alerts)
    expect(back.createdAlerts).toHaveLength(0)
    expect(back.actionableAlerts.map((a) => a.id)).toEqual([initial.alerts[0]!.id])
    expect(back.unitEvaluations[0]!.disposition).toBe('alert_active_deduplicated')
  })
})

describe('ALT-01 — custo nulo versus zero, preço anunciado e capital estimado (CA-14)', () => {
  it('custo zero declarado é conhecido; custo ausente fica desconhecido sem virar zero', () => {
    const result = evaluate([
      aged(40, { itemId: 'zero', totalCostCents: parseMoneyCents(0) }),
      aged(40, { itemId: 'null', costState: 'unknown', totalCostCents: null }),
      aged(40, { itemId: 'pending', costState: 'pending', totalCostCents: null }),
    ])
    const byItem = new Map(result.unitEvaluations.map((unit) => [unit.itemId, unit]))
    expect(byItem.get('zero')!.costBasisState).toBe('declared_zero')
    expect(byItem.get('zero')!.knownCostCents).toBe(0)
    expect(byItem.get('null')!.costBasisState).toBe('unknown')
    expect(byItem.get('null')!.knownCostCents).toBeNull()
    expect(byItem.get('pending')!.knownCostCents).toBeNull()
    // A peça é contada e o aviso é criado mesmo sem custo.
    expect(result.createdAlerts).toHaveLength(3)
    const cost = result.report.stalledOrCritical.costCapital
    expect(result.report.stalledOrCritical.itemCount).toBe(3)
    expect(cost.knownItemCount).toBe(1)
    expect(cost.unknownItemCount).toBe(2)
    expect(cost.declaredZeroItemCount).toBe(1)
    expect(cost.coverageStatus).toBe('partial')
    expect(cost.completeTotalCents).toBeNull()
    expect(cost.knownSubtotalCents).toBe(0n)
  })

  it('rejeita estados de custo contraditórios em vez de inventar valor', () => {
    expect(() => evaluate([aged(40, { costState: 'declared', totalCostCents: null })])).toThrow(
      StockAlertValidationError,
    )
    expect(() => evaluate([aged(40, { costState: 'pending', totalCostCents: parseMoneyCents(10) })])).toThrow(
      StockAlertValidationError,
    )
  })

  it('separa capital a custo do valor estimado de venda, cada um com a própria cobertura', () => {
    const result = evaluate([
      aged(40, { itemId: 'a', totalCostCents: parseMoneyCents(100_000), listedPriceCents: parseMoneyCents(150_000) }),
      aged(50, { itemId: 'b', totalCostCents: parseMoneyCents(20_000), listedPriceCents: null }),
      aged(20, { itemId: 'c', totalCostCents: parseMoneyCents(5_000), listedPriceCents: parseMoneyCents(9_000) }),
    ])
    const parado = result.report.stalledOrCritical
    expect(parado.itemCount).toBe(2)
    expect(parado.costCapital.coverageStatus).toBe('complete')
    expect(parado.costCapital.completeTotalCents).toBe(120_000n)
    expect(parado.estimatedSaleValue.coverageStatus).toBe('partial')
    expect(parado.estimatedSaleValue.completeTotalCents).toBeNull()
    expect(parado.estimatedSaleValue.knownSubtotalCents).toBe(150_000n)
    expect(parado.estimatedSaleValue.coverageBasisPoints).toBe(5000)

    const attention = result.report.byBand.find((row) => row.band === 'attention')!
    expect(attention.costCapital.completeTotalCents).toBe(5_000n)
    expect(attention.estimatedSaleValue.completeTotalCents).toBe(9_000n)
    expect(result.report.allPhysical.itemCount).toBe(3)
  })

  it('preço anunciado zero declarado difere de preço ausente', () => {
    const result = evaluate([
      aged(40, { itemId: 'z', listedPriceCents: parseMoneyCents(0) }),
      aged(40, { itemId: 'n', listedPriceCents: null }),
    ])
    const byItem = new Map(result.unitEvaluations.map((unit) => [unit.itemId, unit]))
    expect(byItem.get('z')!.listedPriceState).toBe('declared_zero')
    expect(byItem.get('n')!.listedPriceState).toBe('missing')
    expect(result.report.stalledOrCritical.estimatedSaleValue.declaredZeroItemCount).toBe(1)
    expect(result.report.stalledOrCritical.estimatedSaleValue.unknownItemCount).toBe(1)
  })

  it('agrega em bigint exato e distingue vazio, completo, parcial e indisponível', () => {
    expect(aggregateMonetaryCoverage([]).coverageStatus).toBe('empty')
    expect(aggregateMonetaryCoverage([null, null]).coverageStatus).toBe('unavailable')
    expect(aggregateMonetaryCoverage([null, null]).knownSubtotalCents).toBeNull()
    const big = Number.MAX_SAFE_INTEGER
    const exact = aggregateMonetaryCoverage([parseMoneyCents(big), parseMoneyCents(big)])
    expect(exact.completeTotalCents).toBe(BigInt(big) * 2n)
  })

  it('relatório por categoria agrupa sem diferenciar caixa e conta indisponíveis e suspensas', () => {
    const result = evaluate([
      aged(40, { itemId: 'a', category: 'SSD' }),
      aged(5, { itemId: 'b', category: 'ssd ' }),
      aged(50, { itemId: 'c', category: 'SSD', operationalStatus: 'reserved' }),
      candidate({ itemId: 'd', category: 'SSD', cycleEntryDate: null }),
    ])
    expect(result.report.byCategory).toHaveLength(1)
    const row = result.report.byCategory[0]!
    expect(row.itemCount).toBe(4)
    expect(row.countsByBand).toEqual({ healthy: 1, attention: 0, stalled: 1, critical: 1 })
    expect(row.ageUnavailableCount).toBe(1)
    expect(row.suspendedActionableCount).toBe(1)
  })
})

describe('ALT-01 — validação de entrada', () => {
  it('rejeita registros de outra empresa e unidades duplicadas', () => {
    expect(() => evaluate([aged(31, { companyId: 'comp-2' })])).toThrow(/diverg/i)
    expect(() => evaluate([aged(31), aged(31)])).toThrow(StockAlertValidationError)
    const alert = evaluate([aged(31)]).alerts[0]!
    expect(() => evaluate([aged(31)], [{ ...alert, companyId: 'comp-2' }])).toThrow(StockAlertValidationError)
  })

  it('rejeita ciclo inválido, dia de negócio inválido e instante inválido', () => {
    expect(() => evaluate([aged(31, { cycleNumber: 0 })])).toThrow(StockAlertValidationError)
    expect(() =>
      evaluateStockAgingAlerts({
        companyId: COMPANY,
        now: NOON_SP,
        businessDateOverride: '2026-13-40',
        candidates: [],
        existingAlerts: [],
      }),
    ).toThrow(StockAlertValidationError)
    expect(() =>
      evaluateStockAgingAlerts({
        companyId: COMPANY,
        now: new Date('invalid'),
        candidates: [],
        existingAlerts: [],
      }),
    ).toThrow(StockAlertValidationError)
  })
})

describe('ALT-01 — reuso dos contratos EST-02 e NEG-04', () => {
  function listItem(overrides: Partial<InventoryListItem> = {}, itemOverrides: Record<string, unknown> = {}): InventoryListItem {
    return {
      item: {
        id: 'item-9',
        company_id: COMPANY,
        origin_acquisition_id: 'acq-1',
        sku: 'RAM-0009',
        category: 'RAM',
        title: 'DDR4 16 GB',
        brand: null,
        model: null,
        serial_number: null,
        condition: 'used',
        operational_status: 'available',
        entry_date: '2026-11-01',
        currency_code: 'BRL',
        allocated_cost_cents: parseMoneyCents(30_000),
        listed_price_cents: parseMoneyCents(45_000),
        notes: null,
        recorded_by_source: 'user',
        created_by: null,
        recorded_at: '2026-11-01T10:00:00Z',
        updated_at: '2026-11-01T10:00:00Z',
        version: 1,
        ...itemOverrides,
      } as InventoryListItem['item'],
      origin: null,
      costState: 'declared',
      directCostCents: parseMoneyCents(2_000),
      totalCostCents: parseMoneyCents(32_000),
      isPhysical: true,
      isAvailable: true,
      ageState: 'known',
      ageDays: 41,
      ...overrides,
    }
  }

  it('converte o custo total do ciclo e mantém preço anunciado separado', () => {
    const result = alertCandidateFromInventoryListItem(listItem())
    expect(result.cycleNumber).toBe(1)
    expect(result.cycleEntryDate).toBe('2026-11-01')
    expect(result.totalCostCents).toBe(32_000)
    expect(result.listedPriceCents).toBe(45_000)
  })

  it('usa ciclo, data de entrada e custo base do ciclo devolvido (NEG-04)', () => {
    const row = listItem({
      cycleNumber: 2,
      cycleEntryDate: '2026-12-01',
      cycleBaseCostCents: parseMoneyCents(80_000),
      directCostCents: parseMoneyCents(1_000),
      totalCostCents: undefined,
    })
    const result = alertCandidateFromInventoryListItem(row)
    expect(result.cycleNumber).toBe(2)
    expect(result.cycleEntryDate).toBe('2026-12-01')
    expect(result.totalCostCents).toBe(81_000)
  })

  it('custo declarado sem valor calculável vira desconhecido, sem lançar nem zerar', () => {
    const row = listItem({ costState: 'declared', totalCostCents: null }, { allocated_cost_cents: null })
    const converted = alertCandidateFromInventoryListItem(row)
    expect(converted.costState).toBe('unknown')
    expect(converted.totalCostCents).toBeNull()
    const result = evaluate([converted])
    expect(result.unitEvaluations[0]!.costBasisState).toBe('unknown')
  })

  it('custo pendente é descartado mesmo que exista valor alocado', () => {
    const converted = alertCandidateFromInventoryListItem(listItem({ costState: 'pending', totalCostCents: parseMoneyCents(5) }))
    expect(converted.totalCostCents).toBeNull()
    expect(converted.costState).toBe('pending')
  })
})

describe('ALT-01 — política alterada, recorte parcial e adaptação de custo (backend)', () => {
  it('política mais frouxa tira da fila o aviso de faixa superior e a fila aponta para a faixa atual', () => {
    // Idade 35 sob política apertada (crítico a partir de 30) abre o aviso crítico.
    const tight: CategoryAgingPolicy[] = [
      {
        category: 'GPU',
        thresholds: { attentionMinDays: 10, stalledMinDays: 20, criticalMinDays: 30 },
        alertOnReserved: false,
        alertOnInMaintenance: false,
      },
    ]
    const opened = evaluate([aged(35)], [], { categoryPolicies: tight })
    expect(opened.actionableAlerts.map((alert) => alert.band)).toEqual(['critical'])

    // Sem política (padrão: parado até 45): a faixa atual é "parado".
    const relaxed = evaluate([aged(35)], opened.alerts)
    const critical = relaxed.alerts.find((alert) => alert.band === 'critical')!
    expect(critical.status).toBe('resolved')
    expect(critical.resolutionReason).toBe('superseded_by_policy_change')
    expect(relaxed.createdAlerts.map((alert) => alert.band)).toEqual(['stalled'])
    expect(relaxed.actionableAlerts.map((alert) => alert.band)).toEqual(['stalled'])
    expect(relaxed.alerts).toHaveLength(2)

    // Voltar a apertar não recria o crítico resolvido: a deduplicação por ciclo/faixa permanece.
    const tightAgain = evaluate([aged(35)], relaxed.alerts, { categoryPolicies: tight })
    expect(tightAgain.createdAlerts).toHaveLength(0)
    expect(tightAgain.unitEvaluations[0]!.disposition).toBe('alert_already_resolved_in_cycle')
    expect(tightAgain.alerts).toHaveLength(2)
    expect(tightAgain.actionableAlerts.map((alert) => alert.band)).toEqual([])
  })

  it('unidade ausente do lote avaliado não é tratada como saída: seus avisos permanecem intactos', () => {
    const first = evaluate([aged(33, { itemId: 'a' }), aged(33, { itemId: 'b' })])
    const partial = evaluate([aged(33, { itemId: 'a' })], first.alerts)
    expect(partial.resolvedAlerts).toHaveLength(0)
    const absent = partial.alerts.find((alert) => alert.itemId === 'b')!
    expect(absent.status).toBe('unread')
    expect(partial.alerts).toEqual(first.alerts)
  })

  it('cobertura monetária a partir de totais rejeita contagens contraditórias', () => {
    expect(() =>
      monetaryCoverageFromTotals({ itemCount: 2, knownItemCount: 1, declaredZeroItemCount: 0, knownSubtotalCents: null }),
    ).toThrow(StockAlertValidationError)
    expect(() =>
      monetaryCoverageFromTotals({ itemCount: 1, knownItemCount: 2, declaredZeroItemCount: 0, knownSubtotalCents: 5n }),
    ).toThrow(StockAlertValidationError)
    expect(
      monetaryCoverageFromTotals({ itemCount: 2, knownItemCount: 1, declaredZeroItemCount: 1, knownSubtotalCents: 0n }),
    ).toMatchObject({ coverageStatus: 'partial', knownSubtotalCents: 0n, completeTotalCents: null })
  })

  function listItem(overrides: Partial<InventoryListItem>): InventoryListItem {
    return {
      item: {
        id: 'item-z',
        company_id: COMPANY,
        origin_acquisition_id: null,
        sku: 'SKU-Z',
        category: 'RAM',
        title: 'DDR5',
        brand: null,
        model: null,
        serial_number: null,
        condition: 'used',
        operational_status: 'available',
        entry_date: '2026-11-01',
        currency_code: 'BRL',
        allocated_cost_cents: null,
        listed_price_cents: null,
        notes: null,
        recorded_by_source: 'user',
        created_by: null,
        recorded_at: '2026-11-01T10:00:00Z',
        updated_at: '2026-11-01T10:00:00Z',
        version: 1,
      },
      origin: null,
      costState: 'unknown',
      totalCostCents: null,
      isPhysical: true,
      isAvailable: true,
      ageState: 'known',
      ageDays: 41,
      ...overrides,
    }
  }

  it('custo ausente (pendente, desconhecido ou base nula do ciclo) vira desconhecido; zero explícito é preservado', () => {
    const pending = alertCandidateFromInventoryListItem(listItem({ costState: 'pending' }))
    expect(pending).toMatchObject({ costState: 'pending', totalCostCents: null })
    const unknownBaseCycle = alertCandidateFromInventoryListItem(
      listItem({
        costState: 'declared',
        cycleNumber: 2,
        cycleEntryDate: '2026-12-01',
        cycleBaseCostCents: null,
        totalCostCents: undefined,
      }),
    )
    expect(unknownBaseCycle).toMatchObject({ costState: 'unknown', totalCostCents: null })
    const zero = alertCandidateFromInventoryListItem(
      listItem({ costState: 'declared', totalCostCents: parseMoneyCents(0) }),
    )
    expect(zero).toMatchObject({ costState: 'declared', totalCostCents: 0 })
    const evaluated = evaluate([zero, unknownBaseCycle, pending].map((row, index) => ({ ...row, itemId: `i${index}` })))
    expect(evaluated.unitEvaluations.map((unit) => unit.costBasisState)).toEqual([
      'declared_zero',
      'unknown',
      'unknown',
    ])
  })

  it('a validação da entrada bruta incoerente continua rejeitando o dado em vez de corrigi-lo', () => {
    expect(() =>
      evaluate([aged(40, { costState: 'declared', totalCostCents: null })]),
    ).toThrow(/costState "declared"/)
    expect(() =>
      evaluate([aged(40, { costState: 'unknown', totalCostCents: parseMoneyCents(0) })]),
    ).toThrow(StockAlertValidationError)
  })
})
