import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadPendingSaleCommandMarker } from '../../sales/pendingSaleCommandStorage'
import type { WarrantyOperations, WarrantyPage, WarrantySummary } from '../../sales/warranties'
import { resetAllPendingSaleControllers } from './pendingSaleController'
import { createService } from './saleTestService'
import { SalesSection } from './SalesSection'

function page(patch: Partial<WarrantySummary> = {}): WarrantyPage {
  return {
    today: '2026-12-11', timezone: 'America/Sao_Paulo', total: 1,
    items: [{
      saleId: 'sale-1', saleVersion: 3, deliveryDate: '2026-12-10', item: 'Placa',
      itemCount: 1, customer: 'Cliente', revision: 0, coverage: 'unspecified',
      state: 'unspecified', expiring: false, expiresOn: null, openCount: 0,
      ...patch,
    }],
    returnedIds: [], cases: [], history: [],
  }
}

function mount(data = page(), list = false) {
  const service = {
    ...createService(),
    queryWarranties: vi.fn<WarrantyOperations['queryWarranties']>(async () => ({ ok: true, data })),
    recordWarranty: vi.fn<WarrantyOperations['recordWarranty']>(async () =>
      ({ ok: false, code: 'network', message: 'Sem resposta' })),
  }
  const view = render(<SalesSection userId="user-1" companyId="comp-1" service={service}
    initialSaleId={list ? null : 'sale-1'} onSessionExpired={vi.fn()} />)
  return { service, user: userEvent.setup(), ...view }
}

const marker = () => loadPendingSaleCommandMarker('user-1','comp-1')
const button = (name: string) => screen.findByRole('button', { name })
afterEach(() => {
  resetAllPendingSaleControllers()
  sessionStorage.clear()
})

describe('GAR-01 · Garantia na ficha de venda', () => {
  it('mostra atendimento aberto no título recolhido e abre sozinho quando a consulta falha', async () => {
    const open = mount(page({ coverage: 'covered', state: 'active', openCount: 2, expiring: true }))
    const summary = await screen.findByText('Garantia', { selector: 'summary' })
    await within(summary).findByText('2 atendimentos abertos')
    expect(within(summary).getByText('Vence em breve')).toBeInTheDocument()
    expect(summary.closest('details')).not.toHaveAttribute('open')
    open.unmount()

    const failing = mount()
    failing.service.queryWarranties.mockResolvedValue({ ok: false, code: 'network', message: 'Sem conexão.' })
    const failed = await screen.findByText('Garantia', { selector: 'summary' })
    await within(failed).findByText('Não foi possível conferir')
    expect(failed.closest('details')).toHaveAttribute('open')
    expect(screen.getByText('Garantias indisponíveis')).toBeVisible()
    await failing.user.click(failed)
    expect(failed.closest('details')).toHaveAttribute('open')
  })

  it('distingue ausência de informação da escolha explícita sem garantia', async () => {
    const { user, service } = mount()
    await user.click(await screen.findByText('Garantia', { selector: 'summary' }))
    await screen.findByText('Não informada')
    await user.click(await button('Informar garantia'))
    await user.selectOptions(screen.getByLabelText('Cobertura'), 'none')
    expect(screen.queryByLabelText('Prazo')).toBeNull()
    await user.click(await button('Salvar garantia'))
    expect(service.recordWarranty).toHaveBeenCalledWith(expect.objectContaining({
      companyId: 'comp-1', saleId: 'sale-1', saleVersion: 3, expectedRevision: 0,
      event: { action: 'set', coverage: 'none' },
    }))
    expect(service.confirmSale).not.toHaveBeenCalled()
  })

  it('valida o prazo, mantém só o marcador opaco e reenvia o mesmo conteúdo', async () => {
    const { user, service } = mount()
    await user.click(await screen.findByText('Garantia', { selector: 'summary' }))
    await user.click(await button('Informar garantia'))
    await user.type(screen.getByLabelText('Prazo'), '0')
    await user.click(await button('Salvar garantia'))
    expect(service.recordWarranty).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Prazo'))
    await user.type(screen.getByLabelText('Prazo'), '2')
    await user.selectOptions(screen.getByLabelText('Unidade de prazo'), 'months')
    await user.type(screen.getByLabelText(/Termos/), 'Texto privado')
    await user.click(await button('Salvar garantia'))
    await user.click(await button('Reenviar mesmo registro'))
    const [first, second] = service.recordWarranty.mock.calls
    expect(second).toEqual(first)
    expect(first?.[0]).toMatchObject({ idempotencyKey: marker()?.idempotencyKey,
      event: { action: 'set', coverage: 'covered', duration: 2, unit: 'months', terms: 'Texto privado' } })
    expect(marker()?.commandType).toBe('record_sale_warranty')
    expect(JSON.stringify(sessionStorage)).not.toContain('Texto privado')
    expect(service.recordWarranty).toHaveBeenCalledTimes(2)
  })

  it('exige motivo e relê a ficha depois de um conflito, sem usar a versão mais nova para reenviar', async () => {
    const data = page({ coverage: 'none', state: 'none', revision: 1 })
    data.history = [{ coverage: 'none', version: 1, unit: null, duration: null,
      expiresOn: null, reason: null, terms: null, recordedAt: '2026-12-10T00:00:00Z' }]
    const { service, user } = mount(data)
    await user.click(await screen.findByText('Garantia', { selector: 'summary' }))
    service.recordWarranty.mockResolvedValue({ ok: false, code: 'version_conflict', message: 'Garantia mudou.' })
    await user.click(await button('Corrigir garantia'))
    await user.selectOptions(screen.getByLabelText('Cobertura'), 'covered')
    await user.type(screen.getByLabelText('Prazo'), '30')
    await user.click(await button('Salvar garantia'))
    expect(service.recordWarranty).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText('Motivo da correção'), 'Revisão')
    await user.click(await button('Salvar garantia'))
    await screen.findByText(/Garantia mudou/)
    expect(service.recordWarranty.mock.calls[0]?.[0]).toMatchObject({
      expectedRevision: 1, event: { action: 'set', reason: 'Revisão', duration: 30, unit: 'days' },
    })
    await waitFor(() => expect(service.queryWarranties).toHaveBeenCalledTimes(2))
    expect(marker()).toBeNull()
    expect(service.recordWarranty).toHaveBeenCalledTimes(1)
  })

  it('mantém histórico e encerramento do atendimento fora do prazo após devolução total', async () => {
    const data = page({ coverage: 'covered', state: 'returned', revision: 2, openCount: 1 })
    data.returnedIds = ['line-1']
    data.cases = [{ id: 'case-1', lineId: 'line-1', version: 1, problem: 'Falha',
      openedOn: '2026-12-11', closedOn: null, outcome: null, outsideCoverage: true }]
    const { service, user } = mount(data)
    await user.click(await screen.findByText('Garantia', { selector: 'summary' }))
    await screen.findByText('Encerrada por devolução')
    const panel = within(screen.getByRole('region', { name: 'Garantia da venda' }))
    expect(panel.getByText(/Fora da garantia/)).toBeInTheDocument()
    expect(panel.queryByText('Novo atendimento')).toBeNull()
    expect(panel.queryByText('1 atendimento aberto')).toBeNull()
    await user.click(await button('Encerrar atendimento'))
    await user.type(screen.getByLabelText('Desfecho'), 'Devolvida')
    await user.click(await button('Confirmar encerramento'))
    expect(service.recordWarranty.mock.calls[0]?.[0].event).toEqual({
      action: 'close', caseId: 'case-1', date: '2026-12-11', outcome: 'Devolvida',
    })
  })

  it('mantém o filtro ao abrir e voltar da venda, sem recalcular datas no aparelho', async () => {
    const { service, user } = mount(page({ state: 'active', coverage: 'covered', expiring: true,
      expiresOn: '2024-02-29', deliveryDate: '2024-01-31' }), true)
    await user.click(await button('Garantias'))
    const select = await screen.findByLabelText('Filtrar garantias')
    for (const filter of ['expiring','active','expired','open']) {
      await user.selectOptions(select, filter)
      await waitFor(() => expect(service.queryWarranties).toHaveBeenLastCalledWith('comp-1',
        expect.objectContaining({ filter, offset: 0 })))
    }
    await screen.findByText('Vence em 29/02/2024')
    await user.click(await button('Abrir venda de Placa'))
    await user.click(await button('Voltar às garantias'))
    expect(await screen.findByLabelText('Filtrar garantias')).toHaveValue('open')
  })
})
