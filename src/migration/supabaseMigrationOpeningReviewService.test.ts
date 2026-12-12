import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { parseMoneyCents } from '../domain/contracts'
import {
  OPENING_CONTRACT_VERSION,
  buildReviewOpeningResult,
  createSupabaseMigrationOpeningReviewService,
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
