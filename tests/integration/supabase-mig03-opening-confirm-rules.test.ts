import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseLegacyBusinessDate } from '../../src/domain/contracts'
import {
  callRpc,
  cents,
  confirmFor,
  countRows,
  createBatch,
  createOwner,
  review,
  reviewVersionFor,
  rowOf,
  seedItems,
  seedLegacySales,
  seedSales,
  snapshotUntouched,
  unit,
  type Harness,
} from './mig03-opening-fixtures'

/**
 * Recusas, versão, idempotência, autorização, atomicidade, 1:1 e estado confirmado do comando de
 * efetivação da MIG-03. Cada teste roda numa transação desfeita no fim. Dados sintéticos.
 */

interface OpeningRow extends Record<string, unknown> {
  readonly receipt: unknown
  readonly summary: { readonly counters: unknown }
  readonly balances: readonly { readonly nature: string }[]
}

let client: Client
let owner = ''
let company = ''
let otherOwner = ''
let otherCompany = ''
let batch = ''
const harness: Harness = { client: undefined as never, owner: () => owner, company: () => company }

const confirm = (...args: Parameters<typeof confirmFor> extends [unknown, ...infer Rest] ? Rest : never) =>
  confirmFor(harness, ...args)
const reviewVersion = (...args: Parameters<typeof reviewVersionFor> extends [unknown, ...infer Rest] ? Rest : never) =>
  reviewVersionFor(harness, ...args)
const count = (sql: string, params: unknown[] = [company]) => countRows(client, sql, params)

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a efetivação da MIG-03.')
  }
  client = new Client({ connectionString })
  await client.connect()
  ;(harness as { client: Client }).client = client
})

afterAll(() => client.end())

beforeEach(async () => {
  await client.query('begin')
  ;({ user: owner, company } = await createOwner(client, 'Abertura sintética A'))
  ;({ user: otherOwner, company: otherCompany } = await createOwner(client, 'Abertura sintética B'))
  batch = await createBatch(client, company, owner)
})

afterEach(() => client.query('rollback'))

describe('MIG-03 · efetivação · recusas, versão e idempotência', () => {
  const simple = () => review(company, { stockUnits: [unit(company, 1)] })

  it('distingue campo ausente, nulo, opcional, com tipo incorreto ou inesperado', async () => {
    const shape = { required: 'string', nullable: 'number?', optional: '~boolean', optionalNullable: '~object?' }
    const cases: ReadonlyArray<{ input: unknown; errors: readonly string[] }> = [
      { input: { required: 'ok', nullable: null }, errors: [] },
      { input: { required: 'ok', nullable: 1, optional: false, optionalNullable: null }, errors: [] },
      { input: { required: 'ok', nullable: 0, optionalNullable: {} }, errors: [] },
      { input: { required: null, nullable: 1, optional: null }, errors: ['opening.optional', 'opening.required'] },
      { input: { required: 'ok' }, errors: ['opening.nullable'] },
      { input: { nullable: 1 }, errors: ['opening.required'] },
      { input: { required: 5, nullable: '1', optional: {}, extra: true }, errors: [
        'opening.extra', 'opening.nullable', 'opening.optional', 'opening.required',
      ] },
      { input: null, errors: ['opening'] },
      { input: [], errors: ['opening'] },
      { input: undefined, errors: ['opening'] },
    ]

    for (const { input, errors } of cases) {
      const result = await client.query<{ path: string }>(
        "select path from internal.opening_shape_errors($1::jsonb, $2::jsonb, 'opening') as errors(path) order by path",
        [input === undefined ? null : JSON.stringify(input), JSON.stringify(shape)],
      )
      expect(result.rows.map(({ path }) => path), JSON.stringify(input)).toEqual(errors)
    }
  })

  it('recusa sem gravar quando uma regra falha e informa os erros por campo', async () => {
    const before = await snapshotUntouched(client, company)
    const input = review(company, {
      stockUnits: [unit(company, 1, { unitCost: { kind: 'declared', cents: cents(0) } }), unit(company, 2)],
    })
    const result = await confirm(input)
    expect(result.error?.code).toBe('P0422')
    expect(JSON.parse(result.error!.hint!)).toEqual(
      expect.arrayContaining([expect.objectContaining({ subjectId: 'linha-1#1', code: 'cost_zero_requires_confirmation' })]),
    )
    expect(await count('public.company_openings where company_id = $1')).toBe(0)
    expect(await count('public.inventory_items where company_id = $1')).toBe(0)
    expect(await count('internal.command_executions where company_id = $1')).toBe(0)
    expect(await snapshotUntouched(client, company)).toEqual(before)
  })

  it('peça reservada só confirma mantida em revisão ou ignorada; criar ou vincular segue bloqueado', async () => {
    const [target] = await seedItems(client, company, [{ title: 'Peça existente' }])
    const create = await confirm(review(company, { stockUnits: [unit(company, 1, { status: 'reserved' })] }))
    expect(create.error?.code).toBe('P0428')
    expect(JSON.parse(create.error!.hint!)).toEqual([
      expect.objectContaining({ code: 'reserved_unit_pending_decision', pendingDecisionId: 'MIG03-RESERVED-UNITS' }),
    ])
    const link = await confirm(
      review(company, {
        stockUnits: [unit(company, 2, { status: 'reserved', disposition: 'link_existing_unit', linkTargetItemId: target! })],
      }),
    )
    expect(link.error?.code).toBe('P0428')
    expect(await count('public.company_openings where company_id = $1')).toBe(0)

    const kept = rowOf(
      await confirm(
        review(company, {
          stockUnits: [
            unit(company, 3, { status: 'reserved', disposition: 'keep_in_review' }),
            unit(company, 4, { status: 'reserved', disposition: 'ignore' }),
          ],
        }),
      ),
    )
    expect(kept.response_payload.counters).toMatchObject({ createdUnits: 0, linkedUnits: 0, keptInReviewUnits: 1, ignoredUnits: 1 })
    expect(await count('public.reservations where company_id = $1')).toBe(0)
    expect(await count('public.inventory_items where company_id = $1')).toBe(1)
    const rows = await client.query(
      'select outcome, item_id, declared_status from public.opening_stock_units where company_id = $1 order by unit_key',
      [company],
    )
    expect(rows.rows).toEqual([
      { outcome: 'kept_in_review', item_id: null, declared_status: 'reserved' },
      { outcome: 'ignored', item_id: null, declared_status: 'reserved' },
    ])
  })

  it('exige confirmação do efeito, recusa campos do cliente e versão ausente ou adulterada', async () => {
    const input = simple()
    const version = await reviewVersion(input)
    expect((await confirm(input, { version, effect: false })).error?.code).toBe('22023')
    const nullEffect = await callRpc(client, owner, 'confirm_migration_opening', {
      p_company_id: company,
      p_idempotency_key: 'k-1',
      p_expected_review_version: version,
      p_user_confirmed_effect: null,
      p_review: input,
    })
    expect(nullEffect.error?.code).toBe('22023')
    // `canConfirm` do cliente nunca concede autorização, nem como campo extra do pedido.
    expect((await confirm({ ...input, canConfirm: true } as never, { version })).error?.code).toBe('22023')
    expect(
      (await confirm({ ...input, stockUnits: [{ ...input.stockUnits[0]!, actorUserId: owner } as never] }, { version })).error?.code,
    ).toBe('22023')
    expect((await confirm(input, { version: 'invalida' })).error?.code).toBe('P0413')
    expect((await confirm(input, { version: `${'0'.repeat(64)}.${version.split('.')[1]}` })).error?.code).toBe('P0413')
    expect((await confirm(input, { version, key: ' ' })).error?.code).toBe('22023')
    expect((await confirm({ ...input, companyId: otherCompany }, { version })).error?.code).toBe('22023')
    expect(await count('public.company_openings where company_id = $1')).toBe(0)
  })

  it('contexto que mudou depois da revisão é P0412 com a versão atual e não grava', async () => {
    const input = simple()
    const version = await reviewVersion(input)
    await seedLegacySales(client, { company, owner, batch }, [{ label: 'Histórico novo', date: '2026-10-05' }])
    const stale = await confirm(input, { version })
    expect(stale.error?.code).toBe('P0412')
    const current = await reviewVersion(input)
    expect(JSON.parse(stale.error!.detail!)).toEqual({ currentReviewVersion: current })
    expect(await count('public.company_openings where company_id = $1')).toBe(0)
    expect(rowOf(await confirm(input, { version: current })).replayed).toBe(false)
  })

  it('chave com outro conteúdo ou outro ator é conflito', async () => {
    const input = simple()
    const key = 'abertura-fixa'
    const changed = review(company, { stockUnits: [unit(company, 1, { title: 'Outro título' })] })
    const changedVersion = await reviewVersion(changed)
    const first = rowOf(await confirm(input, { key }))
    expect((await confirm(changed, { key, version: changedVersion })).error?.code).toBe('P0409')

    // Segundo owner da mesma empresa com a mesma chave e o mesmo conteúdo: ator diferente.
    const second = randomUUID()
    await client.query('insert into auth.users (id) values ($1)', [second])
    await client.query(
      "insert into public.company_memberships (company_id, user_id, role, status) values ($1, $2, 'owner', 'active')",
      [company, second],
    )
    const otherActor = await callRpc(client, second, 'confirm_migration_opening', {
      p_company_id: company,
      p_idempotency_key: key,
      p_expected_review_version: first.response_payload.reviewVersion,
      p_user_confirmed_effect: true,
      p_review: input,
    })
    expect(otherActor.error?.code).toBe('P0409')
  })

  it('abandono encerra a chave e a consulta de resultado reconhece o comando só para o owner', async () => {
    const key = 'abertura-para-abandonar'
    const abandoned = await callRpc<{ outcome: string }[]>(client, owner, 'abandon_idempotent_command', {
      p_company_id: company,
      p_command_type: 'confirm_opening',
      p_idempotency_key: key,
    })
    expect(abandoned.data?.[0]?.outcome).toBe('abandoned')
    expect((await confirm(simple(), { key })).error?.code).toBe('P0410')
    const probe = await callRpc<{ found: boolean; command_status: string }[]>(client, owner, 'get_idempotent_command_result', {
      p_company_id: company,
      p_command_type: 'confirm_opening',
      p_idempotency_key: key,
    })
    expect(probe.data?.[0]).toMatchObject({ found: true, command_status: 'abandoned' })

    const done = rowOf(await confirm(simple(), { key: 'abertura-concluida' }))
    const found = await callRpc<{ found: boolean; command_status: string; execution_id: string; response_payload: unknown }[]>(
      client,
      owner,
      'get_idempotent_command_result',
      { p_company_id: company, p_command_type: 'confirm_opening', p_idempotency_key: 'abertura-concluida' },
    )
    expect(found.data?.[0]).toMatchObject({ found: true, command_status: 'completed', execution_id: done.execution_id })
    expect(found.data?.[0]!.response_payload).toEqual(done.response_payload)
    for (const method of ['get_idempotent_command_result', 'abandon_idempotent_command']) {
      const refused = await callRpc(client, otherOwner, method, {
        p_company_id: company,
        p_command_type: 'confirm_opening',
        p_idempotency_key: 'abertura-concluida',
      })
      expect(refused.error?.code).toBe('42501')
    }
  })

  it('uma empresa só abre uma vez, mesmo com outra chave', async () => {
    const version = await reviewVersion(simple())
    rowOf(await confirm(simple(), { version }))
    const again = await confirm(simple(), { version })
    expect(again.error?.code).toBe('P0431')
    expect(await count('public.company_openings where company_id = $1')).toBe(1)
    expect(await count('public.inventory_items where company_id = $1')).toBe(1)
  })
})

describe('MIG-03 · efetivação · autorização e isolamento', () => {
  it('exige sessão e owner ativo; outra empresa não vê nem altera esta', async () => {
    const input = review(company, { stockUnits: [unit(company, 1)] })
    const version = await reviewVersion(input)
    const args = {
      p_company_id: company,
      p_idempotency_key: 'k-auth',
      p_expected_review_version: version,
      p_user_confirmed_effect: true,
      p_review: input,
    }
    expect((await callRpc(client, null, 'confirm_migration_opening', args)).error?.code).toBe('42501')
    expect((await callRpc(client, otherOwner, 'confirm_migration_opening', args)).error?.code).toBe('42501')

    await client.query("update public.company_memberships set status = 'revoked' where company_id = $1 and user_id = $2", [company, owner])
    expect((await callRpc(client, owner, 'confirm_migration_opening', args)).error?.code).toBe('42501')
    await client.query("update public.company_memberships set status = 'active' where company_id = $1 and user_id = $2", [company, owner])

    const done = rowOf(await callRpc(client, owner, 'confirm_migration_opening', args))
    expect(done.replayed).toBe(false)
    expect((await callRpc(client, otherOwner, 'get_migration_opening_state', { p_company_id: company })).error?.code).toBe('42501')
    const other = await callRpc<{ opening: unknown }>(client, otherOwner, 'get_migration_opening_state', { p_company_id: otherCompany })
    expect(other.data?.opening).toBeNull()
    expect(await count('public.company_openings where company_id = $1', [otherCompany])).toBe(0)

    // O dono de outra empresa não lê as tabelas da abertura desta.
    await client.query('set local role authenticated')
    await client.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [
      otherOwner,
      JSON.stringify({ sub: otherOwner, role: 'authenticated' }),
    ])
    expect(Number((await client.query('select count(*) as n from public.company_openings')).rows[0].n)).toBe(0)
    expect(Number((await client.query('select count(*) as n from public.opening_stock_units')).rows[0].n)).toBe(0)
    await client.query('reset role')
  })

  it('só as RPCs públicas são executáveis pelo cliente e as tabelas só aceitam leitura', async () => {
    const functions = await client.query<{ name: string; anon: boolean; authenticated: boolean }>(
      `select n.nspname || '.' || p.proname as name,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as authenticated
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'internal') and p.proname like '%opening%'`,
    )
    expect(
      functions.rows
        .filter((row) => row.authenticated)
        .map((row) => row.name)
        .sort(),
    ).toEqual([
      'public.confirm_migration_opening',
      'public.get_migration_opening_state',
      'public.query_opening_cash_position',
      'public.query_opening_monthly_history_evidence',
      'public.query_opening_monthly_sales_values',
      'public.query_opening_settlements',
      'public.record_opening_settlement',
      'public.review_migration_opening',
    ])
    expect(functions.rows.some((row) => row.anon)).toBe(false)
    const tables = await client.query<{ relname: string; ins: boolean; upd: boolean; del: boolean; sel: boolean }>(
      `select relname,
         has_table_privilege('authenticated', oid, 'insert') as ins, has_table_privilege('authenticated', oid, 'update') as upd,
         has_table_privilege('authenticated', oid, 'delete') as del, has_table_privilege('authenticated', oid, 'select') as sel
       from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
         and (relname like 'opening\\_%' or relname = 'company_openings')`,
    )
    expect(tables.rows.map((row) => row.relname).sort()).toEqual([
      'company_openings',
      'opening_balance_items',
      'opening_balances',
      'opening_cash_coverage_evidence',
      'opening_monthly_history_evidence',
      'opening_overlap_decisions',
      'opening_settlements',
      'opening_stock_units',
      'opening_straddling_months',
    ])
    expect(tables.rows.every((row) => row.sel && !row.ins && !row.upd && !row.del)).toBe(true)
  })
})

describe('MIG-03 · efetivação · atomicidade e ausência de efeitos', () => {
  it('falha tardia desfaz tudo: itens, eventos, abertura e execução do comando', async () => {
    await client.query(`create function pg_temp.fail_balances() returns trigger language plpgsql as
      $$ begin raise exception 'falha injetada' using errcode = 'P0001'; end; $$`)
    await client.query(`create trigger trg_fail_opening_balances before insert on public.opening_balances
      for each row execute function pg_temp.fail_balances()`)
    const before = await snapshotUntouched(client, company)
    const input = review(company, { stockUnits: [unit(company, 1), unit(company, 2)] })
    const result = await confirm(input)
    expect(result.error?.message).toMatch(/falha injetada/)
    await client.query('drop trigger trg_fail_opening_balances on public.opening_balances')
    for (const table of [
      'public.company_openings',
      'public.opening_stock_units',
      'public.inventory_items',
      'public.inventory_item_events',
      'internal.command_executions',
    ]) {
      expect(await count(`${table} where company_id = $1`)).toBe(0)
    }
    expect(await snapshotUntouched(client, company)).toEqual(before)
    // Sem a falha, o mesmo pedido grava normalmente: a tentativa não deixou registro.
    expect(rowOf(await confirm(input)).replayed).toBe(false)
  })

  it('o SKU das unidades criadas segue o contador da empresa, sem repetir', async () => {
    const result = rowOf(await confirm(review(company, { stockUnits: [unit(company, 1), unit(company, 2), unit(company, 3)] })))
    const skus = result.response_payload.units.map((row) => row.sku)
    expect(skus).toEqual(['GPU-0001', 'GPU-0002', 'GPU-0003'])
    const next = await client.query("select internal.next_inventory_sku($1, 'GPU') as sku", [company])
    expect(next.rows[0].sku).toBe('GPU-0004')
  })

  it('o item vinculado, as vendas, o legado e o caixa ficam exatamente como estavam', async () => {
    const [target] = await seedItems(client, company, [{ title: 'Peça vinculada', serial: 'SN-LINK' }])
    await seedLegacySales(client, { company, owner, batch }, [{ label: 'Placa vendida', date: '2026-10-10' }])
    await seedSales(client, company, [{ titles: ['Placa vendida'], date: '2026-10-10' }])
    const before = await snapshotUntouched(client, company)
    const item = await client.query('select * from public.inventory_items where id = $1', [target])
    rowOf(
      await confirm(
        review(company, { stockUnits: [unit(company, 1, { disposition: 'link_existing_unit', linkTargetItemId: target! })] }),
      ),
    )
    expect(await snapshotUntouched(client, company)).toEqual(before)
    expect((await client.query('select * from public.inventory_items where id = $1', [target])).rows[0]).toEqual(item.rows[0])
    expect(await count('public.cash_entries where company_id = $1')).toBe(0)
    expect(await count('public.financial_obligations where company_id = $1')).toBe(0)
    expect(await count('public.opening_balances where company_id = $1')).toBe(3)
  })

  it('o saldo nunca vira caixa, recebimento ou obrigação e o detalhe soma exato ao total', async () => {
    const detail = (itemKey: string, amount: number) => ({
      itemKey,
      label: `Título ${itemKey}`,
      counterpartyLabel: 'Cliente sintético',
      amountCents: cents(amount),
      dueDate: parseLegacyBusinessDate({ precision: 'month_only', competenceYear: 2026, competenceMonth: 12 }),
    })
    const balance = { conferredByUser: true, conferenceNote: null }
    const good = review(company, {
      balances: [
        { nature: 'cash', amount: { kind: 'declared', cents: cents(100) }, breakdown: null, ...balance },
        { nature: 'receivable', amount: { kind: 'declared', cents: cents(300) }, breakdown: [detail('a', 100), detail('b', 200)], ...balance },
        { nature: 'payable', amount: { kind: 'confirmed_zero', confirmedByUser: true }, breakdown: null, ...balance },
      ],
    })
    const mismatch = review(company, {
      balances: [good.balances[0]!, { ...good.balances[1]!, breakdown: [detail('a', 100)] }, good.balances[2]!],
    })
    const refused = await confirm(mismatch)
    expect(refused.error?.code).toBe('P0422')
    expect(JSON.parse(refused.error!.hint!)).toEqual([expect.objectContaining({ code: 'breakdown_total_mismatch', subjectId: 'receivable' })])
    const done = rowOf(await confirm(good))
    expect(done.response_payload.counters).toMatchObject({ balanceItems: 2 })
    const items = await client.query(
      'select item_key, amount_cents, due_date_precision, due_business_date from public.opening_balance_items where company_id = $1 order by item_key',
      [company],
    )
    expect(items.rows).toEqual([
      { item_key: 'a', amount_cents: '100', due_date_precision: 'month_only', due_business_date: null },
      { item_key: 'b', amount_cents: '200', due_date_precision: 'month_only', due_business_date: null },
    ])
    for (const table of ['public.cash_entries', 'public.financial_obligations']) {
      expect(await count(`${table} where company_id = $1`)).toBe(0)
    }
  })

  it('saldo negativo de caixa, zero sem atestação e desconhecido são recusados', async () => {
    const balance = { conferredByUser: true, conferenceNote: null, breakdown: null }
    const make = (cash: object) =>
      review(company, {
        balances: [
          { nature: 'cash', amount: cash as never, ...balance },
          { nature: 'receivable', amount: { kind: 'declared', cents: cents(1) }, ...balance },
          { nature: 'payable', amount: { kind: 'declared', cents: cents(1) }, ...balance },
        ],
      })
    for (const [amount, code] of [
      [{ kind: 'declared', cents: -5 }, 'balance_amount_invalid'],
      [{ kind: 'declared', cents: 0 }, 'balance_zero_requires_confirmation'],
      [{ kind: 'unknown' }, 'balance_amount_unknown'],
    ] as const) {
      const refused = await confirm(make(amount))
      expect(refused.error?.code, code).toMatch(/P0422|P0428/)
      expect(JSON.parse(refused.error!.hint!)).toEqual([expect.objectContaining({ subjectId: 'cash', code })])
    }
    expect(await count('public.opening_balances where company_id = $1')).toBe(0)
  })
})

describe('MIG-03 · efetivação · sobreposição 1:1 e mês atravessado', () => {
  async function seedPair(label: string, date = '2026-10-10') {
    const [legacy] = await seedLegacySales(client, { company, owner, batch }, [{ label, date }])
    const [sale] = await seedSales(client, company, [{ titles: [label], date }])
    return { legacy: legacy!, sale: sale!, key: `overlap:${legacy}::${sale}` }
  }

  it('vínculo grava a decisão sem tocar as fontes e o recibo devolve o id da decisão', async () => {
    const pair = await seedPair('Placa conciliada')
    const before = await snapshotUntouched(client, company)
    const done = rowOf(
      await confirm(
        review(company, {
          overlapDecisions: [{ pairKey: pair.key, decision: 'link_same_fact', acknowledgedPairKeys: [pair.key], note: null }],
        }),
      ),
    )
    expect(done.response_payload.overlapDecisions).toEqual([expect.objectContaining({ pairKey: pair.key, state: 'linked' })])
    const rows = await client.query(
      'select decision, state, legacy_record_id, operational_sale_id from public.opening_overlap_decisions where company_id = $1',
      [company],
    )
    expect(rows.rows).toEqual([{ decision: 'link_same_fact', state: 'linked', legacy_record_id: pair.legacy, operational_sale_id: pair.sale }])
    expect(await snapshotUntouched(client, company)).toEqual(before)
    expect(done.response_payload.counters).toMatchObject({ overlapDecisions: 1, overlapLinked: 1, overlapUnreconciled: 0 })
  })

  it('valores divergentes ficam pendentes de decisão e fora do conciliado', async () => {
    const [legacy] = await seedLegacySales(client, { company, owner, batch }, [{ label: 'Placa divergente', date: '2026-10-11', revenue: 150_000 }])
    const [sale] = await seedSales(client, company, [{ titles: ['Placa divergente'], date: '2026-10-11', revenue: 140_000 }])
    const key = `overlap:${legacy}::${sale}`
    const done = rowOf(
      await confirm(
        review(company, { overlapDecisions: [{ pairKey: key, decision: 'link_same_fact', acknowledgedPairKeys: [key], note: null }] }),
      ),
    )
    expect(done.response_payload.overlapDecisions[0]).toMatchObject({ state: 'pending_value_decision' })
    expect(done.response_payload.counters).toMatchObject({ overlapPendingValue: 1, overlapLinked: 0 })
  })

  it('o mesmo registro legado ligado a duas vendas, ou a mesma venda a dois registros, é recusado (1:1)', async () => {
    const [legacyA, legacyB] = await seedLegacySales(client, { company, owner, batch }, [
      { label: 'Placa gêmea', date: '2026-10-12' },
      { label: 'Placa gêmea', date: '2026-10-12' },
    ])
    const [saleA, saleB] = await seedSales(client, company, [
      { titles: ['Placa gêmea'], date: '2026-10-12' },
      { titles: ['Placa gêmea'], date: '2026-10-12' },
    ])
    const key = (legacy: string | undefined, sale: string | undefined) => `overlap:${legacy}::${sale}`
    const ackA = [key(legacyA, saleA), key(legacyA, saleB)]
    const ackB = [key(legacyB, saleA), key(legacyB, saleB)]
    const link = (pair: string, acknowledged: string[]) => ({
      pairKey: pair,
      decision: 'link_same_fact' as const,
      acknowledgedPairKeys: acknowledged,
      note: null,
    })

    const sameLegacy = await confirm(review(company, { overlapDecisions: [link(ackA[0]!, ackA), link(ackA[1]!, ackA)] }))
    expect(sameLegacy.error?.code).toBe('P0428')
    expect(JSON.parse(sameLegacy.error!.hint!)).toEqual([
      expect.objectContaining({ code: 'overlap_link_not_one_to_one', pendingDecisionId: 'MIG03-OVERLAP-CARDINALITY' }),
    ])
    const sameSale = await confirm(review(company, { overlapDecisions: [link(ackA[0]!, ackA), link(ackB[0]!, ackB)] }))
    expect(sameSale.error?.code).toBe('P0428')
    expect(await count('public.opening_overlap_decisions where company_id = $1')).toBe(0)

    const ok = review(company, { overlapDecisions: [link(ackA[0]!, ackA), link(ackB[1]!, ackB)] })
    expect(rowOf(await confirm(ok)).response_payload.counters).toMatchObject({ overlapLinked: 2 })
  })

  it('mês atravessado fica pendente sem atestação e nunca entra no consolidado', async () => {
    await seedLegacySales(client, { company, owner, batch }, [{ label: 'Mês do corte', year: 2026, month: 11 }])
    const pending = rowOf(await confirm(review(company)))
    expect(pending.response_payload.straddlingMonths).toEqual([
      expect.objectContaining({ competenceYear: 2026, competenceMonth: 11, status: 'pending_reconciliation' }),
    ])
    const row = await client.query(
      'select status, user_confirmed, side_of_cutoff_deduced, included_in_consolidated_view from public.opening_straddling_months where company_id = $1',
      [company],
    )
    expect(row.rows).toEqual([
      { status: 'pending_reconciliation', user_confirmed: false, side_of_cutoff_deduced: false, included_in_consolidated_view: false },
    ])
  })

  it('reconciliação do mês exige confirmação e nota; com as duas grava como reconciliado', async () => {
    await seedLegacySales(client, { company, owner, batch }, [{ label: 'Mês do corte', year: 2026, month: 11 }])
    const decision = (userConfirmed: boolean, reconciliationNote: string) =>
      [
        {
          competenceYear: 2026,
          competenceMonth: 11,
          decision: { kind: 'explicit_reconciliation', userConfirmed, reconciliationNote },
        },
      ] as never
    const bad = await confirm(review(company, { straddlingMonthDecisions: decision(false, '') }))
    expect(bad.error?.code).toBe('P0422')
    expect(JSON.parse(bad.error!.hint!)).toEqual([
      expect.objectContaining({ code: 'straddling_reconciliation_not_confirmed', subjectId: '2026-11' }),
    ])
    const good = rowOf(await confirm(review(company, { straddlingMonthDecisions: decision(true, 'Conferido com o caderno') })))
    expect(good.response_payload.straddlingMonths[0]).toMatchObject({ status: 'explicitly_reconciled' })
  })
})

describe('MIG-03 · efetivação · estado confirmado', () => {
  it('sem abertura o estado é vazio; com abertura devolve a evidência persistida e o recibo', async () => {
    const empty = await callRpc<{ opening: unknown }>(client, owner, 'get_migration_opening_state', { p_company_id: company })
    expect(empty.data?.opening).toBeNull()
    const input = review(company, { stockUnits: [unit(company, 1), unit(company, 2, { disposition: 'keep_in_review' })] })
    const done = rowOf(await confirm(input))
    const read = async () =>
      (await callRpc<{ opening: OpeningRow }>(client, owner, 'get_migration_opening_state', { p_company_id: company })).data!.opening
    const state = await read()
    expect(state).toMatchObject({
      openingId: done.response_payload.openingId,
      executionId: done.execution_id,
      referenceDate: '2026-11-18',
      cutoffSemantics: 'end_of_day_inclusive',
      defaultsVersion: 'mig-03-initial-defaults.v1',
      reviewVersion: done.response_payload.reviewVersion,
    })
    expect(state.receipt).toEqual(done.response_payload)
    expect(state.summary.counters).toEqual(done.response_payload.counters)
    expect(state.balances.map((row) => row.nature)).toEqual(['cash', 'payable', 'receivable'])

    // Estoque alterado depois: o estado continua o gravado, nunca reconstruído do estoque atual.
    await client.query("update public.inventory_items set operational_status = 'in_maintenance' where company_id = $1", [company])
    await seedItems(client, company, [{ title: 'Chegou depois' }])
    expect(await read()).toEqual(state)
  })
})
