import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Bi04DashboardInputs } from '../../analytics'
import {
  createFixtureDashboardService,
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_USER_ID,
  monthlySalesValues,
  openingState,
} from './dashboardFixtures'
import { DashboardSection } from './DashboardSection'
import { createDefaultDashboardQuery } from './dashboardModel'

const QUERY = { ...createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE), source: 'reconciled' as const }
const SCOPE = {
  companyId: FIXTURE_COMPANY_ID,
  openingId: 'abertura-1',
  referenceDate: '2026-04-15',
  boundReviewVersion: `${'a'.repeat(64)}.${'b'.repeat(64)}`,
}
const MONTHS = [
  { competenceKey: '2026-01', status: 'candidate', netRevenueCents: '174000', recognizedCostCents: '112000', salesProfitCents: '62000' },
  { competenceKey: '2026-02', status: 'candidate', netRevenueCents: '1000', recognizedCostCents: '5000', salesProfitCents: '-4000' },
  { competenceKey: '2026-03', status: 'no_data' },
]
const ready = (months: readonly unknown[] = MONTHS, over: Record<string, unknown> = {}) => ({
  ...SCOPE, status: 'ready', months, ...over,
})

async function renderCard(over: Partial<Bi04DashboardInputs>, query = QUERY) {
  render(
    <DashboardSection
      userId={FIXTURE_USER_ID}
      companyId={FIXTURE_COMPANY_ID}
      companyName="Loja Sintética"
      timezone="America/Sao_Paulo"
      service={createFixtureDashboardService({ openingState: { status: 'loaded', data: openingState() }, ...over })}
      initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query }}
      onNavigate={vi.fn()}
      onSessionExpired={vi.fn()}
      onDownload={vi.fn()}
    />,
  )
  await screen.findByRole('heading', { name: 'Para hoje' })
  fireEvent.click(screen.getByText('Ver análises do negócio'))
  return screen.getByRole('heading', { name: 'Consolidado conciliado' }).closest('section') as HTMLElement
}

const plain = (node: HTMLElement) => node.textContent!.replaceAll('\u00A0', ' ')
const values = (raw: unknown) => ({ monthlySalesValues: monthlySalesValues(raw) })

describe('Painel · Consolidado conciliado · apuração mensal de vendas', () => {
  it('mostra cada mês sozinho, com valores exatos, sinal do lucro e etiqueta de escopo', async () => {
    const card = await renderCard(values(ready()))
    const section = within(card).getByRole('region', { name: 'Apuração mensal de vendas' })

    expect(section).toHaveAttribute('id', 'hm-dash-monthly-sales-values')
    expect(section).toHaveAttribute('data-sales-values', 'ready')
    expect(plain(section)).toContain('Só vendas · antes do corte')
    expect(plain(section)).toContain('2 meses apurados · 1 sem registros · 0 bloqueados')
    const list = within(section).getByRole('list', { name: 'Apuração de vendas por mês' })
    const [january, february, march] = within(list).getAllByRole('listitem')
    expect(plain(january!)).toContain('jan/2026')
    expect(plain(january!)).toContain('Receita líquida R$ 1.740,00')
    expect(plain(january!)).toContain('Custo reconhecido R$ 1.120,00')
    expect(plain(january!)).toContain('Lucro de vendas R$ 620,00')
    expect(plain(february!)).toContain('Receita líquida R$ 10,00')
    expect(plain(february!)).toContain('Custo reconhecido R$ 50,00')
    expect(plain(february!)).toContain('Lucro de vendas -R$ 40,00')
    expect(plain(march!)).toContain('Sem vendas no mês')
    expect(plain(march!)).not.toMatch(/R\$/)
    expect(plain(section)).toContain('não soma meses e não altera os totais do consolidado')
  })

  it('mostra o motivo de cada bloqueio e nenhum valor nesses meses', async () => {
    const reasons = {
      month_outside_attested_window: 'Fora da janela atestada na abertura',
      overlap_unresolved: 'Sobreposição entre legado e aplicativo sem decisão',
      linked_values_pending: 'Vínculo entre as fontes sem equivalência comprovada',
      operational_value_basis_pending: 'Ajuste, encargo ou descarte fora da base desta auditoria',
      incomplete_cost_or_revenue: 'Custo ou receita incompleto',
    } as const
    const keys = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03'] as const
    const raw = ready(
      Object.keys(reasons).map((reason, index) => ({ competenceKey: keys[index], status: 'blocked', reason })),
      {},
    )
    const card = await renderCard({ monthlySalesValues: monthlySalesValues(raw, { fromMonth: '2025-11', toMonth: '2026-03' }) })
    const section = within(card).getByRole('region', { name: 'Apuração mensal de vendas' })
    const items = within(within(section).getByRole('list', { name: 'Apuração de vendas por mês' })).getAllByRole('listitem')
    expect(items).toHaveLength(5)
    Object.values(reasons).forEach((label, index) => {
      expect(plain(items[index]!)).toContain(label)
      expect(plain(items[index]!)).not.toMatch(/R\$/)
    })
    expect(plain(section)).toContain('0 meses apurados · 0 sem registros · 5 bloqueados')
  })

  it('mantém os centavos exatos acima de 2^53 na apresentação', async () => {
    const raw = ready([
      { competenceKey: '2026-01', status: 'candidate', netRevenueCents: '18000100000000000', recognizedCostCents: '4', salesProfitCents: '18000099999999996' },
    ])
    const card = await renderCard(values(raw))
    expect(plain(card)).toContain('R$ 180.001.000.000.000,00')
    expect(plain(card)).toContain('R$ 180.000.999.999.999,96')
  })

  it('prova não verificada vira aviso e não mostra valor nem lista', async () => {
    const card = await renderCard(values({ companyId: FIXTURE_COMPANY_ID, status: 'proof_unverified' }))
    const section = within(card).getByRole('region', { name: 'Apuração mensal de vendas' })
    expect(section).toHaveAttribute('data-sales-values', 'proof_unverified')
    expect(plain(section)).toContain('A prova da base mensal não está verificada.')
    expect(within(section).queryByRole('list')).not.toBeInTheDocument()
    expect(plain(section)).not.toMatch(/R\$/)
  })

  it('período sem mês inteiro antes do corte mostra uma nota, sem lista', async () => {
    const card = await renderCard(values(ready([])))
    const section = within(card).getByRole('region', { name: 'Apuração mensal de vendas' })
    expect(plain(section)).toContain('Nenhum mês inteiro anterior ao corte neste período.')
    expect(within(section).queryByRole('list')).not.toBeInTheDocument()
  })

  it.each<[string, Partial<Bi04DashboardInputs>, string]>([
    ['erro de leitura', { monthlySalesValues: { fromMonth: '2026-01', toMonth: '2026-03', evidence: { status: 'unavailable', reason: 'read_failed' } } }, 'Falha ao consultar a fonte'],
    ['permissão negada', { monthlySalesValues: { fromMonth: '2026-01', toMonth: '2026-03', evidence: { status: 'unavailable', reason: 'permission_denied' } } }, 'Sem permissão para consultar esta fonte'],
    ['empresa alheia', values(ready(MONTHS, { companyId: 'outra-empresa' })), 'Resposta da fonte não corresponde ao recorte solicitado'],
    ['abertura alheia', values(ready(MONTHS, { openingId: 'abertura-9' })), 'Resposta da fonte não corresponde ao recorte solicitado'],
    ['corte alheio', values(ready(MONTHS, { referenceDate: '2026-04-16' })), 'Resposta da fonte não corresponde ao recorte solicitado'],
    ['revisão alheia', values(ready(MONTHS, { boundReviewVersion: 'outra' })), 'Resposta da fonte não corresponde ao recorte solicitado'],
    ['mês fora do pedido', values(ready([{ competenceKey: '2026-04', status: 'no_data' }])), 'resposta incoerente do servidor'],
  ])('%s degrada só este cartão, sem valor', async (_label, over, reason) => {
    const card = await renderCard(over)
    const section = within(card).getByRole('region', { name: 'Apuração mensal de vendas' })
    expect(section).toHaveAttribute('data-sales-values', 'read_unavailable')
    expect(plain(section)).toContain('Não foi possível apurar as vendas mensais agora.')
    expect(plain(section).toLowerCase()).toContain(reason.toLowerCase())
    expect(within(section).queryByRole('list')).not.toBeInTheDocument()
    expect(plain(section)).not.toMatch(/R\$/)
    // O restante do consolidado segue utilizável.
    expect(within(card).getByRole('list', { name: 'Situação de cada mês no consolidado' })).toBeInTheDocument()
  })

  it('a apuração não altera nenhum número, mês ou lacuna do cartão nem a prova mensal', async () => {
    const baseline = plain(await renderCard({}))
    cleanup()
    const card = await renderCard(values(ready()))
    const section = within(card).getByRole('region', { name: 'Apuração mensal de vendas' })
    expect(plain(card).replace(plain(section), '')).toBe(baseline)
    expect(within(card).queryByText('Conciliado com prova')).not.toBeInTheDocument()
    // Sem mistura: nada de lucro após despesas, patrimônio, recordes, fechamento nem subtotal.
    expect(plain(within(section).getByRole('list', { name: 'Apuração de vendas por mês' }))).not.toMatch(/despesa|patrim|recorde|fechamento|subtotal|exporta|total/i)
  })

  it('sem a leitura pedida não cria o cartão', async () => {
    const card = await renderCard({})
    expect(within(card).queryByRole('region', { name: 'Apuração mensal de vendas' })).not.toBeInTheDocument()
  })
})
