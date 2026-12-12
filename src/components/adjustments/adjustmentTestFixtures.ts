import { parseMoneyCents } from '../../domain/contracts'
import type {
  AdjustmentDraftView,
  AdjustmentReviewView,
  DisposalDraftView,
  DisposalPieceView,
  DisposalReviewView,
  OriginalSaleView,
  ReturnedPieceView,
  SaleLineView,
} from './adjustmentTypes'

/** Fixtures sintéticas de teste: nenhum dado real e nenhum contrato de serviço. */
const cents = (value: number) => parseMoneyCents(value)
/** Efeitos de ajuste e perda são negativos; o contrato de dinheiro exige liberar o sinal. */
const signed = (value: number) => parseMoneyCents(value, { allowNegative: true })

export const BUSINESS_DATE = '2026-12-11'

export function makeSaleLine(overrides: Partial<SaleLineView> = {}): SaleLineView {
  return {
    lineId: 'linha-1',
    unitLabel: 'GPU RTX 4070 Teste',
    sku: 'GPU-4070',
    serial: 'SN-0001',
    cycleNumber: 1,
    allocatedPriceCents: cents(120000),
    unitCostCents: cents(80000),
    state: 'sold',
    selectable: true,
    ...overrides,
  }
}

export function makeKitSale(overrides: Partial<OriginalSaleView> = {}): OriginalSaleView {
  return {
    saleId: 'venda-1',
    saleCode: 'V-0001',
    saleDate: '2026-03-10',
    customerLabel: 'Cliente Sintético',
    version: 7,
    chargedAmountCents: cents(250001),
    isKit: true,
    lines: [
      makeSaleLine({ lineId: 'linha-1', unitLabel: 'GPU RTX 4070 Teste', serial: 'SN-0001', allocatedPriceCents: cents(120001) }),
      makeSaleLine({
        lineId: 'linha-2',
        unitLabel: 'Placa-mãe B650 Teste',
        sku: 'MB-B650',
        serial: 'SN-0002',
        allocatedPriceCents: cents(80000),
        unitCostCents: null,
      }),
      makeSaleLine({
        lineId: 'linha-3',
        unitLabel: 'Memória 32 GB Teste',
        sku: 'RAM-32',
        serial: null,
        allocatedPriceCents: cents(50000),
        unitCostCents: cents(0),
        state: 'returned',
        selectable: false,
        unavailableReason: 'Esta unidade já foi devolvida e está em avaliação.',
      }),
    ],
    history: [
      { key: 'h1', label: 'Venda confirmada', date: '2026-03-10', amountCents: cents(250001) },
      { key: 'h2', label: 'Sinal aplicado', date: '2026-03-02', amountCents: cents(20000), note: 'Reaproveitado da reserva' },
      { key: 'h3', label: 'Recebimento', date: '2026-03-12', amountCents: cents(30000), note: 'Taxa retida de R$ 50,00' },
    ],
    ...overrides,
  }
}

export function makeAdjustmentDraft(overrides: Partial<AdjustmentDraftView> = {}): AdjustmentDraftView {
  return {
    reversalDate: '2026-04-20',
    includeRefund: true,
    refundDate: '2026-05-02',
    refundAmount: '500,00',
    ...overrides,
  }
}

export function makeAdjustmentReview(overrides: Partial<AdjustmentReviewView> = {}): AdjustmentReviewView {
  return {
    forDraft: makeAdjustmentDraft(),
    saleVersion: 7,
    affectedLineLabels: ['GPU RTX 4070 Teste'],
    balanceToCancelCents: cents(50000),
    refundCeilingCents: cents(50000),
    effectiveRefundCents: cents(50000),
    retainedChargesCents: cents(5000),
    effects: [
      {
        key: 'e1',
        kind: 'sale_adjustment',
        label: 'Ajuste gerencial da venda',
        effectiveDate: '2026-04-20',
        competenceMonth: '2026-04',
        amountCents: signed(-40000),
        cashMovement: 'none',
        note: 'Março mantém o lucro original.',
      },
      {
        key: 'e2',
        kind: 'balance_cancellation',
        label: 'Cancelamento de saldo a receber',
        effectiveDate: '2026-04-20',
        competenceMonth: null,
        amountCents: cents(50000),
        cashMovement: 'none',
      },
      {
        key: 'e3',
        kind: 'cash_refund',
        label: 'Reembolso efetivo',
        effectiveDate: '2026-05-02',
        competenceMonth: '2026-05',
        amountCents: signed(-50000),
        cashMovement: 'outflow',
      },
    ],
    blockers: [],
    warnings: [],
    ...overrides,
  }
}

export function makeReturnedPiece(overrides: Partial<ReturnedPieceView> = {}): ReturnedPieceView {
  return {
    itemId: 'peca-1',
    label: 'GPU RTX 4070 Teste',
    sku: 'GPU-4070',
    serial: 'SN-0001',
    cycleNumber: 2,
    status: 'returned_for_inspection',
    returnedOn: '2026-04-20',
    originalSaleCode: 'V-0001',
    version: 3,
    inspection: { status: 'completed', summary: 'Funcional, sem avarias', updatedAt: '2026-04-22T14:00:00Z' },
    baseCostCents: cents(65000),
    cycleDirectCostCents: cents(4000),
    totalCostCents: cents(69000),
    canReturnToAvailable: true,
    ...overrides,
  }
}

export function makeDisposalPiece(overrides: Partial<DisposalPieceView> = {}): DisposalPieceView {
  return {
    itemId: 'peca-1',
    label: 'GPU RTX 4070 Teste',
    sku: 'GPU-4070',
    serial: 'SN-0001',
    cycleNumber: 2,
    statusLabel: 'Em avaliação após devolução',
    version: 3,
    remainingCostCents: cents(65000),
    ...overrides,
  }
}

export function makeDisposalDraft(overrides: Partial<DisposalDraftView> = {}): DisposalDraftView {
  return { date: '2026-06-10', reason: 'Placa com defeito irreparável', ...overrides }
}

export function makeDisposalReview(overrides: Partial<DisposalReviewView> = {}): DisposalReviewView {
  return {
    forDraft: makeDisposalDraft(),
    itemVersion: 3,
    remainingCostCents: cents(65000),
    coverage: 'complete',
    effects: [
      {
        key: 'd1',
        kind: 'disposal_loss',
        label: 'Perda gerencial por descarte',
        effectiveDate: '2026-06-10',
        competenceMonth: '2026-06',
        amountCents: signed(-65000),
        cashMovement: 'none',
      },
    ],
    blockers: [],
    warnings: [],
    ...overrides,
  }
}
