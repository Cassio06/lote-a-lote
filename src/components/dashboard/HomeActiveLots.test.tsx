import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Bi04Bi03PanelSection, Bi04InProgressLotHighlight } from '../../analytics'
import { createDefaultDashboardQuery } from './dashboardModel'
import { createFixtureDashboardReport, FIXTURE_BUSINESS_DATE } from './dashboardFixtures'
import { HomeActiveLots } from './HomePanels'

const base = createFixtureDashboardReport(createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE)).rankings.bi03

const LINK = base.drillDown

function lot(over: Partial<Bi04InProgressLotHighlight> & { title: string }): Bi04InProgressLotHighlight {
  return {
    lotProfit: {
      kind: 'acquisition', id: over.title, title: over.title, goalCents: 100000n, recoveredCents: over.netRecoveryCents ?? 90000n,
      remainingCents: 10000n, profitCents: 0n, paidSince: null, closedLossCents: null, closedOn: null, closedLossDeducted: false,
      gaps: over.cashIncompleteReason ? [over.cashIncompleteReason] : [],
    },
    acquisitionId: `acq-${over.title}`,
    competenceDate: '2026-12-01',
    paidPrincipalRecovery: {
      firstCoveredDate: { status: 'available', value: '2026-12-05' },
      recoveryDays: { status: 'available', value: 4 },
      currentlyCovered: true,
      coverageLostAfterFirst: false,
    },
    principalPaidCents: 70_000n,
    principalIncompleteReason: null,
    principalRemainingCents: { status: 'available', value: 30_000n },
    netRecoveryCents: 90_000n,
    recoveryOverPrincipalPaidPercent: { status: 'available', value: 128.57 },
    contractedComparableCents: { status: 'available', value: 100_000n },
    progressOverContractedPercent: { status: 'available', value: 90 },
    contractedCurrentlyCovered: false,
    cashIncompleteReason: null,
    drillDown: { ...LINK, label: `Ver lote ${over.title}` },
    ...over,
  }
}

function renderLots(lots: readonly Bi04InProgressLotHighlight[], over: Partial<Bi04Bi03PanelSection> = {}, onNavigate = vi.fn()) {
  const section: Bi04Bi03PanelSection = { ...base, status: 'available', inProgressHighlights: lots, ...over }
  render(<HomeActiveLots section={section} onNavigate={onNavigate} />)
  return { onNavigate }
}

const row = (title: string) => screen.getByText(title, { selector: 'span.font-medium' }).closest('tr')!
const cell = (tr: HTMLElement, label: string) => tr.querySelector<HTMLElement>(`td[data-label="${label}"]`)!

describe('Início · Lotes ativos', () => {
  it('mostra a meta de R$ 970, recuperação de R$ 340 e lucro zero sem confundir com saldo a pagar', () => {
    const lotProfit = { ...lot({ title: 'Teste' }).lotProfit!, goalCents: 97000n, recoveredCents: 34000n, remainingCents: 63000n }
    renderLots([lot({ title: 'Parcelado', lotProfit })])
    const tr = row('Parcelado')
    expect(tr).toHaveTextContent(/Faltam R\$\s*630,00 para começar a dar lucro/)
    expect(cell(tr, 'Falta pagar')).toHaveTextContent(/R\$\s*300,00/)
    expect(cell(tr, 'Recuperado')).toHaveTextContent(/R\$\s*340,00.*35%/)
    expect(cell(tr, 'Lucro do lote')).toHaveTextContent(/R\$\s*0,00/)
    expect(cell(tr, 'Pago')).toHaveTextContent(/R\$\s*700,00/)
    expect(within(tr).getByRole('progressbar', { name: /Recuperado/ })).toHaveAttribute('aria-valuenow', '35')
  })

  it('qualifica apenas os valores afetados pela lacuna', () => {
    renderLots([lot({ title: 'Despesa', cashIncompleteReason: 'expense_payment_unproven' })])
    const tr = row('Despesa')
    expect(cell(tr, 'Pago')).not.toHaveTextContent(/parcial/i)
    expect(cell(tr, 'Recuperado')).toHaveTextContent(/parcial/i)
    expect(cell(tr, 'Lucro do lote')).toHaveTextContent(/parcial/i)
  })

  it('lacuna do principal torna o pago e o saldo parciais', () => {
    renderLots([lot({
      title: 'Principal',
      principalIncompleteReason: 'principal_payment_unproven',
      principalRemainingCents: { status: 'partial', knownValue: 30_000n, reason: 'principal_payment_unproven' },
    })])
    const tr = row('Principal')
    const paid = within(tr).getByText(/R\$\s*700,00/).closest('[data-tone]')!
    expect(paid).toHaveAttribute('data-tone', 'partial')
    const remaining = within(tr).getByText(/R\$\s*300,00/).closest('[data-tone]')!
    expect(remaining).toHaveAttribute('data-tone', 'partial')
  })

  it('desembolso ausente: sem pagamento registrado calcula percentual sobre a meta e mostra a recuperação líquida', () => {
    renderLots([lot({
      title: 'Sem pagamento',
      principalPaidCents: 0n,
      principalRemainingCents: { status: 'unavailable', value: null, reason: 'no_principal_obligation_recorded' },
      recoveryOverPrincipalPaidPercent: { status: 'unavailable', value: null, reason: 'no_principal_paid' },
      paidPrincipalRecovery: { ...lot({ title: 'x' }).paidPrincipalRecovery, currentlyCovered: false },
      netRecoveryCents: 45_000n,
    })])
    const tr = row('Sem pagamento')
    expect(within(tr).getAllByText('Sem pagamento registrado')).toHaveLength(1)
    expect(cell(tr, 'Recuperado')).toHaveTextContent(/R\$\s*450,00/)
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Sem obrigação registrada')
    expect(cell(tr, 'Falta pagar')).not.toHaveTextContent(/R\$\s*0,00/)
    expect(tr).toHaveTextContent(/45%/)
    expect(tr).not.toHaveTextContent(/Pago já voltou|Pago ainda não voltou|Nada a pagar/)
  })

  it('saldo indisponível por outro motivo fica indisponível com o motivo, não zero', () => {
    renderLots([lot({
      title: 'Saldo oculto',
      principalRemainingCents: { status: 'unavailable', value: null, reason: 'dataset_completeness_unproven' },
    })])
    const tr = row('Saldo oculto')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Indisponível')
    expect(tr).not.toHaveTextContent('Nada a pagar')
  })

  it('principal totalmente pago e recuperado: saldo zero registrado, sem a palavra quitado', () => {
    renderLots([lot({
      title: 'Completo',
      lotProfit: { ...lot({ title: 'Completo' }).lotProfit!, remainingCents: 0n, recoveredCents: 120000n, profitCents: 20000n },
      principalPaidCents: 100_000n,
      principalRemainingCents: { status: 'available', value: 0n },
      netRecoveryCents: 120_000n,
      recoveryOverPrincipalPaidPercent: { status: 'available', value: 120 },
    })])
    const tr = row('Completo')
    expect(tr).toHaveTextContent('Nada a pagar')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Sem saldo de principal em aberto')
    expect(tr).not.toHaveTextContent(/toda paga/)
    expect(tr).toHaveTextContent('Lote pago')
    expect(tr).toHaveTextContent(/120%/)
    expect(tr).not.toHaveTextContent(/quitad|Sem obrigação/i)
  })

  it('obrigação cancelada e sem baixa: saldo zero não afirma que foi toda paga', () => {
    // Mesma leitura que o BI-03 real devolve para obrigação só cancelada, sem baixa e sem lacuna
    // (ver bi03Contract.test.ts): pago 0, saldo disponível 0 e nenhuma lacuna de principal.
    renderLots([lot({
      title: 'Cancelada',
      principalPaidCents: 0n,
      principalRemainingCents: { status: 'available', value: 0n },
      netRecoveryCents: 0n,
      recoveryOverPrincipalPaidPercent: { status: 'unavailable', value: null, reason: 'no_principal_paid' },
      paidPrincipalRecovery: { ...lot({ title: 'x' }).paidPrincipalRecovery, currentlyCovered: false },
    })])
    const tr = row('Cancelada')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Nada a pagar')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Sem saldo de principal em aberto')
    expect(tr).not.toHaveTextContent(/toda paga|quitad/i)
    expect(tr).toHaveTextContent('Sem pagamento registrado')
  })

  it('sem pagamento com lacuna no principal não afirma que não há registro', () => {
    renderLots([lot({
      title: 'Entrada sem baixa',
      principalPaidCents: 0n,
      principalIncompleteReason: 'principal_payment_unproven',
      principalRemainingCents: { status: 'partial', knownValue: 100_000n, reason: 'principal_payment_unproven' },
      recoveryOverPrincipalPaidPercent: { status: 'unavailable', value: null, reason: 'principal_payment_unproven' },
      paidPrincipalRecovery: { ...lot({ title: 'x' }).paidPrincipalRecovery, currentlyCovered: null },
      netRecoveryCents: 45_000n,
    })])
    const tr = row('Entrada sem baixa')
    expect(within(tr).getAllByText('Sem pagamento comprovado')).toHaveLength(1)
    expect(tr).not.toHaveTextContent('Sem pagamento registrado')
    expect(tr).toHaveTextContent(/45%/)
    expect(cell(tr, 'Recuperado')).toHaveTextContent(/R\$\s*450,00/)
  })

  it('saldo zero apenas conhecido não é apresentado como dívida zerada', () => {
    renderLots([lot({
      title: 'Zero parcial',
      principalPaidCents: 100_000n,
      principalIncompleteReason: 'principal_payment_unproven',
      principalRemainingCents: { status: 'partial', knownValue: 0n, reason: 'principal_payment_unproven' },
    })])
    const tr = row('Zero parcial')
    expect(tr).toHaveTextContent('Sem saldo conhecido')
    expect(cell(tr, 'Falta pagar')).not.toHaveTextContent(/Nada a pagar|R\$\s*0,00/)
  })

  it('nenhum lote ativo mostra o vazio e mantém o acesso a todos os lotes', async () => {
    const user = userEvent.setup()
    const { onNavigate } = renderLots([])
    expect(screen.getByText('Nenhum lote ativo no recorte consultado.')).toBeVisible()
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('button', { name: /Ver todos os lotes/ }))
    expect(onNavigate).toHaveBeenCalledWith(base.drillDown)
  })

  it('abre o lote pela linha', async () => {
    const user = userEvent.setup()
    const { onNavigate } = renderLots([lot({ title: 'Abrir' })])
    await user.click(screen.getByRole('button', { name: 'Abrir lote Abrir' }))
    expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ label: 'Ver lote Abrir' }))
  })

  it('sem seção disponível não desenha o cartão', () => {
    const { container } = render(<HomeActiveLots section={{ ...base, status: 'unavailable' }} onNavigate={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })
})
