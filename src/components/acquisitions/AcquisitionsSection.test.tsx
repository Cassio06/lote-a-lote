import { render, screen, within } from '@testing-library/react'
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
import { parseMoneyCents } from '../../domain/contracts'
import { AcquisitionsSection } from './AcquisitionsSection'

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
    data: { found: false as const },
  }))

  const service: AcquisitionsService = {
    listAcquisitions,
    getAcquisitionDetail,
    createAcquisition,
    completeInitialCostAllocation,
    checkIdempotentCommandResult,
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
    },
  }
}

describe('EST-01 · Interface de Aquisições, reconciliação de resultado incerto e alocação pendente', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    clearAllPendingCommandMarkers()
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

  it('bloqueia edição em resultado incerto, grava apenas marcador opaco, permite reconciliar e reenviar mesma chave', async () => {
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

    // Passo 1
    await user.type(screen.getByLabelText('Identificação da aquisição'), 'Lote Teste Centavos')
    await user.type(screen.getByLabelText('Valor contratado (R$)'), '1,00')
    await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))

    // Passo 2 — 3 unidades idênticas com peso 1 cada
    await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Pente DDR4 8GB')
    await user.click(screen.getAllByRole('button', { name: 'Duplicar' })[0]!)
    await user.click(screen.getAllByRole('button', { name: 'Duplicar' })[0]!)

    const unit1Card = screen.getByRole('article', { name: 'Unidade 1' })
    const unit2Card = screen.getByRole('article', { name: 'Unidade 2' })
    const unit3Card = screen.getByRole('article', { name: 'Unidade 3' })
    expect(within(unit1Card).getByText(/0,34/)).toBeInTheDocument()
    expect(within(unit2Card).getByText(/0,33/)).toBeInTheDocument()
    expect(within(unit3Card).getByText(/0,33/)).toBeInTheDocument()

    // Passo 3 — Revisão
    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/Resultado incerto após perda da resposta/i)

    // Edição DEVE estar bloqueada enquanto resultado está incerto
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeDisabled()

    // Marcador em sessionStorage deve ser opaco (sem título, unidades ou valores) e restrito ao par (userId, companyId)
    const storedRaw = window.sessionStorage.getItem('hm:est01:pending-command:user-1:comp-1')
    expect(storedRaw).toBeTruthy()
    expect(storedRaw).not.toContain('Lote Teste Centavos')
    expect(storedRaw).not.toContain('Pente DDR4')
    expect(loadPendingCommandMarker('user-2', 'comp-1')).toBeNull()
    expect(loadPendingCommandMarker('user-1', 'comp-2')).toBeNull()

    // Reenvia exatamente a mesma confirmação com a MESMA chave de idempotência
    await user.click(screen.getByRole('button', { name: 'Reenviar mesma confirmação' }))

    expect(createSpy).toHaveBeenCalledTimes(2)
    const firstKey = (createSpy.mock.calls[0]![0] as CreateAcquisitionInput).idempotencyKey
    const secondKey = (createSpy.mock.calls[1]![0] as CreateAcquisitionInput).idempotencyKey
    expect(secondKey).toBe(firstKey)

    // Marcador limpo após sucesso e detalhe aberto
    expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Lote Teste Centavos' }),
    ).toBeInTheDocument()
  })

  it('mantém edição liberada após rejeição definitiva do servidor e libera edição quando servidor confirma ausência de commit', async () => {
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

    const checkSpy = vi.fn().mockResolvedValueOnce({
      ok: true as const,
      data: { found: false as const },
    })

    const fake = createFakeAcquisitionsService({
      createAcquisition: createSpy,
      checkIdempotentCommandResult: checkSpy,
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

    await user.type(screen.getByLabelText('Identificação da aquisição'), 'Compra Rejeição')
    await user.type(screen.getByLabelText('Valor contratado (R$)'), '100,00')
    await user.click(screen.getByRole('button', { name: 'Continuar para unidades' }))
    await user.type(screen.getByLabelText('Identificação da unidade #1'), 'Placa Vídeo')
    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))

    // 1. Rejeição definitiva do servidor (SKU duplicado) -> marcador limpo e edição liberada!
    await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Já existe uma unidade com este SKU/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeEnabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()

    // Edita normalmente e tenta confirmar de novo -> cai em erro incerto de rede
    await user.click(screen.getByRole('button', { name: 'Editar unidades' }))
    await user.type(screen.getByLabelText('Identificação da unidade #1'), ' RTX')
    await user.click(screen.getByRole('button', { name: 'Revisar antes de confirmar' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar aquisição' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/Resultado incerto/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeDisabled()

    // Verifica no servidor -> servidor confirma que NÃO foi gravado -> edição desbloqueia!
    await user.click(screen.getByRole('button', { name: 'Verificar se já foi gravada' }))
    expect(checkSpy).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('status')).toHaveTextContent(/não chegou a ser gravada/i)
    expect(screen.getByRole('button', { name: 'Editar unidades' })).toBeEnabled()
    expect(loadPendingCommandMarker('user-1', 'comp-1')).toBeNull()
  })

  it('permite concluir a primeira alocação pendente no detalhe e exibe confirmação auditável', async () => {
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

    const completeSpy = vi.fn().mockResolvedValue({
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
    })

    render(
      <AcquisitionsSection
        userId="user-1"
        companyId="comp-1"
        service={fake.service}
        onSessionExpired={vi.fn()}
      />,
    )

    expect(await screen.findByText('Kit Pendente D-04')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver detalhe' }))

    expect(await screen.findByText(/Alocação inicial de custo pendente \(D-04\)/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Concluir primeira alocação de custo' }))

    await user.click(screen.getByLabelText(/Manual em reais/i))
    await user.type(screen.getByLabelText(/Custo alocado \(R\$\) — #1/i), '0,60')
    await user.type(screen.getByLabelText(/Custo alocado \(R\$\) — #2/i), '0,40')
    await user.click(screen.getByRole('button', { name: 'Confirmar primeira alocação' }))

    expect(completeSpy).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/Custo inicial confirmado/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Concluir primeira alocação de custo' })).not.toBeInTheDocument()
    expect(screen.getByText(/Alocação inicial de custo confirmada \(manual\)/i)).toBeInTheDocument()
  })
})
