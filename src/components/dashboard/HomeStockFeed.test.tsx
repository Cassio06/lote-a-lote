import { act, render, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DashboardSection } from './DashboardSection'
import { createFixtureDashboardService, FIXTURE_COMPANY_ID, FIXTURE_USER_ID } from './dashboardFixtures'
import type { HomeStockFeed } from './homeIndicatorsModel'

const props = { userId: FIXTURE_USER_ID, companyId: FIXTURE_COMPANY_ID, timezone: 'America/Sao_Paulo', onNavigate: vi.fn(), onSessionExpired: vi.fn() }

it('entrega erro recuperável quando só o estoque está totalmente indisponível', async () => {
  const unavailable = { status: 'unavailable', reason: 'source_unavailable' } as const
  const service = createFixtureDashboardService({
    inventoryTotals: unavailable, alertsReport: unavailable, alertsCounts: unavailable,
  })
  const feeds: HomeStockFeed[] = []
  render(<DashboardSection {...props} service={service} onStockReport={feed => feeds.push(feed)} />)
  const failed = await waitFor(() => {
    const feed = feeds.at(-1)
    if (feed?.status !== 'error') throw new Error('esperava erro do estoque após a resposta do Painel')
    return feed
  })
  act(failed.retry)
  await waitFor(() => expect(service.calls).toHaveLength(2))
})

it('entrega ao Início o estoque do Painel, sem nova consulta', async () => {
  const service = createFixtureDashboardService()
  const feeds: HomeStockFeed[] = []
  render(<DashboardSection {...props} service={service} onStockReport={feed => feeds.push(feed)} />)
  await waitFor(() => expect(feeds.at(-1)?.status).toBe('ready'))
  expect(feeds[0]).toMatchObject({ companyId: FIXTURE_COMPANY_ID, status: 'loading' })
  const ready = feeds.at(-1)
  expect(ready).toMatchObject({ companyId: FIXTURE_COMPANY_ID, status: 'ready' })
  expect(ready?.status === 'ready' && ready.stock).toHaveProperty('costCapital')
  expect(service.calls).toHaveLength(1)
})

it('entrega o erro com uma nova tentativa quando o Painel falha', async () => {
  const service = createFixtureDashboardService({}, () => Promise.resolve({ ok: false, code: 'unknown', message: 'x' }))
  const feeds: HomeStockFeed[] = []
  render(<DashboardSection {...props} service={service} onStockReport={feed => feeds.push(feed)} />)
  await waitFor(() => expect(feeds.at(-1)?.status).toBe('error'))
  const failed = feeds.at(-1)
  if (failed?.status !== 'error') throw new Error('esperava o estado de erro')
  failed.retry()
  await waitFor(() => expect(service.calls).toHaveLength(2))
})
