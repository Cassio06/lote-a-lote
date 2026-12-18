import '../adjustments/dialogTestSetup'
import { ToastProvider } from '../ui/Toast'
import { render as renderView, screen, waitFor, within } from '@testing-library/react'
import type { Bi03AnalyticsService } from '../../analytics'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllPendingCommandMarkers,
  loadPendingCommandMarker,
} from '../../acquisitions/pendingCommandStorage'
import type {
  AcquisitionDetail,
  AcquisitionSummary,
  AcquisitionsService,
  CompleteAllocationInput,
  CreateAcquisitionInput,
} from '../../acquisitions/types'
import {
  clearAllPendingFinanceCommandMarkers,
  loadPendingFinanceCommandMarker,
  savePendingFinanceCommandMarker,
} from '../../finance/pendingFinanceCommandStorage'
import type { CreateObligationInput, FinanceService } from '../../finance/types'
import { parseMoneyCents } from '../../domain/contracts'
import { AcquisitionsSection } from './AcquisitionsSection'


function render(ui: Parameters<typeof renderView>[0]) {
  return renderView(ui, { wrapper: ToastProvider })
}

function recoveryReader() {
  return vi.fn<Bi03AnalyticsService['queryPerformance']>().mockResolvedValue({
    ok: false, code: 'network', message: 'Leitura sintética',
  })
}

function createFakeAcquisitionsService(overrides: Partial<AcquisitionsService> = {}) {
  const listAcquisitions = vi.fn(
    async () => ({ ok: true as const, data: [] as readonly AcquisitionSummary[] }),
  )
  const getAcquisitionDetail = vi.fn(async () => ({
    ok: false as const,
    code: 'not_found' as const,
    message: 'Não encontrada',
  }))
  const createAcquisition = vi.fn(async (input: CreateAcquisitionInput) => ({
    ok: true as const,
    data: {
      replayed: false,
      executionId: 'exec-1',
      acquisitionId: 'acq-1',
      contractedAmountCents: input.contractedAmountCents,
      costAllocationMethod:
        input.allocationMode === 'manual' || input.allocationMode === 'proportional'
          ? input.allocationMode
          : null,
      costAllocatedAt:
        input.allocationMode === 'manual' || input.allocationMode === 'proportional'
          ? '2026-12-10T12:00:00Z'
          : null,
      allocationStatus:
        input.allocationMode === 'pending'
          ? ('pending' as const)
          : input.allocationMode === 'unknown_cost'
            ? ('unknown_cost' as const)
            : ('allocated' as const),
      itemCount: input.items.length,
      allocatedTotalCents:
        input.allocationMode === 'manual' || input.allocationMode === 'proportional'
          ? input.contractedAmountCents
          : null,
      items: input.items.map((item, index) => ({
        id: `item-${index + 1}`,
        sku: item.sku ?? `UNI-000${index + 1}`,
        category: item.category,
        title: item.title,
        allocated_cost_cents: item.allocated_cost_cents ?? null,
        event_id: `evt-${index + 1}`,
      })),
    },
  }))
  const completeInitialCostAllocation = vi.fn(async (input: CompleteAllocationInput) => ({
    ok: true as const,
    data: {
      replayed: false,
      executionId: 'exec-alloc-1',
      acquisitionId: input.acquisitionId,
      contractedAmountCents: parseMoneyCents(100),
      costAllocationMethod: input.allocationMode,
      costAllocatedAt: '2026-12-10T15:00:00Z',
      itemCount: input.allocations.length,
      allocatedTotalCents: parseMoneyCents(100),
      items: input.allocations.map((entry, index) => ({
        id: entry.item_id,
        sku: `RAM-000${index + 1}`,
        title: `Unidade ${index + 1}`,
        allocated_cost_cents: parseMoneyCents(index === 0 ? 34 : 33),
        event_id: `evt-alloc-${index + 1}`,
      })),
    },
  }))
  const checkIdempotentCommandResult = vi.fn(async () => ({
    ok: true as const,
    data: { status: 'not_found' as const },
  }))
  const abandonIdempotentCommand = vi.fn(async () => ({
    ok: true as const,
    data: { outcome: 'abandoned' as const },
  }))

  const service: AcquisitionsService = {
    listAcquisitions,
    getAcquisitionDetail,
    createAcquisition,
    completeInitialCostAllocation,
    checkIdempotentCommandResult,
    abandonIdempotentCommand,
    ...overrides,
  }

  return {
    service,
    spies: {
      listAcquisitions,
      getAcquisitionDetail,
      createAcquisition,
      completeInitialCostAllocation,
      checkIdempotentCommandResult,
      abandonIdempotentCommand,
    },
  }
}

describe('EST-01 · Interface de Aquisições, reconciliação segura e alocação pendente', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearAllPendingCommandMarkers()
    clearAllPendingFinanceCommandMarkers()
  })

  it.each(['paid_now', 'open'])('envia compra rápida %s em uma tela com o custo integral na unidade', async mode => {
    const user = userEvent.setup()
    const { service, spies } = createFakeAcquisitionsService()
    const queryPerformance = recoveryReader()
    render(<AcquisitionsSection userId="user-1" companyId="comp-1" service={service} onSessionExpired={vi.fn()}
      recoveryService={{ queryPerformance }} />)
    await user.click(screen.getByRole('button', { name: 'Compra rápida' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Compra rápida' })).toHaveFocus()
    await user.type(screen.getByLabelText('Título'), 'Placa sintética')
    await user.type(screen.getByLabelText('Categoria'), 'GPU')
    await user.type(screen.getByLabelText('Custo (R$)'), '120,01')
    if (mode === 'open') {
      await user.selectOptions(screen.getByLabelText('Pagamento'), mode)
      const due = screen.getByLabelText('Vencimento')
      await user.type(due, '2027-01-10')
      expect(due).toHaveValue('2027-01-10')
    }
    expect(screen.getByText('Mais detalhes').parentElement).not.toHaveAttribute('open')
    await user.click(screen.getByText('Mais detalhes'))
    await user.type(screen.getByLabelText('Frete adicional (R$)'), '9,99')
    await user.type(screen.getByLabelText('Preço anunciado (R$)'), '175,55')
    await user.type(screen.getByLabelText('Procedência'), 'Nota sintética')
    await user.click(screen.getByRole('button', { name: 'Salvar compra' }))
    await waitFor(() => expect(queryPerformance).toHaveBeenCalledTimes(2))
    expect(spies.createAcquisition).toHaveBeenCalledWith(expect.objectContaining({
      acquisitionType: 'single_item', allocationMode: 'manual', contractedAmountCents: 12001,
      directFreightCents: 999, provenanceNote: 'Nota sintética',
      items: [{ title: 'Placa sintética', category: 'GPU', condition: 'used', allocated_cost_cents: 13000, listed_price_cents: 17555 }],
      paymentSetup: { supplier: { mode, amount_cents: 13000, counterparty_name: null,
        ...(mode === 'open' ? { due_date: '2027-01-10' } : { payment_date: expect.any(String), payment_method: 'pix' }) } },
    }))
  })

  it('exibe estados carregando, erro com recuperação e lista vazia', async () => {
    const user = userEvent.setup()
    const deferred: {
      resolve?: (value: { ok: false; code: 'network'; message: string }) => void
    } = {}

    const fake = createFakeAcquisitionsService({
      listAcquisitions: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              deferred.resolve = resolve
            }),
        )
        .mockResolvedValueOnce({ ok: true, data: [] }),
    })

    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        onSessionExpired={vi.fn()}
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent(/Carregando aquisições/i)

    deferred.resolve?.({
      ok: false,
      code: 'network',
      message: 'Falha temporária de conexão ao consultar aquisições.',
    })

    expect(await screen.findByRole('alert')).toHaveTextContent(/Falha temporária de conexão/i)
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    expect(
      await screen.findByRole('heading', { level: 2, name: /Nenhuma aquisição cadastrada ainda/i }),
    ).toBeInTheDocument()
  })

  it('bloqueia edição em resultado incerto, grava marcador opaco e reenvia exatamente a mesma chave', async () => {
    const user = userEvent.setup()

    const createdDetail: AcquisitionDetail = {
      acquisition: {
        id: 'acq-100',
        company_id: 'comp-1',
        acquisition_type: 'lot',
        title: 'Lote Teste Centavos',
        status: 'open',
        competence_date: '2026-12-10',
        currency_code: 'BRL',
        contracted_amount_cents: parseMoneyCents(100),
        cost_allocation_method: 'proportional',
        cost_allocated_at: '2026-12-10T12:00:00Z',
        notes: null,
        source_system: 'app',
        recorded_by_source: 'user',
        created_by: 'user-1',
        recorded_at: '2026-12-10T12:00:00Z',
        updated_at: '2026-12-10T12:00:00Z',
      },
      items: [
        {
          id: 'item-1',
          company_id: 'comp-1',
          origin_acquisition_id: 'acq-100',
          sku: 'RAM-0001',
          category: 'Memória RAM',
          title: 'Pente DDR4 8GB',
          brand: null,
          model: null,
          serial_number: null,
          condition: 'used',
          operational_status: 'pending_inspection',
          entry_date: '2026-12-10',
          currency_code: 'BRL',
          allocated_cost_cents: parseMoneyCents(34),
          listed_price_cents: null,
          notes: null,
          recorded_by_source: 'user',
          created_by: 'user-1',
          recorded_at: '2026-12-10T12:00:00Z',
          updated_at: '2026-12-10T12:00:00Z',
          version: 1,
        },
        {
          id: 'item-2',
          company_id: 'comp-1',
          origin_acquisition_id: 'acq-100',
          sku: 'RAM-0002',
          category: 'Memória RAM',
          title: 'Pente DDR4 8GB',
          brand: null,
          model: null,
          serial_number: null,
          condition: 'used',
          operational_status: 'pending_inspection',
          entry_date: '2026-12-10',
          currency_code: 'BRL',
          allocated_cost_cents: parseMoneyCents(33),
          listed_price_cents: null,
          notes: null,
          recorded_by_source: 'user',
          created_by: 'user-1',
          recorded_at: '2026-12-10T12:00:01Z',
          updated_at: '2026-12-10T12:00:01Z',
          version: 1,
        },
        {
          id: 'item-3',
          company_id: 'comp-1',
          origin_acquisition_id: 'acq-100',
          sku: 'RAM-0003',
          category: 'Memória RAM',
          title: 'Pente DDR4 8GB',
          brand: null,
          model: null,
          serial_number: null,
          condition: 'used',
          operational_status: 'pending_inspection',
          entry_date: '2026-12-10',
          currency_code: 'BRL',
          allocated_cost_cents: parseMoneyCents(33),
          listed_price_cents: null,
          notes: null,
          recorded_by_source: 'user',
          created_by: 'user-1',
          recorded_at: '2026-12-10T12:00:02Z',
          updated_at: '2026-12-10T12:00:02Z',
          version: 1,
        },
      ],
      events: [],
      allocatedSumCents: parseMoneyCents(100),
      allocationStatus: 'allocated',
    }

    const createSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'Resposta perdida na rede. Verifique antes de editar.',
      })
      .mockResolvedValueOnce({
        ok: true as const,
        data: {
          replayed: true,
          executionId: 'exec-100',
          acquisitionId: 'acq-100',
          contractedAmountCents: parseMoneyCents(100),
          costAllocationMethod: 'proportional' as const,
          costAllocatedAt: '2026-12-10T12:00:00Z',
          allocationStatus: 'allocated' as const,
          itemCount: 3,
          allocatedTotalCents: parseMoneyCents(100),
          items: [],
        },
      })

    const fake = createFakeAcquisitionsService({
      createAcquisition: createSpy,
      getAcquisitionDetail: vi.fn().mockResolvedValue({ ok: true, data: createdDetail }),
    })

    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        initialView="create"
        onSessionExpired={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Nome da compra'), 'Lote Teste Centavos')
    await user.type(screen.getByLabelText('Valor contratado (R$)'), '1,00')
    await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))

    await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Pente DDR4 8GB')
    await user.type(screen.getByLabelText(/^Categoria/), 'Memória RAM')
    await user.click(screen.getAllByRole('button', { name: 'Duplicar' })[0]!)
    await user.click(screen.getAllByRole('button', { name: 'Duplicar' })[0]!)

    const unit1Card = screen.getByRole('article', { name: 'Unidade 1' })
    const unit2Card = screen.getByRole('article', { name: 'Unidade 2' })
    const unit3Card = screen.getByRole('article', { name: 'Unidade 3' })
    expect(within(unit1Card).getByText(/0,34/)).toBeInTheDocument()
    expect(within(unit2Card).getByText(/0,33/)).toBeInTheDocument()
    expect(within(unit3Card).getByText(/0,33/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/Resultado incerto após perda da resposta/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeDisabled()

    const storedRaw = window.sessionStorage.getItem('hm:est01:pending-command:user-1:comp-1')
    expect(storedRaw).toBeTruthy()
    expect(storedRaw).not.toContain('Lote Teste Centavos')
    expect(storedRaw).not.toContain('Pente DDR4')
    expect(loadPendingCommandMarker('user-2', 'comp-1')).toBeNull()
    expect(loadPendingCommandMarker('user-1', 'comp-2')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Reenviar mesma confirmação' }))

    expect(createSpy).toHaveBeenCalledTimes(2)
    const firstKey = (createSpy.mock.calls[0]![0] as CreateAcquisitionInput).idempotencyKey
    const secondKey = (createSpy.mock.calls[1]![0] as CreateAcquisitionInput).idempotencyKey
    expect(secondKey).toBe(firstKey)

    expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Lote Teste Centavos' }),
    ).toBeInTheDocument()
  })

  it('NÃO libera edição quando recibo está ausente ou em processamento; só libera após rejeição definitiva ou abandono confirmado no servidor', async () => {
    const user = userEvent.setup()

    const createSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'duplicate_sku' as const,
        message: 'Já existe uma unidade com este SKU na empresa.',
      })
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'Conexão interrompida.',
      })

    const checkSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, data: { status: 'in_progress' as const } })
      .mockResolvedValueOnce({ ok: true as const, data: { status: 'not_found' as const } })

    const abandonSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { outcome: 'abandoned' as const },
    })

    const fake = createFakeAcquisitionsService({
      createAcquisition: createSpy,
      checkIdempotentCommandResult: checkSpy,
      abandonIdempotentCommand: abandonSpy,
    })

    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        initialView="create"
        onSessionExpired={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Nome da compra'), 'Compra Rejeição')
    await user.type(screen.getByLabelText('Valor contratado (R$)'), '100,00')
    await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))
    await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Placa Vídeo')
    await user.type(screen.getByLabelText(/^Categoria/), 'Memória RAM')
    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))

    // 1. Rejeição definitiva do servidor -> edição liberada e marcador limpo
    await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Já existe uma unidade com este SKU/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeEnabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()

    // 2. Perda de resposta -> resultado incerto -> trava edição e grava marcador
    await user.click(screen.getByRole('button', { name: 'Editar unidades' }))
    await user.type(screen.getByLabelText('Identificação da unidade #1'), ' RTX')
    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Resultado incerto/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeDisabled()

    // 3. Consulta retorna 'in_progress' -> MANTÉM trava e marcador!
    await user.click(screen.getByRole('button', { name: 'Verificar se já foi gravada' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/ainda está em processamento/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeDisabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).not.toBeNull()

    // 4. Consulta retorna 'not_found' -> MANTÉM trava e marcador (recibo ausente != rejeição definitiva)!
    await user.click(screen.getByRole('button', { name: 'Verificar se já foi gravada' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Nenhum recibo confirmado até o momento/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeDisabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).not.toBeNull()

    // 5. Abandono explícito no servidor -> registra tombstone, limpa marcador e desbloqueia edição!
    await user.click(
      screen.getByRole('button', { name: 'Cancelar tentativa anterior e liberar edição' }),
    )
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(abandonSpy).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('status')).toHaveTextContent(/cancelada definitivamente no servidor/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeEnabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()
  })

  it('aplica o mesmo contrato de resultado incerto e abandono seguro à conclusão da primeira alocação pendente', async () => {
    const user = userEvent.setup()

    const pendingDetail: AcquisitionDetail = {
      acquisition: {
        id: 'acq-pend',
        company_id: 'comp-1',
        acquisition_type: 'kit',
        title: 'Kit Pendente D-04',
        status: 'open',
        competence_date: '2026-12-10',
        currency_code: 'BRL',
        contracted_amount_cents: parseMoneyCents(100),
        cost_allocation_method: null,
        cost_allocated_at: null,
        notes: null,
        source_system: 'app',
        recorded_by_source: 'user',
        created_by: 'user-1',
        recorded_at: '2026-12-10T12:00:00Z',
        updated_at: '2026-12-10T12:00:00Z',
      },
      items: [
        {
          id: 'u-1',
          company_id: 'comp-1',
          origin_acquisition_id: 'acq-pend',
          sku: 'KIT-0001',
          category: 'CPU',
          title: 'CPU Teste',
          brand: null,
          model: null,
          serial_number: null,
          condition: 'used',
          operational_status: 'pending_inspection',
          entry_date: '2026-12-10',
          currency_code: 'BRL',
          allocated_cost_cents: null,
          listed_price_cents: null,
          notes: null,
          recorded_by_source: 'user',
          created_by: 'user-1',
          recorded_at: '2026-12-10T12:00:00Z',
          updated_at: '2026-12-10T12:00:00Z',
          version: 1,
        },
        {
          id: 'u-2',
          company_id: 'comp-1',
          origin_acquisition_id: 'acq-pend',
          sku: 'KIT-0002',
          category: 'Placa-mãe',
          title: 'Placa-mãe Teste',
          brand: null,
          model: null,
          serial_number: null,
          condition: 'used',
          operational_status: 'pending_inspection',
          entry_date: '2026-12-10',
          currency_code: 'BRL',
          allocated_cost_cents: null,
          listed_price_cents: null,
          notes: null,
          recorded_by_source: 'user',
          created_by: 'user-1',
          recorded_at: '2026-12-10T12:00:01Z',
          updated_at: '2026-12-10T12:00:01Z',
          version: 1,
        },
      ],
      events: [],
      allocatedSumCents: null,
      allocationStatus: 'pending',
    }

    const allocatedDetail: AcquisitionDetail = {
      ...pendingDetail,
      acquisition: {
        ...pendingDetail.acquisition,
        cost_allocation_method: 'manual',
        cost_allocated_at: '2026-12-10T15:00:00Z',
      },
      items: [
        { ...pendingDetail.items[0]!, allocated_cost_cents: parseMoneyCents(60), version: 2 },
        { ...pendingDetail.items[1]!, allocated_cost_cents: parseMoneyCents(40), version: 2 },
      ],
      events: [
        {
          id: 'evt-alloc-1',
          company_id: 'comp-1',
          item_id: 'u-1',
          acquisition_id: 'acq-pend',
          event_type: 'adjustment_note',
          previous_status: 'pending_inspection',
          new_status: 'pending_inspection',
          business_date: '2026-12-10',
          recorded_at: '2026-12-10T15:00:00Z',
          actor_user_id: 'user-1',
          actor_source: 'user',
          command_execution_id: 'exec-alloc-1',
          summary: 'Alocação inicial de custo confirmada (manual)',
          details: {},
        },
      ],
      allocatedSumCents: parseMoneyCents(100),
      allocationStatus: 'allocated',
    }

    const completeSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'Resposta perdida na alocação.',
      })
      .mockResolvedValueOnce({
        ok: true as const,
        data: {
          replayed: false,
          executionId: 'exec-alloc-1',
          acquisitionId: 'acq-pend',
          contractedAmountCents: parseMoneyCents(100),
          costAllocationMethod: 'manual' as const,
          costAllocatedAt: '2026-12-10T15:00:00Z',
          itemCount: 2,
          allocatedTotalCents: parseMoneyCents(100),
          items: [],
        },
      })

    const checkSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { status: 'not_found' as const },
    })

    const abandonSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { outcome: 'abandoned' as const },
    })

    const fake = createFakeAcquisitionsService({
      listAcquisitions: vi.fn().mockResolvedValue({
        ok: true,
        data: [
          {
            acquisition: pendingDetail.acquisition,
            itemCount: 2,
            allocatedSumCents: null,
            allocationStatus: 'pending',
          },
        ],
      }),
      getAcquisitionDetail: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: pendingDetail })
        .mockResolvedValueOnce({ ok: true, data: allocatedDetail }),
      completeInitialCostAllocation: completeSpy,
      checkIdempotentCommandResult: checkSpy,
      abandonIdempotentCommand: abandonSpy,
    })

    const queryPerformance = recoveryReader()
    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        recoveryService={{ queryPerformance }}
        onSessionExpired={vi.fn()}
      />,
    )

    expect(await screen.findByText('Kit Pendente D-04')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver detalhe de Kit Pendente D-04' }))

    expect(await screen.findByText(/Alocação inicial de custo pendente/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Concluir primeira alocação de custo' }))

    await user.click(screen.getByLabelText(/Manual em reais/i))
    await user.type(screen.getByLabelText(/Custo alocado \(R\$\) — #1/i), '0,60')
    await user.type(screen.getByLabelText(/Custo alocado \(R\$\) — #2/i), '0,40')
    await user.click(screen.getByRole('button', { name: 'Confirmar primeira alocação' }))

    // Perda de resposta bloqueia inputs de alocação
    expect(await screen.findByRole('alert')).toHaveTextContent(/Resultado incerto após perda da resposta/i)
    expect(screen.getByLabelText(/Custo alocado \(R\$\) — #1/i)).toBeDisabled()

    // Recibo ausente mantém trava e marcador
    await user.click(screen.getByRole('button', { name: 'Verificar se já foi confirmada' }))
    expect(screen.getByLabelText(/Custo alocado \(R\$\) — #1/i)).toBeDisabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).not.toBeNull()

    // Abandono no servidor libera inputs com nova chave e permite confirmar
    await user.click(
      screen.getByRole('button', { name: 'Cancelar tentativa anterior e liberar edição' }),
    )
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(abandonSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText(/Custo alocado \(R\$\) — #1/i)).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Confirmar primeira alocação' }))
    expect(completeSpy).toHaveBeenCalledTimes(2)
    expect(
      (completeSpy.mock.calls[0]![0] as CompleteAllocationInput).idempotencyKey,
    ).not.toBe((completeSpy.mock.calls[1]![0] as CompleteAllocationInput).idempotencyKey)

    expect(await screen.findByText(/Custo inicial confirmado/i)).toBeInTheDocument()
    await waitFor(() => expect(queryPerformance).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Concluir primeira alocação de custo' })).not.toBeInTheDocument()
    expect(screen.getByText(/Alocação inicial de custo confirmada \(manual\)/i)).toBeInTheDocument()
  })

  it('FIN-01 · exige revisão explícita de valor/data ao abrir obrigação na aquisição, usa cobertura do servidor e reconcilia após erro incerto e F5', async () => {
    const user = userEvent.setup()

    const acqDetail: AcquisitionDetail = {
      acquisition: {
        id: 'acq-fin-1',
        company_id: 'comp-1',
        acquisition_type: 'lot',
        title: 'Compra com Frete Adicional',
        status: 'open',
        competence_date: '2026-12-10',
        currency_code: 'BRL',
        contracted_amount_cents: parseMoneyCents(100000),
        direct_freight_cents: parseMoneyCents(5000),
        freight_mode: 'additional',
        cost_allocation_method: 'manual',
        cost_allocated_at: '2026-12-10T10:00:00Z',
        notes: null,
        source_system: 'app',
        recorded_by_source: 'user',
        created_by: 'user-1',
        recorded_at: '2026-12-10T10:00:00Z',
        updated_at: '2026-12-10T10:00:00Z',
      },
      items: [],
      events: [],
      allocatedSumCents: parseMoneyCents(105000),
      allocationStatus: 'allocated',
    }

    const createObligationSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        code: 'network' as const,
        message: 'Resposta perdida ao abrir obrigação.',
      })
    const checkCommandSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { status: 'not_found' as const },
    })
    const abandonCommandSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { outcome: 'abandoned' as const },
    })

    const fakeFinance: FinanceService = {
      queryOverview: vi.fn(async () => ({
        ok: true as const,
        data: {
          companyId: 'comp-1',
          businessDate: '2026-12-11',
          timezone: 'America/Sao_Paulo',
          hasOpeningBalance: false,
          // Servidor reporta cobertura total (R$ 400 já coberto, R$ 650 descoberto), independente de paginação
          acquisitionCoverage: {
            acquisitionId: 'acq-fin-1',
            contractedAmountCents: parseMoneyCents(100000),
            directFreightCents: parseMoneyCents(5000),
            freightMode: 'additional' as const,
            distributableBaseCents: parseMoneyCents(105000),
            activeObligationCount: 2,
            coveredTotalCents: 40000n,
            coveredSupplierCents: 40000n,
            coveredFreightCents: 0n,
            hasActiveFreightObligation: false,
            uncoveredTotalCents: parseMoneyCents(65000),
          },
          cashCompany: {
            entryCount: 0,
            totalInflowsCents: 0n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 0n,
          },
          cashFiltered: {
            entryCount: 0,
            totalInflowsCents: 0n,
            totalOutflowsCents: 0n,
            netRegisteredMovementsCents: 0n,
            byOrigin: {
              acquisition_supplier: 0n,
              acquisition_freight: 0n,
              direct_item_cost: 0n,
              general_expense: 0n,
            },
          },
          obligationsSummary: {
            totalCount: 2,
            openCount: 2,
            partiallyPaidCount: 0,
            paidCount: 0,
            totalExpectedRemainingCents: 40000n,
            overdueCount: 0,
            overdueRemainingCents: 0n,
            noDueDateOpenCount: 2,
          },
          obligationsFilteredTotal: 2,
          obligations: [],
          cashEntries: [],
          unlinkedDirectCosts: [],
        },
      })),
      getObligationDetail: vi.fn(),
      createObligation: createObligationSpy,
      recordSettlement: vi.fn(),
      checkCommandResult: checkCommandSpy,
      abandonCommand: abandonCommandSpy,
    }

    // Salva outro marcador financeiro (settlement) para validar limpeza escopada
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'fin01-other-settlement',
      obligationId: 'ob-other',
      startedAt: '2026-12-11T12:00:00.000Z',
    })

    const fake = createFakeAcquisitionsService({
      getAcquisitionDetail: vi.fn().mockResolvedValue({ ok: true, data: acqDetail }),
    })

    const { unmount } = render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        financeService={fakeFinance}
        initialDetail={{ acquisitionId: 'acq-fin-1', banner: null }}
        onSessionExpired={vi.fn()}
      />,
    )

    expect(await screen.findByText(/Coberto por obrigações ativas/i)).toHaveTextContent(
      /R\$\s*400,00.*Saldo descoberto:\s*R\$\s*650,00/i,
    )

    await user.click(screen.getByRole('button', { name: 'Abrir obrigação financeira' }))
    expect(screen.getByLabelText(/Valor devido/i)).toHaveValue('650,00')

    await user.click(screen.getByLabelText(/Confirmar quitação integral imediata no caixa/i))
    expect(screen.getByLabelText(/Data efetiva do pagamento/i)).toHaveValue('2026-12-11')

    await user.click(screen.getByRole('button', { name: 'Revisar obrigação' }))
    expect(screen.getByText(/Revisão antes de confirmar a obrigação/i)).toBeInTheDocument()
    expect(screen.getByText(/Data efetiva:\s*11\/12\/2026/i)).toBeInTheDocument()

    // Enquanto existir outro marcador pendente na mesma empresa, NÃO sobrescreve nem envia
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura de obrigação' }))
    expect(createObligationSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/Já existe outra confirmação financeira que ainda precisa ser verificada/i)
    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'record_financial_settlement',
        obligationId: 'ob-other',
      }),
    ).not.toBeNull()

    // Após resolver a pendência anterior, o envio segue normalmente
    clearAllPendingFinanceCommandMarkers()
    await user.click(screen.getByRole('button', { name: 'Confirmar abertura de obrigação' }))
    expect(createObligationSpy).toHaveBeenCalledTimes(1)
    const sentInput = createObligationSpy.mock.calls[0]![0] as CreateObligationInput
    expect(sentInput.originalAmountCents).toBe(65000)
    expect(sentInput.initialPaymentCents).toBe(65000)
    expect(sentInput.initialPaymentDate).toBe('2026-12-11')

    // Perda de resposta grava somente marcador opaco e mantém trava
    const marker = loadPendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'create_financial_obligation',
      acquisitionId: 'acq-fin-1',
    })
    expect(marker?.idempotencyKey).toBe(sentInput.idempotencyKey)

    // Insere marcador paralelo de outro fluxo para confirmar limpeza escopada na resolução
    savePendingFinanceCommandMarker('user-1', 'comp-1', {
      commandType: 'record_financial_settlement',
      idempotencyKey: 'fin01-other-settlement',
      obligationId: 'ob-other',
      startedAt: '2026-12-11T12:00:00.000Z',
    })

    // Simula F5: desmonta e remonta componente sem payload em memória
    unmount()
    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        financeService={fakeFinance}
        initialDetail={{ acquisitionId: 'acq-fin-1', banner: null }}
        onSessionExpired={vi.fn()}
      />,
    )

    expect(
      await screen.findByText(/Prévia dos dados indisponível após recarga da página/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Reenviar mesma confirmação/i }),
    ).not.toBeInTheDocument()

    // not_found isolado mantém o bloqueio e o marcador
    await user.click(screen.getByRole('button', { name: 'Verificar no servidor' }))
    expect(checkCommandSpy).toHaveBeenCalledWith(
      'comp-1',
      'create_financial_obligation',
      sentInput.idempotencyKey,
    )
    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'create_financial_obligation',
        acquisitionId: 'acq-fin-1',
      }),
    ).not.toBeNull()

    // Abandono no servidor limpa apenas o marcador desta tentativa e preserva o de settlement
    await user.click(
      screen.getByRole('button', { name: /Cancelar tentativa anterior e liberar edição/i }),
    )
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirmar cancelamento' }))
    expect(abandonCommandSpy).toHaveBeenCalledWith(
      'comp-1',
      'create_financial_obligation',
      sentInput.idempotencyKey,
    )
    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'create_financial_obligation',
        acquisitionId: 'acq-fin-1',
      }),
    ).toBeNull()
    expect(
      loadPendingFinanceCommandMarker('user-1', 'comp-1', {
        commandType: 'record_financial_settlement',
        obligationId: 'ob-other',
      }),
    ).not.toBeNull()
  })

  it('FIN-01 (P1.1) · impede envio de compra com pagamento inicial quando sessionStorage falha, preserva chave e mantém recuperação após recarga', async () => {
    const user = userEvent.setup()
    const createSpy = vi.fn().mockResolvedValueOnce({
      ok: false as const,
      code: 'network' as const,
      message: 'Resposta perdida na rede após envio autorizado.',
    })
    const checkSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { status: 'not_found' as const },
    })
    const fake = createFakeAcquisitionsService({
      createAcquisition: createSpy,
      checkIdempotentCommandResult: checkSpy,
    })

    const { unmount } = render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        initialView="create"
        onSessionExpired={vi.fn()}
      />,
    )

    // Passo 1: compra com pagamento inicial à vista (efeito financeiro imediato no caixa)
    await user.type(screen.getByLabelText('Nome da compra'), 'Compra à Vista Blindada')
    await user.type(screen.getByLabelText('Valor contratado (R$)'), '1000,00')
    await user.selectOptions(screen.getByLabelText('Situação com o fornecedor'), 'paid_now')
    await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))

    // Passo 2: unidade + alocação proporcional (padrão aloca 100% da base distribuível na unidade única)
    await user.type(screen.getByLabelText('Identificação da unidade #1'), 'GPU Teste P1.1')
    await user.type(screen.getByLabelText(/^Categoria/), 'Memória RAM')
    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))

    expect(
      screen.getByRole('heading', { level: 2, name: /Revisão financeira e saídas efetivas no caixa/i }),
    ).toBeInTheDocument()

    // Storage inacessível impede envio (0 chamadas ao RPC), exibe erro recuperável e preserva a chave
    let attemptedKey: string | null = null
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((_k, raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as { idempotencyKey?: string }
        attemptedKey = parsed.idempotencyKey ?? null
      } catch {
        // ignore
      }
      throw new Error('SecurityError: sessionStorage unavailable')
    })
    try {
      await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))
      expect(createSpy).not.toHaveBeenCalled()
      expect(attemptedKey).toMatch(/^est01-acq-/)
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /Não foi possível salvar o marcador de segurança na sessão do navegador/i,
      )
      expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()
    } finally {
      setItemSpy.mockRestore()
    }

    // Ao restabelecer storage, reenvio usa exatamente a mesma chave e conteúdo preservados
    const retryButton = screen.getByRole('button', { name: 'Tentar confirmar novamente' })
    expect(retryButton).toBeEnabled()
    await user.click(retryButton)

    expect(createSpy).toHaveBeenCalledTimes(1)
    const sent = createSpy.mock.calls[0]![0] as CreateAcquisitionInput
    expect(sent.idempotencyKey).toBe(attemptedKey)
    expect(sent.title).toBe('Compra à Vista Blindada')
    expect(sent.paymentSetup?.supplier?.mode).toBe('paid_now')

    // Marcador opaco gravado sem vazar payload financeiro e recuperação após F5 preservada
    const storedRaw = window.sessionStorage.getItem('hm:est01:pending-command:user-1:comp-1')
    expect(storedRaw).toBeTruthy()
    expect(storedRaw).not.toContain('Compra à Vista Blindada')
    expect(storedRaw).not.toContain('100000')
    expect(loadPendingCommandMarker('user-1', 'comp-1')?.idempotencyKey).toBe(attemptedKey)

    // Simula F5 (recarga): banner de reconciliação usa a mesma chave sem reenviar automaticamente
    unmount()
    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        onSessionExpired={vi.fn()}
      />,
    )
    expect(
      await screen.findByRole('heading', { name: /Confirmação anterior com resultado incerto/i }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Verificar confirmação pendente' }))
    expect(checkSpy).toHaveBeenCalledWith('comp-1', 'create_acquisition_with_items', attemptedKey)
    expect(createSpy).toHaveBeenCalledTimes(1)
  })

  describe('AUD-D · cadastro de compra em linguagem comum', () => {
    function renderCreate(overrides: Partial<AcquisitionsService> = {}) {
      const createSpy = vi.fn().mockResolvedValue({
        ok: false as const,
        code: 'validation' as const,
        message: 'Parada de teste.',
      })
      const fake = createFakeAcquisitionsService({ createAcquisition: createSpy, ...overrides })
      render(
        <AcquisitionsSection
          userId="user-1"
          companyId="comp-1"
          service={fake.service}
          initialView="create"
          onSessionExpired={vi.fn()}
        />,
      )
      return { createSpy }
    }

    it('nomeia o primeiro campo como "Nome da compra" e não usa termos internos no passo 1', async () => {
      renderCreate()
      expect(screen.getByLabelText('Nome da compra')).toBeInTheDocument()
      expect(screen.queryByText(/Identificação da aquisição/i)).toBeNull()
      expect(document.body.textContent).not.toMatch(/nulo|base distribuível|maior resto|rateio/i)
      await userEvent.setup().click(screen.getByLabelText(/Custo de aquisição desconhecido/i))
      expect(screen.getAllByText(/ainda não informado/i).length).toBeGreaterThan(0)
      expect(document.body.textContent).not.toMatch(/nulo/i)
    })

    it('começa com a categoria vazia, exige o preenchimento e explica o que fazer', async () => {
      const user = userEvent.setup()
      const { createSpy } = renderCreate()
      await user.type(screen.getByLabelText('Nome da compra'), 'Compra sem categoria')
      await user.type(screen.getByLabelText('Valor contratado (R$)'), '100,00')
      await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))
      await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Peça')

      const category = screen.getByLabelText(/^Categoria/)
      expect(category).toHaveValue('')
      expect(category).toBeRequired()
      await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(/Informe a categoria da unidade #1/i)
      expect(screen.queryByRole('button', { name: 'Confirmar aquisição' })).toBeNull()
      expect(createSpy).not.toHaveBeenCalled()
    })

    it('compra de 1 peça não pede modo de divisão, peso nem prévia e envia o mesmo payload de antes', async () => {
      const user = userEvent.setup()
      const { createSpy } = renderCreate()
      await user.type(screen.getByLabelText('Nome da compra'), 'Compra de uma peça')
      await user.type(screen.getByLabelText('Valor contratado (R$)'), '1000,00')
      await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))
      await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Placa de vídeo')
      await user.type(screen.getByLabelText(/^Categoria/), 'GPU')

      expect(screen.queryByRole('radio', { name: /Proporcional por pesos/i })).toBeNull()
      expect(screen.queryByRole('radio', { name: /Manual em reais/i })).toBeNull()
      expect(screen.queryByLabelText(/Peso ou estimativa/i)).toBeNull()
      expect(screen.queryByText(/Previsto:/)).toBeNull()
      expect(screen.getByTestId('single-unit-cost')).toHaveTextContent(/R\$\s*1\.000,00/)
      expect(screen.queryByText(/Custo desconhecido selecionado/i)).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
      await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))

      expect(createSpy).toHaveBeenCalledTimes(1)
      const sent = createSpy.mock.calls[0]![0] as CreateAcquisitionInput
      expect(sent.allocationMode).toBe('proportional')
      expect(sent.contractedAmountCents).toBe(parseMoneyCents(100000))
      expect(sent.items).toHaveLength(1)
      expect(sent.items[0]).toMatchObject({
        title: 'Placa de vídeo',
        category: 'GPU',
        allocated_cost_cents: null,
        allocation_weight: 1,
      })
    })

    it('compra de 1 peça com custo não informado continua permitida e não vira R$ 0,00', async () => {
      const user = userEvent.setup()
      const { createSpy } = renderCreate()
      await user.type(screen.getByLabelText('Nome da compra'), 'Peça sem custo')
      await user.click(screen.getByLabelText(/Custo de aquisição desconhecido/i))
      await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))
      await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Fonte')
      await user.type(screen.getByLabelText(/^Categoria/), 'Fonte')
      await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
      await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))

      const sent = createSpy.mock.calls[0]![0] as CreateAcquisitionInput
      expect(sent.allocationMode).toBe('unknown_cost')
      expect(sent.contractedAmountCents).toBeNull()
      expect(sent.items[0]).toMatchObject({ allocated_cost_cents: null, allocation_weight: null })
    })

    it('ao passar de 1 para 2 peças a escolha de divisão volta com o que já estava digitado', async () => {
      const user = userEvent.setup()
      renderCreate()
      await user.type(screen.getByLabelText('Nome da compra'), 'Lote de duas')
      await user.type(screen.getByLabelText('Valor contratado (R$)'), '10,00')
      await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))
      await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Pente A')
      await user.type(screen.getByLabelText(/^Categoria/), 'Memória RAM')

      await user.click(screen.getByRole('button', { name: 'Adicionar unidade' }))
      expect(screen.queryByTestId('single-unit-cost')).toBeNull()
      await user.click(screen.getByRole('radio', { name: /Proporcional por pesos/i }))
      const weight1 = screen.getByLabelText(/Peso ou estimativa — unidade #1/i)
      await user.clear(weight1)
      await user.type(weight1, '3')

      await user.click(screen.getByRole('button', { name: 'Remover unidade 2' }))
      expect(screen.getByTestId('single-unit-cost')).toBeInTheDocument()
      expect(screen.queryByLabelText(/Peso ou estimativa/i)).toBeNull()

      await user.click(screen.getByRole('button', { name: 'Duplicar' }))
      expect(screen.queryByTestId('single-unit-cost')).toBeNull()
      expect(screen.getByRole('radio', { name: /Proporcional por pesos/i })).toBeChecked()
      expect(screen.getByLabelText(/Peso ou estimativa — unidade #1/i)).toHaveValue('3')
    })
  })
})
