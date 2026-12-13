import { ToastProvider } from '../ui/Toast'
import './dialogTestSetup'
import { render as renderView, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { DEFAULT_INVENTORY_QUERY } from '../../domain/inventory'
import {
  PENDING_DISPOSAL_STORAGE_PREFIX,
  loadPendingDisposalMarker,
} from './pendingDisposalStorage'
import type { InventoryService, RecordDisposalInput } from '../../inventory/types'
import { InventorySection } from '../inventory/InventorySection'
import { resetAllDisposalCommandControllers } from './disposalCommandController'
import { detail as inventoryDetail, createDisposalService, disposalResult, type DetailOptions } from './adjustmentInventoryFixtures'

function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

interface Options {
  readonly options?: DetailOptions
  readonly service?: ReturnType<typeof createDisposalService> | InventoryService
  readonly onOpenSale?: (saleId: string) => void
}

function renderItem({ options = {}, service, onOpenSale }: Options = {}) {
  const fake = service ?? createDisposalService(() => inventoryDetail(options))
  const view = render(
    <InventorySection
      userId="user-1"
      companyId="comp-1"
      service={fake as InventoryService}
      query={DEFAULT_INVENTORY_QUERY}
      onQueryChange={vi.fn()}
      selectedItemId="item-1"
      onSelectItem={vi.fn()}
      onOpenAcquisition={vi.fn()}
      onOpenSale={onOpenSale}
      onSessionExpired={vi.fn()}
    />,
  )
  return { ...view, service: fake as ReturnType<typeof createDisposalService> }
}

async function fillDisposal(user: ReturnType<typeof userEvent.setup>, reason = 'irreparable_defect') {
  await user.click(await screen.findByRole('button', { name: 'Descartar peça' }))
  await user.selectOptions(await screen.findByLabelText('Motivo do descarte'), reason)
  await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))
  await screen.findByRole('heading', { name: 'Revisão do descarte' })
}

beforeEach(() => {
  window.sessionStorage.clear()
})
afterEach(() => {
  resetAllDisposalCommandControllers()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('Peça devolvida e descarte montados no detalhe da unidade', () => {
  it('peça devolvida: mostra o ciclo e leva à avaliação, sem botão de liberar (EST-03 é a única entrada)', async () => {
    const onOpenSale = vi.fn()
    const user = userEvent.setup()
    renderItem({ onOpenSale })
    expect(await screen.findByRole('heading', { level: 1, name: /Peça sintética SKU-0001/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Voltar ao disponível/ })).not.toBeInTheDocument()
    expect(screen.getByText(/só volta a ficar disponível quando uma avaliação aprovada for registrada/)).toBeInTheDocument()
    expect(screen.getByText(/Venda original registrada no ciclo/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Abrir venda original' }))
    expect(onOpenSale).toHaveBeenCalledWith('sale-1')

    await user.click(screen.getByRole('button', { name: 'Iniciar avaliação' }))
    expect(await screen.findByRole('heading', { name: /Registro técnico|Inspeção|Registrar/i })).toBeInTheDocument()
  })

  it('não mostra descarte para unidade vendida nem quando o serviço não tem as operações', async () => {
    const sold = renderItem({ options: { status: 'sold' } })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: 'Descartar peça' })).not.toBeInTheDocument()
    sold.unmount()

    const base = createDisposalService(() => inventoryDetail())
    const { recordDisposal: _r, ...withoutDisposal } = base
    void _r
    renderItem({ service: withoutDisposal as unknown as InventoryService })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: 'Descartar peça' })).not.toBeInTheDocument()
  })

  it('descarte com custo conhecido: revisa, confirma com a versão da unidade e relê o detalhe', async () => {
    const user = userEvent.setup()
    const { service } = renderItem()
    await fillDisposal(user)
    expect(screen.getAllByText(/Perda gerencial/).length).toBeGreaterThan(0)

    const readsBefore = service.getItemDetail.mock.calls.length
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    await waitFor(() => expect(service.recordDisposal).toHaveBeenCalledTimes(1))
    const input = service.recordDisposal.mock.calls[0]![0] as RecordDisposalInput
    expect(input).toMatchObject({ companyId: 'comp-1', itemId: 'item-1', expectedVersion: 6, reasonCode: 'irreparable_defect', disposalDate: '2026-12-11' })
    expect(input.idempotencyKey).toBeTruthy()

    const status = await screen.findByText(/Descarte registrado em 11\/12\/2026/)
    const notice = status.closest('[role="status"]') as HTMLElement
    await waitFor(() => expect(notice).toHaveFocus())
    await waitFor(() => expect(service.getItemDetail.mock.calls.length).toBeGreaterThan(readsBefore))
    expect(loadPendingDisposalMarker('user-1', 'comp-1')).toBeNull()
  })

  it('custo desconhecido: exige ciência e nunca mostra a perda como R$ 0,00', async () => {
    const user = userEvent.setup()
    const { service } = renderItem({ options: { total: null, cycleBase: null } })
    await fillDisposal(user)
    const confirm = screen.getByRole('button', { name: 'Confirmar descarte' })
    expect(confirm).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: /Entendo que a baixa será registrada/ }))
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() => expect(service.recordDisposal).toHaveBeenCalledTimes(1))
    expect(within(document.getElementById('ajustes-estoque')!).queryByText(/^R\$\s0,00$/)).not.toBeInTheDocument()
  })

  it('resposta incerta: mantém o marcador opaco e reenvia a MESMA tentativa pela mesma chave', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
      '00000000-4500-4000-8000-000000000450',
    )
    const user = userEvent.setup()
    const service = createDisposalService(() => inventoryDetail())
    service.recordDisposal.mockResolvedValueOnce({ ok: false, code: 'network', message: 'Falha de rede.' })
    renderItem({ service })
    await fillDisposal(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))

    const pending = await screen.findByRole('heading', { name: 'Confirmação pendente' })
    expect(pending).toHaveFocus()
    const sentKey = (service.recordDisposal.mock.calls[0]![0] as RecordDisposalInput).idempotencyKey
    expect(sentKey).toContain('450')

    const storageKey = `${PENDING_DISPOSAL_STORAGE_PREFIX}:user-1:comp-1`
    expect(window.sessionStorage.length).toBe(1)
    expect(window.sessionStorage.key(0)).toBe(storageKey)
    const rawStored = window.sessionStorage.getItem(storageKey)
    expect(rawStored).not.toBeNull()
    const parsedRaw = JSON.parse(rawStored!) as Record<string, unknown>
    expect(parsedRaw).toEqual({
      commandType: 'record_inventory_disposal',
      idempotencyKey: sentKey,
      itemId: 'item-1',
      startedAt: expect.any(String),
    })
    expect(Object.keys(parsedRaw).sort()).toEqual(['commandType', 'idempotencyKey', 'itemId', 'startedAt'])

    const marker = loadPendingDisposalMarker('user-1', 'comp-1')
    expect(marker).toEqual(parsedRaw)

    await user.click(screen.getByRole('button', { name: /Reenviar/ }))
    await waitFor(() => expect(service.recordDisposal).toHaveBeenCalledTimes(2))
    expect((service.recordDisposal.mock.calls[1]![0] as RecordDisposalInput).idempotencyKey).toBe(sentKey)
    await waitFor(() => expect(loadPendingDisposalMarker('user-1', 'comp-1')).toBeNull())
    expect(await screen.findByText(/já estava gravado e foi recuperado sem duplicação|Descarte registrado em/)).toBeInTheDocument()
  })

  it('recarga da página: só resta o marcador; verifica e depois cancela pelos métodos de Estoque', async () => {
    const user = userEvent.setup()
    const first = createDisposalService(() => inventoryDetail())
    first.recordDisposal.mockResolvedValueOnce({ ok: false, code: 'unknown', message: 'Sem resposta.' })
    const view = renderItem({ service: first })
    await fillDisposal(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    view.unmount()

    resetAllDisposalCommandControllers()
    const reloaded = createDisposalService(() => inventoryDetail())
    renderItem({ service: reloaded })
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    expect(screen.queryByRole('button', { name: /Reenviar/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Verificar/ }))
    await waitFor(() => expect(reloaded.checkDisposal).toHaveBeenCalledWith('comp-1', expect.any(String)))
    expect(reloaded.recordDisposal).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Cancelar tentativa/ }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    await waitFor(() => expect(reloaded.abandonDisposal).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(loadPendingDisposalMarker('user-1', 'comp-1')).toBeNull())
  })

  it('verificar encontra o descarte já gravado e o trata como concluído, sem duplicar', async () => {
    const user = userEvent.setup()
    const service = createDisposalService(() => inventoryDetail())
    service.recordDisposal.mockResolvedValueOnce({ ok: false, code: 'network', message: 'Falha de rede.' })
    renderItem({ service })
    await fillDisposal(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    await screen.findByRole('heading', { name: 'Confirmação pendente' })
    service.checkDisposal.mockImplementationOnce(async () => ({
      ok: true as const,
      data: {
        status: 'completed' as const,
        result: disposalResult({ companyId: 'comp-1', idempotencyKey: 'k', itemId: 'item-1', expectedVersion: 6, disposalDate: '2026-12-11', reasonCode: 'irreparable_defect' }, {}, true),
      },
    }))
    await user.click(screen.getByRole('button', { name: /Verificar/ }))
    expect(await screen.findByText(/já estava gravado e foi recuperado sem duplicação/)).toBeInTheDocument()
    expect(service.recordDisposal).toHaveBeenCalledTimes(1)
  })

  it('armazenamento de sessão indisponível: nada é enviado e o erro é mostrado', async () => {
    const user = userEvent.setup()
    const { service } = renderItem()
    await fillDisposal(user)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cheio')
    })
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    expect((await screen.findAllByText(/Nada foi enviado ao servidor/)).length).toBeGreaterThan(0)
    expect(service.recordDisposal).not.toHaveBeenCalled()
  })

  it('conflito de versão: nada foi gravado e a confirmação fica bloqueada até reler a unidade', async () => {
    const user = userEvent.setup()
    const service = createDisposalService(() => inventoryDetail())
    service.recordDisposal.mockResolvedValueOnce({ ok: false, code: 'version_conflict', message: 'A unidade mudou.', currentVersion: 7 })
    renderItem({ service })
    await fillDisposal(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    expect((await screen.findAllByText(/Nada foi gravado/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Confirmar descarte' })).toBeDisabled()
    expect(loadPendingDisposalMarker('user-1', 'comp-1')).toBeNull()
  })

  it('conflito de versão: carregar a versão atual descarta a revisão e a nova confirmação usa a versão vigente', async () => {
    const user = userEvent.setup()
    const service = createDisposalService(() => inventoryDetail())
    let current = inventoryDetail()
    service.getItemDetail.mockImplementation(async () => ({ ok: true, data: current }))
    service.recordDisposal.mockResolvedValueOnce({ ok: false, code: 'version_conflict', message: 'A unidade mudou.', currentVersion: 7 })
    renderItem({ service })
    await fillDisposal(user)
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    await screen.findByText(/A peça mudou depois desta revisão/)

    current = { ...current, row: { ...current.row, item: { ...current.row.item, version: 7 } } }
    await user.click(screen.getByRole('button', { name: 'Carregar versão atual' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Revisão do descarte' })).not.toBeInTheDocument())

    await user.selectOptions(await screen.findByLabelText('Motivo do descarte'), 'obsolete')
    await user.click(screen.getByRole('button', { name: 'Revisar efeito do descarte' }))
    await screen.findByRole('heading', { name: 'Revisão do descarte' })
    await user.click(screen.getByRole('button', { name: 'Confirmar descarte' }))
    await waitFor(() => expect(service.recordDisposal).toHaveBeenCalledTimes(2))
    expect((service.recordDisposal.mock.calls[1]![0] as RecordDisposalInput).expectedVersion).toBe(7)
  })

  it('unidade descartada mostra o registro com perda sem valor quando o custo era desconhecido', async () => {
    const base = inventoryDetail({ status: 'discarded', total: null, cycleBase: null })
    const record = {
      id: 'disp-1',
      itemId: 'item-1',
      cycleNumber: 2,
      disposalDate: '2026-12-10',
      competenceYear: 2026,
      competenceMonth: 12,
      reasonCode: 'obsolete' as const,
      reasonNote: null,
      previousStatus: 'returned_for_inspection' as const,
      costState: 'unknown' as const,
      baseCostCents: null,
      directCostCents: parseMoneyCents(0),
      directCostEntryCount: 0,
      managementLossCents: null,
      lossState: 'unavailable' as const,
      cashMovementCents: 0 as const,
      eventId: 'ev-1',
      actorUserId: 'user-1',
      recordedAt: '2026-12-10T12:00:00Z',
    }
    const service = createDisposalService(() => ({ ...base, disposal: record }))
    renderItem({ service })
    expect(await screen.findByRole('heading', { name: 'Descarte registrado' })).toBeInTheDocument()
    expect(screen.getByText('Sem movimento de caixa')).toBeInTheDocument()
    expect(screen.queryByText(/R\$\s0,00/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Descartar peça' })).not.toBeInTheDocument()
  })
})
