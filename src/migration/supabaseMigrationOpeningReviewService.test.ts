import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import {
  OPENING_CONTRACT_VERSION,
  OPENING_LEGACY_CONTRACT_VERSION,
  assertValidOpeningMonthlyHistoryProof,
  buildReviewOpeningResult,
  canonicalJsonStringify,
  computeBaseOpeningReviewContextHash,
  computeOpeningReviewContextHash,
  findForbiddenOpeningPayloadKeys,
  type OpeningMonthlyHistoryProof,
  createSupabaseMigrationOpeningReviewService,
  createSupabaseMigrationOpeningService,
  type OpeningServerValidationContext,
  type ReviewOpeningInput,
} from './index'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const LEGACY = '22222222-2222-4222-8222-222222222222'
const SALE = '33333333-3333-4333-8333-333333333333'
const cents = parseMoneyCents

const input: ReviewOpeningInput = {
  companyId: COMPANY,
  cutoff: { referenceDate: '2026-11-30', sourceKind: 'manual_conference', sourceDescription: 'Conferência sintética' },
  auditFiles: [],
  stockUnits: [],
  unselectedCandidateUnitsCount: 0,
  balances: [],
  overlapDecisions: [],
  straddlingMonthDecisions: [],
}

const context: OpeningServerValidationContext = {
  serverBusinessDate: '2026-12-12',
  serverTimezone: 'America/Sao_Paulo',
  existingOpening: null,
  lookupCoverage: { stock: 'complete', legacy: 'partial_bounded', operational: 'complete' },
  unitLookups: [],
  existingStockUnits: [],
  overlapDetection: {
    legacyReviews: [
      {
        legacyRecordId: LEGACY,
        coverage: 'complete',
        totalCandidateCount: 1,
        countKind: 'exact',
        shownCandidateCount: 1,
        status: 'has_candidates',
        position: 'before_cutoff',
        legacyTotalRevenueCents: cents(100),
        legacyTotalCostCents: cents(50),
      },
    ],
    pairs: [
      {
        pairKey: `overlap:${LEGACY}::${SALE}`,
        legacyRecordId: LEGACY,
        operationalSaleId: SALE,
        basis: ['same_month_same_revenue'],
        valuesDiverge: false,
        fieldComparisons: [],
      },
    ],
  },
  historyContext: {
    legacyFingerprint: 'a'.repeat(64),
    operationalFingerprint: 'b'.repeat(64),
    digest: {
      operational: {
        count: 1,
        revenueKnownCount: 1,
        revenueAggregateCents: 90_071_992_547_409_930n,
        costKnownCount: 0,
        costAggregateCents: 0n,
      },
      operationalSalesWithAdjustmentsCount: 1,
      legacyVerifiedNoCandidate: {
        count: 0,
        revenueKnownCount: 0,
        revenueAggregateCents: 0n,
        costKnownCount: 0,
        costAggregateCents: 0n,
      },
      legacyNotReviewedCount: 4,
      straddling: {
        competenceYear: null,
        competenceMonth: null,
        recordCount: 0,
        recordIds: [],
        recordIdsTruncated: false,
        salesWithoutCandidatesCount: 0,
      },
      afterCutoff: { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
    },
  },
}

/** Resposta como sai do PostgREST: agregados em texto e hashes calculados no servidor. */
async function serverResponse() {
  const { contentHash, reviewContextHash } = await buildReviewOpeningResult(input, context)
  const json = JSON.stringify(
    { contractVersion: OPENING_CONTRACT_VERSION, contentHash, reviewContextHash, context },
    (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
  )
  return JSON.parse(json) as Record<string, unknown> & { context: Record<string, unknown> }
}

function serviceWith(rpc: (...args: unknown[]) => unknown) {
  return createSupabaseMigrationOpeningReviewService({ rpc } as unknown as SupabaseClient)
}

function fullServiceWith(rpc: (...args: unknown[]) => unknown) {
  return createSupabaseMigrationOpeningService({ rpc } as unknown as SupabaseClient)
}

describe('MIG-03 · serviço Supabase de revisão da abertura', () => {
  it('envia só o pedido e avalia sobre o contexto do servidor, com agregados exatos', async () => {
    const rpc = vi.fn(async () => ({ data: await serverResponse(), error: null }))
    const result = await serviceWith(rpc).reviewOpening(input)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('review_migration_opening', { p_company_id: COMPANY, p_review: input })
    expect(result).toEqual({ ok: true, data: await buildReviewOpeningResult(input, context) })
    if (!result.ok) return
    expect(result.data.historyDigest.operational.revenueAggregateCents).toBe(90_071_992_547_409_930n)
    expect(result.data.consolidatedPreview.overlapReviewCoverage).toBe('partial_bounded')
    expect(result.data.consolidatedPreview.excludedNotReviewedLegacyCount).toBe(4)
  })

  it('não entrega prévia quando hash, versão, cobertura ou valor sai do contrato', async () => {
    const valid = await serverResponse()
    const broken: unknown[] = [
      null,
      { ...valid, contractVersion: 'mig-03-contract.v2' },
      { ...valid, contentHash: 'c'.repeat(64) },
      { ...valid, reviewContextHash: 'c'.repeat(64) },
      { ...valid, context: { ...valid.context, serverBusinessDate: '2026-12-11' } },
      { ...valid, context: { ...valid.context, lookupCoverage: { stock: 'complete', legacy: 'complete' } } },
      { ...valid, context: { ...valid.context, historyContext: undefined } },
      { ...valid, context: { ...valid.context, existingOpening: { openingId: 'x' } } },
    ]
    for (const data of broken) {
      const result = await serviceWith(async () => ({ data, error: null })).reviewOpening(input)
      expect(result).toMatchObject({ ok: false, code: 'unknown', message: expect.stringContaining('fora do contrato') })
    }
  })

  it.each([
    [{ code: '42501', message: 'authenticated session required' }, 'session_expired'],
    [{ code: 'PGRST301', message: 'JWT expired' }, 'session_expired'],
    [{ code: '42501', message: 'active owner membership required for opening review' }, 'forbidden'],
    [{ code: '22023', message: 'invalid_payload: campos $.x' }, 'validation'],
    [{ code: '22P05', message: 'unsupported Unicode escape sequence' }, 'validation'],
    [{ code: '', message: 'TypeError: Failed to fetch' }, 'network'],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, 'unknown'],
  ] as const)('traduz %o para %s nas duas consultas', async (error, code) => {
    const service = serviceWith(async () => ({ data: null, error }))
    const review = await service.reviewOpening(input)
    expect(review).toMatchObject({ ok: false, code })
    expect(await service.getOpeningState(COMPANY)).toMatchObject({ ok: false, code })
    if (!review.ok) expect(review.message).not.toContain(error.message)
  })

  it('trata falha de rede lançada pelo cliente', async () => {
    const service = serviceWith(async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(await service.reviewOpening(input)).toMatchObject({ ok: false, code: 'network' })
  })

  it('consulta o estado sem presumir abertura e recusa resposta de outra empresa', async () => {
    const state = { contractVersion: OPENING_CONTRACT_VERSION, companyId: COMPANY, opening: null }
    const stateFrom = (data: unknown) => serviceWith(async () => ({ data, error: null })).getOpeningState(COMPANY)
    expect(await stateFrom(state)).toEqual({
      ok: true,
      data: {
        contractVersion: OPENING_CONTRACT_VERSION,
        opening: null,
        effectSummary: null,
        pendingItems: [],
        consolidated: null,
        persisted: null,
      },
    })
    expect(await stateFrom({ ...state, companyId: LEGACY })).toMatchObject({ ok: false, code: 'unknown' })
    expect(await stateFrom({ ...state, opening: {} })).toMatchObject({ ok: false, code: 'unknown' })
  })
})

describe('MIG-03 · serviço Supabase de confirmação e estado persistido', () => {
  const EXECUTION = '44444444-4444-4444-8444-444444444444'
  const OPENING = '55555555-5555-4555-8555-555555555555'
  const VERSION = `${'a'.repeat(64)}.${'b'.repeat(64)}`

  const rawReceipt = {
    contractVersion: OPENING_CONTRACT_VERSION,
    defaultsVersion: 'mig-03-initial-defaults.v1',
    openingId: OPENING,
    executionId: EXECUTION,
    companyId: COMPANY,
    referenceDate: '2026-11-30',
    cutoffSemantics: 'end_of_day_inclusive',
    serverTimezone: 'America/Sao_Paulo',
    serverBusinessDate: '2026-12-12',
    confirmedAt: '2026-12-12T05:00:00Z',
    reviewVersion: VERSION,
    counters: {
      selectedUnits: 1,
      createdUnits: 0,
      linkedUnits: 0,
      keptInReviewUnits: 1,
      ignoredUnits: 0,
      reservedKeptOrIgnoredUnits: 1,
      balances: 3,
      balanceItems: 0,
      overlapDecisions: 0,
      overlapLinked: 0,
      overlapPendingValue: 0,
      overlapDistinct: 0,
      overlapUnreconciled: 0,
      straddlingMonths: 0,
      unselectedCandidateUnits: 0,
    },
    nonEffects: {
      cashEntries: 0,
      financialObligations: 0,
      financialSettlements: 0,
      sales: 0,
      legacyRecords: 0,
      reservations: 0,
      deposits: 0,
      acquisitions: 0,
      existingItemsChanged: 0,
    },
    units: [
      {
        unitKey: 'm1#1',
        unitOriginKey: `${COMPANY}::manual::m1::u1`,
        outcome: 'kept_in_review',
        itemId: null,
        sku: null,
      },
    ],
    balances: [
      { balanceId: 'b1', nature: 'cash', amountState: 'confirmed_zero', amountCents: 0, breakdownItemCount: 0 },
    ],
    overlapDecisions: [],
    straddlingMonths: [],
  }

  it('envia o pedido de confirmação, valida o recibo persistido e traduz erros determinísticos', async () => {
    const rpc = vi.fn(async () => ({
      data: [{ replayed: false, execution_id: EXECUTION, response_payload: rawReceipt }],
      error: null,
    }))
    const service = fullServiceWith(rpc)
    const ok = await service.confirmOpening({
      ...input,
      idempotencyKey: '  chave-1  ',
      expectedReviewVersion: VERSION,
      userConfirmedEffect: true,
    })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('confirm_migration_opening', {
      p_company_id: COMPANY,
      p_idempotency_key: 'chave-1',
      p_expected_review_version: VERSION,
      p_user_confirmed_effect: true,
      p_review: input,
    })
    expect(ok).toMatchObject({ ok: true, data: { openingId: OPENING, executionId: EXECUTION, replayed: false } })

    // Recusa pré-chamada quando efeito não foi confirmado ou chave está vazia.
    expect(
      await service.confirmOpening({
        ...input,
        idempotencyKey: 'chave-2',
        expectedReviewVersion: VERSION,
        userConfirmedEffect: false as never,
      }),
    ).toMatchObject({ ok: false, code: 'validation' })
    expect(
      await service.confirmOpening({
        ...input,
        idempotencyKey: '   ',
        expectedReviewVersion: VERSION,
        userConfirmedEffect: true,
      }),
    ).toMatchObject({ ok: false, code: 'validation' })

    // Recibo de outra execução é rejeitado.
    const wrongExec = await fullServiceWith(async () => ({
      data: [{ replayed: false, execution_id: LEGACY, response_payload: rawReceipt }],
      error: null,
    })).confirmOpening({ ...input, idempotencyKey: 'k', expectedReviewVersion: VERSION, userConfirmedEffect: true })
    expect(wrongExec).toMatchObject({ ok: false, code: 'unknown' })
  })

  it.each([
    [{ code: 'P0422', message: 'opening_not_confirmable', hint: '[{"subjectKind":"balance","subjectId":"cash","field":"amount","code":"balance_amount_unknown"}]' }, 'validation'],
    [{ code: 'P0428', message: 'opening_not_confirmable', hint: '[{"subjectKind":"unit","subjectId":"u#1","field":"status","code":"reserved_unit_pending_decision","pendingDecisionId":"MIG03-RESERVED-UNITS"}]' }, 'pending_decision_scope'],
    [{ code: 'P0413', message: 'review_version_mismatch' }, 'review_version_mismatch'],
    [{ code: 'P0412', message: 'concurrent_conflict', details: `{"currentReviewVersion":"${VERSION}"}` }, 'concurrent_conflict_detected'],
    [{ code: 'P0431', message: 'opening_already_confirmed' }, 'opening_already_confirmed'],
    [{ code: 'P0432', message: 'opening_busy' }, 'opening_busy'],
    [{ code: '55P03', message: 'opening_inputs_locked' }, 'opening_busy'],
    [{ code: 'P0409', message: 'idempotency_conflict' }, 'idempotency_conflict'],
    [{ code: 'P0410', message: 'command_abandoned' }, 'command_abandoned'],
  ] as const)('traduz erro de confirmação %o para %s', async (error, code) => {
    const result = await fullServiceWith(async () => ({ data: null, error })).confirmOpening({
      ...input,
      idempotencyKey: 'k-err',
      expectedReviewVersion: VERSION,
      userConfirmedEffect: true,
    })
    expect(result).toMatchObject({ ok: false, code })
    if (!result.ok && code === 'concurrent_conflict_detected') {
      expect(result.currentReviewVersion).toBe(VERSION)
    }
    if (!result.ok && code === 'pending_decision_scope') {
      expect(result.pendingDecisionId).toBe('MIG03-RESERVED-UNITS')
    }
  })

  it('consulta resultado, abandona chave e monta getOpeningState a partir da evidência persistida', async () => {
    const checked = await fullServiceWith(async () => ({
      data: [{ found: true, command_status: 'completed', execution_id: EXECUTION, response_payload: rawReceipt }],
      error: null,
    })).checkOpeningCommandResult(COMPANY, 'confirm_opening', 'k-1')
    expect(checked).toMatchObject({ ok: true, data: { status: 'completed', executionId: EXECUTION, receipt: { replayed: true } } })

    const abandoned = await fullServiceWith(async () => ({
      data: [{ outcome: 'abandoned', execution_id: EXECUTION, response_payload: null }],
      error: null,
    })).abandonOpeningCommand(COMPANY, 'confirm_opening', 'k-2')
    expect(abandoned).toEqual({ ok: true, data: { status: 'abandoned', executionId: EXECUTION, receipt: null } })

    const persistedOpening = {
      openingId: OPENING,
      executionId: EXECUTION,
      defaultsVersion: 'mig-03-initial-defaults.v1',
      referenceDate: '2026-11-30',
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: 'America/Sao_Paulo',
      serverBusinessDate: '2026-12-12',
      sourceKind: 'manual_conference',
      sourceDescription: 'Conferência sintética',
      confirmedBy: '66666666-6666-4666-8666-666666666666',
      confirmedAt: '2026-12-12T05:00:00Z',
      reviewVersion: VERSION,
      unselectedCandidateUnitsCount: 0,
      summary: {
        counters: rawReceipt.counters,
        nonEffects: rawReceipt.nonEffects,
        lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
        historyDigest: {
          operational: { count: 0, revenueKnownCount: 0, revenueAggregateCents: '0', costKnownCount: 0, costAggregateCents: '0' },
          operationalSalesWithAdjustmentsCount: 0,
          legacyVerifiedNoCandidate: { count: 0, revenueKnownCount: 0, revenueAggregateCents: '0', costKnownCount: 0, costAggregateCents: '0' },
          legacyNotReviewedCount: 0,
          straddling: { competenceYear: null, competenceMonth: null, recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
          afterCutoff: { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
        },
        legacyReviews: [],
      },
      balances: [{ ...rawReceipt.balances[0], conferenceNote: null, breakdown: [] }],
      overlapDecisions: [],
      straddlingMonths: [],
      receipt: rawReceipt,
    }
    const state = await fullServiceWith(async () => ({
      data: { contractVersion: OPENING_CONTRACT_VERSION, companyId: COMPANY, opening: persistedOpening },
      error: null,
    })).getOpeningState(COMPANY)
    expect(state.ok).toBe(true)
    if (!state.ok) return
    expect(state.data.opening?.openingId).toBe(OPENING)
    expect(state.data.effectSummary).toBeNull()
    expect(state.data.persisted?.receipt.openingId).toBe(OPENING)
    expect(state.data.pendingItems).toEqual([expect.objectContaining({ kind: 'unit_kept_in_review', subjectId: 'm1#1' })])
    expect(state.data.consolidated).not.toBeNull()
  })

  it('mantém recibos e reconciliação v3 legados legíveis após F5/sessão sem presumir cashCutoffEvidence', async () => {
    const v3Receipt = { ...rawReceipt, contractVersion: OPENING_LEGACY_CONTRACT_VERSION }
    const v3Persisted = {
      contractVersion: OPENING_LEGACY_CONTRACT_VERSION,
      openingId: OPENING,
      executionId: EXECUTION,
      defaultsVersion: 'mig-03-initial-defaults.v1',
      referenceDate: '2026-12-10',
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: 'America/Sao_Paulo',
      serverBusinessDate: '2026-12-12',
      sourceKind: 'manual_conference',
      sourceDescription: 'Conferência v3 legada',
      confirmedBy: '66666666-6666-4666-8666-666666666666',
      confirmedAt: '2026-12-12T05:00:00Z',
      reviewVersion: VERSION,
      unselectedCandidateUnitsCount: 0,
      cashCutoffEvidence: null,
      summary: {
        counters: v3Receipt.counters,
        nonEffects: v3Receipt.nonEffects,
        lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
        historyDigest: {
          operational: { count: 0, revenueKnownCount: 0, revenueAggregateCents: '0', costKnownCount: 0, costAggregateCents: '0' },
          operationalSalesWithAdjustmentsCount: 0,
          legacyVerifiedNoCandidate: { count: 0, revenueKnownCount: 0, revenueAggregateCents: '0', costKnownCount: 0, costAggregateCents: '0' },
          legacyNotReviewedCount: 0,
          straddling: { competenceYear: null, competenceMonth: null, recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
          afterCutoff: { recordCount: 0, recordIds: [], recordIdsTruncated: false, salesWithoutCandidatesCount: 0 },
        },
        legacyReviews: [],
      },
      balances: [{ ...v3Receipt.balances[0], conferenceNote: null, breakdown: [] }],
      overlapDecisions: [],
      straddlingMonths: [],
      receipt: v3Receipt,
    }

    const svc = fullServiceWith(async (fn) => {
      if (fn === 'get_idempotent_command_result') {
        return {
          data: [{ found: true, command_status: 'completed', execution_id: EXECUTION, response_payload: v3Receipt }],
          error: null,
        }
      }
      return {
        data: { contractVersion: OPENING_CONTRACT_VERSION, companyId: COMPANY, opening: v3Persisted },
        error: null,
      }
    })

    const checked = await svc.checkOpeningCommandResult(COMPANY, 'confirm_opening', 'chave-v3-f5')
    expect(checked.ok).toBe(true)
    if (!checked.ok || checked.data.status !== 'completed') return
    expect(checked.data.receipt.contractVersion).toBe(OPENING_LEGACY_CONTRACT_VERSION)
    expect(checked.data.receipt.cashCutoffEvidence).toBeUndefined()

    const state = await svc.getOpeningState(COMPANY)
    expect(state.ok).toBe(true)
    if (!state.ok) return
    expect(state.data.persisted?.contractVersion).toBe(OPENING_LEGACY_CONTRACT_VERSION)
    expect(state.data.persisted?.cashCutoffEvidence).toBeNull()
    expect(state.data.persisted?.receipt.contractVersion).toBe(OPENING_LEGACY_CONTRACT_VERSION)
  })

  it('expõe cashCutoffContext na revisão v4 com caixa, mantém null sem caixa e suporta soma > 2^63-1', async () => {
    const inputWithCash: ReviewOpeningInput = {
      ...input,
      balances: [
        {
          nature: 'cash',
          amount: { kind: 'declared', cents: cents(10_000) },
          conferredByUser: true,
          conferenceNote: null,
          breakdown: null,
        },
      ],
    }
    const cleanContext: OpeningServerValidationContext = {
      ...context,
      cashCutoffContext: {
        referenceDate: '2026-11-30',
        cutoffSemantics: 'end_of_day_inclusive',
        entryCount: 0,
        inflowsCents: 0n,
        outflowsCents: 0n,
      },
    }
    const zeroNetDriftContext: OpeningServerValidationContext = {
      ...context,
      cashCutoffContext: {
        referenceDate: '2026-11-30',
        cutoffSemantics: 'end_of_day_inclusive',
        entryCount: 2,
        inflowsCents: 50_000n,
        outflowsCents: 50_000n,
      },
    }

    // Sem saldo de caixa no payload (`input.balances === []`): contexto de caixa fica nulo e hash não varia.
    const noCashA = await buildReviewOpeningResult(input, cleanContext)
    const noCashB = await buildReviewOpeningResult(input, zeroNetDriftContext)
    expect(noCashA.cashCutoffContext).toBeNull()
    expect(noCashB.cashCutoffContext).toBeNull()
    expect(noCashB.reviewContextHash).toBe(noCashA.reviewContextHash)

    // Com saldo de caixa no payload: drift líquido zero (+500/-500) altera reviewContextHash.
    const expectedClean = await buildReviewOpeningResult(inputWithCash, cleanContext)
    const expectedDrifted = await buildReviewOpeningResult(inputWithCash, zeroNetDriftContext)
    expect(expectedClean.cashCutoffContext?.entryCount).toBe(0)
    expect(expectedDrifted.reviewContextHash).not.toBe(expectedClean.reviewContextHash)

    // Soma > 2^63-1 (1.025 × 9007199254740991 = 9232379236109515775) preserva precisão exata em BigInt.
    const aboveInt64 = 9_232_379_236_109_515_775n
    const hugeContext: OpeningServerValidationContext = {
      ...context,
      cashCutoffContext: {
        referenceDate: '2026-11-30',
        cutoffSemantics: 'end_of_day_inclusive',
        entryCount: 1025,
        inflowsCents: 0n,
        outflowsCents: aboveInt64,
      },
    }
    const expectedHuge = await buildReviewOpeningResult(inputWithCash, hugeContext)
    const rawBase = await serverResponse()
    const revRes = await serviceWith(async () => ({
      data: {
        contractVersion: OPENING_CONTRACT_VERSION,
        contentHash: expectedHuge.contentHash,
        reviewContextHash: expectedHuge.reviewContextHash,
        context: {
          ...rawBase.context,
          cashCutoffContext: {
            referenceDate: '2026-11-30',
            cutoffSemantics: 'end_of_day_inclusive',
            entryCount: 1025,
            inflowsCents: '0',
            outflowsCents: '9232379236109515775',
          },
        },
      },
      error: null,
    })).reviewOpening(inputWithCash)
    expect(revRes.ok).toBe(true)
    if (!revRes.ok) return
    expect(revRes.data.cashCutoffContext).toEqual({
      referenceDate: '2026-11-30',
      cutoffSemantics: 'end_of_day_inclusive',
      entryCount: 1025,
      inflowsCents: 0n,
      outflowsCents: aboveInt64,
    })
  })
})

// ---------------------------------------------------------------------------
// BI-04 · base mensal na revisão (protocolo aditivo em mig-03-contract.v4)
// ---------------------------------------------------------------------------

/** Hashes do fixture acima calculados ANTES da extensão: a ausência da chave tem de reproduzi-los. */
const GOLDEN_CONTENT_HASH = '52854fd6ac135331976b2c79d57eba9a6f3a0463cbdfca77d5abf6eeb4035429'
const GOLDEN_CONTEXT_HASH = 'f076f1c1304c269f506f698d0ffbb096213f15f8f075019cef6ec36e46f80126'

const AVAILABLE: OpeningMonthlyHistoryProof = {
  status: 'available',
  sourceMonthsDigest: 'c'.repeat(64),
  windowFromMonth: '2025-01',
  monthCount: 11,
}
const EMPTY: OpeningMonthlyHistoryProof = { status: 'empty' }
const UNAVAILABLE: OpeningMonthlyHistoryProof = { status: 'unavailable' }

async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const withProof = (proof: OpeningMonthlyHistoryProof): OpeningServerValidationContext => ({
  ...context,
  monthlyHistoryProof: proof,
})

/** Resposta do servidor com a extensão, como o PostgREST a devolveria. */
async function serverResponseWith(proof: unknown, hashOverride?: string) {
  const base = await serverResponse()
  const result = await buildReviewOpeningResult(input, withProof(proof as OpeningMonthlyHistoryProof))
  return {
    ...base,
    reviewContextHash: hashOverride ?? result.reviewContextHash,
    context: { ...base.context, monthlyHistoryProof: proof },
  }
}

describe('MIG-03 · base mensal na revisão: hash por extensão', () => {
  it('sem a chave devolve exatamente o hash anterior (golden) e não cria campo no resultado', async () => {
    expect(await computeOpeningReviewContextHash(input, context)).toBe(GOLDEN_CONTEXT_HASH)
    expect(await computeBaseOpeningReviewContextHash(input, context)).toBe(GOLDEN_CONTEXT_HASH)
    const review = await buildReviewOpeningResult(input, context)
    expect(review.contentHash).toBe(GOLDEN_CONTENT_HASH)
    expect(review.reviewContextHash).toBe(GOLDEN_CONTEXT_HASH)
    expect('monthlyHistoryProof' in review).toBe(false)
  })

  it.each([
    ['available', AVAILABLE],
    ['empty', EMPTY],
    ['unavailable', UNAVAILABLE],
  ] as const)('com %s: SHA-256 de canonicalJsonStringify({ baseReviewContextHash, monthlyHistoryProof })', async (_name, proof) => {
    const expected = await sha256Hex(
      canonicalJsonStringify({ baseReviewContextHash: GOLDEN_CONTEXT_HASH, monthlyHistoryProof: proof }),
    )
    const review = await buildReviewOpeningResult(input, withProof(proof))
    expect(review.reviewContextHash).toBe(expected)
    expect(review.reviewContextHash).not.toBe(GOLDEN_CONTEXT_HASH)
    expect(review.contentHash).toBe(GOLDEN_CONTENT_HASH)
    expect(review.reviewVersion).toBe(`${GOLDEN_CONTENT_HASH}.${expected}`)
    expect(review.monthlyHistoryProof).toEqual(proof)
  })

  it('os três estados e cada campo de `available` mudam o hash', async () => {
    const hashes = await Promise.all(
      [
        AVAILABLE,
        EMPTY,
        UNAVAILABLE,
        { ...AVAILABLE, sourceMonthsDigest: 'd'.repeat(64) },
        { ...AVAILABLE, windowFromMonth: '2025-02' },
        { ...AVAILABLE, monthCount: 12 },
      ].map(async (proof) => (await buildReviewOpeningResult(input, withProof(proof))).reviewContextHash),
    )
    expect(new Set([...hashes, GOLDEN_CONTEXT_HASH]).size).toBe(7)
  })

  it('o hash independe da ordem das chaves da base mensal', async () => {
    const reordered = {
      monthCount: 11,
      windowFromMonth: '2025-01',
      status: 'available',
      sourceMonthsDigest: 'c'.repeat(64),
    } as OpeningMonthlyHistoryProof
    expect(await computeOpeningReviewContextHash(input, withProof(reordered))).toBe(
      await computeOpeningReviewContextHash(input, withProof(AVAILABLE)),
    )
  })

  it.each([
    [null],
    ['available'],
    [{ status: 'desconhecido' }],
    [{ status: 'empty', monthCount: 0 }],
    [{ status: 'unavailable', extra: true }],
    [{ status: 'available', sourceMonthsDigest: 'C'.repeat(64), windowFromMonth: '2025-01', monthCount: 3 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(63), windowFromMonth: '2025-01', monthCount: 3 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-13', monthCount: 3 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '1969-12', monthCount: 3 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-1', monthCount: 3 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-01', monthCount: 0 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-01', monthCount: 121 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-01', monthCount: 1.5 }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-01', monthCount: '3' }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-01' }],
    [{ status: 'available', sourceMonthsDigest: 'c'.repeat(64), windowFromMonth: '2025-01', monthCount: 3, totalCents: '1' }],
  ])('recusa forma inválida %o', async (proof) => {
    expect(() => assertValidOpeningMonthlyHistoryProof(proof)).toThrow(RangeError)
    await expect(
      computeOpeningReviewContextHash(input, { ...context, monthlyHistoryProof: proof as never }),
    ).rejects.toThrow(RangeError)
  })

  it('aceita os limites 1 e 120 meses', () => {
    for (const monthCount of [1, 120]) {
      expect(() => assertValidOpeningMonthlyHistoryProof({ ...AVAILABLE, monthCount })).not.toThrow()
    }
  })

  it('a base mensal é campo só do servidor: o pedido do cliente não pode trazê-la', () => {
    expect(findForbiddenOpeningPayloadKeys({ ...input, monthlyHistoryProof: AVAILABLE })).toEqual([
      '$.monthlyHistoryProof',
    ])
  })
})

describe('MIG-03 · base mensal na revisão: transporte Supabase', () => {
  const VERSION = `${'a'.repeat(64)}.${'b'.repeat(64)}`
  const confirmInput = { ...input, idempotencyKey: 'k', expectedReviewVersion: VERSION, userConfirmedEffect: true as const }

  it('padrão (sem a opção): nenhuma chave nova em review nem em confirm, mesmo objeto de antes', async () => {
    const reviewRpc = vi.fn(async () => ({ data: await serverResponse(), error: null }))
    await createSupabaseMigrationOpeningReviewService({ rpc: reviewRpc } as unknown as SupabaseClient).reviewOpening(input)
    const reviewArgs = reviewRpc.mock.calls[0] as unknown as [string, { p_review: unknown }]
    expect(reviewArgs[1].p_review).toBe(input)
    expect(JSON.stringify(reviewArgs[1].p_review)).not.toContain('includeMonthlyHistoryProof')

    for (const options of [undefined, {}, { includeMonthlyHistoryProof: false }]) {
      const confirmRpc = vi.fn(async () => ({ data: null, error: { code: 'P0413', message: 'x' } }))
      await createSupabaseMigrationOpeningService({ rpc: confirmRpc } as unknown as SupabaseClient, options).confirmOpening(confirmInput)
      const sent = (confirmRpc.mock.calls[0] as unknown as [string, { p_review: Record<string, unknown> }])[1].p_review
      expect(Object.keys(sent)).not.toContain('includeMonthlyHistoryProof')
    }
  })

  it('com a opção: includeMonthlyHistoryProof: true nos DOIS pedidos e nenhum outro campo novo', async () => {
    const reviewRpc = vi.fn(async () => ({ data: await serverResponseWith(AVAILABLE), error: null }))
    await createSupabaseMigrationOpeningReviewService(
      { rpc: reviewRpc } as unknown as SupabaseClient,
      { includeMonthlyHistoryProof: true },
    ).reviewOpening(input)
    expect(reviewRpc).toHaveBeenCalledExactlyOnceWith('review_migration_opening', {
      p_company_id: COMPANY,
      p_review: { ...input, includeMonthlyHistoryProof: true },
    })

    const confirmRpc = vi.fn(async () => ({ data: null, error: { code: 'P0413', message: 'x' } }))
    await createSupabaseMigrationOpeningService(
      { rpc: confirmRpc } as unknown as SupabaseClient,
      { includeMonthlyHistoryProof: true },
    ).confirmOpening(confirmInput)
    const { idempotencyKey: _k, expectedReviewVersion: _e, userConfirmedEffect: _u, ...content } = confirmInput
    void _k
    void _e
    void _u
    expect(confirmRpc).toHaveBeenCalledExactlyOnceWith('confirm_migration_opening', {
      p_company_id: COMPANY,
      p_idempotency_key: 'k',
      p_expected_review_version: VERSION,
      p_user_confirmed_effect: true,
      p_review: { ...content, includeMonthlyHistoryProof: true },
    })
  })

  it('a opção não altera o hash do conteúdo nem o do pedido (idempotência)', async () => {
    const withFlag = { ...input, includeMonthlyHistoryProof: true } as unknown as ReviewOpeningInput
    expect((await buildReviewOpeningResult(withFlag, context)).contentHash).toBe(GOLDEN_CONTENT_HASH)
  })

  it.each([
    ['available', AVAILABLE],
    ['empty', EMPTY],
    ['unavailable', UNAVAILABLE],
  ] as const)('hidrata %s, confere o hash estendido e devolve a base mensal', async (_name, proof) => {
    const service = createSupabaseMigrationOpeningReviewService(
      { rpc: async () => ({ data: await serverResponseWith(proof), error: null }) } as unknown as SupabaseClient,
      { includeMonthlyHistoryProof: true },
    )
    const result = await service.reviewOpening(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.monthlyHistoryProof).toEqual(proof)
    expect(result.data.reviewContextHash).not.toBe(GOLDEN_CONTEXT_HASH)
  })

  it('com a opção e chave ausente na resposta (servidor sem extensão): hash anterior, sem base mensal', async () => {
    const service = createSupabaseMigrationOpeningReviewService(
      { rpc: async () => ({ data: await serverResponse(), error: null }) } as unknown as SupabaseClient,
      { includeMonthlyHistoryProof: true },
    )
    const result = await service.reviewOpening(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect('monthlyHistoryProof' in result.data).toBe(false)
    expect(result.data.reviewContextHash).toBe(GOLDEN_CONTEXT_HASH)
  })

  it('sem a opção, uma base mensal devolvida sem ter sido pedida recusa a revisão', async () => {
    const service = createSupabaseMigrationOpeningReviewService({
      rpc: async () => ({ data: await serverResponseWith(AVAILABLE), error: null }),
    } as unknown as SupabaseClient)
    expect(await service.reviewOpening(input)).toMatchObject({ ok: false, code: 'unknown' })
  })

  it.each([
    ['null', null],
    ['status desconhecido', { status: 'ready' }],
    ['chave a mais em available', { ...AVAILABLE, totalCents: '10' }],
    ['chave a mais em empty', { status: 'empty', monthCount: 0 }],
    ['digest em maiúsculas', { ...AVAILABLE, sourceMonthsDigest: 'C'.repeat(64) }],
    ['digest curto', { ...AVAILABLE, sourceMonthsDigest: 'c'.repeat(8) }],
    ['competência inválida', { ...AVAILABLE, windowFromMonth: '2025-00' }],
    ['0 meses', { ...AVAILABLE, monthCount: 0 }],
    ['121 meses', { ...AVAILABLE, monthCount: 121 }],
    ['meses em texto', { ...AVAILABLE, monthCount: '11' }],
  ])('hidratação estrita recusa %s', async (_name, proof) => {
    const base = await serverResponse()
    const service = createSupabaseMigrationOpeningReviewService(
      {
        rpc: async () => ({
          data: { ...base, context: { ...base.context, monthlyHistoryProof: proof } },
          error: null,
        }),
      } as unknown as SupabaseClient,
      { includeMonthlyHistoryProof: true },
    )
    expect(await service.reviewOpening(input)).toMatchObject({ ok: false, code: 'unknown' })
  })

  it('hash do servidor sem a extensão, ou com outra base, recusa a revisão', async () => {
    const svc = (data: unknown) =>
      createSupabaseMigrationOpeningReviewService(
        { rpc: async () => ({ data, error: null }) } as unknown as SupabaseClient,
        { includeMonthlyHistoryProof: true },
      )
    // Chave presente, mas o hash devolvido é o base.
    expect(await svc(await serverResponseWith(AVAILABLE, GOLDEN_CONTEXT_HASH)).reviewOpening(input)).toMatchObject({ ok: false })
    // Hash calculado para outra base mensal.
    const other = await buildReviewOpeningResult(input, withProof({ ...AVAILABLE, monthCount: 12 }))
    expect(await svc(await serverResponseWith(AVAILABLE, other.reviewContextHash)).reviewOpening(input)).toMatchObject({ ok: false })
  })
})
