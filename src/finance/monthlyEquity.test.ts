import { expect, it } from 'vitest'
import { equityRange, explainedLines, gapMessages, valuedMonth, yearPoints } from './monthlyEquity'

const none = { cashUnverified: false, unknownCostUnits: 0, undatedUnits: 0, unknownCostWithdrawals: 0, resultUnknownCost: 0 }

it('pede do começo de nove anos atrás até o mês de hoje', () => {
  expect(equityRange('2026-12-18')).toEqual({ from: '2017-01-01', to: '2026-12-01' })
})

it('usa dezembro de cada ano, ou o mês mais recente com valor', () => {
  const months = [
    { month: '2025-11-01', status: 'before_cutoff' as const },
    valuedMonth('2025-12-01'), valuedMonth('2026-01-01'), valuedMonth('2026-12-01'),
    valuedMonth('2027-01-01'), valuedMonth('2027-02-01'),
    { month: '2027-03-01', status: 'future' as const },
  ]
  expect(yearPoints(months).map(point => point.month)).toEqual(['2025-12-01', '2026-12-01', '2027-02-01'])
})

it('escreve cada lacuna em texto simples', () => {
  expect(gapMessages(valuedMonth('2026-12-01'))).toEqual([])
  const messages = gapMessages(valuedMonth('2026-12-01', {
    gaps: { ...none, cashUnverified: true, unknownCostUnits: 2, undatedUnits: 1, unknownCostWithdrawals: 1, resultUnknownCost: 3 },
  }))
  expect(messages).toHaveLength(5)
  expect(messages.join(' ')).toMatch(/caixa.*sem custo informado \(2\).*sem data \(1\)/i)
})

it('lista só as diferenças explicadas que existem', () => {
  expect(explainedLines(valuedMonth('2026-12-01'))).toEqual([])
  expect(explainedLines(valuedMonth('2026-12-01', {
    explained: { retainedDepositsCents: '6000', pendingRefundsCents: '0', prepaidCents: '-1200' },
  }))).toEqual([
    { label: 'Sinais de reserva que ficaram com você', cents: 6000n },
    { label: 'Contas pagas antes do mês delas', cents: -1200n },
  ])
})
