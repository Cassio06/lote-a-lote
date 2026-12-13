import { describe, expect, it } from 'vitest'

import { parseBi04PrecutoffExpenses } from './bi04PrecutoffExpenses'

const month = '2026-09'
const legacyRecord = {
  id: 'legacy-1', label: 'Aluguel', amountCents: '120000', recordedAfterOpening: false,
  datePrecision: 'month_only', businessDate: null, zeroConfirmed: false,
}
const expense = {
  id: 'expense-1', label: 'Aluguel', amountCents: '120000', recordedAfterOpening: false,
  datePrecision: 'exact_date', competenceDate: '2026-09-05', counterpartyName: null, status: 'paid',
}
const candidate = {
  legacyExpenseId: 'legacy-1', obligationId: 'expense-1', reasons: ['same_amount', 'same_normalized_label'],
  decision: 'undecided', legacyRecordListed: true, operationalRecordListed: true,
}
const emptySource = { count: 0, subtotalCents: null, records: [], omittedRecordCount: 0 }
const emptyCandidates = { totalCount: 0, items: [], omittedCount: 0 }
const expenses = {
  competenceKey: month,
  legacy: { count: 1, subtotalCents: '120000', records: [legacyRecord], omittedRecordCount: 0 },
  operational: {
    count: 2, subtotalCents: '240000',
    records: [expense, { ...expense, id: 'expense-2', competenceDate: '2026-09-20', counterpartyName: 'Depósito' }],
    omittedRecordCount: 0,
  },
  candidates: { totalCount: 2, items: [candidate, { ...candidate, obligationId: 'expense-2' }], omittedCount: 0 },
}
const range = { fromMonth: month, toMonth: month }
const scope = {
  contractVersion: 'bi04-precutoff-expenses.v1', companyId: 'company-a', status: 'ready', singleSnapshot: true,
  requested: range, eligible: range,
  opening: {
    openingId: 'opening-1', referenceDate: '2026-10-18', reviewVersion: 'review-1',
    cutoffSemantics: 'end_of_day_inclusive', serverTimezone: 'America/Sao_Paulo',
  },
  straddlingMonth: { competenceKey: '2026-10', withinRequestedWindow: false, excluded: true },
  evidence: { kind: 'live_read_not_sealed', sealedByOpening: false, promotesCoverage: false },
  deduction: { allowed: false, pendingDecisions: ['D-11', 'D-18'] },
  limits: { recordsPerSourcePerMonth: 25, candidatePairsPerMonth: 25 },
  truncated: false,
}
const reply = { ...scope, months: [expenses] }

describe('BI-04 · leitura da conferência de despesas pré-corte', () => {
  it('preserva dois candidatos indecididos e subtotais separados', () => {
    const read = parseBi04PrecutoffExpenses(reply)
    expect(read?.months[0]).toMatchObject({
      legacy: { subtotalCents: 120_000n },
      operational: { subtotalCents: 240_000n },
      candidates: { totalCount: 2, items: [candidate, { ...candidate, obligationId: 'expense-2' }] },
    })
    expect(read?.months[0]).not.toHaveProperty('combinedTotal')
  })

  it('preserva centavos grandes, zero declarado e ausência', () => {
    const raw = {
      ...expenses,
      legacy: {
        ...expenses.legacy, subtotalCents: '0',
        records: [{ ...legacyRecord, amountCents: '0', zeroConfirmed: true }],
      },
      operational: emptySource,
      candidates: emptyCandidates,
    }
    expect(parseBi04PrecutoffExpenses({ ...scope, months: [raw] })?.months[0]).toMatchObject({
      legacy: { count: 1, subtotalCents: 0n, records: [{ zeroConfirmed: true }] },
      operational: { count: 0, subtotalCents: null },
    })
    expect(parseBi04PrecutoffExpenses({ ...scope, months: [{
      ...raw, legacy: {
        ...raw.legacy, subtotalCents: '9007199254740993',
        records: [{ ...legacyRecord, amountCents: '9007199254740993' }],
      },
    }] })?.months[0]?.legacy.subtotalCents).toBe(9_007_199_254_740_993n)
  })

  it('preserva os limites e nomes ausentes da lista parcial sem presumir ausência de candidato', () => {
    const raw = {
      ...expenses,
      operational: { ...expenses.operational, records: [expense], omittedRecordCount: 1 },
      candidates: {
        ...expenses.candidates,
        items: [candidate, { ...candidate, obligationId: 'expense-2', operationalRecordListed: false }],
      },
    }
    const partial = { ...scope, truncated: true, months: [raw] }
    expect(parseBi04PrecutoffExpenses(partial)?.months[0]?.candidates.items[1]?.operationalRecordListed).toBe(false)
    expect(parseBi04PrecutoffExpenses({ ...partial, truncated: false })).toBeNull()
  })

  it('recusa dedução, prova promovida, dinheiro inexato, candidato duplicado ou fora de escopo', () => {
    expect(parseBi04PrecutoffExpenses({ ...reply, deduction: { allowed: true } })).toBeNull()
    expect(parseBi04PrecutoffExpenses({ ...reply, evidence: { ...scope.evidence, promotesCoverage: true } })).toBeNull()
    expect(parseBi04PrecutoffExpenses({ ...reply, requested: { fromMonth: '1970-01', toMonth: '2100-12' } })).toBeNull()
    expect(parseBi04PrecutoffExpenses({ ...scope, months: [{ ...expenses, competenceKey: '2026-10' }] })).toBeNull()
    expect(parseBi04PrecutoffExpenses({ ...scope, months: [{
      ...expenses, legacy: { ...expenses.legacy, subtotalCents: 120_000 },
    }] })).toBeNull()
    expect(parseBi04PrecutoffExpenses({ ...scope, months: [{
      ...expenses, candidates: { ...expenses.candidates, items: [candidate, candidate] },
    }] })).toBeNull()
  })

  it('mostra o mês atravessado como excluído e aceita o último dia como corte inclusivo', () => {
    const cutoffRange = { fromMonth: '2026-10', toMonth: '2026-10' }
    expect(parseBi04PrecutoffExpenses({
      ...scope, requested: cutoffRange, eligible: null, status: 'no_eligible_months', months: [],
      straddlingMonth: { ...scope.straddlingMonth, withinRequestedWindow: true },
    })?.straddlingMonth).toEqual({ competenceKey: '2026-10', withinRequestedWindow: true })
    expect(parseBi04PrecutoffExpenses({
      ...scope, requested: cutoffRange, eligible: cutoffRange, straddlingMonth: null,
      opening: { ...scope.opening, referenceDate: '2026-10-31' },
      months: [{ competenceKey: '2026-10', legacy: emptySource, operational: emptySource, candidates: emptyCandidates }],
    })?.status).toBe('ready')
  })
})
