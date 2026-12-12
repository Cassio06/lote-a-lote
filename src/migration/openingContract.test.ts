import { describe, expect, it } from 'vitest'
import {
  parseLegacyBusinessDate,
  parseMoneyCents,
  type LegacyBusinessDate,
  type MoneyCents,
} from '../domain/contracts'
import { parseMigrationReviewVersion } from './confirmationDomain'
import { OPENING_LIMITS as OPENING_LIMITS_FOR_TEST } from './openingTypes'
import type { ExistingLegacyRecordSummary, MigrationAuditProvenance } from './confirmationTypes'
import {
  OPENING_BALANCE_NATURES,
  OPENING_NON_EFFECTS,
  OPENING_PENDING_DECISIONS,
  OPENING_PENDING_POLICIES_SNAPSHOT,
  buildOpeningHistoryFromLists,
  buildOpeningUnitKey,
  buildOpeningUnitOriginKey,
  composeOpeningReviewVersion,
  computeOpeningCommandRequestHash,
  computeOpeningContentHash,
  computeOpeningReviewContextHash,
  evaluateOpeningAuthorization,
  evaluateOpeningReview,
  findForbiddenOpeningPayloadKeys,
  formatOverlapPairKey,
  isOverlapPairCostUnknown,
  evaluateOpeningIdempotentCommand,
  buildReviewOpeningResult,
  isUncertainOpeningOutcome,
  type ConfirmOpeningInput,
  type ExistingStockUnitSummary,
  type OpeningBalanceInput,
  type OpeningOverlapDecisionInput,
  type OpeningServerValidationContext,
  type OpeningStockUnitInput,
  type OperationalSaleSummary,
  type ReviewOpeningInput,
  type StoredOpeningCommandSnapshot,
} from './index'

const COMPANY = 'company-a'
const OTHER_COMPANY = 'company-b'
const SHA = 'a'.repeat(64)
const REFERENCE = '2026-12-10'

const cents = (value: number): MoneyCents => parseMoneyCents(value)
const monthOnly = (year: number, month: number): LegacyBusinessDate =>
  parseLegacyBusinessDate({ precision: 'month_only', competenceYear: year, competenceMonth: month })
const exact = (date: string): LegacyBusinessDate =>
  parseLegacyBusinessDate({ precision: 'exact_date', businessDate: date })
const unknownDate = (): LegacyBusinessDate => parseLegacyBusinessDate({ precision: 'unknown' })

function provenance(rowNumber: number, sha = SHA): MigrationAuditProvenance {
  return {
    fileName: 'estoque-sintetico.csv',
    contentSha256: sha,
    sheetName: 'Estoque',
    rowNumber,
    mappingVersion: 'map.v1',
    importedByUserId: null,
    importedAt: '2026-12-11T10:00:00.000Z',
    sheetIndex: 0,
    preparedAt: '2026-12-11T10:00:00.000Z',
  }
}

function unit(
  rowNumber: number,
  ordinal: number,
  overrides: Partial<OpeningStockUnitInput> = {},
  quantity = 1,
): OpeningStockUnitInput {
  const rowId = `row-${rowNumber}`
  return {
    unitKey: buildOpeningUnitKey(rowId, ordinal),
    rowId,
    origin: {
      kind: 'spreadsheet_row',
      companyId: COMPANY,
      contentSha256: SHA,
      sheetIndex: 0,
      rowNumber,
      unitOrdinal: ordinal,
    },
    declaredRowQuantity: quantity,
    provenance: provenance(rowNumber),
    selected: true,
    disposition: 'create_physical_unit',
    original: {
      rawProductName: `Item ${rowNumber}`,
      rawQuantity: String(quantity),
      rawUnitCost: '100',
      rawEntryDate: null,
    },
    title: `Item sintetico ${rowNumber}`,
    category: 'placa-de-video',
    condition: 'used',
    status: 'available',
    unitCost: { kind: 'declared', cents: cents(10_000) },
    entryDate: exact('2026-11-02'),
    listedPriceCents: null,
    serialNumber: null,
    acknowledgedSuggestionItemIds: [],
    linkTargetItemId: null,
    notes: null,
    ...overrides,
  }
}

function balances(overrides: Partial<Record<'cash' | 'receivable' | 'payable', OpeningBalanceInput>> = {}) {
  const base: Record<'cash' | 'receivable' | 'payable', OpeningBalanceInput> = {
    cash: {
      nature: 'cash',
      amount: { kind: 'declared', cents: cents(250_000) },
      conferredByUser: true,
      conferenceNote: null,
      breakdown: null,
    },
    receivable: {
      nature: 'receivable',
      amount: { kind: 'declared', cents: cents(80_000) },
      conferredByUser: true,
      conferenceNote: null,
      breakdown: null,
    },
    payable: {
      nature: 'payable',
      amount: { kind: 'confirmed_zero', confirmedByUser: true },
      conferredByUser: true,
      conferenceNote: null,
      breakdown: null,
    },
  }
  return OPENING_BALANCE_NATURES.map((nature) => overrides[nature] ?? base[nature])
}

function review(overrides: Partial<ReviewOpeningInput> = {}): ReviewOpeningInput {
  return {
    companyId: COMPANY,
    cutoff: {
      referenceDate: REFERENCE,
      sourceKind: 'spreadsheet_conference',
      sourceDescription: 'Conferência sintética',
    },
    auditFiles: [
      {
        fileName: 'estoque-sintetico.csv',
        contentSha256: SHA,
        sheetName: 'Estoque',
        sheetIndex: 0,
        mappingVersion: 'map.v1',
        preparedAt: '2026-12-11T10:00:00.000Z',
      },
    ],
    stockUnits: [unit(2, 1)],
    unselectedCandidateUnitsCount: 0,
    balances: balances(),
    overlapDecisions: [],
    straddlingMonthDecisions: [],
    ...overrides,
  }
}

function serverContext(overrides: Partial<OpeningServerValidationContext> = {}): OpeningServerValidationContext {
  return {
    actorUserId: 'user-1',
    membershipRole: 'owner',
    serverBusinessDate: '2026-12-11',
    serverTimezone: 'America/Sao_Paulo',
    lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
    ...overrides,
  }
}

function existingUnit(overrides: Partial<ExistingStockUnitSummary> = {}): ExistingStockUnitSummary {
  return {
    itemId: 'item-1',
    companyId: COMPANY,
    sku: 'SKU-1',
    title: 'Item sintetico 2',
    condition: 'used',
    operationalStatus: 'available',
    serialNumber: null,
    version: 1,
    allocatedCostCents: cents(10_000),
    entryDate: '2026-11-02',
    openingUnitOriginKey: null,
    ...overrides,
  }
}

function legacySale(
  recordId: string,
  competence: LegacyBusinessDate,
  overrides: Partial<ExistingLegacyRecordSummary> = {},
): ExistingLegacyRecordSummary {
  return {
    recordId,
    recordKind: 'legacy_sale',
    companyId: COMPANY,
    canonicalOriginKey: `${COMPANY}::${SHA}::s0::r${recordId}`,
    provenance: provenance(7),
    productOrLabel: 'Notebook sintetico X',
    competence,
    quantity: 1,
    unitCostCents: cents(100_000),
    unitSalePriceCents: cents(150_000),
    totalCostCents: cents(100_000),
    totalRevenueCents: cents(150_000),
    expenseAmountCents: null,
    expensePercentBasisPoints: null,
    ...overrides,
  }
}

function operationalSale(
  saleId: string,
  overrides: Partial<OperationalSaleSummary> = {},
): OperationalSaleSummary {
  return {
    saleId,
    companyId: COMPANY,
    businessDate: '2026-11-18',
    itemTitles: ['Notebook sintetico X'],
    totalRevenueCents: cents(150_000),
    totalCostCents: cents(100_000),
    ...overrides,
  }
}

function codes(result: ReturnType<typeof evaluateOpeningReview>, unitKey?: string): string[] {
  const list = unitKey
    ? (result.units.find((item) => item.unitKey === unitKey)?.errors ?? [])
    : [...result.fieldErrors, ...result.batchErrors]
  return list.map((error) => error.code)
}

describe('MIG-03 · fronteira de autorização e payload', () => {
  it('exige sessão e vínculo owner antes de qualquer leitura', () => {
    expect(evaluateOpeningAuthorization({})).toEqual({ ok: false, code: 'session_expired' })
    expect(
      evaluateOpeningAuthorization({ actorUserId: 'u', membershipRole: null }),
    ).toEqual({ ok: false, code: 'forbidden' })
    expect(evaluateOpeningAuthorization(serverContext())).toEqual({ ok: true, actorUserId: 'user-1' })
  })

  it('recusa campos server-only em qualquer nível do payload do cliente', () => {
    const tainted = {
      ...review(),
      cutoff: { ...review().cutoff, confirmedByUserId: 'forjado' },
      stockUnits: [{ ...unit(2, 1), existingStockUnits: [] }],
    }
    expect(findForbiddenOpeningPayloadKeys(tainted)).toEqual([
      '$.cutoff.confirmedByUserId',
      '$.stockUnits[0].existingStockUnits',
    ])
    const result = evaluateOpeningReview(tainted as unknown as ReviewOpeningInput, serverContext())
    expect(result.canConfirm).toBe(false)
    expect(codes(result)).toContain('forbidden_server_field')
  })

  it('classifica incerto vs determinístico', () => {
    expect(isUncertainOpeningOutcome('network')).toBe(true)
    expect(isUncertainOpeningOutcome('unknown')).toBe(true)
    expect(isUncertainOpeningOutcome('review_version_mismatch')).toBe(false)
    expect(isUncertainOpeningOutcome('opening_already_confirmed')).toBe(false)
  })
})

describe('MIG-03 · data de referência e abertura única', () => {
  it('aceita revisão sintética completa e declara os efeitos que nunca ocorrem', () => {
    const result = evaluateOpeningReview(review(), serverContext())
    expect(result.canConfirm).toBe(true)
    expect(result.effectSummary.nonEffects).toBe(OPENING_NON_EFFECTS)
    expect(Object.values(result.effectSummary.nonEffects).every((value) => value === false)).toBe(true)
    expect(result.pendingPolicies).toBe(OPENING_PENDING_POLICIES_SNAPSHOT)
    expect(result.pendingItems.map((item) => item.kind)).toContain('cutoff_real_values_unapproved')
  })

  it('recusa data inválida, futura, sem data de negócio do servidor e abertura repetida', () => {
    const base = review()
    expect(
      codes(evaluateOpeningReview({ ...base, cutoff: { ...base.cutoff, referenceDate: '2026-02-30' } }, serverContext())),
    ).toContain('invalid_reference_date')
    expect(
      codes(evaluateOpeningReview({ ...base, cutoff: { ...base.cutoff, referenceDate: '2026-12-12' } }, serverContext())),
    ).toContain('reference_date_in_future')
    expect(
      codes(evaluateOpeningReview(base, serverContext({ serverBusinessDate: null }))),
    ).toContain('invalid_reference_date')
    const repeated = evaluateOpeningReview(
      base,
      serverContext({ existingOpening: { openingId: 'op-1', companyId: COMPANY, referenceDate: '2026-11-30' } }),
    )
    expect(repeated.canConfirm).toBe(false)
    expect(codes(repeated)).toContain('opening_already_confirmed')
  })
})

describe('MIG-03 · estoque físico (CA-31)', () => {
  it('identifica cada unidade por origem + posição e não deduz série nem data', () => {
    const units = [unit(5, 1, {}, 3), unit(5, 2, {}, 3), unit(5, 3, {}, 3)]
    const result = evaluateOpeningReview(review({ stockUnits: units }), serverContext())
    expect(result.canConfirm).toBe(true)
    expect(result.units.map((item) => item.canonicalUnitOriginKey)).toEqual([
      `${COMPANY}::${SHA}::s0::r5::u1`,
      `${COMPANY}::${SHA}::s0::r5::u2`,
      `${COMPANY}::${SHA}::s0::r5::u3`,
    ])
    expect(buildOpeningUnitOriginKey(units[0]!.origin)).toBe(`${COMPANY}::${SHA}::s0::r5::u1`)
    const outOfRange = evaluateOpeningReview(
      review({ stockUnits: [unit(5, 4, {}, 3)] }),
      serverContext(),
    )
    expect(codes(outOfRange)).toContain('unit_ordinal_out_of_range')
  })

  it('seleção parcial: desmarcada e ignorada não geram unidade e entram na contagem', () => {
    const result = evaluateOpeningReview(
      review({
        stockUnits: [
          unit(2, 1),
          unit(3, 1, { selected: false }),
          unit(4, 1, { disposition: 'ignore' }),
          unit(6, 1, { disposition: 'keep_in_review' }),
        ],
        unselectedCandidateUnitsCount: 2,
      }),
      serverContext(),
    )
    const stock = result.effectSummary.stock
    expect(stock.unitsToCreate).toBe(1)
    expect(stock.unitsExcluded).toBe(1)
    expect(stock.unitsIgnored).toBe(1)
    expect(stock.unitsKeptInReview).toBe(1)
    expect(stock.unselectedCandidateUnits).toBe(2)
    expect(result.pendingItems.map((item) => item.kind)).toContain('unit_kept_in_review')
    expect(result.canConfirm).toBe(true)
  })

  it('custo: zero exige confirmação, ausente fica desconhecido e fora do valor agregado', () => {
    const result = evaluateOpeningReview(
      review({
        stockUnits: [
          unit(2, 1),
          unit(3, 1, { unitCost: { kind: 'confirmed_zero', confirmedByUser: true } }),
          unit(4, 1, { unitCost: { kind: 'unknown' } }),
        ],
      }),
      serverContext(),
    )
    const stock = result.effectSummary.stock
    expect(stock.costKnownUnits).toBe(1)
    expect(stock.costConfirmedZeroUnits).toBe(1)
    expect(stock.costUnknownUnits).toBe(1)
    expect(stock.knownCostAggregateCents).toBe(10_000n)
    expect(stock.costCoverage).toBe('partial')
    expect(result.canConfirm).toBe(true)
    expect(result.pendingItems.map((item) => item.kind)).toContain('unit_cost_unknown')

    const silentZero = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { unitCost: { kind: 'declared', cents: cents(0) } })] }),
      serverContext(),
    )
    expect(silentZero.canConfirm).toBe(false)
    expect(codes(silentZero)).toContain('cost_zero_requires_confirmation')

    const unconfirmed = evaluateOpeningReview(
      review({
        stockUnits: [
          unit(2, 1, { unitCost: { kind: 'confirmed_zero', confirmedByUser: false as unknown as true } }),
        ],
      }),
      serverContext(),
    )
    expect(codes(unconfirmed)).toContain('cost_zero_requires_confirmation')
  })

  it('datas: desconhecida e mensal ficam fora de idade e giro; futura é recusada', () => {
    const result = evaluateOpeningReview(
      review({
        stockUnits: [
          unit(2, 1),
          unit(3, 1, { entryDate: unknownDate() }),
          unit(4, 1, { entryDate: monthOnly(2026, 10) }),
        ],
      }),
      serverContext(),
    )
    const stock = result.effectSummary.stock
    expect(stock.entryDateExactUnits).toBe(1)
    expect(stock.entryDateUnknownUnits).toBe(1)
    expect(stock.entryDateMonthOnlyUnits).toBe(1)
    expect(stock.ageEligibleUnits).toBe(1)
    expect(result.canConfirm).toBe(true)

    const future = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { entryDate: exact('2026-12-11') })] }),
      serverContext(),
    )
    expect(codes(future)).toContain('entry_date_after_reference_date')
    const futureMonth = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { entryDate: monthOnly(2027, 1) })] }),
      serverContext(),
    )
    expect(codes(futureMonth)).toContain('entry_date_after_reference_date')
  })

  it('quantidade ausente nunca vira 0 nem 1', () => {
    const result = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { declaredRowQuantity: null })] }),
      serverContext(),
    )
    expect(result.canConfirm).toBe(false)
    expect(codes(result)).toContain('quantity_unknown')
  })

  it('separa disponíveis, em avaliação e reservadas; reservada bloqueia por decisão aberta', () => {
    const result = evaluateOpeningReview(
      review({
        stockUnits: [
          unit(2, 1),
          unit(3, 1, { status: 'pending_inspection' }),
          unit(4, 1, { status: 'reserved' }),
        ],
      }),
      serverContext(),
    )
    expect(result.effectSummary.stock.byStatus).toEqual({
      available: 1,
      reserved: 1,
      pending_inspection: 1,
    })
    expect(result.canConfirm).toBe(false)
    const reserved = result.units.find((item) => item.unitKey === 'row-4#1')!
    expect(reserved.state).toBe('pending_decision_blocked')
    expect(reserved.errors[0]?.pendingDecisionId).toBe('MIG03-RESERVED-UNITS')
    const sold = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { status: 'sold' as unknown as 'available' })] }),
      serverContext(),
    )
    expect(codes(sold)).toContain('status_not_allowed')
  })

  it('reenvio: unidade da mesma origem já criada não duplica e não bloqueia', () => {
    const originKey = `${COMPANY}::${SHA}::s0::r2::u1`
    const result = evaluateOpeningReview(
      review(),
      serverContext({ existingStockUnits: [existingUnit({ openingUnitOriginKey: originKey })] }),
    )
    expect(result.units[0]?.state).toBe('already_existing_same_origin')
    expect(result.effectSummary.stock.unitsToCreate).toBe(0)
    expect(result.effectSummary.stock.unitsAlreadyExisting).toBe(1)
    expect(result.canConfirm).toBe(true)
  })

  it('unidade existente semelhante exige reconhecimento ou vínculo; vínculo respeita a empresa', () => {
    const existing = existingUnit()
    const blocked = evaluateOpeningReview(review(), serverContext({ existingStockUnits: [existing] }))
    expect(blocked.units[0]?.state).toBe('suggestion_unacknowledged')
    expect(blocked.units[0]?.suggestions).toEqual([
      { existingItemId: 'item-1', basis: 'title_and_condition' },
    ])
    expect(blocked.canConfirm).toBe(false)

    const acknowledged = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { acknowledgedSuggestionItemIds: ['item-1'] })] }),
      serverContext({ existingStockUnits: [existing] }),
    )
    expect(acknowledged.canConfirm).toBe(true)

    const linked = evaluateOpeningReview(
      review({
        stockUnits: [unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' })],
      }),
      serverContext({ existingStockUnits: [existing] }),
    )
    expect(linked.units[0]?.state).toBe('ready_to_link')
    expect(linked.effectSummary.stock.unitsToLink).toBe(1)
    expect(linked.canConfirm).toBe(true)

    const otherCompany = evaluateOpeningReview(
      review({
        stockUnits: [unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-x' })],
      }),
      serverContext({ existingStockUnits: [existingUnit({ itemId: 'item-x', companyId: OTHER_COMPANY })] }),
    )
    expect(codes(otherCompany)).toContain('link_target_not_in_company')

    const exited = evaluateOpeningReview(
      review({
        stockUnits: [unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' })],
      }),
      serverContext({ existingStockUnits: [existingUnit({ operationalStatus: 'sold' })] }),
    )
    expect(codes(exited)).toContain('link_target_not_physical')

    const twice = evaluateOpeningReview(
      review({
        stockUnits: [
          unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' }),
          unit(3, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' }),
        ],
      }),
      serverContext({ existingStockUnits: [existing] }),
    )
    expect(codes(twice)).toContain('link_target_duplicated_in_batch')
  })

  it('rejeita origem de outra empresa e unidades repetidas no lote', () => {
    const foreign = unit(2, 1)
    const result = evaluateOpeningReview(
      review({
        stockUnits: [{ ...foreign, origin: { ...foreign.origin, companyId: OTHER_COMPANY } }, unit(3, 1), unit(3, 1)],
      }),
      serverContext(),
    )
    expect(codes(result)).toEqual(
      expect.arrayContaining([
        'company_scope_mismatch',
        'duplicate_unit_key',
        'duplicate_unit_origin_in_batch',
      ]),
    )
    expect(result.canConfirm).toBe(false)
  })
})

describe('MIG-03 · saldos de abertura por natureza (CA-31)', () => {
  it('registra caixa, a receber e a pagar separados, sem somá-los', () => {
    const result = evaluateOpeningReview(review(), serverContext())
    expect(result.effectSummary.balances.map((item) => [item.nature, item.state, item.amountCents])).toEqual([
      ['cash', 'declared', 250_000n],
      ['receivable', 'declared', 80_000n],
      ['payable', 'confirmed_zero', 0n],
    ])
    expect(OPENING_NON_EFFECTS.assumesPayableSettled).toBe(false)
    expect(OPENING_NON_EFFECTS.recreatesPriorReceipts).toBe(false)
  })

  it('natureza ausente, desconhecida, sem conferência ou zero silencioso bloqueia', () => {
    const missing = evaluateOpeningReview(
      review({ balances: balances().filter((item) => item.nature !== 'payable') }),
      serverContext(),
    )
    expect(missing.canConfirm).toBe(false)
    expect(codes(missing)).toContain('balance_nature_missing')
    expect(missing.pendingItems.find((item) => item.kind === 'balance_nature_missing')?.decisionId).toBe(
      'MIG03-PARTIAL-OPENING',
    )

    const unknown = evaluateOpeningReview(
      review({ balances: balances({ cash: { ...balances()[0]!, amount: { kind: 'unknown' } } }) }),
      serverContext(),
    )
    expect(codes(unknown)).toContain('balance_amount_unknown')

    const notConferred = evaluateOpeningReview(
      review({ balances: balances({ cash: { ...balances()[0]!, conferredByUser: false } }) }),
      serverContext(),
    )
    expect(codes(notConferred)).toContain('balance_not_conferred')

    const silentZero = evaluateOpeningReview(
      review({
        balances: balances({ cash: { ...balances()[0]!, amount: { kind: 'declared', cents: cents(0) } } }),
      }),
      serverContext(),
    )
    expect(codes(silentZero)).toContain('balance_zero_requires_confirmation')

    const negative = evaluateOpeningReview(
      review({
        balances: balances({
          cash: { ...balances()[0]!, amount: { kind: 'declared', cents: parseMoneyCents(-5, { allowNegative: true }) } },
        }),
      }),
      serverContext(),
    )
    const negativeError = negative.fieldErrors.find((error) => error.code === 'balance_amount_invalid')
    expect(negativeError?.pendingDecisionId).toBe('MIG03-NEGATIVE-CASH')
  })

  it('detalhamento de a receber soma exatamente o total e nunca deduz vencimento', () => {
    const item = (key: string, amount: number, due: LegacyBusinessDate) => ({
      itemKey: key,
      label: `Documento ${key}`,
      counterpartyLabel: null,
      amountCents: cents(amount),
      dueDate: due,
    })
    const ok = evaluateOpeningReview(
      review({
        balances: balances({
          receivable: {
            ...balances()[1]!,
            breakdown: [item('a', 50_000, exact('2026-12-20')), item('b', 30_000, unknownDate())],
          },
        }),
      }),
      serverContext(),
    )
    expect(ok.canConfirm).toBe(true)
    const receivable = ok.effectSummary.balances.find((entry) => entry.nature === 'receivable')!
    expect(receivable.breakdownTotalCents).toBe(80_000n)
    expect(receivable.breakdownDifferenceCents).toBe(0n)

    const mismatch = evaluateOpeningReview(
      review({
        balances: balances({
          receivable: { ...balances()[1]!, breakdown: [item('a', 50_000, exact('2026-12-20'))] },
        }),
      }),
      serverContext(),
    )
    expect(codes(mismatch)).toContain('breakdown_total_mismatch')
    expect(mismatch.effectSummary.balances.find((entry) => entry.nature === 'receivable')?.breakdownDifferenceCents).toBe(30_000n)

    const cashDetail = evaluateOpeningReview(
      review({
        balances: balances({
          cash: { ...balances()[0]!, breakdown: [item('a', 250_000, unknownDate())] },
        }),
      }),
      serverContext(),
    )
    expect(codes(cashDetail)).toContain('breakdown_not_allowed')
  })
})

describe('MIG-03 · mês sobreposto ao corte (CA-29)', () => {
  it('mês legado do corte no meio do mês fica pendente e sem lado deduzido', () => {
    const records = [
      legacySale('l-dec', monthOnly(2026, 12)),
      legacySale('l-nov', monthOnly(2026, 11)),
      legacySale('l-exact', exact('2026-12-05')),
    ]
    const result = evaluateOpeningReview(review(), serverContext({ existingLegacyRecords: records }))
    const [month] = result.effectSummary.straddlingMonths
    expect(month).toMatchObject({
      competenceYear: 2026,
      competenceMonth: 12,
      status: 'pending_reconciliation',
      legacyRecordIds: ['l-dec'],
      sideOfCutoffDeduced: false,
      includedInConsolidatedView: false,
    })
    expect(result.consolidatedPreview.excludedStraddlingMonthLegacyCount).toBe(1)
    expect(result.consolidatedPreview.legacyOnlyReconciledCount).toBe(2)
    expect(result.canConfirm).toBe(true)
    expect(result.pendingItems.find((item) => item.kind === 'straddling_month')).toMatchObject({
      status: 'open',
      decisionId: null,
    })
  })

  it('corte no último dia do mês não atravessa; registro posterior ao corte é sinalizado', () => {
    const base = review()
    const result = evaluateOpeningReview(
      { ...base, cutoff: { ...base.cutoff, referenceDate: '2026-11-30' } },
      serverContext({
        existingLegacyRecords: [legacySale('l-nov', monthOnly(2026, 11)), legacySale('l-dec', monthOnly(2026, 12))],
      }),
    )
    expect(result.effectSummary.straddlingMonths).toEqual([])
    expect(codes(result)).toContain('legacy_record_after_cutoff')
    expect(result.consolidatedPreview.legacyOnlyReconciledCount).toBe(1)
  })

  it('conciliação explícita registra a atestação, mas mantém o mês fora do consolidado', () => {
    const result = evaluateOpeningReview(
      review({
        straddlingMonthDecisions: [
          {
            competenceYear: 2026,
            competenceMonth: 12,
            decision: {
              kind: 'explicit_reconciliation',
              userConfirmed: true,
              reconciliationNote: 'Conferido com a fonte sintética.',
            },
          },
        ],
      }),
      serverContext({ existingLegacyRecords: [legacySale('l-dec', monthOnly(2026, 12))] }),
    )
    expect(result.effectSummary.straddlingMonths[0]).toMatchObject({
      status: 'explicitly_reconciled',
      includedInConsolidatedView: false,
      sideOfCutoffDeduced: false,
    })
    expect(result.pendingItems.find((item) => item.kind === 'straddling_month')?.status).toBe('resolved')
    expect(result.consolidatedPreview.excludedStraddlingMonthLegacyCount).toBe(1)

    const unknownMonth = evaluateOpeningReview(
      review({
        straddlingMonthDecisions: [
          { competenceYear: 2026, competenceMonth: 3, decision: { kind: 'keep_pending' } },
        ],
      }),
      serverContext({ existingLegacyRecords: [legacySale('l-dec', monthOnly(2026, 12))] }),
    )
    expect(codes(unknownMonth)).toContain('straddling_decision_unknown_month')
    expect(unknownMonth.canConfirm).toBe(false)
  })
})

describe('MIG-03 · sobreposição de fontes (CA-43)', () => {
  const legacy = legacySale('l-1', monthOnly(2026, 11))
  const sale = operationalSale('s-1')
  const pairKey = formatOverlapPairKey('l-1', 's-1')
  const context = (extra: Partial<OpeningServerValidationContext> = {}) =>
    serverContext({ existingLegacyRecords: [legacy], operationalSales: [sale], ...extra })
  const decide = (decision: OpeningOverlapDecisionInput['decision'], ack = [pairKey]) => ({
    pairKey,
    decision,
    acknowledgedPairKeys: ack,
    note: null,
  })

  it('sugere o par sem decidir; sem decisão o legado fica fora do consolidado e a venda detalhada conta uma vez', () => {
    const result = evaluateOpeningReview(review(), context())
    expect(result.effectSummary.overlap.candidatePairs.map((item) => [item.pair.pairKey, item.state])).toEqual([
      [pairKey, 'unreconciled'],
    ])
    expect(result.consolidatedPreview).toMatchObject({
      operationalOnlyCount: 1,
      excludedUnreconciledLegacyCount: 1,
      legacyOnlyReconciledCount: 0,
      consolidatedFactsCount: 1,
      consolidatedRevenueAggregateCents: 150_000n,
    })
    expect(result.pendingItems.map((item) => item.kind)).toContain('overlap_unreconciled')
  })

  it('vínculo conta o mesmo fato uma vez e preserva as duas fontes', () => {
    const result = evaluateOpeningReview(review({ overlapDecisions: [decide('link_same_fact')] }), context())
    expect(result.effectSummary.overlap.linkedPairs).toBe(1)
    expect(result.consolidatedPreview).toMatchObject({
      linkedCountedOnceCount: 1,
      consolidatedFactsCount: 1,
      consolidatedRevenueAggregateCents: 150_000n,
      consolidatedKnownCostAggregateCents: 100_000n,
      costCoverage: 'complete',
    })
    expect(result.canConfirm).toBe(true)
  })

  it('custo desconhecido em qualquer lado (ou nos dois) diverge: vincular cai em pending_value_decision (D-11)', () => {
    const cases: readonly [string, Partial<ExistingLegacyRecordSummary>, Partial<OperationalSaleSummary>][] = [
      ['legado sem custo', { unitCostCents: null, totalCostCents: null }, {}],
      ['venda sem custo', {}, { totalCostCents: null }],
      ['os dois sem custo', { unitCostCents: null, totalCostCents: null }, { totalCostCents: null }],
    ]
    for (const [label, legacyOverrides, saleOverrides] of cases) {
      const unknown = serverContext({
        existingLegacyRecords: [legacySale('l-1', monthOnly(2026, 11), legacyOverrides)],
        operationalSales: [operationalSale('s-1', saleOverrides)],
      })
      const unreconciled = evaluateOpeningReview(review(), unknown)
      const pair = unreconciled.effectSummary.overlap.candidatePairs[0]!.pair
      expect(pair.valuesDiverge, label).toBe(true)
      expect(isOverlapPairCostUnknown(pair), label).toBe(true)
      expect(pair.fieldComparisons.find((entry) => entry.field === 'totalRevenueCents')?.comparison, label).toBe('equal')
      expect(pair.fieldComparisons.find((entry) => entry.field === 'totalCostCents')?.comparison, label).toBe('different')

      const linked = evaluateOpeningReview(review({ overlapDecisions: [decide('link_same_fact')] }), unknown)
      expect(linked.effectSummary.overlap.pendingValueDecisionPairs, label).toBe(1)
      expect(linked.effectSummary.overlap.linkedPairs, label).toBe(0)
      expect(codes(linked), label).toContain('overlap_values_diverge')
    }

    // Custos conhecidos e iguais seguem como vínculo limpo; conhecidos e diferentes seguem divergentes.
    const equal = evaluateOpeningReview(review(), context()).effectSummary.overlap.candidatePairs[0]!.pair
    expect(equal.valuesDiverge).toBe(false)
    expect(isOverlapPairCostUnknown(equal)).toBe(false)
    const different = evaluateOpeningReview(
      review(),
      context({ operationalSales: [operationalSale('s-1', { totalCostCents: cents(90_000) })] }),
    ).effectSummary.overlap.candidatePairs[0]!.pair
    expect(different.valuesDiverge).toBe(true)
    expect(isOverlapPairCostUnknown(different)).toBe(false)
  })

  it('ocorrência distinta soma as duas; mantida sem conciliar exclui o legado', () => {
    const distinct = evaluateOpeningReview(review({ overlapDecisions: [decide('distinct_occurrences')] }), context())
    expect(distinct.consolidatedPreview).toMatchObject({
      distinctOccurrencesCount: 1,
      consolidatedFactsCount: 2,
      consolidatedRevenueAggregateCents: 300_000n,
    })
    const kept = evaluateOpeningReview(review({ overlapDecisions: [decide('keep_unreconciled')] }), context())
    expect(kept.consolidatedPreview.excludedUnreconciledLegacyCount).toBe(1)
    expect(kept.consolidatedPreview.consolidatedFactsCount).toBe(1)
  })

  it('valores divergentes: vínculo registrado, par fora do consolidado até decidir a precedência', () => {
    const diverging = operationalSale('s-1', { totalRevenueCents: cents(149_000) })
    const result = evaluateOpeningReview(
      review({ overlapDecisions: [decide('link_same_fact')] }),
      context({ operationalSales: [diverging] }),
    )
    expect(result.effectSummary.overlap.pendingValueDecisionPairs).toBe(1)
    expect(result.consolidatedPreview.excludedPendingValueLegacyCount).toBe(1)
    expect(result.consolidatedPreview.consolidatedRevenueAggregateCents).toBe(149_000n)
    const warning = result.fieldErrors.find((error) => error.code === 'overlap_values_diverge')
    expect(warning).toMatchObject({ severity: 'warning' })
    expect(warning?.pendingDecisionId).toBeUndefined()
    expect(result.canConfirm).toBe(true)
  })

  it('exige reconhecer todos os pares da linha legada e vínculo 1:1', () => {
    const second = operationalSale('s-2')
    const secondKey = formatOverlapPairKey('l-1', 's-2')
    const partial = evaluateOpeningReview(
      review({ overlapDecisions: [decide('link_same_fact', [pairKey])] }),
      context({ operationalSales: [sale, second] }),
    )
    expect(codes(partial)).toContain('overlap_not_acknowledged')

    const both = evaluateOpeningReview(
      review({
        overlapDecisions: [
          decide('link_same_fact', [pairKey, secondKey]),
          { pairKey: secondKey, decision: 'link_same_fact', acknowledgedPairKeys: [pairKey, secondKey], note: null },
        ],
      }),
      context({ operationalSales: [sale, second] }),
    )
    expect(codes(both)).toContain('overlap_link_not_one_to_one')
    expect(both.canConfirm).toBe(false)

    const unknown = evaluateOpeningReview(
      review({ overlapDecisions: [{ ...decide('link_same_fact'), pairKey: 'overlap:x::y' }] }),
      context(),
    )
    expect(codes(unknown)).toContain('overlap_decision_unknown_pair')
  })

  it('ignora vendas e registros de outra empresa', () => {
    const result = evaluateOpeningReview(
      review(),
      context({
        existingLegacyRecords: [legacySale('l-x', monthOnly(2026, 11), { companyId: OTHER_COMPANY })],
        operationalSales: [operationalSale('s-x', { companyId: OTHER_COMPANY })],
      }),
    )
    expect(result.effectSummary.overlap.candidatePairs).toEqual([])
    expect(result.consolidatedPreview.consolidatedFactsCount).toBe(0)
  })
})

describe('MIG-03 · hashes, revisão explícita e decisões abertas', () => {
  const confirmOf = (input: ReviewOpeningInput, key = 'k-1', version = `${'1'.repeat(64)}.${'2'.repeat(64)}`): ConfirmOpeningInput => ({
    ...input,
    idempotencyKey: key,
    expectedReviewVersion: version,
    userConfirmedEffect: true,
  })

  it('conteúdo canônico independe da ordem e muda com qualquer valor', async () => {
    const a = review({ stockUnits: [unit(2, 1), unit(3, 1)] })
    const reordered = review({ stockUnits: [unit(3, 1), unit(2, 1)], balances: [...balances()].reverse() })
    const base = await computeOpeningContentHash(a)
    expect(await computeOpeningContentHash(reordered)).toBe(base)
    const changed = review({
      stockUnits: [unit(2, 1, { unitCost: { kind: 'unknown' } }), unit(3, 1)],
    })
    expect(await computeOpeningContentHash(changed)).not.toBe(base)
    const otherBalance = review({
      stockUnits: [unit(2, 1), unit(3, 1)],
      balances: balances({ cash: { ...balances()[0]!, amount: { kind: 'declared', cents: cents(250_001) } } }),
    })
    expect(await computeOpeningContentHash(otherBalance)).not.toBe(base)
  })

  it('hash do pedido vincula a versão revisada e o consentimento; contexto vincula o estado do servidor', async () => {
    const input = review()
    const req = await computeOpeningCommandRequestHash(confirmOf(input))
    expect(await computeOpeningCommandRequestHash(confirmOf(input, 'k-2'))).toBe(req)
    expect(
      await computeOpeningCommandRequestHash(confirmOf(input, 'k-1', `${'3'.repeat(64)}.${'2'.repeat(64)}`)),
    ).not.toBe(req)

    const contextA = await computeOpeningReviewContextHash(input, serverContext())
    const withSuggestion = await computeOpeningReviewContextHash(
      input,
      serverContext({ existingStockUnits: [existingUnit()] }),
    )
    expect(withSuggestion).not.toBe(contextA)
    const withOverlap = await computeOpeningReviewContextHash(
      input,
      serverContext({
        existingLegacyRecords: [legacySale('l-1', monthOnly(2026, 11))],
        operationalSales: [operationalSale('s-1')],
      }),
    )
    expect(withOverlap).not.toBe(contextA)

    const version = composeOpeningReviewVersion(await computeOpeningContentHash(input), contextA)
    expect(parseMigrationReviewVersion(version)).toEqual({
      contentHash: await computeOpeningContentHash(input),
      reviewContextHash: contextA,
    })
  })

  it('toda decisão aberta tem descritor e as políticas pendentes nunca estão resolvidas', () => {
    const ids = OPENING_PENDING_DECISIONS.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    const referenced = new Set<string>()
    const result = evaluateOpeningReview(
      review({
        stockUnits: [unit(2, 1, { status: 'reserved' })],
        balances: balances().slice(0, 2),
      }),
      serverContext({
        existingOpening: { openingId: 'op-1', companyId: COMPANY, referenceDate: '2026-11-30' },
        existingLegacyRecords: [legacySale('l-dec', monthOnly(2026, 12))],
      }),
    )
    for (const error of [...result.fieldErrors, ...result.batchErrors]) {
      if (error.pendingDecisionId) {
        referenced.add(error.pendingDecisionId)
      }
    }
    for (const id of referenced) {
      expect(ids).toContain(id)
    }
    expect(Object.values(OPENING_PENDING_POLICIES_SNAPSHOT).some((value) => value === 'resolved')).toBe(false)
  })
})


describe('MIG-03 · versão da revisão vinculada a valores, critérios e proveniência', () => {
  const legacy = legacySale('l-1', monthOnly(2026, 11))
  const diverging = (revenue: number) => operationalSale('s-1', { totalRevenueCents: cents(revenue) })
  const base = (extra: Partial<OpeningServerValidationContext> = {}) =>
    serverContext({ existingLegacyRecords: [legacy], operationalSales: [diverging(30_000)], ...extra })
  const hashOf = (context: OpeningServerValidationContext) =>
    computeOpeningReviewContextHash(review(), context)

  it('valor de candidato já divergente muda a versão mesmo com mesma chave e mesma flag', async () => {
    const legacyDivergent = legacySale('l-1', monthOnly(2026, 11), { totalRevenueCents: cents(10_000) })
    const a = await hashOf(base({ existingLegacyRecords: [legacyDivergent], operationalSales: [diverging(30_000)] }))
    const b = await hashOf(base({ existingLegacyRecords: [legacyDivergent], operationalSales: [diverging(40_000)] }))
    const reviewA = evaluateOpeningReview(review(), base({ existingLegacyRecords: [legacyDivergent], operationalSales: [diverging(30_000)] }))
    const reviewB = evaluateOpeningReview(review(), base({ existingLegacyRecords: [legacyDivergent], operationalSales: [diverging(40_000)] }))
    // Mesma chave e mesma flag nos dois casos (rótulo semelhante), valores distintos.
    expect(reviewA.effectSummary.overlap.candidatePairs[0]?.pair.pairKey).toBe(
      reviewB.effectSummary.overlap.candidatePairs[0]?.pair.pairKey,
    )
    expect(reviewA.effectSummary.overlap.candidatePairs[0]?.pair.valuesDiverge).toBe(true)
    expect(reviewB.effectSummary.overlap.candidatePairs[0]?.pair.valuesDiverge).toBe(true)
    expect(a).not.toBe(b)
  })

  it('venda nova sem candidato, custo, mapeamento, cobertura e estado do alvo mudam a versão', async () => {
    const baseHash = await hashOf(base())
    const newSale = operationalSale('s-9', { itemTitles: ['Fonte sintetica'], totalRevenueCents: cents(5_000), businessDate: '2026-10-02' })
    expect(await hashOf(base({ operationalSales: [diverging(30_000), newSale] }))).not.toBe(baseHash)
    expect(
      await hashOf(base({ existingLegacyRecords: [legacySale('l-1', monthOnly(2026, 11), { totalCostCents: cents(1) })] })),
    ).not.toBe(baseHash)
    const remapped = { ...legacy, provenance: { ...legacy.provenance, mappingVersion: 'map.v2' } }
    expect(await hashOf(base({ existingLegacyRecords: [remapped] }))).not.toBe(baseHash)
    expect(
      await hashOf(base({ lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'partial_bounded' } })),
    ).not.toBe(baseHash)

    const linkInput = review({
      stockUnits: [unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' })],
    })
    const withTarget = (extra: Partial<ExistingStockUnitSummary>) =>
      computeOpeningReviewContextHash(linkInput, serverContext({ existingStockUnits: [existingUnit(extra)] }))
    const targetBase = await withTarget({})
    expect(await withTarget({ allocatedCostCents: null })).not.toBe(targetBase)
    expect(await withTarget({ entryDate: null })).not.toBe(targetBase)
    expect(await withTarget({ operationalStatus: 'reserved' })).not.toBe(targetBase)
  })

  it('o contexto independe da ordem de leitura', async () => {
    const records = [legacySale('l-1', monthOnly(2026, 11)), legacySale('l-2', monthOnly(2026, 10), { productOrLabel: 'Outro' })]
    const sales = [operationalSale('s-1'), operationalSale('s-2', { businessDate: '2026-10-05' })]
    const forward = await hashOf(serverContext({ existingLegacyRecords: records, operationalSales: sales }))
    const reversed = await hashOf(
      serverContext({ existingLegacyRecords: [...records].reverse(), operationalSales: [...sales].reverse() }),
    )
    expect(reversed).toBe(forward)
  })

  it('mantem o efeito com contexto indexado e vincula fingerprints ao hash', async () => {
    const input = review({
      stockUnits: [unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' })],
    })
    const lookupCoverage = { stock: 'complete', legacy: 'complete', operational: 'complete' } as const
    const history = buildOpeningHistoryFromLists({
      companyId: input.companyId,
      referenceDate: input.cutoff.referenceDate,
      legacyRecords: [legacy],
      operationalSales: [diverging(30_000)],
      limits: OPENING_LIMITS_FOR_TEST,
      sourceCoverage: lookupCoverage,
    })
    const historyContext = {
      digest: history.digest,
      legacyFingerprint: SHA,
      operationalFingerprint: SHA,
    }
    const indexed = serverContext({
      lookupCoverage,
      existingStockUnits: [existingUnit()],
      unitLookups: [{
        unitKey: input.stockUnits[0]!.unitKey,
        totalCount: 1,
        countKind: 'exact',
        coverage: 'complete',
        suggestions: [{ existingItemId: 'item-1', basis: 'title_and_condition' }],
      }],
      historyContext,
      overlapDetection: history.detection,
    })
    const evaluated = await buildReviewOpeningResult(input, indexed)
    const fromLists = evaluateOpeningReview(input, base({ existingStockUnits: [existingUnit()] }))
    expect(evaluated.historyDigest).toEqual(fromLists.historyDigest)
    expect(evaluated.consolidatedPreview).toEqual(fromLists.consolidatedPreview)
    expect(evaluated.effectSummary.linkedStock).toEqual(fromLists.effectSummary.linkedStock)
    expect(await computeOpeningReviewContextHash(input, {
      ...indexed, existingStockUnits: [existingUnit({ version: 2 })],
    })).not.toBe(evaluated.reviewContextHash)
    expect(await computeOpeningReviewContextHash(input, {
      ...indexed, historyContext: { ...historyContext, operationalFingerprint: 'b'.repeat(64) },
    })).not.toBe(evaluated.reviewContextHash)
    expect(evaluateOpeningReview(input, { ...indexed, overlapDetection: undefined })
      .consolidatedPreview.overlapReviewCoverage).toBe('not_reviewed')
  })

  it('hash do pedido é separado do contexto: só vincula a versão esperada e o conteúdo', async () => {
    const input = review()
    const result = await buildReviewOpeningResult(input, serverContext())
    const changedContext = await buildReviewOpeningResult(input, base())
    expect(changedContext.contentHash).toBe(result.contentHash)
    expect(changedContext.reviewContextHash).not.toBe(result.reviewContextHash)
    const asConfirm = (version: string): ConfirmOpeningInput => ({
      ...input,
      idempotencyKey: 'k-1',
      expectedReviewVersion: version,
      userConfirmedEffect: true,
    })
    expect(await computeOpeningCommandRequestHash(asConfirm(result.reviewVersion))).not.toBe(
      await computeOpeningCommandRequestHash(asConfirm(changedContext.reviewVersion)),
    )
  })

  describe('máquina de estados do comando', () => {
    const receiptOf = (version: string): StoredOpeningCommandSnapshot['receipt'] =>
      ({ openingId: 'op-1', replayed: false, reviewVersion: version }) as unknown as StoredOpeningCommandSnapshot['receipt']
    const confirmFrom = (input: ReviewOpeningInput, version: string, key = 'k-1'): ConfirmOpeningInput => ({
      ...input,
      idempotencyKey: key,
      expectedReviewVersion: version,
      userConfirmedEffect: true,
    })

    it('autoriza antes de tudo e valida pré-requisitos', async () => {
      const input = review()
      const live = await buildReviewOpeningResult(input, serverContext())
      expect(
        await evaluateOpeningIdempotentCommand({
          input: confirmFrom(input, live.reviewVersion),
          existingCommands: [],
          serverContext: serverContext({ membershipRole: null }),
        }),
      ).toEqual({ decision: 'unauthorized', code: 'forbidden' })
      const missingKey = await evaluateOpeningIdempotentCommand({
        input: confirmFrom(input, live.reviewVersion, ' '),
        existingCommands: [],
        serverContext: serverContext(),
      })
      expect(missingKey).toMatchObject({ decision: 'validation_failed', code: 'missing_idempotency_key' })
    })

    it('primeiro commit: mesmo contexto executa; contexto ou conteúdo alterado recusa sem gravar', async () => {
      const input = review()
      const ctx = serverContext()
      const live = await buildReviewOpeningResult(input, ctx)
      const ok = await evaluateOpeningIdempotentCommand({
        input: confirmFrom(input, live.reviewVersion),
        existingCommands: [],
        serverContext: ctx,
      })
      expect(ok.decision).toBe('execute_new')

      const changedValues = serverContext({
        existingLegacyRecords: [legacySale('l-1', monthOnly(2026, 11))],
        operationalSales: [operationalSale('s-1', { totalRevenueCents: cents(1) })],
      })
      const concurrent = await evaluateOpeningIdempotentCommand({
        input: confirmFrom(input, live.reviewVersion),
        existingCommands: [],
        serverContext: changedValues,
      })
      expect(concurrent.decision).toBe('concurrent_conflict_detected')

      const mismatch = await evaluateOpeningIdempotentCommand({
        input: confirmFrom(review({ stockUnits: [unit(3, 1)] }), live.reviewVersion),
        existingCommands: [],
        serverContext: ctx,
      })
      expect(mismatch).toMatchObject({ decision: 'validation_failed', code: 'review_version_mismatch' })
    })

    it('replay de comando confirmado não presume hash novo e conflito de outro pedido ou ator é recusado', async () => {
      const input = review()
      const live = await buildReviewOpeningResult(input, serverContext())
      const confirm = confirmFrom(input, live.reviewVersion)
      const stored: StoredOpeningCommandSnapshot = {
        companyId: COMPANY,
        commandType: 'confirm_opening',
        idempotencyKey: 'k-1',
        requestHash: await computeOpeningCommandRequestHash(confirm),
        actorUserId: 'user-1',
        status: 'completed',
        executionId: 'exec-1',
        receipt: receiptOf(live.reviewVersion),
      }
      // Estado do banco já alterado pela própria confirmação (abertura existente, nova unidade).
      const afterCommit = serverContext({
        existingOpening: { openingId: 'op-1', companyId: COMPANY, referenceDate: REFERENCE },
        existingStockUnits: [existingUnit({ openingUnitOriginKey: `${COMPANY}::${SHA}::s0::r2::u1` })],
      })
      const replay = await evaluateOpeningIdempotentCommand({
        input: confirm,
        existingCommands: [stored],
        serverContext: afterCommit,
      })
      expect(replay).toMatchObject({ decision: 'replay_completed', executionId: 'exec-1' })
      expect(replay.decision === 'replay_completed' && replay.receipt.replayed).toBe(true)

      const inputWithServerField = { ...confirm, serverBusinessDate: REFERENCE }
      expect(
        await evaluateOpeningIdempotentCommand({
          input: inputWithServerField,
          existingCommands: [stored],
          serverContext: afterCommit,
        }),
      ).toMatchObject({ decision: 'validation_failed', code: 'forbidden_server_field' })

      const otherActor = await evaluateOpeningIdempotentCommand({
        input: confirm,
        existingCommands: [stored],
        serverContext: { ...afterCommit, actorUserId: 'user-2' },
      })
      expect(otherActor.decision).toBe('idempotency_conflict')
      const otherPayload = await evaluateOpeningIdempotentCommand({
        input: confirmFrom(review({ stockUnits: [unit(3, 1)] }), live.reviewVersion),
        existingCommands: [stored],
        serverContext: afterCommit,
      })
      expect(otherPayload.decision).toBe('idempotency_conflict')

      // Chave nova com abertura já confirmada: bloqueia, sem reescrever.
      const fresh = await evaluateOpeningIdempotentCommand({
        input: confirmFrom(input, (await buildReviewOpeningResult(input, afterCommit)).reviewVersion, 'k-2'),
        existingCommands: [stored],
        serverContext: afterCommit,
      })
      expect(fresh.decision).toBe('review_blocked')
      expect(
        await evaluateOpeningIdempotentCommand({
          input: confirm,
          existingCommands: [{ ...stored, status: 'abandoned' }],
          serverContext: afterCommit,
        }),
      ).toMatchObject({ decision: 'command_abandoned' })
    })
  })
})

describe('MIG-03 · vínculo não soma como estoque novo (CA-31)', () => {
  const linked = (extra: Partial<ExistingStockUnitSummary> = {}) =>
    serverContext({
      existingStockUnits: [
        existingUnit({ allocatedCostCents: null, entryDate: null, condition: 'new_sealed', ...extra }),
      ],
    })
  const linkUnit = unit(2, 1, {
    disposition: 'link_existing_unit',
    linkTargetItemId: 'item-1',
    unitCost: { kind: 'declared', cents: cents(50_000) },
    entryDate: exact('2026-10-01'),
    status: 'pending_inspection',
  })

  it('item existente com custo e data desconhecidos prevalece sobre a planilha e a diferença é mostrada', () => {
    const result = evaluateOpeningReview(review({ stockUnits: [linkUnit] }), linked())
    expect(result.canConfirm).toBe(true)
    const stock = result.effectSummary.stock
    expect(stock.unitsToLink).toBe(1)
    expect(stock.unitsToCreate).toBe(0)
    expect(stock.costKnownUnits).toBe(0)
    expect(stock.knownCostAggregateCents).toBe(0n)
    expect(stock.ageEligibleUnits).toBe(0)
    expect(stock.entryDateExactUnits).toBe(0)
    expect(stock.byStatus).toEqual({ available: 0, reserved: 0, pending_inspection: 0 })

    const axis = result.effectSummary.linkedStock
    expect(axis).toMatchObject({
      linkedUnits: 1,
      sheetValuesApplied: false,
      countedAsNewStock: false,
      currentCostUnknownUnits: 1,
      currentCostKnownUnits: 0,
      currentKnownCostAggregateCents: 0n,
      currentCostCoverage: 'none',
      currentEntryDateUnknownUnits: 1,
      byCurrentStatus: { available: 1 },
    })
    expect(axis.differences.map((diff) => [diff.field, diff.sheetDisplay, diff.currentDisplay])).toEqual([
      ['cost', '50000 centavos', 'desconhecido'],
      ['condition', 'used', 'new_sealed'],
      ['status', 'pending_inspection', 'available'],
      ['entryDate', '2026-10-01', 'desconhecida'],
    ])
    expect(
      result.fieldErrors.find((error) => error.code === 'link_value_differs_from_existing'),
    ).toMatchObject({ severity: 'warning' })
    expect(result.pendingItems.map((item) => item.kind)).not.toContain('unit_cost_unknown')
  })

  it('item existente com custo conhecido soma só no eixo do vínculo', () => {
    const result = evaluateOpeningReview(
      review({ stockUnits: [linkUnit, unit(3, 1, { title: 'Outro item sintetico' })] }),
      linked({ allocatedCostCents: cents(7_000), entryDate: '2026-09-01' }),
    )
    expect(result.effectSummary.stock.knownCostAggregateCents).toBe(10_000n)
    expect(result.effectSummary.linkedStock.currentKnownCostAggregateCents).toBe(7_000n)
    expect(result.effectSummary.linkedStock.currentCostCoverage).toBe('complete')
  })

  it('número de série já registrado não cria outra unidade nem com reconhecimento da sugestão', () => {
    const existing = existingUnit({ serialNumber: 'SN-0001', title: 'Titulo diferente' })
    const input = (extra: Partial<OpeningStockUnitInput>) =>
      review({ stockUnits: [unit(2, 1, { serialNumber: 'sn-0001', acknowledgedSuggestionItemIds: ['item-1'], ...extra })] })
    const ctx = serverContext({ existingStockUnits: [existing] })

    const create = evaluateOpeningReview(input({}), ctx)
    expect(create.canConfirm).toBe(false)
    expect(codes(create, 'row-2#1')).toContain('serial_already_registered')
    expect(create.effectSummary.stock.unitsToCreate).toBe(0)

    expect(evaluateOpeningReview(input({ disposition: 'link_existing_unit', linkTargetItemId: 'item-1' }), ctx).canConfirm).toBe(true)
    expect(evaluateOpeningReview(input({ disposition: 'keep_in_review' }), ctx).canConfirm).toBe(true)

    const sold = evaluateOpeningReview(input({}), serverContext({ existingStockUnits: [{ ...existing, operationalStatus: 'sold' }] }))
    expect(codes(sold, 'row-2#1')).not.toContain('serial_already_registered')
  })
})

describe('MIG-03 · proveniência da unidade e conferência manual', () => {
  it('proveniência precisa corresponder a uma entrada de auditFiles', () => {
    const ok = evaluateOpeningReview(review(), serverContext())
    expect(ok.canConfirm).toBe(true)
    const wrongSheet = unit(2, 1, { provenance: { ...provenance(2), sheetName: 'Outra' } })
    expect(codes(evaluateOpeningReview(review({ stockUnits: [wrongSheet] }), serverContext()), 'row-2#1')).toContain(
      'unit_provenance_not_in_audit_files',
    )
    const wrongMapping = unit(2, 1, { provenance: { ...provenance(2), mappingVersion: 'map.v9' } })
    expect(codes(evaluateOpeningReview(review({ stockUnits: [wrongMapping] }), serverContext()), 'row-2#1')).toContain(
      'unit_provenance_not_in_audit_files',
    )
    const otherFile = 'b'.repeat(64)
    const foreign = unit(2, 1, {
      origin: { kind: 'spreadsheet_row', companyId: COMPANY, contentSha256: otherFile, sheetIndex: 0, rowNumber: 2, unitOrdinal: 1 },
      provenance: provenance(2, otherFile),
    })
    expect(codes(evaluateOpeningReview(review({ stockUnits: [foreign] }), serverContext()), 'row-2#1')).toContain(
      'unit_provenance_not_in_audit_files',
    )
  })

  const manualUnit = (extra: Partial<OpeningStockUnitInput> = {}): OpeningStockUnitInput => ({
    ...unit(2, 1),
    unitKey: 'manual-1#1',
    rowId: 'manual-1',
    origin: { kind: 'manual_entry', companyId: COMPANY, entryId: 'manual-1', unitOrdinal: 1 },
    provenance: null,
    ...extra,
  })
  const manualReview = (
    units: OpeningStockUnitInput[],
    auditFiles: ReviewOpeningInput['auditFiles'] = [],
  ) =>
    review({
      cutoff: { referenceDate: REFERENCE, sourceKind: 'manual_conference', sourceDescription: 'Conferência física sintética' },
      auditFiles,
      stockUnits: units,
    })

  it('conferência manual não inventa fonte de planilha', () => {
    const ok = evaluateOpeningReview(manualReview([manualUnit()]), serverContext())
    expect(ok.canConfirm).toBe(true)
    expect(ok.units[0]?.canonicalUnitOriginKey).toBe(`${COMPANY}::manual::manual-1::u1`)

    const withFiles = evaluateOpeningReview(manualReview([manualUnit()], review().auditFiles), serverContext())
    expect(codes(withFiles)).toContain('invalid_audit_files')

    const spreadsheetInManual = evaluateOpeningReview(manualReview([unit(2, 1)]), serverContext())
    expect(codes(spreadsheetInManual, 'row-2#1')).toContain('unit_source_mismatch')

    const manualInSpreadsheet = evaluateOpeningReview(review({ stockUnits: [manualUnit()] }), serverContext())
    expect(codes(manualInSpreadsheet, 'manual-1#1')).toContain('unit_source_mismatch')

    const fakeProvenance = evaluateOpeningReview(
      manualReview([manualUnit({ provenance: provenance(2) })]),
      serverContext(),
    )
    expect(codes(fakeProvenance, 'manual-1#1')).toContain('unit_source_mismatch')
  })
})

describe('MIG-03 · cobertura limitada da busca de candidatos (padrão MIG-02)', () => {
  it('sem cobertura declarada tudo é não revisado e criar unidade nova fica bloqueado', () => {
    const result = evaluateOpeningReview(review(), serverContext({ lookupCoverage: undefined }))
    expect(result.lookupCoverage).toEqual({ stock: 'not_reviewed', legacy: 'not_reviewed', operational: 'not_reviewed' })
    expect(result.units[0]?.state).toBe('candidate_coverage_incomplete')
    expect(result.units[0]?.suggestionCoverage).toBe('not_reviewed')
    expect(codes(result, 'row-2#1')).toContain('suggestion_coverage_incomplete')
    expect(result.canConfirm).toBe(false)

    const keep = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { disposition: 'keep_in_review' })] }),
      serverContext({ lookupCoverage: undefined }),
    )
    expect(keep.canConfirm).toBe(true)
  })

  it('consulta de estoque parcial bloqueia criar mesmo com reconhecimento e permite vincular', () => {
    const partial = serverContext({
      lookupCoverage: { stock: 'partial_bounded', legacy: 'complete', operational: 'complete' },
      existingStockUnits: [existingUnit()],
    })
    const create = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { acknowledgedSuggestionItemIds: ['item-1'] })] }),
      partial,
    )
    expect(create.units[0]?.state).toBe('candidate_coverage_incomplete')
    const link = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { disposition: 'link_existing_unit', linkTargetItemId: 'item-1' })] }),
      partial,
    )
    expect(link.canConfirm).toBe(true)
  })

  it('teto de sugestões: truncamento é marcado, série vem primeiro e criar fica bloqueado', () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      existingUnit({ itemId: `item-${String(index).padStart(2, '0')}` }),
    )
    const serialHit = existingUnit({ itemId: 'item-zz', title: 'Outro titulo', serialNumber: 'SN-9' })
    const ctx = serverContext({ existingStockUnits: [...many, serialHit] })
    const input = review({ stockUnits: [unit(2, 1, { serialNumber: 'sn-9' })] })
    const result = evaluateOpeningReview(input, ctx)
    const evaluation = result.units[0]!
    expect(evaluation.suggestionTotalCount).toBe(26)
    expect(evaluation.suggestions).toHaveLength(OPENING_LIMITS_FOR_TEST.maxSuggestionsPerUnit)
    expect(evaluation.suggestions[0]).toEqual({ existingItemId: 'item-zz', basis: 'serial_number' })
    expect(evaluation.suggestionCoverage).toBe('partial_bounded')
    expect(evaluation.suggestions.length).toBeLessThanOrEqual(OPENING_LIMITS_FOR_TEST.maxAcknowledgedCandidatesPerPair)

    const allAck = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { acknowledgedSuggestionItemIds: evaluation.suggestions.map((s) => s.existingItemId) })] }),
      serverContext({ existingStockUnits: many }),
    )
    expect(codes(allAck, 'row-2#1')).toContain('suggestion_coverage_incomplete')
    expect(allAck.canConfirm).toBe(false)

    const keep = evaluateOpeningReview(
      review({ stockUnits: [unit(2, 1, { disposition: 'keep_in_review' })] }),
      serverContext({ existingStockUnits: many }),
    )
    expect(keep.canConfirm).toBe(true)
  })

  describe('sobreposição', () => {
    const legacy = legacySale('l-1', monthOnly(2026, 11))
    const salesN = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        operationalSale(`s-${String(index).padStart(2, '0')}`),
      )
    const decide = (decision: OpeningOverlapDecisionInput['decision'], keys: string[], pairKey = keys[0]!) => ({
      pairKey,
      decision,
      acknowledgedPairKeys: keys,
      note: null,
    })

    it('mais pares que o teto: exibe o recorte, marca parcial e bloqueia ocorrência distinta', () => {
      const ctx = serverContext({ existingLegacyRecords: [legacy], operationalSales: salesN(25) })
      const result = evaluateOpeningReview(review(), ctx)
      const reviewOfLegacy = result.effectSummary.overlap.legacyReviews[0]!
      expect(reviewOfLegacy).toMatchObject({
        totalCandidateCount: 25,
        shownCandidateCount: OPENING_LIMITS_FOR_TEST.maxOverlapPairsPerLegacyRecord,
        coverage: 'partial_bounded',
        status: 'candidates_truncated',
      })
      const keys = result.effectSummary.overlap.candidatePairs.map((item) => item.pair.pairKey)
      expect(keys.length).toBeLessThanOrEqual(OPENING_LIMITS_FOR_TEST.maxAcknowledgedCandidatesPerPair)

      const distinct = evaluateOpeningReview(review({ overlapDecisions: [decide('distinct_occurrences', keys)] }), ctx)
      expect(codes(distinct)).toContain('overlap_coverage_incomplete')
      expect(distinct.canConfirm).toBe(false)

      const keep = evaluateOpeningReview(review({ overlapDecisions: [decide('keep_unreconciled', [keys[0]!])] }), ctx)
      expect(keep.canConfirm).toBe(true)
      expect(keep.consolidatedPreview.excludedUnreconciledLegacyCount).toBe(1)
      expect(keep.consolidatedPreview.overlapReviewCoverage).toBe('partial_bounded')
      expect(keep.pendingItems.map((item) => item.kind)).toContain('overlap_coverage_incomplete')

      const link = evaluateOpeningReview(review({ overlapDecisions: [decide('link_same_fact', keys)] }), ctx)
      expect(link.canConfirm).toBe(true)
    })

    it('sem candidatos só vale com cobertura completa; senão é não revisado e fica fora do consolidado', () => {
      const verified = evaluateOpeningReview(
        review(),
        serverContext({ existingLegacyRecords: [legacy], operationalSales: [] }),
      )
      expect(verified.effectSummary.overlap.legacyWithoutCandidates).toEqual({ verifiedCount: 1, notReviewedCount: 0 })
      expect(verified.consolidatedPreview).toMatchObject({
        legacyOnlyReconciledCount: 1,
        excludedNotReviewedLegacyCount: 0,
        overlapReviewCoverage: 'complete',
      })

      for (const operational of ['partial_bounded', 'not_reviewed'] as const) {
        const result = evaluateOpeningReview(
          review(),
          serverContext({
            existingLegacyRecords: [legacy],
            operationalSales: [],
            lookupCoverage: { stock: 'complete', legacy: 'complete', operational },
          }),
        )
        expect(result.effectSummary.overlap.legacyWithoutCandidates).toEqual({ verifiedCount: 0, notReviewedCount: 1 })
        expect(result.consolidatedPreview).toMatchObject({
          legacyOnlyReconciledCount: 0,
          excludedNotReviewedLegacyCount: 1,
          overlapReviewCoverage: operational,
        })
        expect(result.pendingItems.map((item) => item.kind)).toContain('overlap_coverage_incomplete')
      }

      const unknownCompetence = evaluateOpeningReview(
        review(),
        serverContext({ existingLegacyRecords: [legacySale('l-u', unknownDate())], operationalSales: [] }),
      )
      expect(unknownCompetence.effectSummary.overlap.legacyWithoutCandidates).toEqual({ verifiedCount: 0, notReviewedCount: 1 })
      expect(unknownCompetence.consolidatedPreview.excludedNotReviewedLegacyCount).toBe(1)
    })

    it('valores divergentes seguem sinalizados sob cobertura parcial', () => {
      const diverging = operationalSale('s-1', { totalRevenueCents: cents(149_000) })
      const key = formatOverlapPairKey('l-1', 's-1')
      const result = evaluateOpeningReview(
        review({ overlapDecisions: [decide('link_same_fact', [key])] }),
        serverContext({
          existingLegacyRecords: [legacy],
          operationalSales: [diverging],
          lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'partial_bounded' },
        }),
      )
      expect(result.effectSummary.overlap.pendingValueDecisionPairs).toBe(1)
      expect(result.consolidatedPreview.excludedPendingValueLegacyCount).toBe(1)
      expect(result.fieldErrors.find((error) => error.code === 'overlap_values_diverge')?.pendingDecisionId).toBeUndefined()
    })
  })
})
