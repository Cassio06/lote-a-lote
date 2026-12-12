import { describe, expect, it } from 'vitest'
import {
  BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
  evaluateOpeningCashPositionProof,
  verifyReviewToConfirmCashCutoffBinding,
  type OpeningCashCutoffEvidence,
  type OpeningCashCutoffLedgerAggregate,
  type OpeningCashReviewCutoffSnapshot,
  type OpeningCashSingleSnapshotRead,
} from './bi04OpeningCashProof'

interface SyntheticCashRow {
  readonly id: string
  readonly companyId: string
  readonly effectiveDate: string
  readonly direction: 'inflow' | 'outflow'
  readonly amountCents: bigint
  /** Simula `recorded_at = now()` no início da transação gravadora. */
  readonly recordedAtMs: number
  /** Instante de `COMMIT` no PostgreSQL (define visibilidade MVCC). */
  readonly committedAtMs: number
}

function aggregateCutoff(
  rows: readonly SyntheticCashRow[],
  companyId: string,
  referenceDate: string,
  snapshotAtMs: number,
): OpeningCashCutoffLedgerAggregate {
  let entryCount = 0
  let inflowsCents = 0n
  let outflowsCents = 0n
  for (const row of rows) {
    if (
      row.companyId === companyId &&
      row.effectiveDate <= referenceDate &&
      row.committedAtMs <= snapshotAtMs
    ) {
      entryCount += 1
      if (row.direction === 'inflow') inflowsCents += row.amountCents
      else outflowsCents += row.amountCents
    }
  }
  return { entryCount, inflowsCents, outflowsCents }
}

function aggregatePostCutoff(
  rows: readonly SyntheticCashRow[],
  companyId: string,
  referenceDate: string,
  positionDate: string,
  snapshotAtMs: number,
) {
  let entryCount = 0
  let inflowsCents = 0n
  let outflowsCents = 0n
  for (const row of rows) {
    if (
      row.companyId === companyId &&
      row.effectiveDate > referenceDate &&
      row.effectiveDate <= positionDate &&
      row.committedAtMs <= snapshotAtMs
    ) {
      entryCount += 1
      if (row.direction === 'inflow') inflowsCents += row.amountCents
      else outflowsCents += row.amountCents
    }
  }
  const [y, m, d] = referenceDate.split('-').map(Number)
  const windowStartDate = new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10)
  return {
    windowStartDate,
    windowEndDate: positionDate,
    entryCount,
    inflowsCents,
    outflowsCents,
    netCents: inflowsCents - outflowsCents,
  }
}

/**
 * Alternativa A (INSEGURA): usa apenas `recorded_at > confirmedAt` para tentar provar cobertura.
 * Incluída somente neste teste para demonstrar e reprovar o falso positivo sob concorrência MVCC.
 */
function unsafeRecordedAtOnlyVerdict(params: {
  readonly rows: readonly SyntheticCashRow[]
  readonly companyId: string
  readonly referenceDate: string
  readonly confirmedAtMs: number
  readonly readSnapshotAtMs: number
}): 'would_falsely_promote_available' | 'detected_late_entry' {
  const lateFound = params.rows.some(
    (row) =>
      row.companyId === params.companyId &&
      row.effectiveDate <= params.referenceDate &&
      row.committedAtMs <= params.readSnapshotAtMs &&
      row.recordedAtMs > params.confirmedAtMs,
  )
  return lateFound ? 'detected_late_entry' : 'would_falsely_promote_available'
}

const COMPANY_A = 'comp-a-sintetica'
const COMPANY_B = 'comp-b-sintetica'
const OPENING_ID = 'opening-a-1'
const REVIEW_VERSION = `${'a'.repeat(64)}.${'b'.repeat(64)}`
const TIMEZONE = 'America/Sao_Paulo'
const REFERENCE_DATE = '2026-12-10'
const POSITION_DATE = '2026-12-12'

function makeEvidence(
  ledger: OpeningCashCutoffLedgerAggregate,
  overrides: Partial<OpeningCashCutoffEvidence> = {},
): OpeningCashCutoffEvidence {
  return {
    contractVersion: BI04_OPENING_CASH_PROOF_CONTRACT_VERSION,
    companyId: COMPANY_A,
    openingId: OPENING_ID,
    referenceDate: REFERENCE_DATE,
    cutoffSemantics: 'end_of_day_inclusive',
    serverTimezone: TIMEZONE,
    boundReviewVersion: REVIEW_VERSION,
    cutoffEntryCount: ledger.entryCount,
    cutoffInflowsCents: ledger.inflowsCents,
    cutoffOutflowsCents: ledger.outflowsCents,
    ...overrides,
  }
}

function makeSnapshot(
  overrides: Partial<OpeningCashSingleSnapshotRead> = {},
): OpeningCashSingleSnapshotRead {
  const baseCutoff: OpeningCashCutoffLedgerAggregate = {
    entryCount: 1,
    inflowsCents: 0n,
    outflowsCents: 11_000n,
  }
  return {
    companyId: COMPANY_A,
    currentTimezone: TIMEZONE,
    serverBusinessDate: POSITION_DATE,
    requestedPositionDate: POSITION_DATE,
    singleSnapshotGuaranteed: true,
    opening: {
      openingId: OPENING_ID,
      companyId: COMPANY_A,
      referenceDate: REFERENCE_DATE,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: TIMEZONE,
      reviewVersion: REVIEW_VERSION,
      openingCashBalanceCents: 250_000n,
      openingCashAmountState: 'declared',
    },
    attestedEvidence: makeEvidence(baseCutoff),
    liveCutoffLedger: baseCutoff,
    postCutoffLedger: {
      windowStartDate: '2026-12-11',
      windowEndDate: POSITION_DATE,
      entryCount: 1,
      inflowsCents: 150_000n,
      outflowsCents: 120_000n,
      netCents: 30_000n,
    },
    registeredCompanyNetCents: 19_000n,
    ...overrides,
  }
}

describe('BI-04 · prova técnica de cobertura do caixa de abertura (alternativas inseguras vs estratégia append-only)', () => {
  it('REPROVA Alternativa A (recorded_at > confirmed_at): falha sob baixa iniciada antes da abertura e comitada depois; Alternativa D detecta sem travar gravadores', () => {
    // t=100: baixa começa (`recorded_at = 100`) com effective_date <= referenceDate, ainda sem COMMIT.
    // t=200: revisão da abertura enxerga 0 lançamentos até o corte.
    // t=300: confirmação da abertura (`confirmed_at = 300`) também enxerga 0 e grava evidência = 0.
    // t=400: baixa comita (`committedAt = 400`, mas `recorded_at = 100 < 300`).
    // t=500: leitura do Painel no snapshot único.
    const rows: SyntheticCashRow[] = [
      {
        id: 'ce-race-1',
        companyId: COMPANY_A,
        effectiveDate: REFERENCE_DATE,
        direction: 'outflow',
        amountCents: 40_000n,
        recordedAtMs: 100,
        committedAtMs: 400,
      },
    ]

    const reviewLedger = aggregateCutoff(rows, COMPANY_A, REFERENCE_DATE, 200)
    const confirmLedger = aggregateCutoff(rows, COMPANY_A, REFERENCE_DATE, 300)
    expect(reviewLedger.entryCount).toBe(0)
    expect(confirmLedger.entryCount).toBe(0)

    const binding = verifyReviewToConfirmCashCutoffBinding(
      {
        companyId: COMPANY_A,
        referenceDate: REFERENCE_DATE,
        cutoffSemantics: 'end_of_day_inclusive',
        serverTimezone: TIMEZONE,
        ledger: reviewLedger,
      },
      {
        companyId: COMPANY_A,
        referenceDate: REFERENCE_DATE,
        cutoffSemantics: 'end_of_day_inclusive',
        serverTimezone: TIMEZONE,
        ledger: confirmLedger,
      },
    )
    expect(binding).toEqual({ ok: true, verifiedCutoffEntryCount: 0 })

    // Alternativa A (insegura) NÃO enxerga `recorded_at = 100 > confirmed_at = 300`: falso `available`!
    expect(
      unsafeRecordedAtOnlyVerdict({
        rows,
        companyId: COMPANY_A,
        referenceDate: REFERENCE_DATE,
        confirmedAtMs: 300,
        readSnapshotAtMs: 500,
      }),
    ).toBe('would_falsely_promote_available')

    // Alternativa D (append-only count + somas em snapshot único) DETECTA imediatamente (`driftCount = 1`).
    const readSnapshot = makeSnapshot({
      attestedEvidence: makeEvidence(confirmLedger),
      liveCutoffLedger: aggregateCutoff(rows, COMPANY_A, REFERENCE_DATE, 500),
      postCutoffLedger: aggregatePostCutoff(rows, COMPANY_A, REFERENCE_DATE, POSITION_DATE, 500),
    })
    const result = evaluateOpeningCashPositionProof(readSnapshot)
    expect(result).toEqual({
      status: 'partial',
      knownValue: 250_000n,
      reason: 'cash_entry_recorded_after_opening',
      openingCashCents: 250_000n,
      postCutoffNetCents: 0n,
      driftCount: 1,
    })
  })

  it('REPROVA Alternativa C (contagem só na confirmação, sem vínculo à revisão): baixa comitada entre revisão e confirmação exige concurrent_conflict', () => {
    // t=100: revisão do usuário vê 0 lançamentos até o corte e atesta saldo com base nisso.
    // t=200: baixa comita R$ 350,00 com effective_date <= referenceDate antes da confirmação.
    // t=300: confirmação vê 1 lançamento. Sem vínculo à revisão, selaria count=1 silenciosamente!
    const rows: SyntheticCashRow[] = [
      {
        id: 'ce-between-review-confirm',
        companyId: COMPANY_A,
        effectiveDate: '2026-12-09',
        direction: 'outflow',
        amountCents: 35_000n,
        recordedAtMs: 150,
        committedAtMs: 200,
      },
    ]

    const reviewSnap: OpeningCashReviewCutoffSnapshot = {
      companyId: COMPANY_A,
      referenceDate: REFERENCE_DATE,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: TIMEZONE,
      ledger: aggregateCutoff(rows, COMPANY_A, REFERENCE_DATE, 100),
    }
    const confirmSnap: OpeningCashReviewCutoffSnapshot = {
      companyId: COMPANY_A,
      referenceDate: REFERENCE_DATE,
      cutoffSemantics: 'end_of_day_inclusive',
      serverTimezone: TIMEZONE,
      ledger: aggregateCutoff(rows, COMPANY_A, REFERENCE_DATE, 300),
    }

    // Se a confirmação selasse confirmSnap sem validar reviewSnap (Alternativa C),
    // a leitura em t=400 veria 1 === 1 e promoveria saldo desatualizado a `available`!
    const unsafeAlternativeCResult = evaluateOpeningCashPositionProof(
      makeSnapshot({
        attestedEvidence: makeEvidence(confirmSnap.ledger),
        liveCutoffLedger: aggregateCutoff(rows, COMPANY_A, REFERENCE_DATE, 400),
        postCutoffLedger: aggregatePostCutoff(rows, COMPANY_A, REFERENCE_DATE, POSITION_DATE, 400),
      }),
    )
    expect(unsafeAlternativeCResult.status).toBe('available') // prova por que Alternativa C é insegura!

    // Com o vínculo obrigatório da Alternativa D, a confirmação recusa antes de persistir:
    const binding = verifyReviewToConfirmCashCutoffBinding(reviewSnap, confirmSnap)
    expect(binding).toEqual({
      ok: false,
      code: 'concurrent_conflict',
      reason: 'cutoff_cash_entries_changed_since_review',
      expectedCount: 0,
      currentCount: 1,
      driftCount: 1,
    })
  })

  it('REPROVA leitura partida (sem snapshot MVCC único): degrada para partial mesmo com contagem aparentemente igual', () => {
    const splitRead = makeSnapshot({
      singleSnapshotGuaranteed: false,
    })
    expect(evaluateOpeningCashPositionProof(splitRead)).toEqual({
      status: 'partial',
      knownValue: 280_000n,
      reason: 'cash_cutoff_reconciliation_unproven',
      openingCashCents: 250_000n,
      postCutoffNetCents: 30_000n,
      driftCount: null,
    })
  })

  it('promove a available (e confirmed_zero quando 0) apenas quando evidência atestada, fuso, snapshot único e pós-corte fecham', () => {
    const clean = evaluateOpeningCashPositionProof(makeSnapshot())
    expect(clean).toEqual({
      status: 'available',
      value: 280_000n,
      isConfirmedZero: false,
      openingCashCents: 250_000n,
      postCutoffNetCents: 30_000n,
      verifiedCutoffEntryCount: 1,
    })

    // Saldo zero confirmado no próprio dia do corte com contagem 0 intacta.
    const zeroCutoffDay = evaluateOpeningCashPositionProof(
      makeSnapshot({
        serverBusinessDate: REFERENCE_DATE,
        requestedPositionDate: REFERENCE_DATE,
        opening: {
          openingId: OPENING_ID,
          companyId: COMPANY_A,
          referenceDate: REFERENCE_DATE,
          cutoffSemantics: 'end_of_day_inclusive',
          serverTimezone: TIMEZONE,
          reviewVersion: REVIEW_VERSION,
          openingCashBalanceCents: 0n,
          openingCashAmountState: 'confirmed_zero',
        },
        attestedEvidence: makeEvidence({ entryCount: 0, inflowsCents: 0n, outflowsCents: 0n }),
        liveCutoffLedger: { entryCount: 0, inflowsCents: 0n, outflowsCents: 0n },
        postCutoffLedger: null,
      }),
    )
    expect(zeroCutoffDay).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: true,
      openingCashCents: 0n,
      postCutoffNetCents: 0n,
      verifiedCutoffEntryCount: 0,
    })
  })

  it('D-CAIXA-02: distingue zero confirmado da abertura com líquido pós-corte zero de saldo não zero zerado por movimento compensatório', () => {
    // Caso 1: abertura explicitamente zero confirmado (`confirmed_zero`, 0) + líquido pós-corte 0 -> isConfirmedZero: true.
    const confirmedZeroAfterCutoff = evaluateOpeningCashPositionProof(
      makeSnapshot({
        opening: {
          openingId: OPENING_ID,
          companyId: COMPANY_A,
          referenceDate: REFERENCE_DATE,
          cutoffSemantics: 'end_of_day_inclusive',
          serverTimezone: TIMEZONE,
          reviewVersion: REVIEW_VERSION,
          openingCashBalanceCents: 0n,
          openingCashAmountState: 'confirmed_zero',
        },
        postCutoffLedger: {
          windowStartDate: '2026-12-11',
          windowEndDate: POSITION_DATE,
          entryCount: 0,
          inflowsCents: 0n,
          outflowsCents: 0n,
          netCents: 0n,
        },
      }),
    )
    expect(confirmedZeroAfterCutoff).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: true,
      openingCashCents: 0n,
      postCutoffNetCents: 0n,
      verifiedCutoffEntryCount: 1,
    })

    // Caso 2: abertura não zero (`declared`, R$ 500,00) + saída compensatória pós-corte (-R$ 500,00)
    // resulta em zero numérico disponível, mas NÃO é `isConfirmedZero` da abertura.
    const compensatoryZero = evaluateOpeningCashPositionProof(
      makeSnapshot({
        opening: {
          openingId: OPENING_ID,
          companyId: COMPANY_A,
          referenceDate: REFERENCE_DATE,
          cutoffSemantics: 'end_of_day_inclusive',
          serverTimezone: TIMEZONE,
          reviewVersion: REVIEW_VERSION,
          openingCashBalanceCents: 50_000n,
          openingCashAmountState: 'declared',
        },
        postCutoffLedger: {
          windowStartDate: '2026-12-11',
          windowEndDate: POSITION_DATE,
          entryCount: 1,
          inflowsCents: 0n,
          outflowsCents: 50_000n,
          netCents: -50_000n,
        },
      }),
    )
    expect(compensatoryZero).toEqual({
      status: 'available',
      value: 0n,
      isConfirmedZero: false,
      openingCashCents: 50_000n,
      postCutoffNetCents: -50_000n,
      verifiedCutoffEntryCount: 1,
    })
  })

  it('detecta entradas e saídas que se anulam (net = 0) graças à monotonicidade estrita da contagem e das somas brutas', () => {
    // Dois lançamentos retroativos (+R$ 500 e -R$ 500) deixam o saldo líquido até o corte inalterado,
    // mas a contagem sobe de 1 para 3 e as somas brutas crescem — impossível esconder.
    const result = evaluateOpeningCashPositionProof(
      makeSnapshot({
        liveCutoffLedger: {
          entryCount: 3,
          inflowsCents: 50_000n,
          outflowsCents: 61_000n,
        },
      }),
    )
    expect(result).toEqual({
      status: 'partial',
      knownValue: 280_000n,
      reason: 'cash_entry_recorded_after_opening',
      openingCashCents: 250_000n,
      postCutoffNetCents: 30_000n,
      driftCount: 2,
    })
  })

  it('mantém aberturas anteriores sem evidência persistida sempre como partial (cash_cutoff_coverage_unproven)', () => {
    const legacyOpening = evaluateOpeningCashPositionProof(
      makeSnapshot({
        attestedEvidence: null,
        liveCutoffLedger: { entryCount: 0, inflowsCents: 0n, outflowsCents: 0n },
      }),
    )
    expect(legacyOpening).toEqual({
      status: 'partial',
      knownValue: 280_000n,
      reason: 'cash_cutoff_coverage_unproven',
      openingCashCents: 250_000n,
      postCutoffNetCents: 30_000n,
      driftCount: null,
    })
  })

  it('degrada quando fuso muda após a abertura, quando reviewVersion diverge ou quando data é passada/futura', () => {
    const tzChanged = evaluateOpeningCashPositionProof(
      makeSnapshot({ currentTimezone: 'America/Manaus' }),
    )
    expect(tzChanged).toEqual({
      status: 'partial',
      knownValue: 280_000n,
      reason: 'cash_cutoff_reconciliation_unproven',
      openingCashCents: 250_000n,
      postCutoffNetCents: 30_000n,
      driftCount: null,
    })

    const reviewMismatch = evaluateOpeningCashPositionProof(
      makeSnapshot({
        attestedEvidence: makeEvidence(
          { entryCount: 1, inflowsCents: 0n, outflowsCents: 11_000n },
          { boundReviewVersion: `${'c'.repeat(64)}.${'d'.repeat(64)}` },
        ),
      }),
    )
    expect(reviewMismatch).toMatchObject({
      status: 'partial',
      reason: 'cash_cutoff_reconciliation_unproven',
    })

    const historical = evaluateOpeningCashPositionProof(
      makeSnapshot({ requestedPositionDate: '2026-12-11' }),
    )
    expect(historical).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'position_history_not_supported',
    })

    const future = evaluateOpeningCashPositionProof(
      makeSnapshot({ requestedPositionDate: '2026-12-13' }),
    )
    expect(future).toEqual({
      status: 'unavailable',
      value: null,
      reason: 'scope_mismatch',
    })
  })

  it('suporta somas acima de 2^63-1 (1.025 lançamentos no teto) com precisão exata em AggregateMoneyCents', () => {
    const hugeOutflows = 1025n * 9_007_199_254_740_991n // 9_232_379_236_109_515_775n > 2^63 - 1
    expect(hugeOutflows > 9_223_372_036_854_775_807n).toBe(true)

    const hugeCutoff: OpeningCashCutoffLedgerAggregate = {
      entryCount: 1025,
      inflowsCents: 0n,
      outflowsCents: hugeOutflows,
    }
    const evaluated = evaluateOpeningCashPositionProof(
      makeSnapshot({
        attestedEvidence: makeEvidence(hugeCutoff),
        liveCutoffLedger: hugeCutoff,
        postCutoffLedger: {
          windowStartDate: '2026-12-11',
          windowEndDate: POSITION_DATE,
          entryCount: 1025,
          inflowsCents: 0n,
          outflowsCents: hugeOutflows,
          netCents: -hugeOutflows,
        },
      }),
    )
    expect(evaluated).toEqual({
      status: 'available',
      value: 250_000n - hugeOutflows,
      isConfirmedZero: false,
      openingCashCents: 250_000n,
      postCutoffNetCents: -hugeOutflows,
      verifiedCutoffEntryCount: 1025,
    })
  })

  it('falha fechado em divergência de empresa (isolamento multi-empresa)', () => {
    expect(() =>
      evaluateOpeningCashPositionProof(
        makeSnapshot({
          attestedEvidence: makeEvidence(
            { entryCount: 1, inflowsCents: 0n, outflowsCents: 11_000n },
            { companyId: COMPANY_B },
          ),
        }),
      ),
    ).toThrow(/scope_mismatch/)
  })
})
