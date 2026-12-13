import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Client as PgClient, type DatabaseError } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'
import { parseOptionalMoneyCents } from '../../src/domain/contracts'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  }
  return value
}

function createMemoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem(key: string): string | null {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      store.set(key, value)
    },
    removeItem(key: string): void {
      store.delete(key)
    },
  }
}

function createPublicClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: createMemoryStorage(),
    },
  })
}

async function openPgClient(databaseUrl: string): Promise<PgClient> {
  const client = new PgClient({ connectionString: databaseUrl })
  await client.connect()
  return client
}

async function expectPgErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<DatabaseError> {
  try {
    await promise
  } catch (error) {
    const pgError = error as DatabaseError
    expect(pgError.code).toBe(expectedCode)
    return pgError
  }
  throw new Error(`Esperava erro PostgreSQL com código ${expectedCode}, mas a operação teve sucesso.`)
}

describe('FND-03 · Modelagem fundacional, integridade composta, isolamento, idempotência e concorrência', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `fnd03-owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `fnd03-owner-b-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `fnd03-sem-vinculo-${runSuffix}@exemplo.invalid`
  const revokedEmail = `fnd03-revogado-${runSuffix}@exemplo.invalid`
  const password = `SenhaFnd03!${runSuffix}`

  let adminClient: SupabaseClient
  let pgAdmin: PgClient

  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''
  let revokedUserId = ''

  let pcAcquisitionAId = ''
  let pcGpuItemAId = ''
  let pcPsuItemAId = ''
  let pcGpuEventAId = ''
  let acquisitionBId = ''
  let itemBId = ''

  const sharedSku = `PC01-GPU-${runSuffix}`
  const secondSkuA = `PC01-PSU-${runSuffix}`

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    pgAdmin = await openPgClient(databaseUrl)

    const provisionedA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password,
      companyName: `Empresa Alfa FND03 ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password,
      companyName: `Empresa Beta FND03 ${runSuffix}`,
    })
    companyBId = provisionedB.company.id
    ownerBUserId = provisionedB.userId

    const unlinkedRes = await adminClient.auth.admin.createUser({
      email: unlinkedEmail,
      password,
      email_confirm: true,
    })
    if (unlinkedRes.error) {
      throw new Error(`Falha ao criar usuário sem vínculo: ${unlinkedRes.error.message}`)
    }

    const revokedRes = await adminClient.auth.admin.createUser({
      email: revokedEmail,
      password,
      email_confirm: true,
    })
    if (revokedRes.error || !revokedRes.data.user) {
      throw new Error(`Falha ao criar usuário revogado: ${revokedRes.error?.message ?? 'sem usuário'}`)
    }
    revokedUserId = revokedRes.data.user.id

    const { error: revokedMembershipError } = await adminClient
      .from('company_memberships')
      .insert({
        company_id: companyAId,
        user_id: revokedUserId,
        role: 'owner',
        status: 'revoked',
      })
    if (revokedMembershipError) {
      throw new Error(`Falha ao criar vínculo revogado: ${revokedMembershipError.message}`)
    }
  })

  afterAll(async () => {
    if (pgAdmin) {
      await pgAdmin.end()
    }
  })

  it('FND-03.3 · cria PC fictício com 2 peças, SKUs únicos por empresa, mesma aquisição de origem e histórico separado da data de registro', async () => {
    // 1. Aquisição de um PC completo fictício na Empresa A (com centavos exatos)
    const acqRes = await pgAdmin.query<{
      id: string
      competence_date: string
      recorded_at: Date
      contracted_amount_cents: string
    }>(
      `
        insert into public.acquisitions (
          company_id,
          acquisition_type,
          title,
          status,
          competence_date,
          contracted_amount_cents,
          source_system,
          recorded_by_source,
          created_by
        )
        values ($1, 'pc', 'PC Fictício Ryzen + RTX (FND-03)', 'open', '2026-11-15', 350099, 'app', 'user', $2)
        returning id, competence_date::text as competence_date, recorded_at, contracted_amount_cents::text as contracted_amount_cents
      `,
      [companyAId, ownerAUserId],
    )
    const acqRow = acqRes.rows[0]
    expect(acqRow).toBeDefined()
    pcAcquisitionAId = acqRow!.id
    expect(acqRow!.competence_date).toBe('2026-11-15')
    expect(acqRow!.recorded_at).toBeInstanceOf(Date)
    expect(parseOptionalMoneyCents(acqRow!.contracted_amount_cents)).toBe(350099)

    // 2. Duas unidades físicas vinculadas à mesma aquisição, com SKUs distintos
    const gpuRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_items (
          company_id,
          origin_acquisition_id,
          sku,
          category,
          title,
          brand,
          model,
          condition,
          operational_status,
          entry_date,
          allocated_cost_cents,
          listed_price_cents,
          recorded_by_source,
          created_by
        )
        values (
          $1, $2, $3, 'gpu', 'Placa de Vídeo Fictícia RTX 4070', 'MarcaTeste', 'RTX-4070-12G',
          'used', 'pending_inspection', '2026-11-15', 220050, 279900, 'user', $4
        )
        returning id
      `,
      [companyAId, pcAcquisitionAId, sharedSku, ownerAUserId],
    )
    pcGpuItemAId = gpuRes.rows[0]!.id

    const psuRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_items (
          company_id,
          origin_acquisition_id,
          sku,
          category,
          title,
          brand,
          model,
          condition,
          operational_status,
          entry_date,
          allocated_cost_cents,
          listed_price_cents,
          recorded_by_source,
          created_by
        )
        values (
          $1, $2, $3, 'psu', 'Fonte Fictícia 750W Gold', 'MarcaTeste', 'PSU-750G',
          'used', 'pending_inspection', '2026-11-15', 0, null, 'user', $4
        )
        returning id
      `,
      [companyAId, pcAcquisitionAId, secondSkuA, ownerAUserId],
    )
    pcPsuItemAId = psuRes.rows[0]!.id
    expect(pcGpuItemAId).not.toBe(pcPsuItemAId)

    // 3. SKU duplicado exato e case-insensitive na mesma empresa são recusados (23505)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_items (
            company_id, origin_acquisition_id, sku, category, title, recorded_by_source, created_by
          )
          values ($1, $2, $3, 'gpu', 'Duplicata Exata', 'user', $4)
        `,
        [companyAId, pcAcquisitionAId, sharedSku, ownerAUserId],
      ),
      '23505',
    )

    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_items (
            company_id, origin_acquisition_id, sku, category, title, recorded_by_source, created_by
          )
          values ($1, $2, $3, 'gpu', 'Duplicata Case-Insensitive', 'user', $4)
        `,
        [companyAId, pcAcquisitionAId, sharedSku.toLowerCase(), ownerAUserId],
      ),
      '23505',
    )

    // 4. Empresa B pode utilizar exatamente o mesmo SKU em sua própria aquisição
    const acqBRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.acquisitions (
          company_id, acquisition_type, title, competence_date, contracted_amount_cents,
          recorded_by_source, created_by
        )
        values ($1, 'single_item', 'Placa Avulsa Empresa B', '2026-11-20', 180000, 'user', $2)
        returning id
      `,
      [companyBId, ownerBUserId],
    )
    acquisitionBId = acqBRes.rows[0]!.id

    const itemBRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_items (
          company_id, origin_acquisition_id, sku, category, title,
          allocated_cost_cents, recorded_by_source, created_by
        )
        values ($1, $2, $3, 'gpu', 'GPU Empresa B Mesmo SKU', 180000, 'user', $4)
        returning id
      `,
      [companyBId, acquisitionBId, sharedSku, ownerBUserId],
    )
    itemBId = itemBRes.rows[0]!.id
    expect(itemBId).toBeTruthy()

    // 5. Registra 1 evento por peça do PC da Empresa A e confere rastreabilidade à aquisição
    const gpuEventRes = await pgAdmin.query<{
      id: string
      business_date: string
      recorded_at: Date
    }>(
      `
        insert into public.inventory_item_events (
          company_id, item_id, acquisition_id, event_type, new_status,
          business_date, actor_user_id, actor_source, summary, details
        )
        values (
          $1, $2, $3, 'acquired', 'pending_inspection',
          '2026-11-15', $4, 'user', 'Entrada da GPU a partir do PC fictício',
          '{"checklist": "recebido sem caixa"}'::jsonb
        )
        returning id, business_date::text as business_date, recorded_at
      `,
      [companyAId, pcGpuItemAId, pcAcquisitionAId, ownerAUserId],
    )
    pcGpuEventAId = gpuEventRes.rows[0]!.id
    expect(gpuEventRes.rows[0]!.business_date).toBe('2026-11-15')
    expect(gpuEventRes.rows[0]!.recorded_at).toBeInstanceOf(Date)

    const psuEventRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.inventory_item_events (
          company_id, item_id, acquisition_id, event_type, new_status,
          business_date, actor_user_id, actor_source, summary
        )
        values (
          $1, $2, $3, 'acquired', 'pending_inspection',
          '2026-11-15', $4, 'user', 'Entrada da fonte a partir do PC fictício'
        )
        returning id
      `,
      [companyAId, pcPsuItemAId, pcAcquisitionAId, ownerAUserId],
    )
    expect(psuEventRes.rows[0]!.id).toBeTruthy()

    // 6. Consulta consolidada das duas peças pela mesma aquisição de origem
    const linkedItemsRes = await pgAdmin.query<{ id: string; sku: string; origin_acquisition_id: string }>(
      `
        select id, sku, origin_acquisition_id
        from public.inventory_items
        where company_id = $1
          and origin_acquisition_id = $2
        order by sku asc
      `,
      [companyAId, pcAcquisitionAId],
    )
    expect(linkedItemsRes.rows).toHaveLength(2)
    expect(linkedItemsRes.rows.map((row) => row.sku).sort()).toEqual([sharedSku, secondSkuA].sort())
    expect(linkedItemsRes.rows.every((row) => row.origin_acquisition_id === pcAcquisitionAId)).toBe(true)
  })

  it('FND-03.2 · recusa vínculos administrativos cruzados por integridade referencial composta, impede exclusão em cascata e protege histórico append-only', async () => {
    // 1. Unidade da Empresa A apontando para aquisição da Empresa B -> falha FK composta (23503)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_items (
            company_id, origin_acquisition_id, sku, category, title, recorded_by_source, created_by
          )
          values ($1, $2, $3, 'gpu', 'Vínculo Cruzado Aquisição', 'user', $4)
        `,
        [companyAId, acquisitionBId, `CROSS-ACQ-${runSuffix}`, ownerAUserId],
      ),
      '23503',
    )

    // 2. Unidade da Empresa A atribuindo autor (created_by) da Empresa B -> falha FK composta (23503)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_items (
            company_id, origin_acquisition_id, sku, category, title, recorded_by_source, created_by
          )
          values ($1, $2, $3, 'gpu', 'Vínculo Cruzado Autor', 'user', $4)
        `,
        [companyAId, pcAcquisitionAId, `CROSS-ACTOR-${runSuffix}`, ownerBUserId],
      ),
      '23503',
    )

    // 3. Evento da Empresa A apontando para unidade da Empresa B -> falha FK composta (23503)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_item_events (
            company_id, item_id, event_type, business_date, actor_user_id, actor_source, summary
          )
          values ($1, $2, 'inspected', '2026-11-16', $3, 'user', 'Evento cruzado de unidade')
        `,
        [companyAId, itemBId, ownerAUserId],
      ),
      '23503',
    )

    // 4. Evento da Empresa A apontando para unidade A mas aquisição da Empresa B -> falha FK composta (23503)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_item_events (
            company_id, item_id, acquisition_id, event_type, business_date, actor_user_id, actor_source, summary
          )
          values ($1, $2, $3, 'inspected', '2026-11-16', $4, 'user', 'Evento cruzado de aquisição')
        `,
        [companyAId, pcGpuItemAId, acquisitionBId, ownerAUserId],
      ),
      '23503',
    )

    // 5. Evento da Empresa A atribuído ao autor da Empresa B -> falha FK composta (23503)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.inventory_item_events (
            company_id, item_id, event_type, business_date, actor_user_id, actor_source, summary
          )
          values ($1, $2, 'inspected', '2026-11-16', $3, 'user', 'Evento cruzado de autor')
        `,
        [companyAId, pcGpuItemAId, ownerBUserId],
      ),
      '23503',
    )

    // 6. Proíbe exclusão de aquisição que já possui unidades (ON DELETE RESTRICT)
    await expectPgErrorCode(
      pgAdmin.query(`delete from public.acquisitions where id = $1`, [pcAcquisitionAId]),
      '23503',
    )

    // 7. Proíbe exclusão de unidade que já possui histórico de eventos (ON DELETE RESTRICT)
    await expectPgErrorCode(
      pgAdmin.query(`delete from public.inventory_items where id = $1`, [pcGpuItemAId]),
      '23503',
    )

    // 8. Histórico append-only bloqueia UPDATE e DELETE em inventory_item_events
    await expectPgErrorCode(
      pgAdmin.query(
        `update public.inventory_item_events set summary = 'Adulterado' where id = $1`,
        [pcGpuEventAId],
      ),
      '42501',
    )

    await expectPgErrorCode(
      pgAdmin.query(`delete from public.inventory_item_events where id = $1`, [pcGpuEventAId]),
      '42501',
    )

    // 9. company_id e recorded_at são imutáveis após criação
    await expectPgErrorCode(
      pgAdmin.query(`update public.inventory_items set company_id = $1 where id = $2`, [
        companyBId,
        pcGpuItemAId,
      ]),
      '42501',
    )

    await expectPgErrorCode(
      pgAdmin.query(
        `update public.acquisitions set recorded_at = '2025-01-01T00:00:00Z' where id = $1`,
        [pcAcquisitionAId],
      ),
      '22023',
    )
  })

  it('FND-03.2 · aplica RLS e grants mínimos para visitante, sem vínculo, revogado e empresas A/B, mantendo schema internal fora da API pública', async () => {
    // 1. Visitante (anon) bloqueado em leitura e escrita nas 3 tabelas da FND-03
    const anonClient = createPublicClient(supabaseUrl, publishableKey)
    for (const table of ['acquisitions', 'inventory_items', 'inventory_item_events'] as const) {
      const selectRes = await anonClient.from(table).select('*')
      expect(selectRes.error).not.toBeNull()
      expect(selectRes.data).toBeNull()
    }
    const anonInsert = await anonClient.from('acquisitions').insert({
      company_id: companyAId,
      acquisition_type: 'pc',
      title: 'Invasão Anon',
      competence_date: '2026-12-01',
    })
    expect(anonInsert.error).not.toBeNull()

    // 2. Conta autenticada sem vínculo lê 0 linhas e não pode escrever
    const unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    const unlinkedLogin = await unlinkedClient.auth.signInWithPassword({
      email: unlinkedEmail,
      password,
    })
    expect(unlinkedLogin.error).toBeNull()

    for (const table of ['acquisitions', 'inventory_items', 'inventory_item_events'] as const) {
      const readRes = await unlinkedClient.from(table).select('id')
      expect(readRes.error).toBeNull()
      expect(readRes.data).toEqual([])
    }
    const unlinkedWrite = await unlinkedClient.from('inventory_items').insert({
      company_id: companyAId,
      sku: `UNLINKED-${runSuffix}`,
      category: 'gpu',
      title: 'Escrita Indevida',
    })
    expect(unlinkedWrite.error).not.toBeNull()
    await unlinkedClient.auth.signOut({ scope: 'local' })

    // 3. Membro com vínculo REVOGADO lê 0 linhas em FND-02 e FND-03 e não pode escrever
    const revokedClient = createPublicClient(supabaseUrl, publishableKey)
    const revokedLogin = await revokedClient.auth.signInWithPassword({
      email: revokedEmail,
      password,
    })
    expect(revokedLogin.error).toBeNull()

    for (const table of [
      'companies',
      'company_memberships',
      'acquisitions',
      'inventory_items',
      'inventory_item_events',
    ] as const) {
      const readRes = await revokedClient.from(table).select('id')
      expect(readRes.error).toBeNull()
      expect(readRes.data).toEqual([])
    }
    const revokedWrite = await revokedClient.from('acquisitions').insert({
      company_id: companyAId,
      acquisition_type: 'single_item',
      title: 'Escrita Revogado',
      competence_date: '2026-12-01',
    })
    expect(revokedWrite.error).not.toBeNull()
    await revokedClient.auth.signOut({ scope: 'local' })

    // 4. Proprietário A lê apenas Empresa A (0 linhas da Empresa B) e falha em escrita direta pelo cliente
    const clientA = createPublicClient(supabaseUrl, publishableKey)
    const loginA = await clientA.auth.signInWithPassword({ email: ownerAEmail, password })
    expect(loginA.error).toBeNull()

    const acqA = await clientA.from('acquisitions').select('id, company_id, contracted_amount_cents')
    expect(acqA.error).toBeNull()
    expect(acqA.data?.map((row) => row.id)).toEqual([pcAcquisitionAId])

    const crossAcqB = await clientA.from('acquisitions').select('id').eq('id', acquisitionBId)
    expect(crossAcqB.error).toBeNull()
    expect(crossAcqB.data).toEqual([])

    const itemsA = await clientA
      .from('inventory_items')
      .select('id, sku, origin_acquisition_id, allocated_cost_cents, listed_price_cents')
      .eq('origin_acquisition_id', pcAcquisitionAId)
    expect(itemsA.error).toBeNull()
    expect(itemsA.data).toHaveLength(2)

    const eventsA = await clientA.from('inventory_item_events').select('id, item_id, acquisition_id')
    expect(eventsA.error).toBeNull()
    expect(eventsA.data).toHaveLength(2)

    // Escrita direta pelo cliente autenticado A bloqueada nas 3 tabelas
    const insertAcqA = await clientA.from('acquisitions').insert({
      company_id: companyAId,
      acquisition_type: 'pc',
      title: 'Escrita Direta Cliente',
      competence_date: '2026-12-01',
    })
    expect(insertAcqA.error).not.toBeNull()

    const updateItemA = await clientA
      .from('inventory_items')
      .update({ title: 'Alterado Pelo Cliente' })
      .eq('id', pcGpuItemAId)
    expect(updateItemA.error).not.toBeNull()

    const deleteEventA = await clientA
      .from('inventory_item_events')
      .delete()
      .eq('id', pcGpuEventAId)
    expect(deleteEventA.error).not.toBeNull()

    // 5. Schema internal fora da API pública PostgREST (nem tabela nem RPC acessível)
    const rpcProbe = await clientA.rpc('record_inventory_item_event', {})
    expect(rpcProbe.error).not.toBeNull()

    const beginRpcProbe = await clientA.rpc('begin_idempotent_command', {})
    expect(beginRpcProbe.error).not.toBeNull()

    const internalTableProbe = await clientA.from('command_executions').select('*')
    expect(internalTableProbe.error).not.toBeNull()

    // 6. Proprietário B lê apenas Empresa B e nunca Empresa A
    const clientB = createPublicClient(supabaseUrl, publishableKey)
    const loginB = await clientB.auth.signInWithPassword({ email: ownerBEmail, password })
    expect(loginB.error).toBeNull()

    const itemsB = await clientB.from('inventory_items').select('id, company_id, sku')
    expect(itemsB.error).toBeNull()
    expect(itemsB.data).toEqual([
      { id: itemBId, company_id: companyBId, sku: sharedSku },
    ])

    const crossItemsA = await clientB.from('inventory_items').select('id').eq('company_id', companyAId)
    expect(crossItemsA.error).toBeNull()
    expect(crossItemsA.data).toEqual([])

    await clientA.auth.signOut({ scope: 'local' })
    await clientB.auth.signOut({ scope: 'local' })

    // 7. Confirma no próprio PostgreSQL que roles anon e authenticated não têm acesso ao schema internal
    for (const role of ['anon', 'authenticated'] as const) {
      await pgAdmin.query('begin')
      try {
        await pgAdmin.query(`set local role ${role}`)
        await expectPgErrorCode(
          pgAdmin.query('select * from internal.command_executions'),
          '42501',
        )
      } finally {
        await pgAdmin.query('rollback')
      }

      await pgAdmin.query('begin')
      try {
        await pgAdmin.query(`set local role ${role}`)
        await expectPgErrorCode(
          pgAdmin.query(`select internal.compute_command_request_hash('{}'::jsonb)`),
          '42501',
        )
      } finally {
        await pgAdmin.query('rollback')
      }
    }
  })

  it('FND-03.4 · garante idempotência por empresa/comando, rejeita reutilização divergente, preserva atomicidade e produz único resultado sob concorrência real', async () => {
    const idempotencyKey = `evt-inspect-${runSuffix}`

    // 1. Primeira execução grava efeito + registro de comando na mesma transação
    const first = await pgAdmin.query<{
      replayed: boolean
      execution_id: string
      response_payload: { event_id: string; item_id: string; business_date: string }
    }>(
      `
        select replayed, execution_id, response_payload
        from internal.record_inventory_item_event(
          $1, $2, $3, 'inspected', '2026-11-16', 'Inspeção inicial concluída',
          $4, 'pending_inspection', 'available',
          '{"temperatura_max_c": 68, "teste": "stress-15m"}'::jsonb,
          $5, 'user'
        )
      `,
      [companyAId, idempotencyKey, pcGpuItemAId, pcAcquisitionAId, ownerAUserId],
    )
    expect(first.rows[0]?.replayed).toBe(false)
    const firstExecutionId = first.rows[0]!.execution_id
    const firstEventId = first.rows[0]!.response_payload.event_id
    expect(firstExecutionId).toBeTruthy()
    expect(firstEventId).toBeTruthy()

    // 2. Repetição com mesma chave e mesmo conteúdo (mesmo com chaves JSONB em ordem distinta) reaproveita resultado
    const replay = await pgAdmin.query<{
      replayed: boolean
      execution_id: string
      response_payload: { event_id: string; item_id: string; business_date: string }
    }>(
      `
        select replayed, execution_id, response_payload
        from internal.record_inventory_item_event(
          $1, $2, $3, 'inspected', '2026-11-16', 'Inspeção inicial concluída',
          $4, 'pending_inspection', 'available',
          '{"teste": "stress-15m", "temperatura_max_c": 68}'::jsonb,
          $5, 'user'
        )
      `,
      [companyAId, idempotencyKey, pcGpuItemAId, pcAcquisitionAId, ownerAUserId],
    )
    expect(replay.rows[0]?.replayed).toBe(true)
    expect(replay.rows[0]?.execution_id).toBe(firstExecutionId)
    expect(replay.rows[0]?.response_payload.event_id).toBe(firstEventId)

    // 3. Repetição com mesma chave e conteúdo divergente é rejeitada (P0409)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          select *
          from internal.record_inventory_item_event(
            $1, $2, $3, 'inspected', '2026-11-16', 'Resumo divergente',
            $4, 'pending_inspection', 'available',
            '{"teste": "stress-15m", "temperatura_max_c": 68}'::jsonb,
            $5, 'user'
          )
        `,
        [companyAId, idempotencyKey, pcGpuItemAId, pcAcquisitionAId, ownerAUserId],
      ),
      'P0409',
    )

    // 4. Mesma chave pode ser utilizada independentemente pela Empresa B
    const companyBSameKey = await pgAdmin.query<{ replayed: boolean; execution_id: string }>(
      `
        select replayed, execution_id
        from internal.record_inventory_item_event(
          $1, $2, $3, 'inspected', '2026-11-21', 'Inspeção Empresa B',
          $4, 'pending_inspection', 'available', '{}'::jsonb, $5, 'user'
        )
      `,
      [companyBId, idempotencyKey, itemBId, acquisitionBId, ownerBUserId],
    )
    expect(companyBSameKey.rows[0]?.replayed).toBe(false)
    expect(companyBSameKey.rows[0]?.execution_id).not.toBe(firstExecutionId)

    // 5. Membro revogado é recusado antes de registrar qualquer comando (42501)
    const revokedKey = `evt-revoked-${runSuffix}`
    await expectPgErrorCode(
      pgAdmin.query(
        `
          select *
          from internal.record_inventory_item_event(
            $1, $2, $3, 'inspected', '2026-11-16', 'Tentativa de revogado',
            $4, null, null, '{}'::jsonb, $5, 'user'
          )
        `,
        [companyAId, revokedKey, pcGpuItemAId, pcAcquisitionAId, revokedUserId],
      ),
      '42501',
    )

    // 6. Falha de domínio faz rollback atômico (nem comando nem evento persistem); nova tentativa válida com a mesma chave funciona
    const rollbackKey = `evt-rollback-${runSuffix}`
    await expectPgErrorCode(
      pgAdmin.query(
        `
          select *
          from internal.record_inventory_item_event(
            $1, $2, $3, 'inspected', '2026-11-16', 'Item de outra empresa falha',
            null, null, null, '{}'::jsonb, $4, 'user'
          )
        `,
        [companyAId, rollbackKey, itemBId, ownerAUserId],
      ),
      '23503',
    )

    const countAfterRollback = await pgAdmin.query<{ total: string }>(
      `select count(*)::text as total from internal.command_executions where company_id = $1 and idempotency_key = $2`,
      [companyAId, rollbackKey],
    )
    expect(countAfterRollback.rows[0]?.total).toBe('0')

    const retryValidAfterRollback = await pgAdmin.query<{ replayed: boolean }>(
      `
        select replayed
        from internal.record_inventory_item_event(
          $1, $2, $3, 'adjustment_note', '2026-11-17', 'Tentativa válida após rollback',
          $4, null, null, '{}'::jsonb, $5, 'user'
        )
      `,
      [companyAId, rollbackKey, pcPsuItemAId, pcAcquisitionAId, ownerAUserId],
    )
    expect(retryValidAfterRollback.rows[0]?.replayed).toBe(false)

    // 7. Duas confirmações CONCORRENTES reais (mesma chave e mesmo conteúdo) produzem um único resultado persistido
    const concurrentKey = `evt-concurrent-same-${runSuffix}`
    const conn1 = await openPgClient(databaseUrl)
    const conn2 = await openPgClient(databaseUrl)
    try {
      await conn1.query('begin')
      const res1 = await conn1.query<{
        replayed: boolean
        execution_id: string
        response_payload: { event_id: string }
      }>(
        `
          select replayed, execution_id, response_payload
          from internal.record_inventory_item_event(
            $1, $2, $3, 'inspected', '2026-11-18', 'Confirmação concorrente idêntica',
            $4, 'pending_inspection', 'available', '{"canal": "concorrente"}'::jsonb,
            $5, 'user'
          )
        `,
        [companyAId, concurrentKey, pcPsuItemAId, pcAcquisitionAId, ownerAUserId],
      )
      expect(res1.rows[0]?.replayed).toBe(false)

      // Dispara segunda confirmação simultânea em outra sessão PostgreSQL enquanto conn1 mantém a transação aberta
      const conn2PidRes = await conn2.query<{ pid: number }>('select pg_backend_pid() as pid')
      const conn2Pid = conn2PidRes.rows[0]!.pid

      await conn2.query('begin')
      const conn2Promise = conn2.query<{
        replayed: boolean
        execution_id: string
        response_payload: { event_id: string }
      }>(
        `
          select replayed, execution_id, response_payload
          from internal.record_inventory_item_event(
            $1, $2, $3, 'inspected', '2026-11-18', 'Confirmação concorrente idêntica',
            $4, 'pending_inspection', 'available', '{"canal": "concorrente"}'::jsonb,
            $5, 'user'
          )
        `,
        [companyAId, concurrentKey, pcPsuItemAId, pcAcquisitionAId, ownerAUserId],
      )

      // Comprova em pg_locks que conn2 está realmente bloqueada aguardando o advisory lock de conn1
      let waitingConfirmed = false
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const lockCheck = await pgAdmin.query<{ waiting: string }>(
          `
            select count(*)::text as waiting
            from pg_locks
            where pid = $1
              and locktype = 'advisory'
              and granted = false
          `,
          [conn2Pid],
        )
        if (lockCheck.rows[0]?.waiting === '1') {
          waitingConfirmed = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      expect(waitingConfirmed).toBe(true)

      // COMMIT de conn1 libera o lock; conn2 desperta, enxerga a execução confirmada e reaproveita o resultado
      await conn1.query('commit')
      const res2 = await conn2Promise
      await conn2.query('commit')

      expect(res2.rows[0]?.replayed).toBe(true)
      expect(res2.rows[0]?.execution_id).toBe(res1.rows[0]!.execution_id)
      expect(res2.rows[0]?.response_payload.event_id).toBe(res1.rows[0]!.response_payload.event_id)

      const persistedCounts = await pgAdmin.query<{
        commands: string
        events: string
      }>(
        `
          select
            (select count(*) from internal.command_executions where company_id = $1 and idempotency_key = $2)::text as commands,
            (select count(*) from public.inventory_item_events where company_id = $1 and command_execution_id = $3)::text as events
        `,
        [companyAId, concurrentKey, res1.rows[0]!.execution_id],
      )
      expect(persistedCounts.rows[0]).toEqual({ commands: '1', events: '1' })
    } finally {
      await conn1.query('rollback').catch(() => undefined)
      await conn2.query('rollback').catch(() => undefined)
      await conn1.end()
      await conn2.end()
    }

    // 8. Duas confirmações CONCORRENTES com conteúdo divergente: primeira confirma, segunda recebe P0409
    const concurrentDivergentKey = `evt-concurrent-divergent-${runSuffix}`
    const divConn1 = await openPgClient(databaseUrl)
    const divConn2 = await openPgClient(databaseUrl)
    try {
      await divConn1.query('begin')
      const divRes1 = await divConn1.query<{ replayed: boolean; execution_id: string }>(
        `
          select replayed, execution_id
          from internal.record_inventory_item_event(
            $1, $2, $3, 'adjustment_note', '2026-11-19', 'Payload vencedor',
            $4, null, null, '{}'::jsonb, $5, 'user'
          )
        `,
        [companyAId, concurrentDivergentKey, pcPsuItemAId, pcAcquisitionAId, ownerAUserId],
      )
      expect(divRes1.rows[0]?.replayed).toBe(false)

      await divConn2.query('begin')
      const divConn2Promise = divConn2.query(
        `
          select *
          from internal.record_inventory_item_event(
            $1, $2, $3, 'adjustment_note', '2026-11-19', 'Payload divergente perdedor',
            $4, null, null, '{}'::jsonb, $5, 'user'
          )
        `,
        [companyAId, concurrentDivergentKey, pcPsuItemAId, pcAcquisitionAId, ownerAUserId],
      )

      // Anexa o tratador de rejeição antes do commit de divConn1 para evitar unhandledRejection transitório
      const divConn2Assertion = expectPgErrorCode(divConn2Promise, 'P0409')

      // Aguarda brevemente para garantir enfileiramento no lock e libera conn1
      await new Promise((resolve) => setTimeout(resolve, 100))
      await divConn1.query('commit')

      await divConn2Assertion
      await divConn2.query('rollback')

      const divCounts = await pgAdmin.query<{ commands: string; events: string }>(
        `
          select
            (select count(*) from internal.command_executions where company_id = $1 and idempotency_key = $2)::text as commands,
            (select count(*) from public.inventory_item_events where company_id = $1 and command_execution_id = $3)::text as events
        `,
        [companyAId, concurrentDivergentKey, divRes1.rows[0]!.execution_id],
      )
      expect(divCounts.rows[0]).toEqual({ commands: '1', events: '1' })
    } finally {
      await divConn1.query('rollback').catch(() => undefined)
      await divConn2.query('rollback').catch(() => undefined)
      await divConn1.end()
      await divConn2.end()
    }
  })

  it('FND-03.4 · preserva centavos exatos de BRL, distingue zero declarado (0) de ausente (NULL) e recusa valores negativos', async () => {
    const zeroAcqRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.acquisitions (
          company_id, acquisition_type, title, competence_date, contracted_amount_cents,
          recorded_by_source, created_by
        )
        values ($1, 'single_item', 'Aquisição Zero Declarado', '2026-11-22', 0, 'user', $2)
        returning id
      `,
      [companyAId, ownerAUserId],
    )
    const zeroAcqId = zeroAcqRes.rows[0]!.id

    const unknownAcqRes = await pgAdmin.query<{ id: string }>(
      `
        insert into public.acquisitions (
          company_id, acquisition_type, title, competence_date, contracted_amount_cents,
          recorded_by_source, created_by
        )
        values ($1, 'lot', 'Aquisição Valor Desconhecido', '2026-11-23', null, 'user', $2)
        returning id
      `,
      [companyAId, ownerAUserId],
    )
    const unknownAcqId = unknownAcqRes.rows[0]!.id

    // Valor monetário negativo recusado pela constraint CHECK (23514)
    await expectPgErrorCode(
      pgAdmin.query(
        `
          insert into public.acquisitions (
            company_id, acquisition_type, title, competence_date, contracted_amount_cents,
            recorded_by_source, created_by
          )
          values ($1, 'single_item', 'Valor Negativo Inválido', '2026-11-23', -1, 'user', $2)
        `,
        [companyAId, ownerAUserId],
      ),
      '23514',
    )

    // Lê via API autenticada PostgREST e valida fronteira de serialização com parseOptionalMoneyCents
    const clientA = createPublicClient(supabaseUrl, publishableKey)
    const loginA = await clientA.auth.signInWithPassword({ email: ownerAEmail, password })
    expect(loginA.error).toBeNull()

    const acqRead = await clientA
      .from('acquisitions')
      .select('id, contracted_amount_cents')
      .in('id', [pcAcquisitionAId, zeroAcqId, unknownAcqId])
    expect(acqRead.error).toBeNull()

    const byId = new Map(
      (acqRead.data ?? []).map((row) => [
        row.id as string,
        parseOptionalMoneyCents(row.contracted_amount_cents as number | string | null),
      ]),
    )

    expect(byId.get(pcAcquisitionAId)).toBe(350099)
    expect(byId.get(zeroAcqId)).toBe(0)
    expect(byId.get(zeroAcqId)).not.toBeNull()
    expect(byId.get(unknownAcqId)).toBeNull()

    // Também verifica na unidade física (PSU tem allocated_cost_cents = 0 e listed_price_cents = null)
    const psuRead = await clientA
      .from('inventory_items')
      .select('allocated_cost_cents, listed_price_cents')
      .eq('id', pcPsuItemAId)
      .single()
    expect(psuRead.error).toBeNull()
    expect(parseOptionalMoneyCents(psuRead.data?.allocated_cost_cents)).toBe(0)
    expect(parseOptionalMoneyCents(psuRead.data?.listed_price_cents)).toBeNull()

    await clientA.auth.signOut({ scope: 'local' })
  })
})
