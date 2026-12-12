import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { parseLegacyBusinessDate, parseMoneyCents } from '../../src/domain/contracts'
import { buildOpeningUnitKey } from '../../src/migration/openingDomain'
import type { OpeningStockUnitInput, ReviewOpeningInput } from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningService } from '../../src/migration/supabaseMigrationOpeningReviewService'
import { seedItems, snapshotUntouched } from './mig03-opening-fixtures'

/**
 * Trilha HTTP real (Auth + PostgREST + RLS) da efetivação da MIG-03 com
 * `createSupabaseMigrationOpeningService`: autorização, recusas determinísticas,
 * conflito de contexto (P0412), abandono, confirmação atômica com recibo persistido,
 * replay após mudança de estoque, consulta de resultado e `getOpeningState` imutável.
 */

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste HTTP da MIG-03: ${name}`)
  }
  return value
}

const cents = parseMoneyCents

let pg: Client

beforeAll(async () => {
  pg = new Client({ connectionString: requireEnv('DATABASE_URL') })
  await pg.connect()
})

afterAll(async () => {
  await pg?.end()
})

function manualUnit(
  companyId: string,
  entryId: string,
  overrides: Partial<OpeningStockUnitInput> = {},
): OpeningStockUnitInput {
  return {
    unitKey: buildOpeningUnitKey(entryId, 1),
    rowId: entryId,
    origin: { kind: 'manual_entry', companyId, entryId, unitOrdinal: 1 },
    declaredRowQuantity: 1,
    provenance: null,
    selected: true,
    disposition: 'create_physical_unit',
    original: { rawProductName: null, rawQuantity: null, rawUnitCost: null, rawEntryDate: null },
    title: `Peça HTTP ${entryId}`,
    category: 'GPU',
    condition: 'used',
    status: 'available',
    unitCost: { kind: 'declared', cents: cents(50_000) },
    entryDate: parseLegacyBusinessDate({ precision: 'exact_date', businessDate: '2026-10-15' }),
    listedPriceCents: null,
    serialNumber: null,
    acknowledgedSuggestionItemIds: [],
    linkTargetItemId: null,
    notes: null,
    ...overrides,
  }
}

function baseReview(companyId: string, overrides: Partial<ReviewOpeningInput> = {}): ReviewOpeningInput {
  const balance = { conferredByUser: true, conferenceNote: null, breakdown: null }
  return {
    companyId,
    cutoff: { referenceDate: '2026-11-30', sourceKind: 'manual_conference', sourceDescription: 'Conferência HTTP sintética' },
    auditFiles: [],
    stockUnits: [],
    unselectedCandidateUnitsCount: 0,
    balances: [
      { nature: 'cash', amount: { kind: 'declared', cents: cents(120_000) }, ...balance },
      {
        nature: 'receivable',
        amount: { kind: 'declared', cents: cents(30_000) },
        conferredByUser: true,
        conferenceNote: 'Conferido',
        breakdown: [
          {
            itemKey: 'rec-1',
            label: 'Parcela sintética',
            counterpartyLabel: 'Cliente HTTP',
            amountCents: cents(30_000),
            dueDate: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 12 }),
          },
        ],
      },
      { nature: 'payable', amount: { kind: 'confirmed_zero', confirmedByUser: true }, ...balance },
    ],
    overlapDecisions: [],
    straddlingMonthDecisions: [],
    ...overrides,
  }
}

describe('MIG-03 · efetivação via Auth + PostgREST HTTP', () => {
  it('confirma, faz replay após alteração de estoque, recusa violações e isola empresas via HTTP real', async () => {
    const supabaseUrl = requireEnv('SUPABASE_URL')
    const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
    const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100_000)}`
    const password = `SenhaMig03Http!${suffix}`
    const newClient = () =>
      createClient(supabaseUrl, publicKey, { auth: { persistSession: false, autoRefreshToken: false } })

    const signIn = async (label: string) => {
      const email = `mig03-confirm-${label}-${suffix}@exemplo.invalid`
      const { company } = await provisionOwner({
        supabaseUrl,
        serviceRoleKey,
        email,
        password,
        companyName: `MIG-03 Confirm ${label} ${suffix}`,
        timezone: 'America/Sao_Paulo',
      })
      const client = newClient()
      const { error } = await client.auth.signInWithPassword({ email, password })
      expect(error).toBeNull()
      return { companyId: company.id, service: createSupabaseMigrationOpeningService(client) }
    }

    const a = await signIn('a')
    const b = await signIn('b')
    const anonymous = createSupabaseMigrationOpeningService(newClient())

    const [existingItem] = await seedItems(pg, a.companyId, [{ title: 'Placa pré-existente HTTP', status: 'available' }])

    const input = baseReview(a.companyId, {
      stockUnits: [
        manualUnit(a.companyId, 'u-create', { serialNumber: 'SN-HTTP-1' }),
        manualUnit(a.companyId, 'u-link', { disposition: 'link_existing_unit', linkTargetItemId: existingItem! }),
        manualUnit(a.companyId, 'u-reserved-keep', { status: 'reserved', disposition: 'keep_in_review' }),
        manualUnit(a.companyId, 'u-reserved-ignore', { status: 'reserved', disposition: 'ignore' }),
      ],
    })

    const initialReview = await a.service.reviewOpening(input)
    expect(initialReview.ok).toBe(true)
    if (!initialReview.ok) return
    expect(initialReview.data.canConfirm).toBe(true)

    // 1. Autorização via HTTP: anônimo e owner de outra empresa são recusados em todas as RPCs.
    for (const unauthorized of [b.service, anonymous]) {
      const confirmDenied = await unauthorized.confirmOpening({
        ...input,
        idempotencyKey: `unauth-${randomUUID()}`,
        expectedReviewVersion: initialReview.data.reviewVersion,
        userConfirmedEffect: true,
      })
      expect(confirmDenied).toMatchObject({ ok: false, code: 'forbidden' })
      expect(await unauthorized.checkOpeningCommandResult(a.companyId, 'confirm_opening', 'k-x')).toMatchObject({
        ok: false,
        code: 'forbidden',
      })
      expect(await unauthorized.abandonOpeningCommand(a.companyId, 'confirm_opening', 'k-x')).toMatchObject({
        ok: false,
        code: 'forbidden',
      })
      expect(await unauthorized.getOpeningState(a.companyId)).toMatchObject({ ok: false, code: 'forbidden' })
    }

    // 2. Recusa server-side via HTTP: peça reservada com criar é bloqueada com `pending_decision_scope`.
    const blockedReserved = baseReview(a.companyId, {
      stockUnits: [manualUnit(a.companyId, 'u-res-bad', { status: 'reserved', disposition: 'create_physical_unit' })],
    })
    const blockedReview = await a.service.reviewOpening(blockedReserved)
    expect(blockedReview.ok).toBe(true)
    if (!blockedReview.ok) return
    const reservedRefused = await a.service.confirmOpening({
      ...blockedReserved,
      idempotencyKey: `res-bad-${randomUUID()}`,
      expectedReviewVersion: blockedReview.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(reservedRefused).toMatchObject({
      ok: false,
      code: 'pending_decision_scope',
      pendingDecisionId: 'MIG03-RESERVED-UNITS',
    })

    // 3. Versão adulterada (`P0413`) e conflito de contexto (`P0412` com `currentReviewVersion` via PostgREST details).
    const mismatch = await a.service.confirmOpening({
      ...input,
      idempotencyKey: `mismatch-${randomUUID()}`,
      expectedReviewVersion: `${'0'.repeat(64)}.${initialReview.data.reviewContextHash}`,
      userConfirmedEffect: true,
    })
    expect(mismatch).toMatchObject({ ok: false, code: 'review_version_mismatch' })

    // Insere item candidato para mudar o reviewContextHash entre a revisão e a confirmação.
    await seedItems(pg, a.companyId, [{ title: 'Peça HTTP u-create', status: 'available' }])
    const stale = await a.service.confirmOpening({
      ...input,
      idempotencyKey: `stale-${randomUUID()}`,
      expectedReviewVersion: initialReview.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(stale).toMatchObject({ ok: false, code: 'concurrent_conflict_detected' })
    if (!stale.ok) {
      expect(stale.currentReviewVersion).toMatch(/^[0-9a-f]{64}\.[0-9a-f]{64}$/)
    }

    // 4. Abandono de chave via HTTP e consulta de resultado.
    const abandonedKey = `abandoned-${randomUUID()}`
    expect(await a.service.abandonOpeningCommand(a.companyId, 'confirm_opening', abandonedKey)).toMatchObject({
      ok: true,
      data: { status: 'abandoned', receipt: null },
    })
    expect(await a.service.checkOpeningCommandResult(a.companyId, 'confirm_opening', abandonedKey)).toMatchObject({
      ok: true,
      data: { status: 'abandoned', receipt: null },
    })
    expect(
      await a.service.confirmOpening({
        ...input,
        idempotencyKey: abandonedKey,
        expectedReviewVersion: initialReview.data.reviewVersion,
        userConfirmedEffect: true,
      }),
    ).toMatchObject({ ok: false, code: 'command_abandoned' })

    // 5. Nova revisão reconhecendo a sugestão inserida e confirmação feliz via HTTP.
    const refreshed = await a.service.reviewOpening(input)
    expect(refreshed.ok).toBe(true)
    if (!refreshed.ok) return
    const suggestionIds = refreshed.data.units
      .find((item) => item.unitKey === 'u-create#1')!
      .suggestions.map((suggestion) => suggestion.existingItemId)
    expect(suggestionIds).toHaveLength(1)

    const finalInput = baseReview(a.companyId, {
      stockUnits: [
        manualUnit(a.companyId, 'u-create', { serialNumber: 'SN-HTTP-1', acknowledgedSuggestionItemIds: suggestionIds }),
        manualUnit(a.companyId, 'u-link', { disposition: 'link_existing_unit', linkTargetItemId: existingItem! }),
        manualUnit(a.companyId, 'u-reserved-keep', { status: 'reserved', disposition: 'keep_in_review' }),
        manualUnit(a.companyId, 'u-reserved-ignore', { status: 'reserved', disposition: 'ignore' }),
      ],
    })
    const finalReview = await a.service.reviewOpening(finalInput)
    expect(finalReview.ok).toBe(true)
    if (!finalReview.ok) return
    expect(finalReview.data.canConfirm).toBe(true)

    const beforeUntouched = await snapshotUntouched(pg, a.companyId)
    const confirmKey = `confirm-http-${randomUUID()}`
    const confirmed = await a.service.confirmOpening({
      ...finalInput,
      idempotencyKey: confirmKey,
      expectedReviewVersion: finalReview.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) return
    expect(confirmed.data.replayed).toBe(false)
    expect(confirmed.data.counters).toMatchObject({
      selectedUnits: 4,
      createdUnits: 1,
      linkedUnits: 1,
      keptInReviewUnits: 1,
      ignoredUnits: 1,
      reservedKeptOrIgnoredUnits: 2,
      balances: 3,
      balanceItems: 1,
    })
    expect(confirmed.data.nonEffects).toMatchObject({
      cashEntries: 0,
      financialObligations: 0,
      sales: 0,
      reservations: 0,
      deposits: 0,
      acquisitions: 0,
    })
    expect(await snapshotUntouched(pg, a.companyId)).toEqual(beforeUntouched)

    // 6. Estado confirmado antes e depois de alterar o estoque (R2: evidência persistida, nunca reconstruída).
    const stateBeforeMutation = await a.service.getOpeningState(a.companyId)
    expect(stateBeforeMutation.ok).toBe(true)
    if (!stateBeforeMutation.ok) return
    expect(stateBeforeMutation.data.opening?.openingId).toBe(confirmed.data.openingId)
    expect(stateBeforeMutation.data.persisted?.receipt).toEqual(confirmed.data)
    expect(stateBeforeMutation.data.pendingItems.some((item) => item.kind === 'unit_kept_in_review')).toBe(true)

    await seedItems(pg, a.companyId, [{ title: 'Item posterior ao commit HTTP', status: 'available' }])

    const stateAfterMutation = await a.service.getOpeningState(a.companyId)
    expect(stateAfterMutation).toEqual(stateBeforeMutation)

    // 7. Replay com mesma chave após mudança no estoque devolve o MESMO recibo com `replayed: true`.
    const replayed = await a.service.confirmOpening({
      ...finalInput,
      idempotencyKey: confirmKey,
      expectedReviewVersion: finalReview.data.reviewVersion,
      userConfirmedEffect: true,
    })
    expect(replayed.ok).toBe(true)
    if (!replayed.ok) return
    expect(replayed.data).toEqual({ ...confirmed.data, replayed: true })

    // 8. `checkOpeningCommandResult` devolve `completed` com o mesmo recibo.
    const checked = await a.service.checkOpeningCommandResult(a.companyId, 'confirm_opening', confirmKey)
    expect(checked).toEqual({
      ok: true,
      data: {
        status: 'completed',
        executionId: confirmed.data.executionId,
        receipt: { ...confirmed.data, replayed: true },
      },
    })

    // 9. Conflito de idempotência (mesma chave, conteúdo diferente) e segunda abertura (`opening_already_confirmed`).
    const alteredInput = baseReview(a.companyId, {
      stockUnits: [manualUnit(a.companyId, 'u-other', { title: 'Outro conteúdo' })],
    })
    expect(
      await a.service.confirmOpening({
        ...alteredInput,
        idempotencyKey: confirmKey,
        expectedReviewVersion: finalReview.data.reviewVersion,
        userConfirmedEffect: true,
      }),
    ).toMatchObject({ ok: false, code: 'idempotency_conflict' })

    expect(
      await a.service.confirmOpening({
        ...finalInput,
        idempotencyKey: `second-key-${randomUUID()}`,
        expectedReviewVersion: finalReview.data.reviewVersion,
        userConfirmedEffect: true,
      }),
    ).toMatchObject({ ok: false, code: 'opening_already_confirmed' })

    // 10. Outra empresa continua sem abertura.
    expect(await b.service.getOpeningState(b.companyId)).toMatchObject({
      ok: true,
      data: { opening: null, persisted: null },
    })
  }, 30_000)
})
