import { createClient } from '@supabase/supabase-js'
import { expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import type { ReviewOpeningInput } from '../../src/migration/openingTypes'
import { createSupabaseMigrationOpeningReviewService } from '../../src/migration/supabaseMigrationOpeningReviewService'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  }
  return value
}

it('MIG-03 revisa a abertura pela API real com Auth, e recusa anônimo e owner de outra empresa', async () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`
  const password = `SenhaMig03!${suffix}`
  const newClient = () =>
    createClient(supabaseUrl, publicKey, { auth: { persistSession: false, autoRefreshToken: false } })

  const signIn = async (label: string) => {
    const email = `mig03-${label}-${suffix}@exemplo.invalid`
    const { company } = await provisionOwner({
      supabaseUrl, serviceRoleKey, email, password, companyName: `MIG-03 ${label} ${suffix}`, timezone: 'America/Sao_Paulo',
    })
    const client = newClient()
    const { error } = await client.auth.signInWithPassword({ email, password })
    expect(error).toBeNull()
    return { companyId: company.id, service: createSupabaseMigrationOpeningReviewService(client) }
  }
  const a = await signIn('a')
  const b = await signIn('b')
  const anonymous = createSupabaseMigrationOpeningReviewService(newClient())

  const balance = { amount: { kind: 'confirmed_zero', confirmedByUser: true }, conferredByUser: true, conferenceNote: null, breakdown: null } as const
  const input: ReviewOpeningInput = {
    companyId: a.companyId,
    cutoff: { referenceDate: '2026-11-30', sourceKind: 'manual_conference', sourceDescription: 'Conferência sintética' },
    auditFiles: [],
    stockUnits: [
      {
        unitKey: 'entrada-1#1',
        rowId: 'entrada-1',
        origin: { kind: 'manual_entry', companyId: a.companyId, entryId: 'entrada-1', unitOrdinal: 1 },
        declaredRowQuantity: 1,
        provenance: null,
        selected: true,
        disposition: 'create_physical_unit',
        original: { rawProductName: null, rawQuantity: null, rawUnitCost: null, rawEntryDate: null },
        title: 'Memória sintética',
        category: 'RAM',
        condition: 'used',
        status: 'available',
        unitCost: { kind: 'unknown' },
        entryDate: { precision: 'unknown', businessDate: null, competenceYear: null, competenceMonth: null },
        listedPriceCents: null,
        serialNumber: null,
        acknowledgedSuggestionItemIds: [],
        linkTargetItemId: null,
        notes: null,
      },
    ],
    unselectedCandidateUnitsCount: 0,
    balances: [{ nature: 'cash', ...balance }, { nature: 'receivable', ...balance }, { nature: 'payable', ...balance }],
    overlapDecisions: [],
    straddlingMonthDecisions: [],
  }

  const review = await a.service.reviewOpening(input)
  expect(review).toMatchObject({
    ok: true,
    data: {
      canConfirm: true,
      lookupCoverage: { stock: 'complete', legacy: 'complete', operational: 'complete' },
      effectSummary: { stock: { unitsToCreate: 1, costUnknownUnits: 1, entryDateUnknownUnits: 1 } },
    },
  })
  expect(await a.service.getOpeningState(a.companyId)).toMatchObject({ ok: true, data: { opening: null } })
  for (const service of [b.service, anonymous]) {
    expect(await service.reviewOpening(input)).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await service.getOpeningState(a.companyId)).toMatchObject({ ok: false, code: 'forbidden' })
  }
})
