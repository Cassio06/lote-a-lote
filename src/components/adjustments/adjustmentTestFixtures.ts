import { parseMoneyCents } from '../../domain/contracts'
import type {
  AdjustmentDraftView,
  AdjustmentLineView,
  AdjustmentReviewView,
  ChargeRecoveryDraftView,
  ChargeRecoveryReviewView,
  DisposalDraftView,
  DisposalPieceView,
  DisposalReviewView,
  OriginalSaleView,
  RefundDraftView,
  RefundReviewView,
  RefundSourceView,
  RecoverableChargeView,
  ReturnedPieceView,
  SaleLineView,
} from './adjustmentTypes'

/** Fixtures sintéticas de teste: nenhum dado real e nenhum contrato de serviço. */
const cents = (value: number) => parseMoneyCents(value)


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
    remainingAdjustableRevenueCents: cents(120000),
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

export function makeAdjustmentLines(): readonly AdjustmentLineView[] {
  return [
    { lineId: 'linha-1', label: 'GPU RTX 4070 Teste', remainingAdjustableCents: cents(120001) },
    { lineId: 'linha-2', label: 'Placa-mãe B650 Teste', remainingAdjustableCents: cents(80000) },
  ]
}

export function makeAdjustmentDraft(overrides: Partial<AdjustmentDraftView> = {}): AdjustmentDraftView {
  return {
    effectiveDate: '2026-04-20',
    reason: 'Cliente devolveu a placa',
    lineRevenue: { 'linha-1': '1.200,01', 'linha-2': '800,00' },
    cancelReceivable: '',
    ...overrides,
  }
}

export function makeAdjustmentReview(overrides: Partial<AdjustmentReviewView> = {}): AdjustmentReviewView {
  return {
    forDraft: makeAdjustmentDraft(),
    baseVersion: 7,
    facts: [
      { key: 'revenue', label: 'Contra-receita do ajuste', cents: cents(200001), note: 'Mês de referência de 20/04/2026' },
      { key: 'cancelled', label: 'Saldo a cancelar', cents: cents(50000), note: 'Sem movimento de caixa' },
      { key: 'cost', label: 'Custo reintegrado', cents: null, emptyLabel: 'Custo desconhecido', note: 'Custo parcialmente conhecido' },
      { key: 'profit', label: 'Impacto no lucro', cents: null, emptyLabel: 'Indisponível' },
    ],
    effects: [
      {
        key: 'e1',
        kind: 'sale_adjustment',
        label: 'Ajuste de receita (contra-receita)',
        effectiveDate: '2026-04-20',
        competenceMonth: '2026-04',
        amountCents: cents(200001),
        cashMovement: 'none',
        note: 'A venda original e o mês dela não mudam.',
      },
      {
        key: 'e2',
        kind: 'physical_return',
        label: 'Retorno físico ao estoque · 2 unidades',
        effectiveDate: '2026-04-20',
        competenceMonth: '2026-04',
        amountCents: null,
        cashMovement: 'none',
      },
      {
        key: 'e3',
        kind: 'balance_cancellation',
        label: 'Cancelamento de saldo a receber',
        effectiveDate: '2026-04-20',
        competenceMonth: null,
        amountCents: cents(50000),
        cashMovement: 'none',
      },
    ],
    blockers: [],
    warnings: [],
    ...overrides,
  }
}

export function makeRefundSources(): readonly RefundSourceView[] {
  return [
    { key: 'sale_receipt:rec-1', label: 'Recebimento de R$ 300,00', receivedOn: '2026-03-12', refundableRemainingCents: cents(30000) },
    { key: 'carried_reservation_payment:car-1', label: 'Sinal reaproveitado de R$ 200,00', receivedOn: '2026-03-02', refundableRemainingCents: cents(20000) },
  ]
}

export function makeRefundDraft(overrides: Partial<RefundDraftView> = {}): RefundDraftView {
  return {
    sourceKey: 'sale_receipt:rec-1',
    amount: '300,00',
    effectiveDate: '2026-05-02',
    paymentMethod: '',
    reason: 'Devolução ao cliente',
    ...overrides,
  }
}

export function makeRefundReview(overrides: Partial<RefundReviewView> = {}): RefundReviewView {
  return {
    forDraft: makeRefundDraft(),
    baseVersion: 8,
    facts: [
      { key: 'amount', label: 'Valor do reembolso', cents: cents(30000), note: 'Saída real de caixa' },
      { key: 'after', label: 'Reembolsável na origem depois', cents: cents(0) },
    ],
    effects: [
      {
        key: 'r1',
        kind: 'cash_refund',
        label: 'Reembolso efetivo · Recebimento direto da venda',
        effectiveDate: '2026-05-02',
        competenceMonth: null,
        amountCents: cents(30000),
        cashMovement: 'outflow',
      },
    ],
    blockers: [],
    warnings: ['Taxas e fretes já efetivos continuam como encargo até uma recuperação documentada.'],
    ...overrides,
  }
}

export function makeRecoverableCharges(): readonly RecoverableChargeView[] {
  return [{ chargeId: 'charge-1', label: 'Taxa de venda / intermediação · R$ 50,00 efetivos', recoverableRemainingCents: cents(5000) }]
}

export function makeRecoveryDraft(overrides: Partial<ChargeRecoveryDraftView> = {}): ChargeRecoveryDraftView {
  return {
    chargeId: 'charge-1',
    amount: '50,00',
    effectiveDate: '2026-05-10',
    paymentMethod: '',
    creditReference: 'CRED-123',
    reason: 'Marketplace devolveu a taxa',
    ...overrides,
  }
}

export function makeRecoveryReview(overrides: Partial<ChargeRecoveryReviewView> = {}): ChargeRecoveryReviewView {
  return {
    forDraft: makeRecoveryDraft(),
    baseVersion: 9,
    facts: [{ key: 'amount', label: 'Valor recuperado', cents: cents(5000), note: 'Entrada real de caixa' }],
    effects: [
      {
        key: 'c1',
        kind: 'charge_recovery',
        label: 'Recuperação · Taxa de venda / intermediação',
        effectiveDate: '2026-05-10',
        competenceMonth: '2026-05',
        amountCents: cents(5000),
        cashMovement: 'inflow',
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
    statusLabel: 'Devolvido p/ inspeção',
    version: 3,
    cycleEntryDate: '2026-04-20',
    remainingCostCents: cents(65000),
    ...overrides,
  }
}

export function makeDisposalDraft(overrides: Partial<DisposalDraftView> = {}): DisposalDraftView {
  return { date: '2026-06-10', reasonCode: 'irreparable_defect', reasonNote: '', ...overrides }
}

export function makeDisposalReview(overrides: Partial<DisposalReviewView> = {}): DisposalReviewView {
  return {
    forDraft: makeDisposalDraft(),
    baseVersion: 3,
    remainingCostCents: cents(65000),
    coverage: 'complete',
    facts: [
      { key: 'loss', label: 'Perda gerencial', cents: cents(65000), emptyLabel: 'Perda sem valor apurado', note: 'Sem movimento de caixa' },
      { key: 'coverage', label: 'Cobertura do resultado', cents: null, text: 'Completa' },
    ],
    effects: [
      {
        key: 'd1',
        kind: 'disposal_loss',
        label: 'Perda gerencial por descarte',
        effectiveDate: '2026-06-10',
        competenceMonth: '2026-06',
        amountCents: cents(65000),
        cashMovement: 'none',
      },
    ],
    blockers: [],
    warnings: [],
    ...overrides,
  }
}
