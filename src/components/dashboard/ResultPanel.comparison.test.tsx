import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Bi04CompetenceMonthView, Bi04ResultSection } from '../../analytics'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_USER_ID,
  createFixtureDashboardReport,
  createFixtureDashboardService,
} from './dashboardFixtures'
import { createDefaultDashboardQuery } from './dashboardModel'
import { DashboardSection } from './DashboardSection'
import { SeriesPanel } from './ResultPanel'

const FULL_WINDOW_QUERY = {
  ...createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE),
  startMonth: '2025-12' as const,
  endMonth: '2026-07' as const,
}

const plain = (node: HTMLElement) => node.textContent!.replace(/\u00A0/g, ' ')
const brl = (cents: bigint) => formatBrlCents(cents).replace(/\u00A0/g, ' ')

function renderSeries(result: Bi04ResultSection) {
  const onFocusMonth = vi.fn()
  const view = render(<SeriesPanel result={result} onFocusMonth={onFocusMonth} />)
  return { ...view, onFocusMonth, user: userEvent.setup() }
}

function getComparisonControls() {
  const region = screen.getByRole('region', { name: 'Comparação entre meses' })
  const leftSelect = within(region).getByLabelText('Mês de referência') as HTMLSelectElement
  const rightSelect = within(region).getByLabelText('Mês comparado') as HTMLSelectElement
  return { region, leftSelect, rightSelect }
}

describe('BI-04 · comparação de competências no Painel (ResultPanel)', () => {
  it('inicia recolhida, restringe os seletores ao recorte carregado e compara sem nova consulta ao serviço', async () => {
    const service = createFixtureDashboardService()
    const user = userEvent.setup()
    render(
      <DashboardSection
        userId={FIXTURE_USER_ID}
        companyId={FIXTURE_COMPANY_ID}
        companyName="Loja Sintética"
        timezone="America/Sao_Paulo"
        service={service}
        initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query: FULL_WINDOW_QUERY }}
        onNavigate={vi.fn()}
        onSessionExpired={vi.fn()}
      />,
    )

    await screen.findByRole('heading', { name: 'Resultado das peças vendidas e cobertura por mês' })
    expect(service.calls).toHaveLength(1)

    const toggle = screen.getByRole('button', { name: 'Comparar meses' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Comparação entre meses' })).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const { leftSelect, rightSelect } = getComparisonControls()
    const expectedKeys = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07']
    expect(Array.from(leftSelect.options).map((option) => option.value)).toEqual(expectedKeys)
    expect(Array.from(rightSelect.options).map((option) => option.value)).toEqual(expectedKeys)

    await user.selectOptions(leftSelect, '2026-03')
    await user.selectOptions(rightSelect, '2026-05')
    expect(service.calls).toHaveLength(1)
  })

  it('exibe lucro, receita, margem e estados lado a lado e calcula delta em centavos exatos entre meses fechados completos', async () => {
    const report = createFixtureDashboardReport(FULL_WINDOW_QUERY)
    const { user } = renderSeries(report.result)

    await user.click(screen.getByRole('button', { name: 'Comparar meses' }))
    const { region, leftSelect, rightSelect } = getComparisonControls()

    await user.selectOptions(leftSelect, '2026-03')
    await user.selectOptions(rightSelect, '2026-05')

    const colA = within(region).getByRole('article', { name: /Mês de referência: março de 2026/i })
    expect(plain(colA)).toContain('Mês fechado (conciliado)')
    expect(plain(colA)).toContain('Cobertura completa')
    expect(plain(colA)).toContain(brl(240_000n))
    expect(plain(colA)).toContain('37,38%')

    const colB = within(region).getByRole('article', { name: /Mês comparado: maio de 2026/i })
    expect(plain(colB)).toContain('Mês fechado (conciliado)')
    expect(plain(colB)).toContain('Cobertura completa')
    expect(plain(colB)).toContain(brl(-47_000n))

    const deltaCard = within(region).getByText('Diferença de resultado (mai/2026 − mar/2026)').closest('div')!
    expect(deltaCard.querySelector('[data-state]')).toHaveAttribute('data-state', 'value')
    expect(plain(deltaCard)).toContain(brl(-287_000n))

    // Ordem invertida: diferença positiva explícita.
    await user.selectOptions(leftSelect, '2026-05')
    await user.selectOptions(rightSelect, '2026-03')
    const positiveDelta = within(region).getByText('Diferença de resultado (mar/2026 − mai/2026)').closest('div')!
    expect(plain(positiveDelta)).toContain(`+${brl(287_000n)}`)
  })

  it('mantém zero confirmado tanto na coluna da competência quanto em diferença zero entre meses fechados empatados', async () => {
    const report = createFixtureDashboardReport(FULL_WINDOW_QUERY)
    const { user } = renderSeries(report.result)

    await user.click(screen.getByRole('button', { name: 'Comparar meses' }))
    const { region, leftSelect, rightSelect } = getComparisonControls()

    // Fevereiro é zero confirmado (fechado); março é fechado com lucro completo.
    await user.selectOptions(leftSelect, '2026-02')
    await user.selectOptions(rightSelect, '2026-03')

    const colFeb = within(region).getByRole('article', { name: /Mês de referência: fevereiro de 2026/i })
    expect(plain(colFeb)).toContain('Sem vendas confirmadas no período (zero verificado)')
    const febProfit = within(colFeb).getByText('Resultado das peças vendidas').closest('div')!
    expect(febProfit.querySelector('[data-state]')).toHaveAttribute('data-state', 'confirmed_zero')
    expect(plain(febProfit)).toContain(brl(0n))
    expect(plain(febProfit)).toContain('Zero confirmado')

    const deltaFromZero = within(region).getByText('Diferença de resultado (mar/2026 − fev/2026)').closest('div')!
    expect(deltaFromZero.querySelector('[data-state]')).toHaveAttribute('data-state', 'value')
    expect(plain(deltaFromZero)).toContain(`+${brl(240_000n)}`)

    // Março e abril empatam em R$ 2.400,00: diferença zero confirmada.
    await user.selectOptions(leftSelect, '2026-03')
    await user.selectOptions(rightSelect, '2026-04')
    const tiedDelta = within(region).getByText('Diferença de resultado (abr/2026 − mar/2026)').closest('div')!
    expect(tiedDelta.querySelector('[data-state]')).toHaveAttribute('data-state', 'confirmed_zero')
    expect(plain(tiedDelta)).toContain(brl(0n))
    expect(plain(tiedDelta)).toContain('Zero confirmado')
  })

  it('mantém estado informado e marca delta indisponível com motivo para mês aberto/parcial, não confirmado, sem cobertura e sem dados', async () => {
    const report = createFixtureDashboardReport(FULL_WINDOW_QUERY)
    const { user } = renderSeries(report.result)

    await user.click(screen.getByRole('button', { name: 'Comparar meses' }))
    const { region, leftSelect, rightSelect } = getComparisonControls()

    // 1) Mês aberto/parcial com custo incompleto (jul/2026)
    await user.selectOptions(leftSelect, '2026-03')
    await user.selectOptions(rightSelect, '2026-07')
    const colJul = within(region).getByRole('article', { name: /Mês comparado: julho de 2026/i })
    expect(plain(colJul)).toContain('Mês em andamento / parcial')
    expect(plain(colJul)).toContain('Cobertura parcial (período em andamento e custo incompleto)')
    expect(within(colJul).getByText('Resultado das peças vendidas').closest('div')!.querySelector('[data-state]')).toHaveAttribute(
      'data-state',
      'partial',
    )
    const partialDelta = within(region).getByText('Diferença de resultado (jul/2026 − mar/2026)').closest('div')!
    expect(partialDelta.querySelector('[data-state]')).toHaveAttribute('data-state', 'unavailable')
    expect(plain(partialDelta)).toContain('Indisponível')
    expect(plain(partialDelta)).toContain('jul/2026')
    expect(plain(partialDelta)).toContain('Mês em andamento / parcial')

    // 2) Mês sem fechamento informado (jun/2026)
    await user.selectOptions(rightSelect, '2026-06')
    const unconfirmedDelta = within(region).getByText('Diferença de resultado (jun/2026 − mar/2026)').closest('div')!
    expect(unconfirmedDelta.querySelector('[data-state]')).toHaveAttribute('data-state', 'unavailable')
    expect(plain(unconfirmedDelta)).toContain('jun/2026')
    expect(plain(unconfirmedDelta)).toContain('Fechamento não informado')

    // 3) Mês fechado mas sem verificação de cobertura (jan/2026)
    await user.selectOptions(rightSelect, '2026-01')
    const unverifiedDelta = within(region).getByText('Diferença de resultado (jan/2026 − mar/2026)').closest('div')!
    expect(unverifiedDelta.querySelector('[data-state]')).toHaveAttribute('data-state', 'unavailable')
    expect(plain(unverifiedDelta)).toContain('jan/2026')
    expect(plain(unverifiedDelta)).toContain('Cobertura não verificada')

    // 4) Mês sem dados (dez/2025) — não converte ausência em zero
    await user.selectOptions(rightSelect, '2025-12')
    const colDec = within(region).getByRole('article', { name: /Mês comparado: dezembro de 2025/i })
    expect(plain(colDec)).toContain('Sem cobertura / sem registros no período')
    expect(within(colDec).getByText('Resultado das peças vendidas').closest('div')!.querySelector('[data-state]')).toHaveAttribute(
      'data-state',
      'unavailable',
    )
    expect(plain(colDec)).not.toContain(brl(0n))
    const noDataDelta = within(region).getByText('Diferença de resultado (dez/2025 − mar/2026)').closest('div')!
    expect(noDataDelta.querySelector('[data-state]')).toHaveAttribute('data-state', 'unavailable')
    expect(plain(noDataDelta)).toContain('dez/2025')
    expect(plain(noDataDelta)).toContain('Sem cobertura / sem registros no período')

    // 5) Mesma competência selecionada nos dois seletores
    await user.selectOptions(rightSelect, '2026-03')
    const sameDelta = within(region).getByText('Diferença de resultado (mar/2026 − mar/2026)').closest('div')!
    expect(sameDelta.querySelector('[data-state]')).toHaveAttribute('data-state', 'unavailable')
    expect(plain(sameDelta)).toContain('Escolha dois meses diferentes')
  })

  it('preserva precisão exata em bigint acima de Number.MAX_SAFE_INTEGER no delta de lucro', async () => {
    const baseReport = createFixtureDashboardReport({
      ...FULL_WINDOW_QUERY,
      startMonth: '2026-03',
      endMonth: '2026-04',
    })
    const [mar, abr] = baseReport.result.series as readonly [Bi04CompetenceMonthView, Bi04CompetenceMonthView]
    const bigSeries: readonly Bi04CompetenceMonthView[] = [
      { ...mar, realizedProfit: { status: 'available', value: 9_007_199_254_740_991n } },
      { ...abr, realizedProfit: { status: 'available', value: 9_007_199_254_740_993n } },
    ]
    const { user } = renderSeries({
      ...baseReport.result,
      series: bigSeries,
      focusMonth: bigSeries[1]!,
    })

    await user.click(screen.getByRole('button', { name: 'Comparar meses' }))
    const { region } = getComparisonControls()
    const deltaCard = within(region).getByText('Diferença de resultado (abr/2026 − mar/2026)').closest('div')!
    expect(deltaCard.querySelector('[data-state]')).toHaveAttribute('data-state', 'value')
    expect(plain(deltaCard)).toContain(`+${brl(2n)}`)
  })

  it('ajusta automaticamente as competências selecionadas quando o recorte muda e informa quando há apenas um mês', async () => {
    const wide = createFixtureDashboardReport(FULL_WINDOW_QUERY)
    const narrowed = createFixtureDashboardReport({
      ...FULL_WINDOW_QUERY,
      startMonth: '2026-05',
      endMonth: '2026-07',
    })
    const single = createFixtureDashboardReport({
      ...FULL_WINDOW_QUERY,
      startMonth: '2026-03',
      endMonth: '2026-03',
    })

    const { user, rerender, onFocusMonth } = renderSeries(wide.result)
    await user.click(screen.getByRole('button', { name: 'Comparar meses' }))
    const { leftSelect, rightSelect } = getComparisonControls()
    await user.selectOptions(leftSelect, '2026-03')
    await user.selectOptions(rightSelect, '2026-06')

    // Recorte muda e exclui mar/2026: os dois seletores ficam dentro da série atual.
    rerender(<SeriesPanel result={narrowed.result} onFocusMonth={onFocusMonth} />)
    const updated = getComparisonControls()
    expect(['2026-05', '2026-06', '2026-07']).toContain(updated.leftSelect.value)
    expect(updated.rightSelect.value).toBe('2026-06')
    expect(updated.leftSelect.value).not.toBe(updated.rightSelect.value)

    // Com apenas um mês no recorte, não abre seletores de comparação.
    rerender(<SeriesPanel result={single.result} onFocusMonth={onFocusMonth} />)
    expect(screen.queryByRole('button', { name: 'Comparar meses' })).not.toBeInTheDocument()
    expect(screen.getByText(/Selecione ao menos dois meses no recorte para comparar/i)).toBeInTheDocument()
  })
})
