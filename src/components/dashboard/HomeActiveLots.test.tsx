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
  it('principal pago 700 recuperado e 300 a pagar: não diz quitado nem dívida zerada e mostra o saldo', () => {
    renderLots([lot({ title: 'Parcelado' })])
    const tr = row('Parcelado')
    expect(tr).toHaveTextContent('Pago já voltou')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent(/R\$\s*300,00/)
    expect(cell(tr, 'Recuperação líquida (caixa)')).toHaveTextContent(/R\$\s*900,00/)
    expect(cell(tr, 'Pago')).toHaveTextContent(/R\$\s*700,00/)
    expect(tr).not.toHaveTextContent(/quitad|Nada a pagar|sem obrigação/i)
    expect(screen.queryByText(/Quitado/)).toBeNull()
    expect(tr).not.toHaveTextContent(/R\$\s*0,00/)
      })

  it('principal ainda não recuperado, com saldo a pagar, diz que o pago ainda não voltou', () => {
    renderLots([lot({
      title: 'Aberto',
      paidPrincipalRecovery: { ...lot({ title: 'x' }).paidPrincipalRecovery, currentlyCovered: false },
      netRecoveryCents: 20_000n,
      recoveryOverPrincipalPaidPercent: { status: 'available', value: 28.57 },
    })])
    const tr = row('Aberto')
    expect(tr).toHaveTextContent('Pago ainda não voltou')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent(/R\$\s*300,00/)
    expect(cell(tr, 'Recuperação líquida (caixa)')).toHaveTextContent(/R\$\s*200,00/)
  })

  it('cobertura sem prova não afirma que voltou nem que não voltou', () => {
    renderLots([lot({ title: 'Sem prova', paidPrincipalRecovery: { ...lot({ title: 'x' }).paidPrincipalRecovery, currentlyCovered: null } })])
    expect(row('Sem prova')).toHaveTextContent('Sem prova de cobertura')
    expect(row('Sem prova')).not.toHaveTextContent(/Pago já voltou|Pago ainda não voltou/)
  })

  it('cobertura verdadeira com despesa não comprovada é qualificada como parcial, sem esconder o pago provado', () => {
    renderLots([lot({
      title: 'Despesa',
      cashIncompleteReason: 'expense_payment_unproven',
      principalIncompleteReason: null,
      recoveryOverPrincipalPaidPercent: { status: 'partial', knownValue: 128.57, reason: 'expense_payment_unproven' },
    })])
    const tr = row('Despesa')
    expect(tr).toHaveTextContent('Pago já voltou (parcial)')
    // Principal provado: o Pago continua um valor completo, sem selo de parcial.
    const paid = within(tr).getByText(/R\$\s*700,00/).closest('[data-tone]')!
    expect(paid).toHaveAttribute('data-tone', 'value')
    expect(paid).not.toHaveTextContent('parcial')
    expect(tr).not.toHaveTextContent('Sem dado')
    // A recuperação líquida e o percentual carregam a lacuna do caixa.
    const net = within(tr).getByText(/R\$\s*900,00/).closest('[data-tone]')!
    expect(net).toHaveAttribute('data-tone', 'partial')
    expect(tr).toHaveTextContent(/128,57\s*%.*parcial/)
  })

  it('lacuna do principal torna o pago e o saldo parciais', () => {
    renderLots([lot({
      title: 'Principal',
      principalIncompleteReason: 'principal_payment_unproven',
      principalRemainingCents: { status: 'partial', knownValue: 30_000n, reason: 'principal_payment_unproven' },
    })])
    const tr = row('Principal')
    expect(tr).toHaveTextContent('Pago já voltou')
    const paid = within(tr).getByText(/R\$\s*700,00/).closest('[data-tone]')!
    expect(paid).toHaveAttribute('data-tone', 'partial')
    const remaining = within(tr).getByText(/R\$\s*300,00/).closest('[data-tone]')!
    expect(remaining).toHaveAttribute('data-tone', 'partial')
  })

  it('desembolso ausente: sem pagamento registrado não calcula percentual e mostra a recuperação líquida', () => {
    renderLots([lot({
      title: 'Sem pagamento',
      principalPaidCents: 0n,
      principalRemainingCents: { status: 'unavailable', value: null, reason: 'no_principal_obligation_recorded' },
      recoveryOverPrincipalPaidPercent: { status: 'unavailable', value: null, reason: 'no_principal_paid' },
      paidPrincipalRecovery: { ...lot({ title: 'x' }).paidPrincipalRecovery, currentlyCovered: false },
      netRecoveryCents: 45_000n,
    })])
    const tr = row('Sem pagamento')
    expect(within(tr).getAllByText('Sem pagamento registrado')).toHaveLength(2)
    expect(cell(tr, 'Recuperação líquida (caixa)')).toHaveTextContent(/R\$\s*450,00/)
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Sem obrigação registrada')
    expect(cell(tr, 'Falta pagar')).not.toHaveTextContent(/R\$\s*0,00/)
    expect(tr).not.toHaveTextContent(/%/)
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
      principalPaidCents: 100_000n,
      principalRemainingCents: { status: 'available', value: 0n },
      netRecoveryCents: 120_000n,
      recoveryOverPrincipalPaidPercent: { status: 'available', value: 120 },
    })])
    const tr = row('Completo')
    expect(tr).toHaveTextContent('Pago já voltou')
    expect(tr).toHaveTextContent('Nada a pagar')
    expect(cell(tr, 'Falta pagar')).toHaveTextContent('Sem saldo de principal em aberto')
    expect(tr).not.toHaveTextContent(/toda paga/)
    expect(tr).toHaveTextContent(/120,0\s*%/)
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
    expect(within(tr).getAllByText('Sem pagamento comprovado')).toHaveLength(2)
    expect(tr).not.toHaveTextContent('Sem pagamento registrado')
    expect(tr).not.toHaveTextContent(/%/)
    expect(cell(tr, 'Recuperação líquida (caixa)')).toHaveTextContent(/R\$\s*450,00/)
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
    expect(tr).not.toHaveTextContent(/Nada a pagar|R\$\s*0,00/)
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
