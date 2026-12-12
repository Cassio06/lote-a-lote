import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  callRpc,
  createOwner,
  review,
  seedItems,
  seedLegacySales,
  serviceAs,
  unit,
  type Confirmed,
  type RpcResult,
  type Scope,
} from './mig03-opening-fixtures'
import type { ReviewOpeningInput } from '../../src/migration/openingTypes'

/**
 * Concorrência REAL do comando de efetivação: conexões separadas, transações confirmadas e a
 * trava por empresa sem espera (R1). Os dados são sintéticos e ficam no banco efêmero (as tabelas
 * da abertura são imutáveis por desenho). Cada teste usa empresas novas.
 */

const connectionString = process.env.DATABASE_URL?.trim() ?? ''
let admin: Client
let writerA: Client
let writerB: Client
const clients: Client[] = []

async function connect(name: string): Promise<Client> {
  const client = new Client({ connectionString, application_name: name })
  await client.connect()
  clients.push(client)
  return client
}

beforeAll(async () => {
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a concorrência da efetivação da MIG-03.')
  }
  admin = await connect('mig03-admin')
  writerA = await connect('mig03-writer-a')
  writerB = await connect('mig03-writer-b')
})

afterAll(async () => {
  for (const client of clients) {
    await client.query('rollback').catch(() => undefined)
    await client.end()
  }
})

interface World extends Scope {
  readonly batch: string
}

async function world(label: string): Promise<World> {
  const scope = await createOwner(admin, `${label} ${randomUUID()}`)
  // O lote exige uma execução de comando real. Em modo confirmado, as duas linhas entram na mesma transação.
  await admin.query('begin')
  const execution = await admin.query<{ id: string }>(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
     values ($1, 'confirm_migration_batch', $2, $3, $4, '{}', '{}') returning id`,
    [scope.company, randomUUID(), scope.user, 'a'.repeat(64)],
  )
  const hash = 'b'.repeat(64)
  const batch = await admin.query<{ id: string }>(
    `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash, review_context_hash, review_version, confirmed_by, audit_files, summary)
     values ($1, $2, $3, $4, $4, $4 || '.' || $4, $5, '[]', '{}') returning id`,
    [scope.company, execution.rows[0]!.id, randomUUID(), hash, scope.user],
  )
  await admin.query('commit')
  return { ...scope, batch: batch.rows[0]!.id }
}

async function seedCommittedSale(client: Client, scope: Scope, title: string, date: string): Promise<string> {
  const exec = await client.query<{ id: string }>(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, request_hash, request_payload, response_payload)
     values ($1, 'confirm_sale', $2, $3, $4, '{}', '{}') returning id`,
    [scope.company, randomUUID(), scope.user, 'c'.repeat(64)],
  )
  const sale = await client.query<{ id: string }>(
    `insert into public.sales (company_id, origin_kind, delivery_date, competence_year, competence_month,
       gross_amount_cents, charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
       known_cost_item_count, unknown_cost_item_count, total_cost_cents, profit_cents, recorded_by_source,
       command_execution_id)
     values ($1, 'direct', $2::date, extract(year from $2::date), extract(month from $2::date),
       150000, 150000, 0, 150000, 'complete', 1, 0, 100000, 50000, 'system', $3) returning id`,
    [scope.company, date, exec.rows[0]!.id],
  )
  const item = await client.query<{ id: string }>(
    `insert into public.inventory_items (company_id, sku, category, title, operational_status, recorded_by_source, version)
     values ($1, 'VENDIDO-' || gen_random_uuid(), 'GPU', $2, 'sold', 'system', 2) returning id`,
    [scope.company, title],
  )
  await client.query(
    `insert into public.sale_lines (company_id, sale_id, line_order, item_id, sku, title, category, condition,
       item_version_after_sale, gross_amount_cents, charged_amount_cents, allocated_charges_cents,
       net_revenue_amount_cents, cost_state, cost_origin, allocated_cost_cents, total_cost_cents, profit_cents,
       delivery_date, competence_year, competence_month)
     values ($1, $2, 1, $3::uuid, 'VENDIDO-' || $3::text, $4, 'GPU', 'used', 2, 150000, 150000, 0, 150000,
       'known', 'acquisition_allocation', 100000, 100000, 50000, $5::date, extract(year from $5::date), extract(month from $5::date))`,
    [scope.company, sale.rows[0]!.id, item.rows[0]!.id, title, date],
  )
  return sale.rows[0]!.id
}

async function versionOf(scope: Scope, input: ReviewOpeningInput): Promise<string> {
  await admin.query('begin')
  try {
    const result = await serviceAs(admin, scope.user).reviewOpening(input)
    if (!result.ok) {
      throw new Error(`${result.code}: ${result.message}`)
    }
    return result.data.reviewVersion
  } finally {
    await admin.query('rollback')
  }
}

/** Executa o comando numa transação própria. `commit: false` deixa a transação aberta (trava segurada). */
async function runConfirm(
  client: Client,
  scope: Scope,
  input: ReviewOpeningInput,
  version: string,
  options: { key?: string; commit?: boolean } = {},
): Promise<RpcResult<Confirmed[]>> {
  await client.query('begin')
  const result = await callRpc<Confirmed[]>(client, scope.user, 'confirm_migration_opening', {
    p_company_id: scope.company,
    p_idempotency_key: options.key ?? `abertura-${randomUUID()}`,
    p_expected_review_version: version,
    p_user_confirmed_effect: true,
    p_review: input,
  })
  if (options.commit !== false) {
    await client.query(result.error ? 'rollback' : 'commit')
  }
  return result
}

async function attempt(client: Client, sql: string, params: unknown[] = []): Promise<{ code?: string } | null> {
  await client.query('savepoint attempt')
  try {
    await client.query(sql, params)
    await client.query('release savepoint attempt')
    return null
  } catch (error) {
    await client.query('rollback to savepoint attempt')
    return { code: (error as { code?: string }).code }
  }
}

const rows = async (sql: string, params: unknown[]) => Number((await admin.query<{ n: string }>(`select count(*) as n from ${sql}`, params)).rows[0]!.n)

async function waitUntilBlocked(application: string): Promise<void> {
  for (let attempts = 0; attempts < 200; attempts += 1) {
    const result = await admin.query(
      "select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'",
      [application],
    )
    if (result.rowCount) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`a sessão ${application} não chegou a esperar uma trava`)
}

describe('MIG-03 · efetivação · concorrência (R1)', () => {
  it('mesma chave em duas conexões: uma grava e a outra repete o MESMO recibo', async () => {
    const w = await world('Mesma chave')
    const input = review(w.company, { stockUnits: [unit(w.company, 1), unit(w.company, 2)] })
    const version = await versionOf(w, input)
    const key = `chave-${randomUUID()}`
    const [first, second] = await Promise.all([
      runConfirm(writerA, w, input, version, { key }),
      runConfirm(writerB, w, input, version, { key }),
    ])
    expect(first.error).toBeNull()
    expect(second.error).toBeNull()
    const [a, b] = [first.data![0]!, second.data![0]!]
    expect([a.replayed, b.replayed].sort()).toEqual([false, true])
    expect(a.execution_id).toBe(b.execution_id)
    expect(a.response_payload).toEqual(b.response_payload)
    expect(await rows('public.company_openings where company_id = $1', [w.company])).toBe(1)
    expect(await rows('public.inventory_items where company_id = $1', [w.company])).toBe(2)
    expect(await rows('internal.command_executions where company_id = $1 and command_type = \'confirm_opening\'', [w.company])).toBe(1)
  })

  it('chaves diferentes na mesma empresa: só uma abertura, a outra recusa sem deadlock', async () => {
    const w = await world('Chaves diferentes')
    const input = review(w.company, { stockUnits: [unit(w.company, 1)] })
    const version = await versionOf(w, input)
    const [first, second] = await Promise.all([
      runConfirm(writerA, w, input, version),
      runConfirm(writerB, w, input, version),
    ])
    const outcomes = [first, second]
    expect(outcomes.filter((result) => !result.error)).toHaveLength(1)
    expect(outcomes.find((result) => result.error)?.error?.code).toMatch(/^(P0431|P0432)$/)
    expect(await rows('public.company_openings where company_id = $1', [w.company])).toBe(1)
    expect(await rows('public.inventory_items where company_id = $1', [w.company])).toBe(1)
    expect(await rows('public.inventory_item_events where company_id = $1', [w.company])).toBe(1)
  })

  it('escritor de estoque em andamento deixa o comando recuperável (P0432), sem esperar nem gravar', async () => {
    const w = await world('Candidato inserido')
    const input = review(w.company, { stockUnits: [unit(w.company, 1)] })
    const version = await versionOf(w, input)

    // Candidato com o mesmo título e a mesma condição da unidade, ainda sem commit.
    await writerA.query('begin')
    const inserted = await writerA.query<{ id: string }>(
      "insert into public.inventory_items (company_id, sku, category, title, condition, recorded_by_source) values ($1, 'CAND-1', 'GPU', 'Peça sintética 1', 'used', 'system') returning id",
      [w.company],
    )
    const started = Date.now()
    const busy = await runConfirm(writerB, w, input, version)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(busy.error?.code).toBe('P0432')
    expect(await rows('public.company_openings where company_id = $1', [w.company])).toBe(0)
    expect(await rows('internal.command_executions where company_id = $1 and command_type = \'confirm_opening\'', [w.company])).toBe(0)

    await writerA.query('commit')
    // O candidato confirmado mudou a revisão: P0412 com a versão atual, nunca gravação sobre versão velha.
    const stale = await runConfirm(writerB, w, input, version)
    expect(stale.error?.code).toBe('P0412')
    const fresh = await versionOf(w, input)
    expect(JSON.parse(stale.error!.detail!)).toEqual({ currentReviewVersion: fresh })

    // Com a nova revisão ainda é preciso reconhecer a sugestão. Sem isso a validação recusa.
    const unacknowledged = await runConfirm(writerB, w, input, fresh)
    expect(unacknowledged.error?.code).toBe('P0422')
    const acknowledged = review(w.company, {
      stockUnits: [unit(w.company, 1, { acknowledgedSuggestionItemIds: [inserted.rows[0]!.id] })],
    })
    const retried = await runConfirm(writerB, w, acknowledged, await versionOf(w, acknowledged))
    expect(retried.error).toBeNull()
    expect(await rows('public.inventory_items where company_id = $1', [w.company])).toBe(2)
  })

  it('atualização do alvo do vínculo e mudança de histórico seguram a trava; escrita irrelevante não', async () => {
    const w = await world('Alvo e histórico')
    const [target] = await seedItems(admin, w.company, [{ title: 'Alvo do vínculo' }])
    const input = review(w.company, {
      stockUnits: [unit(w.company, 1, { disposition: 'link_existing_unit', linkTargetItemId: target! })],
    })
    const version = await versionOf(w, input)

    // Escrita sem efeito sobre o fingerprint (preço anunciado): não segura a trava.
    await writerA.query('begin')
    await writerA.query('update public.inventory_items set listed_price_cents = 1000 where id = $1', [target])
    const irrelevant = await runConfirm(writerB, w, input, version, { commit: false })
    await writerB.query('rollback')
    await writerA.query('rollback')
    expect(irrelevant.error?.code ?? 'ok').not.toBe('P0432')

    // Mudança de situação do alvo (candidato do vínculo): segura a trava.
    await writerA.query('begin')
    await writerA.query("update public.inventory_items set operational_status = 'in_maintenance' where id = $1", [target])
    expect((await runConfirm(writerB, w, input, version)).error?.code).toBe('P0432')
    await writerA.query('rollback')

    // Novo registro legado, nova venda e alteração relevante em venda: mudam o fingerprint de histórico.
    await writerA.query('begin')
    const [legacy] = await seedLegacySales(writerA, { company: w.company, owner: w.user, batch: w.batch }, [{ label: 'Histórico novo', date: '2026-10-03' }])
    expect(legacy).toBeDefined()
    expect((await runConfirm(writerB, w, input, version)).error?.code).toBe('P0432')
    await writerA.query('rollback')

    await admin.query('begin')
    const saleId = await seedCommittedSale(admin, w, 'Venda existente', '2026-10-04')
    await admin.query('commit')
    const versionWithSale = await versionOf(w, input)

    // Escrita irrelevante em venda (updated_at) e em empresa (nome): não seguram a trava.
    await writerA.query('begin')
    await writerA.query('update public.sales set updated_at = now() where id = $1', [saleId])
    await writerA.query("update public.companies set name = 'Nome atualizado' where id = $1", [w.company])
    const irrelevantSale = await runConfirm(writerB, w, input, versionWithSale, { commit: false })
    await writerB.query('rollback')
    await writerA.query('rollback')
    expect(irrelevantSale.error?.code ?? 'ok').not.toBe('P0432')

    // Alteração relevante em venda (version) e inserção de venda nova: seguram a trava.
    await writerA.query('begin')
    await writerA.query('update public.sales set version = version + 1 where id = $1', [saleId])
    expect((await runConfirm(writerB, w, input, versionWithSale)).error?.code).toBe('P0432')
    await writerA.query('rollback')

    await writerA.query('begin')
    await seedCommittedSale(writerA, w, 'Venda concorrente', '2026-10-05')
    expect((await runConfirm(writerB, w, input, versionWithSale)).error?.code).toBe('P0432')
    await writerA.query('rollback')
  })

  it('empresa independente não é afetada pela abertura nem pela trava de outra', async () => {
    const a = await world('Empresa A')
    const b = await world('Empresa B')
    const inputA = review(a.company, { stockUnits: [unit(a.company, 1)] })
    const versionA = await versionOf(a, inputA)
    const holding = await runConfirm(writerA, a, inputA, versionA, { commit: false })
    expect(holding.error).toBeNull()

    // Com a abertura de A em andamento, B grava estoque, histórico e abre sem esperar.
    const started = Date.now()
    await writerB.query('begin')
    expect(await attempt(writerB, "insert into public.inventory_items (company_id, sku, category, title, recorded_by_source) values ($1, 'B-1', 'GPU', 'Item de B', 'system')", [b.company])).toBeNull()
    await writerB.query('rollback')
    const inputB = review(b.company, { stockUnits: [unit(b.company, 1)] })
    const doneB = await runConfirm(writerB, b, inputB, await versionOf(b, inputB))
    expect(doneB.error).toBeNull()
    expect(Date.now() - started).toBeLessThan(3_000)

    // Escritas relevantes de A, enquanto a abertura de A não termina, falham rápido e recuperável.
    for (const [sql, params] of [
      ["insert into public.inventory_items (company_id, sku, category, title, recorded_by_source) values ($1, 'A-2', 'GPU', 'Item novo de A', 'system')", [a.company]],
      ["update public.companies set timezone = 'America/Manaus' where id = $1", [a.company]],
    ] as const) {
      await writerB.query('begin')
      expect((await attempt(writerB, sql, [...params]))?.code).toBe('55P03')
      await writerB.query('rollback')
    }
    await writerA.query('commit')
    expect(await rows('public.company_openings where company_id = any($1)', [[a.company, b.company]])).toBe(2)
  })

  it('replay não depende da trava: devolve o recibo mesmo com escritor ativo na empresa', async () => {
    const w = await world('Replay sob escrita')
    const input = review(w.company, { stockUnits: [unit(w.company, 1)] })
    const version = await versionOf(w, input)
    const key = `replay-${randomUUID()}`
    const first = await runConfirm(writerA, w, input, version, { key })
    expect(first.error).toBeNull()

    await writerA.query('begin')
    await writerA.query(
      "insert into public.inventory_items (company_id, sku, category, title, recorded_by_source) values ($1, 'DEPOIS-1', 'GPU', 'Depois da abertura', 'system')",
      [w.company],
    )
    const replay = await runConfirm(writerB, w, input, version, { key })
    await writerA.query('commit')
    expect(replay.error).toBeNull()
    expect(replay.data![0]).toMatchObject({ replayed: true, execution_id: first.data![0]!.execution_id })
    expect(replay.data![0]!.response_payload).toEqual(first.data![0]!.response_payload)
  })

  it('a própria abertura insere sob a sua trava e a SKU em curso de outro escritor não gera deadlock', async () => {
    const w = await world('Inversão de travas')
    const input = review(w.company, { stockUnits: [unit(w.company, 1), unit(w.company, 2)] })
    const version = await versionOf(w, input)

    // O escritor A segura o contador de SKU, como a via de aquisição, antes de inserir o item.
    await writerA.query('begin')
    await writerA.query("select internal.next_inventory_sku($1, 'GPU')", [w.company])

    // A abertura (B) pega a trava exclusiva e espera o contador que A segura.
    const pending = runConfirm(writerB, w, input, version)
    await waitUntilBlocked('mig03-writer-b')

    // O insert de A chega ao gatilho: a trava compartilhada falha na hora (não espera), então
    // não há ciclo. A transação de A cai e libera o contador para a abertura.
    const inserted = await attempt(
      writerA,
      "insert into public.inventory_items (company_id, sku, category, title, recorded_by_source) values ($1, 'GPU-9999', 'GPU', 'Aquisição concorrente', 'system')",
      [w.company],
    )
    expect(inserted?.code).toBe('55P03')
    await writerA.query('rollback')

    const result = await pending
    expect(result.error).toBeNull()
    expect(result.data![0]!.response_payload.counters).toMatchObject({ createdUnits: 2 })
    expect(await rows('public.inventory_items where company_id = $1', [w.company])).toBe(2)
  })
})
