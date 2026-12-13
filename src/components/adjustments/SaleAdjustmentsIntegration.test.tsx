import { ToastProvider } from '../ui/Toast'
import './dialogTestSetup'
import { act, render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadPendingSaleAdjustmentCommandMarkers } from '../../sales/pendingSaleAdjustmentCommandStorage'
import type { RecordSaleAdjustmentInput, RecordSaleAdjustmentResult, SaleDetail, SaleResult } from '../../sales/types'
import { resetAllPendingSaleControllers } from '../sales/pendingSaleController'
import { deferred } from '../sales/saleTestFixtures'
import { SalesSection } from '../sales/SalesSection'
import { resetAllAdjustmentCommandControllers } from './adjustmentCommandController'
import {
  VERSIONS,
  adjustmentFailure,
  createAdjustmentService,
  createVersionSource,
  kitDetail,
  type FakeAdjustmentService,
} from './adjustmentSaleFixtures'
import type { ItemVersionSource } from './currentItemVersions'

const money = (value: string) => new RegExp(value.replace('R$ ', 'R\\$\\s').replace(/\./g, '\\.'))
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

interface Options {
  readonly detail?: SaleDetail
  readonly inventory?: ItemVersionSource | null
  readonly service?: FakeAdjustmentService
}

function renderSale({ detail = kitDetail(), inventory = createVersionSource(), service = createAdjustmentService() }: Options = {}) {
  service.getSaleDetail.mockImplementation(async () => ({ ok: true, data: detail }))
  const onSessionExpired = vi.fn()
  const view = render(
    <SalesSection
      userId="user-1"
      companyId="comp-1"
      service={service}
      inventoryService={inventory}
      initialSaleId="sale-1"
      onSessionExpired={onSessionExpired}
    />,
  )
  return { ...view, service, inventory, onSessionExpired }
}

async function openPhysicalReturn(user: ReturnType<typeof userEvent.setup>, unit = 'GPU Teste') {
  await openAdjustments()
  await user.click(screen.getByRole('checkbox', { name: new RegExp(unit) }))
  await user.click(screen.getByRole('button', { name: 'Continuar com a devolução' }))
}

async function reviewReturn(user: ReturnType<typeof userEvent.setup>, reason = 'Cliente devolveu a placa') {
  await user.type(await screen.findByLabelText('Motivo do ajuste'), reason)
  await user.click(screen.getByRole('button', { name: 'Revisar efeitos' }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})
afterEach(() => {
  resetAllAdjustmentCommandControllers()
  resetAllPendingSaleControllers()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

async function openAdjustments() {
  const summary = await screen.findByText('Devolução e estorno', { selector: 'summary' })
  if (!summary.closest('details')?.open) await userEvent.click(summary)
  return screen.findByRole('heading', { name: 'Ajustes pós-venda' })
}

describe('Ajustes pós-venda montados no detalhe da venda', () => {
  it('mostra o histórico original com a seleção de linhas do kit e não aparece sem as operações no serviço', async () => {
    const { unmount } = renderSale()
    await screen.findByRole('heading', { name: 'Ajustes pós-venda' })
    expect(screen.getByRole('checkbox', { name: /GPU Teste/ })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Placa-mãe Teste/ })).toBeInTheDocument()
    unmount()

    const { recordAdjustment: _a, ...rest } = createAdjustmentService()
    void _a
    const partial = rest as unknown as FakeAdjustmentService
    partial.getSaleDetail.mockImplementation(async () => ({ ok: true, data: kitDetail() }))
    render(<SalesSection userId="user-1" companyId="comp-1" service={partial} initialSaleId="sale-1" onSessionExpired={vi.fn()} />)
    await screen.findByRole('heading', { name: /Venda para/ })
    expect(screen.queryByRole('heading', { name: 'Ajustes pós-venda' })).not.toBeInTheDocument()
  })

  it('lê a versão vigente da unidade no estoque e confirma com ela, nunca com a versão após a venda', async () => {
    const user = userEvent.setup()
    const { service, inventory } = renderSale()
    await openPhysicalReturn(user)
    await reviewReturn(user)

    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    expect(inventory?.getItemDetail).toHaveBeenCalledTimes(1)
    expect(inventory?.getItemDetail).toHaveBeenCalledWith('comp-1', 'item-1')

    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))
    await waitFor(() => expect(service.recordAdjustment).toHaveBeenCalledTimes(1))
    const input = service.recordAdjustment.mock.calls[0]![0] as RecordSaleAdjustmentInput
    expect(input.lines).toEqual([
      { saleLineId: 'line-1', physicalReturn: true, expectedItemVersion: VERSIONS['item-1'], revenueAdjustmentCents: 60001 },
    ])
    expect(input.lines[0]!.expectedItemVersion).not.toBe(5)
    expect(input.expectedVersion).toBe(7)
    expect(input.idempotencyKey).toBeTruthy()
  })

  it('sem fonte de versão do estoque, bloqueia a devolução física e nunca envia', async () => {
    const user = userEvent.setup()
    const { service } = renderSale({ inventory: null })
    await openPhysicalReturn(user)
    await reviewReturn(user)

    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    expect(screen.getByText(/versão atual da unidade no estoque não está disponível neste ambiente/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeDisabled()
    expect(service.recordAdjustment).not.toHaveBeenCalled()
  })

  it('falha ao ler a versão vira erro de revisão com nova tentativa, sem revisão parcial', async () => {
    const user = userEvent.setup()
    const inventory = createVersionSource()
    inventory.getItemDetail
      .mockResolvedValueOnce({ ok: false, code: 'network', message: 'Sem conexão com o estoque.' })
    const { service } = renderSale({ inventory })
    await openPhysicalReturn(user)
    await reviewReturn(user)

    expect(await screen.findByText('Sem conexão com o estoque.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Revisão do ajuste' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Tentar revisar de novo' }))
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    expect(inventory.getItemDetail).toHaveBeenCalledTimes(2)
    expect(service.recordAdjustment).not.toHaveBeenCalled()
  })

  it('sessão expirada ao ler a versão encerra a sessão pelo callback', async () => {
    const user = userEvent.setup()
    const inventory = createVersionSource()
    inventory.getItemDetail.mockResolvedValueOnce({ ok: false, code: 'session_expired', message: 'Sessão expirada.' })
    const { onSessionExpired } = renderSale({ inventory })
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
  })

  it('descarta a revisão quando a venda é relida com outra versão', async () => {
    const user = userEvent.setup()
    const service = createAdjustmentService()
    let detail = kitDetail()
    const inventory = createVersionSource()
    service.getSaleDetail.mockImplementation(async () => ({ ok: true, data: detail }))
    render(
      <SalesSection userId="user-1" companyId="comp-1" service={service} inventoryService={inventory} initialSaleId="sale-1" onSessionExpired={vi.fn()} />,
    )
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })

    detail = kitDetail({}, { version: 8 })
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))

    expect(await screen.findByText(/Os dados da venda mudaram depois da revisão/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Revisão do ajuste' })).not.toBeInTheDocument()
    expect(service.recordAdjustment).not.toHaveBeenCalled()
  })

  it('depois de confirmar, volta ao histórico, relê a venda e leva o foco ao aviso do resultado', async () => {
    const user = userEvent.setup()
    const { service } = renderSale()
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    const readsBefore = service.getSaleDetail.mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))

    const status = await screen.findByText(/Devolução física com ajuste gerencial confirmado/)
    const notice = status.closest('[role="status"]') as HTMLElement
    await waitFor(() => expect(notice).toHaveFocus())
    expect(await screen.findByRole('heading', { name: 'Ajustes pós-venda' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Revisão do ajuste' })).not.toBeInTheDocument()
    await waitFor(() => expect(service.getSaleDetail.mock.calls.length).toBeGreaterThan(readsBefore))
    expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')).toEqual([])

    await user.click(within(notice).getByRole('button', { name: 'Fechar aviso' }))
    expect(document.getElementById('ajustes-pos-venda-titulo')).toHaveFocus()
  })

  it('cancelar devolve o foco ao botão que abriu o fluxo ou ao título da seção', async () => {
    const user = userEvent.setup()
    renderSale()
    await openPhysicalReturn(user)
    await user.click(await screen.findByRole('button', { name: 'Voltar' }))
    await screen.findByRole('heading', { name: 'Ajustes pós-venda' })
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    expect(screen.getByRole('button', { name: 'Continuar com a devolução' })).toBeInTheDocument()
  })

  it('resposta incerta: mantém o marcador, trava novos ajustes e reenvia a MESMA tentativa pela mesma chave', async () => {
    const user = userEvent.setup()
    const service = createAdjustmentService()
    const response = deferred<SaleResult<RecordSaleAdjustmentResult>>()
    service.recordAdjustment.mockReturnValueOnce(response.promise)
    renderSale({ service })
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))

    const summary = screen.getByText('Devolução e estorno', { selector: 'summary' })
    expect(service.recordAdjustment).toHaveBeenCalledTimes(1)
    expect(within(summary).queryByText('Confirmação pendente')).not.toBeInTheDocument()
    await act(async () => response.resolve(adjustmentFailure('network')))

    const pending = await screen.findByRole('heading', { name: 'Confirmação pendente' })
    expect(pending).toHaveFocus()
    // A pendência nunca fica escondida: o bloco segue aberto, sinaliza a pendência e não fecha.
    expect(summary.closest('details')).toHaveAttribute('open')
    expect(within(summary).getByText('Confirmação pendente')).toBeInTheDocument()
    await user.click(summary)
    expect(summary.closest('details')).toHaveAttribute('open')
    expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')).toHaveLength(1)
    const firstKey = (service.recordAdjustment.mock.calls[0]![0] as RecordSaleAdjustmentInput).idempotencyKey
    expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')[0]!.idempotencyKey).toBe(firstKey)

    await user.click(screen.getByRole('button', { name: /Reenviar/ }))
    await waitFor(() => expect(service.recordAdjustment).toHaveBeenCalledTimes(2))
    expect((service.recordAdjustment.mock.calls[1]![0] as RecordSaleAdjustmentInput).idempotencyKey).toBe(firstKey)
    await waitFor(() => expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')).toEqual([]))
    expect(await screen.findByText(/Devolução física com ajuste gerencial confirmado/)).toBeInTheDocument()
  })

  it('recarga da página: só resta o marcador; verifica e cancela sem reenvio', async () => {
    const user = userEvent.setup()
    const service = createAdjustmentService()
    service.recordAdjustment.mockResolvedValueOnce(adjustmentFailure('network'))
    const first = renderSale({ service })
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    first.unmount()

    // Nova página: controladores em memória descartados, sessionStorage preservado.
    resetAllAdjustmentCommandControllers()
    resetAllPendingSaleControllers()
    const reloaded = createAdjustmentService()
    renderSale({ service: reloaded })
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    expect(screen.queryByRole('button', { name: /Reenviar/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Verificar/ }))
    await waitFor(() => expect(reloaded.checkAdjustmentCommandResult).toHaveBeenCalledTimes(1))
    expect(reloaded.recordAdjustment).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Cancelar tentativa/ }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    await waitFor(() => expect(reloaded.abandonAdjustmentCommand).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')).toEqual([]))
  })

  it('armazenamento de sessão indisponível: nada é enviado e o erro é mostrado', async () => {
    const user = userEvent.setup()
    const { service } = renderSale()
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cheio')
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))
    expect((await screen.findAllByText(/Nada foi enviado ao servidor/)).length).toBeGreaterThan(0)
    expect(service.recordAdjustment).not.toHaveBeenCalled()
  })

  it('conflito de versão: avisa que nada foi gravado e exige atualizar antes de revisar de novo', async () => {
    const user = userEvent.setup()
    const service = createAdjustmentService()
    service.recordAdjustment.mockResolvedValueOnce({ ok: false, code: 'version_conflict', message: 'A venda mudou.' })
    renderSale({ service })
    await openPhysicalReturn(user)
    await reviewReturn(user)
    await screen.findByRole('heading', { name: 'Revisão do ajuste' })
    await user.click(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' }))
    expect((await screen.findAllByText(/Nada foi gravado/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Confirmar devolução e ajuste' })).toBeDisabled()
    expect(loadPendingSaleAdjustmentCommandMarkers('user-1', 'comp-1')).toEqual([])
  })

  it('reembolso efetivo: monta as origens reais, avisa sobre sinal sem vínculo e envia a entrada revisada', async () => {
    const user = userEvent.setup()
    const detail = kitDetail({
      carriedReservationPayments: [
        { ...kitDetail().carriedReservationPayments[0]!, id: undefined, reservationPaymentId: 'rpay-sem-id' },
      ],
    })
    const { service } = renderSale({ detail })
    await screen.findByRole('heading', { name: 'Ajustes pós-venda' })
    await user.click(screen.getByRole('button', { name: 'Registrar reembolso efetivo' }))

    expect(await screen.findByText(/não tem o identificador do vínculo/)).toBeInTheDocument()
    const select = screen.getByLabelText('Origem do dinheiro devolvido')
    const options = within(select).getAllByRole('option').map((option) => option.textContent)
    expect(options.join('|')).toMatch(money('R$ 300,00'))
    expect(options.join('|')).not.toMatch(/Sinal reaproveitado/)

    await user.selectOptions(select, 'sale_receipt:rec-1')
    await user.clear(screen.getByLabelText('Valor devolvido (R$)'))
    await user.type(screen.getByLabelText('Valor devolvido (R$)'), '100,00')
    await user.type(screen.getByLabelText('Motivo do reembolso'), 'Devolução ao cliente')
    await user.click(screen.getByRole('button', { name: 'Revisar reembolso' }))
    await screen.findByRole('heading', { name: 'Revisão do reembolso' })
    await user.click(screen.getByRole('button', { name: 'Confirmar reembolso efetivo' }))

    await waitFor(() => expect(service.recordRefund).toHaveBeenCalledTimes(1))
    expect(service.recordRefund.mock.calls[0]![0]).toMatchObject({
      saleId: 'sale-1',
      sourceKind: 'sale_receipt',
      saleReceiptId: 'rec-1',
      amountCents: 10000,
      expectedVersion: 7,
    })
    expect(await screen.findByText(/Reembolso de R\$\s100,00 confirmado com saída no caixa/)).toBeInTheDocument()
  })

  it('recuperação de encargo e desabilitação quando não há origem ou encargo', async () => {
    const user = userEvent.setup()
    const { service, unmount } = renderSale()
    await screen.findByRole('heading', { name: 'Ajustes pós-venda' })
    await user.click(screen.getByRole('button', { name: 'Registrar recuperação de encargo' }))
    await user.selectOptions(await screen.findByLabelText('Encargo recuperado'), 'charge-fee')
    await user.type(screen.getByLabelText('Valor recuperado (R$)'), '20,00')
    await user.type(screen.getByLabelText('Motivo da recuperação'), 'Taxa devolvida pelo marketplace')
    await user.click(screen.getByRole('button', { name: 'Revisar recuperação' }))
    await screen.findByRole('heading', { name: 'Revisão da recuperação' })
    await user.click(screen.getByRole('button', { name: 'Confirmar recuperação de encargo' }))
    await waitFor(() => expect(service.recordChargeRecovery).toHaveBeenCalledTimes(1))
    unmount()

    renderSale({ detail: kitDetail({ receipts: [], carriedReservationPayments: [], charges: [] }) })
    await screen.findByRole('heading', { name: 'Ajustes pós-venda' })
    expect(screen.getByRole('button', { name: 'Registrar reembolso efetivo' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Registrar recuperação de encargo' })).toBeDisabled()
    expect(screen.getByText('Esta venda não tem encargo que possa ser recuperado.')).toBeInTheDocument()
  })

  it('troca de usuário ou empresa remove marcadores de outro contexto ao montar', async () => {
    window.sessionStorage.setItem('hm.neg04.pending-sale-adjustment-command.v1:user-0:comp-9', '[]')
    window.sessionStorage.setItem('hm.neg04.pending-inventory-disposal.v1:user-0:comp-9', '{}')
    window.sessionStorage.setItem('hm.neg04.pending-inventory-disposal.v1:user-1:comp-1', '{}')
    renderSale()
    await screen.findByRole('heading', { name: 'Ajustes pós-venda' })
    await flush()
    expect(window.sessionStorage.getItem('hm.neg04.pending-sale-adjustment-command.v1:user-0:comp-9')).toBeNull()
    expect(window.sessionStorage.getItem('hm.neg04.pending-inventory-disposal.v1:user-0:comp-9')).toBeNull()
    expect(window.sessionStorage.getItem('hm.neg04.pending-inventory-disposal.v1:user-1:comp-1')).toBe('{}')
  })
})
