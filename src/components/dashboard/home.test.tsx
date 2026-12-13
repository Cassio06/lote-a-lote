import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Bi04CompetenceMonthView } from '../../analytics'
import { DashboardSection } from './DashboardSection'
import { createDefaultDashboardQuery } from './dashboardModel'
import { createFixtureDashboardReport, createFixtureDashboardService, FIXTURE_BUSINESS_DATE, FIXTURE_COMPANY_ID, FIXTURE_USER_ID } from './dashboardFixtures'
import { displayValue, homeSummary, stockAgeRange } from './homeModel'

const query = createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE)
const report = createFixtureDashboardReport(query)

function point(key: Bi04CompetenceMonthView['competenceKey'], value: bigint): Bi04CompetenceMonthView {
  return {
    ...report.result.focusMonth!,
    competenceKey: key,
    closingStatus: 'closed',
    coverageStatus: 'complete',
    realizedProfit: { status: 'available', value },
  }
}

describe('Início · dados de apresentação', () => {
  it('compara com a competência anterior e identifica mês parcial', () => {
    const november = point('2026-11', 10000n)
    const december = { ...point('2026-12', 11800n), closingStatus: 'open_partial' as const }
    const summary = homeSummary(december, [november, december])
    expect(summary).toMatch(/Dezembro \(parcial\) está 18(?:,0{1,2})?% acima de novembro/)
    const onlyDaysElapsed: Bi04CompetenceMonthView = {
      ...december,
      coverageStatus: 'partial_period',
      realizedProfit: {
        status: 'partial', knownValue: 11800n, knownRecordCount: 1,
        unavailableRecordCount: 0, reason: 'partial_period_coverage',
      },
    }
    expect(homeSummary(onlyDaysElapsed, [november])).toBe(summary)
    expect(homeSummary({ ...onlyDaysElapsed, coverageStatus: 'partial_period_and_cost' }, [november])).toContain('Acompanhe')
    expect(homeSummary(point('2026-12', 9000n), [november])).toMatch(/10(?:,0{1,2})?% abaixo de novembro/)
    expect(homeSummary(point('2026-12', 10000n), [november])).toContain('mesmo lucro')
    expect(homeSummary(december, [point('2026-10', 10000n)])).toContain('Acompanhe')
    expect(homeSummary(december, [point('2026-11', 0n)])).toContain('Acompanhe')
    expect(homeSummary(null, [])).toContain('Acompanhe')
  })

  it('mantém os limites D-08 e a faixa ausente', () => {
    expect([0, 15, 16, 30, 31, 45, 46, 170].map((age) => stockAgeRange(age)?.min))
      .toEqual([0, 0, 16, 16, 31, 31, 46, 46])
    expect(stockAgeRange(null)).toBeNull()
    expect(stockAgeRange(-1)).toBeNull()
    expect(stockAgeRange(3.5)).toBeNull()
  })

  it('formata zero e preserva a lacuna', () => {
    const format = vi.fn(String)
    expect(displayValue(null, format)).toBe('Sem dado')
    expect(format).not.toHaveBeenCalled()
    expect(displayValue(0n, format)).toBe('0')
  })
})

function renderHome(service = createFixtureDashboardService()) {
  render(<DashboardSection
    userId={FIXTURE_USER_ID}
    companyId={FIXTURE_COMPANY_ID}
    service={service}
    initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query }}
    onNavigate={vi.fn()}
    onSessionExpired={vi.fn()}
  />)
}

describe('Início · estados da leitura', () => {
  it('informa carregamento antes da chegada de indicadores', () => {
    renderHome(createFixtureDashboardService({}, () => new Promise(() => {})))
    expect(screen.getByText('Carregando o Painel…')).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('region', { name: 'Indicadores do resultado' })).toBeNull()
  })

  it('explica recorte vazio e apresenta as quatro lacunas', async () => {
    renderHome(createFixtureDashboardService({}, async () => ({
      ok: true, data: { ...report, result: { ...report.result, focusMonth: null, series: [] } },
    })))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(within(region).getByText('Nenhum resultado para o recorte.')).toBeVisible()
    expect(within(region).getAllByText('Sem dado')).toHaveLength(4)
    expect(screen.getByText('Sem dados de lucro no período.')).toBeVisible()
  })

  it('distingue margem indisponível de lucro zero confirmado', async () => {
    const focusMonth = {
      ...point('2026-07', 0n),
      coverageStatus: 'zero_activity_confirmed' as const,
      marginPercent: { status: 'unavailable' as const, value: null, reason: 'no_sales_in_period' as const },
    }
    renderHome(createFixtureDashboardService({}, async () => ({
      ok: true, data: { ...report, result: { ...report.result, focusMonth, series: [focusMonth] } },
    })))
    const region = await screen.findByRole('region', { name: 'Indicadores do resultado' })
    expect(within(region).getByText('Lucro realizado').parentElement).toHaveTextContent(/R\$\s*0,00/)
    expect(within(region).getByText('Margem').parentElement).toHaveTextContent('Sem dado')
  })

  it('mostra erro recuperável sem exibir dados de outra consulta', async () => {
    renderHome(createFixtureDashboardService({}, async () => ({ ok: false, code: 'unknown', message: 'Falha sintética.' })))
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha sintética.')
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Indicadores do resultado' })).toBeNull()
  })
})
