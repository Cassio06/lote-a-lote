import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../../domain/contracts'
import { loadPendingSaleAdjustmentCommandMarkers } from '../../sales/pendingSaleAdjustmentCommandStorage'
import type {
  ReconciledSaleAdjustmentCommand,
  RecordSaleAdjustmentInput,
  RecordSaleAdjustmentResult,
  RecordSaleChargeRecoveryInput,
  RecordSaleChargeRecoveryResult,
  RecordSaleRefundInput,
  RecordSaleRefundResult,
  SaleErrorCode,
  SaleResult,
  SalesAdjustmentOperations,
} from '../../sales/types'
import { deferred } from '../sales/saleTestFixtures'
import {
  getAdjustmentCommandController,
  resetAllAdjustmentCommandControllers,
  toOperationView,
  type AdjustmentAttempt,
  type AdjustmentCommandController,
} from './adjustmentCommandController'

const cents = (value: number) => parseMoneyCents(value)
const COMPANY = 'comp-1'
const USER = 'user-1'

function adjustmentInput(key = 'k-adjust'): RecordSaleAdjustmentInput {
  return {
    companyId: COMPANY,
    idempotencyKey: key,
    saleId: 'sale-1',
    expectedVersion: 7,
    adjustmentKind: 'physical_return',
    effectiveDate: '2026-04-20',
    reason: 'Devolução',
    cancelReceivableCents: null,
    lines: [{ saleLineId: 'line-1', physicalReturn: true, expectedItemVersion: 5, revenueAdjustmentCents: cents(60001) }],
  }
}

function adjustmentResult(input: RecordSaleAdjustmentInput, replayed = false): RecordSaleAdjustmentResult {
  return {
    replayed,
    executionId: 'exec-1',
    adjustmentId: 'adj-1',
    saleId: input.saleId,
    adjustmentKind: input.adjustmentKind,
    effectiveDate: input.effectiveDate,
    competenceYear: 2026,
    competenceMonth: 4,
    affectedLineCount: 1,
    returnedItemCount: 1,
    revenueAdjustmentCents: cents(60001),
    cancelledReceivableCents: cents(50001),
    costCompleteness: 'complete',
    reintegratedCostCents: cents(40000),
    profitImpactCents: parseMoneyCents(-20001, { allowNegative: true }),
    returnedItems: [],
    receivableRemainingCents: cents(0),
    receivableStatus: 'cancelled',
    cancelledReceivableTotalCents: cents(50001),
    adjustedRevenueTotalCents: cents(60001),
    refundableRemainingTotalCents: cents(50000),
    adjustmentStatus: 'partial_return',
    previousVersion: 7,
    version: 8,
    recordedAt: '2026-04-20T12:00:00Z',
  }
}

function refundInput(key = 'k-refund'): RecordSaleRefundInput {
  return {
    companyId: COMPANY,
    idempotencyKey: key,
    saleId: 'sale-1',
    expectedVersion: 8,
    sourceKind: 'sale_receipt',
    saleReceiptId: 'rec-1',
    amountCents: cents(30000),
    effectiveDate: '2026-05-02',
    reason: 'Devolução ao cliente',
  }
}

function refundResult(input: RecordSaleRefundInput, replayed = false): RecordSaleRefundResult {
  return {
    replayed,
    executionId: 'exec-2',
    refundId: 'ref-1',
    cashEntryId: 'cash-9',
    saleId: input.saleId,
    saleAdjustmentId: null,
    sourceKind: input.sourceKind,
    saleReceiptId: input.saleReceiptId ?? null,
    carriedReservationPaymentId: null,
    originReservationPaymentId: null,
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    paymentMethod: null,
    reason: input.reason,
    sourceRefundedTotalCents: input.amountCents,
    sourceRefundableRemainingCents: cents(0),
    saleRefundedTotalCents: input.amountCents,
    saleRefundableRemainingCents: cents(20000),
    previousVersion: 8,
    version: 9,
    recordedAt: '2026-05-02T12:00:00Z',
  }
}

function recoveryInput(key = 'k-recovery'): RecordSaleChargeRecoveryInput {
  return {
    companyId: COMPANY,
    idempotencyKey: key,
    saleId: 'sale-1',
    expectedVersion: 9,
    chargeId: 'charge-fee',
    amountCents: cents(5000),
    effectiveDate: '2026-05-10',
    reason: 'Taxa devolvida',
  }
}

function recoveryResult(input: RecordSaleChargeRecoveryInput, replayed = false): RecordSaleChargeRecoveryResult {
  return {
    replayed,
    executionId: 'exec-3',
    recoveryId: 'rec-1',
    cashEntryId: 'cash-10',
    saleId: input.saleId,
    saleAdjustmentId: null,
    chargeId: input.chargeId,
    chargeKind: 'sale_fee',
    amountCents: input.amountCents,
    effectiveDate: input.effectiveDate,
    competenceYear: 2026,
    competenceMonth: 5,
    paymentMethod: null,
    reason: input.reason,
    creditReference: null,
    chargeRecoveredTotalCents: input.amountCents,
    chargeRecoverableRemainingCents: cents(0),
    saleChargeRecoveredTotalCents: input.amountCents,
    previousVersion: 9,
    version: 10,
    recordedAt: '2026-05-10T12:00:00Z',
  }
}

const fail = (code: SaleErrorCode, message = `falha ${code}`) => ({ ok: false as const, code, message })

function makeService(overrides: Partial<SalesAdjustmentOperations> = {}) {
  const service = {
    recordAdjustment: vi.fn(async (input: RecordSaleAdjustmentInput): Promise<SaleResult<RecordSaleAdjustmentResult>> => ({ ok: true, data: adjustmentResult(input) })),
    recordRefund: vi.fn(async (input: RecordSaleRefundInput): Promise<SaleResult<RecordSaleRefundResult>> => ({ ok: true, data: refundResult(input) })),
    recordChargeRecovery: vi.fn(async (input: RecordSaleChargeRecoveryInput): Promise<SaleResult<RecordSaleChargeRecoveryResult>> => ({ ok: true, data: recoveryResult(input) })),
    checkAdjustmentCommandResult: vi.fn(async (): Promise<SaleResult<ReconciledSaleAdjustmentCommand>> => ({ ok: true, data: { status: 'not_found' } })),
    abandonAdjustmentCommand: vi.fn(async () => ({ ok: true as const, data: { outcome: 'abandoned' as const } })),
    ...overrides,
  }
  return service as typeof service & SalesAdjustmentOperations
}

const adjustAttempt = (key?: string): AdjustmentAttempt => ({ commandType: 'record_sale_adjustment', payload: adjustmentInput(key) })

/** Aguarda as promessas pendentes do controlador. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let controller: AdjustmentCommandController
let service: ReturnType<typeof makeService>

function setup(overrides: Partial<SalesAdjustmentOperations> = {}) {
  service = makeService(overrides)
  controller = getAdjustmentCommandController(service, USER, COMPANY)
  return controller
}

beforeEach(() => {
  window.sessionStorage.clear()
})
afterEach(() => {
  resetAllAdjustmentCommandControllers()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('adjustmentCommandController · gravação', () => {
  it('grava o marcador opaco antes de enviar e resolve com sucesso, limpando só o que resolveu', async () => {
    setup()
    expect(controller.submit(adjustAttempt())).toBe(true)

    // O marcador existe e não guarda valores, motivo nem datas.
    const markers = loadPendingSaleAdjustmentCommandMarkers(USER, COMPANY)
    expect(markers).toHaveLength(1)
    expect(Object.keys(markers[0]!).sort()).toEqual(['commandType', 'idempotencyKey', 'saleId', 'startedAt'])
    expect(JSON.stringify(window.sessionStorage)).not.toContain('Devolução')
    expect(controller.getSnapshot().activity).toBe('submitting')
    expect(toOperationView(controller.getSnapshot(), 'record_sale_adjustment')).toEqual({ status: 'saving' })

    await flush()
    const snapshot = controller.getSnapshot()
    expect(service.recordAdjustment).toHaveBeenCalledTimes(1)
    expect(snapshot.marker).toBeNull()
    expect(snapshot.confirmed).toBe(1)
    expect(snapshot.resolution).toMatchObject({ tone: 'success', commandType: 'record_sale_adjustment', saleId: 'sale-1' })
    expect(snapshot.resolution?.message).toMatch(/contra-receita de R\$\s600,01/)
    expect(snapshot.resolution?.message).toContain('1 unidade voltou ao estoque em avaliação')
    expect(loadPendingSaleAdjustmentCommandMarkers(USER, COMPANY)).toEqual([])
    expect(toOperationView(snapshot, 'record_sale_adjustment')).toMatchObject({ status: 'done' })
    expect(toOperationView(snapshot, 'record_sale_refund')).toEqual({ status: 'idle' })
  })

  it('despacha reembolso e recuperação de encargo para as operações certas', async () => {
    setup()
    controller.submit({ commandType: 'record_sale_refund', payload: refundInput() })
    await flush()
    expect(service.recordRefund).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().resolution?.message).toMatch(/Reembolso de R\$\s300,00 confirmado com saída no caixa/)

    controller.submit({ commandType: 'record_sale_charge_recovery', payload: recoveryInput() })
    await flush()
    expect(service.recordChargeRecovery).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().resolution?.message).toMatch(/Recuperação de R\$\s50,00/)
    expect(controller.getSnapshot().confirmed).toBe(2)
  })

  it('recusa definitiva limpa a pendência e distingue conflito de versão de outras falhas', async () => {
    setup({ recordAdjustment: vi.fn(async () => fail('version_conflict', 'A venda mudou.')) })
    controller.submit(adjustAttempt())
    await flush()
    const snapshot = controller.getSnapshot()
    expect(snapshot.marker).toBeNull()
    expect(snapshot.revision).toBe(1)
    expect(snapshot.confirmed).toBe(0)
    expect(snapshot.resolution?.message).toContain('A venda mudou. Nada foi gravado: confira os dados atualizados e revise novamente.')
    expect(toOperationView(snapshot, 'record_sale_adjustment')).toMatchObject({ status: 'version_conflict' })

    controller.dismissResolution()
    expect(controller.getSnapshot().resolution).toBeNull()
    controller.submit({ commandType: 'record_sale_refund', payload: refundInput() })
    await flush()
  })

  it('outras recusas definitivas viram falha com a mensagem do servidor', async () => {
    setup({ recordRefund: vi.fn(async () => fail('validation', 'Motivo obrigatório.')) })
    controller.submit({ commandType: 'record_sale_refund', payload: refundInput() })
    await flush()
    expect(toOperationView(controller.getSnapshot(), 'record_sale_refund')).toEqual({ status: 'failed', message: 'Motivo obrigatório.' })
  })

  it('recusa com teto de reembolso é tratada como dado desatualizado', async () => {
    setup({ recordRefund: vi.fn(async () => fail('refund_exceeds_source_cap', 'Teto excedido.')) })
    controller.submit({ commandType: 'record_sale_refund', payload: refundInput() })
    await flush()
    expect(controller.getSnapshot().resolution?.message).toContain('Nada foi gravado')
  })

  it('não envia nada quando o marcador não pode ser salvo', async () => {
    setup()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('cheio')
    })
    expect(controller.submit(adjustAttempt())).toBe(false)
    await flush()
    expect(service.recordAdjustment).not.toHaveBeenCalled()
    expect(controller.getSnapshot().resolution).toMatchObject({ tone: 'error' })
    expect(controller.getSnapshot().resolution?.message).toContain('Nada foi enviado ao servidor')
  })

  it('sessão expirada limpa marcadores e avisa o App', async () => {
    const onSessionExpired = vi.fn()
    setup({ recordAdjustment: vi.fn(async () => fail('session_expired')) })
    controller.setHandlers({ onSessionExpired })
    controller.submit(adjustAttempt())
    await flush()
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
    expect(loadPendingSaleAdjustmentCommandMarkers(USER, COMPANY)).toEqual([])
    expect(controller.getSnapshot().marker).toBeNull()
  })
})

describe('adjustmentCommandController · resultado incerto e reconciliação', () => {
  it('perda de resposta mantém o marcador, bloqueia novas operações e não repete sozinho', async () => {
    setup({ recordAdjustment: vi.fn(async () => fail('network')) })
    controller.submit(adjustAttempt())
    await flush()

    const snapshot = controller.getSnapshot()
    expect(snapshot.marker?.idempotencyKey).toBe('k-adjust')
    expect(snapshot.attempt).not.toBeNull()
    expect(snapshot.detail).toContain('A gravação pode ou não ter acontecido')
    expect(snapshot.attention).toBe(1)
    expect(toOperationView(snapshot, 'record_sale_adjustment')).toMatchObject({ status: 'uncertain' })

    expect(controller.submit({ commandType: 'record_sale_refund', payload: refundInput() })).toBe(false)
    expect(service.recordRefund).not.toHaveBeenCalled()
    expect(service.recordAdjustment).toHaveBeenCalledTimes(1)
  })

  it('exceção do serviço também é resultado incerto', async () => {
    setup({
      recordAdjustment: vi.fn(async () => {
        throw new Error('socket')
      }),
    })
    controller.submit(adjustAttempt())
    await flush()
    expect(controller.getSnapshot().marker).not.toBeNull()
  })

  it('reenvia a mesma tentativa com a mesma chave e reconhece a recuperação sem duplicação', async () => {
    const recordAdjustment = vi
      .fn<(input: RecordSaleAdjustmentInput) => Promise<SaleResult<RecordSaleAdjustmentResult>>>()
      .mockResolvedValueOnce(fail('unknown'))
      .mockImplementationOnce(async (input) => ({ ok: true, data: adjustmentResult(input, true) }))
    setup({ recordAdjustment })
    controller.submit(adjustAttempt('chave-original'))
    await flush()

    await controller.resend()
    expect(recordAdjustment).toHaveBeenCalledTimes(2)
    expect(recordAdjustment.mock.calls[0]![0]).toBe(recordAdjustment.mock.calls[1]![0])
    expect(recordAdjustment.mock.calls[1]![0].idempotencyKey).toBe('chave-original')
    const snapshot = controller.getSnapshot()
    expect(snapshot.marker).toBeNull()
    expect(snapshot.resolution?.message).toContain('já estava gravado e foi recuperado sem duplicação')
  })

  it('durante o reenvio o estado mostra a atividade e uma recusa de acesso mantém a pendência', async () => {
    const gate = deferred<SaleResult<RecordSaleAdjustmentResult>>()
    const recordAdjustment = vi
      .fn<(input: RecordSaleAdjustmentInput) => Promise<SaleResult<RecordSaleAdjustmentResult>>>()
      .mockResolvedValueOnce(fail('network'))
      .mockImplementationOnce(() => gate.promise)
    setup({ recordAdjustment })
    controller.submit(adjustAttempt())
    await flush()

    const resending = controller.resend()
    expect(controller.getSnapshot().activity).toBe('resending')
    gate.resolve(fail('forbidden', 'Sem acesso.'))
    await resending
    expect(controller.getSnapshot().marker).not.toBeNull()
    expect(controller.getSnapshot().detail).toBe('Sem acesso.')
    expect(controller.getSnapshot().activity).toBe('idle')
  })

  it.each([
    ['in_progress', 'ainda está em processamento'],
    ['not_found', 'Isso não prova que a operação falhou'],
  ] as const)('verificar com status %s mantém a pendência com a explicação certa', async (status, text) => {
    setup({
      recordAdjustment: vi.fn(async () => fail('network')),
      checkAdjustmentCommandResult: vi.fn(async () => ({ ok: true as const, data: { status } })),
    })
    controller.submit(adjustAttempt())
    await flush()
    await controller.check()
    expect(service.checkAdjustmentCommandResult).toHaveBeenCalledWith(COMPANY, 'record_sale_adjustment', 'k-adjust')
    expect(controller.getSnapshot().marker).not.toBeNull()
    expect(controller.getSnapshot().detail).toContain(text)
  })

  it('verificar encontra a gravação concluída e resolve como recuperada', async () => {
    setup({
      recordRefund: vi.fn(async () => fail('network')),
      checkAdjustmentCommandResult: vi.fn(async () => ({
        ok: true as const,
        data: { status: 'completed' as const, commandType: 'record_sale_refund' as const, result: refundResult(refundInput(), true) },
      })),
    })
    controller.submit({ commandType: 'record_sale_refund', payload: refundInput() })
    await flush()
    await controller.check()
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().resolution?.message).toContain('já estava gravado no caixa e foi recuperado sem duplicação')
    expect(controller.getSnapshot().confirmed).toBe(1)
  })

  it('verificar uma tentativa já cancelada libera as operações sem gravar', async () => {
    setup({
      recordAdjustment: vi.fn(async () => fail('network')),
      checkAdjustmentCommandResult: vi.fn(async () => ({ ok: true as const, data: { status: 'abandoned' as const } })),
    })
    controller.submit(adjustAttempt())
    await flush()
    await controller.check()
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().resolution).toMatchObject({ tone: 'info' })
    expect(controller.getSnapshot().confirmed).toBe(0)
  })

  it('falha ao consultar não perde a tentativa', async () => {
    setup({
      recordAdjustment: vi.fn(async () => fail('network')),
      checkAdjustmentCommandResult: vi.fn(async () => fail('network')),
    })
    controller.submit(adjustAttempt())
    await flush()
    await controller.check()
    expect(controller.getSnapshot().marker).not.toBeNull()
    expect(controller.getSnapshot().detail).toBe('Não foi possível consultar o servidor. A tentativa continua pendente.')
  })

  it('cancelar a tentativa libera as operações e não confirma gravação', async () => {
    setup({ recordAdjustment: vi.fn(async () => fail('network')) })
    controller.submit(adjustAttempt())
    await flush()
    await controller.abandon()
    expect(service.abandonAdjustmentCommand).toHaveBeenCalledWith(COMPANY, 'record_sale_adjustment', 'k-adjust')
    expect(controller.getSnapshot().marker).toBeNull()
    expect(controller.getSnapshot().resolution?.message).toContain('não gravou e não poderá mais gravar')
    expect(loadPendingSaleAdjustmentCommandMarkers(USER, COMPANY)).toEqual([])
  })

  it('cancelar quando a gravação já tinha acontecido a reconhece como concluída', async () => {
    setup({
      recordAdjustment: vi.fn(async () => fail('network')),
      abandonAdjustmentCommand: vi.fn(async () => ({
        ok: true as const,
        data: { outcome: 'completed' as const, commandType: 'record_sale_adjustment' as const, result: adjustmentResult(adjustmentInput(), true) },
      })),
    })
    controller.submit(adjustAttempt())
    await flush()
    await controller.abandon()
    expect(controller.getSnapshot().resolution).toMatchObject({ tone: 'success' })
    expect(controller.getSnapshot().confirmed).toBe(1)
  })

  it('após recarregar a página só resta o marcador: sem reenvio, mas com verificação e cancelamento', async () => {
    setup({ recordAdjustment: vi.fn(async () => fail('network')) })
    controller.submit(adjustAttempt())
    await flush()

    // Novo serviço = nova página; o armazenamento da sessão continua.
    const reloadedService = makeService()
    const reloaded = getAdjustmentCommandController(reloadedService, USER, COMPANY)
    expect(reloaded.getSnapshot().marker?.idempotencyKey).toBe('k-adjust')
    expect(reloaded.getSnapshot().attempt).toBeNull()
    await reloaded.resend()
    expect(reloadedService.recordAdjustment).not.toHaveBeenCalled()
    await reloaded.check()
    expect(reloadedService.checkAdjustmentCommandResult).toHaveBeenCalledTimes(1)
  })

  it('isola as pendências por empresa', async () => {
    setup({ recordAdjustment: vi.fn(async () => fail('network')) })
    controller.submit(adjustAttempt())
    await flush()
    const other = getAdjustmentCommandController(service, USER, 'comp-2')
    expect(other.getSnapshot().marker).toBeNull()
    expect(other.submit({ commandType: 'record_sale_refund', payload: { ...refundInput(), companyId: 'comp-2' } })).toBe(true)
    await flush()
  })
})

describe('toOperationView', () => {
  it('só reporta o comando do painel atual', async () => {
    setup({ recordAdjustment: vi.fn(async () => fail('network')) })
    controller.submit(adjustAttempt())
    await flush()
    const snapshot = controller.getSnapshot()
    expect(toOperationView(snapshot, 'record_sale_adjustment').status).toBe('uncertain')
    expect(toOperationView(snapshot, 'record_sale_charge_recovery')).toEqual({ status: 'idle' })
  })
})
