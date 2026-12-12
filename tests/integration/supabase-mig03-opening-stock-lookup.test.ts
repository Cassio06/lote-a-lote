import { Client } from 'pg'
import { expect, it } from 'vitest'

interface StockCandidate {
  item_id: string
  basis: 'serial_number' | 'title_and_condition'
}

it('MIG-03 busca candidatos físicos da empresa, prioriza a série e limita a leitura sem escrever estoque', async () => {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL é obrigatória para validar a busca da MIG-03.')
  }
  const client = new Client({ connectionString })
  await client.connect()

  try {
    await client.query('begin')
    const companies = await client.query<{ id: string }>(
      "insert into public.companies (name) values ('Abertura A'), ('Abertura B') returning id",
    )
    const [company, otherCompany] = companies.rows
    if (!company || !otherCompany) {
      throw new Error('Esperadas duas empresas para a fixture de isolamento.')
    }

    const items = await client.query<{ id: string; sku: string }>(
      `insert into public.inventory_items
        (company_id, sku, category, title, serial_number, condition, operational_status, recorded_by_source)
      values
        ($1, 'A-SERIAL', 'GPU', 'Pláca de vídeo', ' AbC-321 ', 'used', 'returned_for_inspection', 'system'),
        ($1, 'A-NOME', 'GPU', 'PLACA DE VÍDEO', null, 'used', 'available', 'system'),
        ($1, 'A-SOLD', 'GPU', 'Placa de vídeo', 'abc-321', 'used', 'sold', 'system'),
        ($1, 'A-COND', 'GPU', 'Placa de vídeo', null, 'like_new', 'available', 'system'),
        ($2, 'B-SERIAL', 'GPU', 'Placa de vídeo', 'abc-321', 'used', 'available', 'system')
      returning id, sku`,
      [company.id, otherCompany.id],
    )
    const idsBySku = new Map(items.rows.map(({ id, sku }) => [sku, id]))
    const lookup = (title: string, serialNumber: string | null) => client.query<StockCandidate>(
      'select * from internal.lookup_opening_stock_candidates($1, $2, $3, $4)',
      [company.id, title, 'used', serialNumber],
    )

    const narrow = await lookup('  placa  de video ', '\u00a0ABC-321\t')
    expect(narrow.rows).toEqual([
      { item_id: idsBySku.get('A-SERIAL'), basis: 'serial_number' },
      { item_id: idsBySku.get('A-NOME'), basis: 'title_and_condition' },
    ])
    expect((await lookup('   ', ' ')).rows).toEqual([])

    await client.query(
      `insert into public.inventory_items
        (company_id, sku, category, title, condition, operational_status, recorded_by_source)
      select $1, 'A-GPU-' || n, 'GPU', 'Placa de vídeo', 'used', 'available', 'system'
      from generate_series(1, 32) n`,
      [company.id],
    )
    const stockSnapshot = () => client.query<{ id: string; version: number; operational_status: string }>(
      `select id, version, operational_status from public.inventory_items
      where company_id = $1 order by id`,
      [company.id],
    )
    const before = await stockSnapshot()
    const broad = await lookup('Placa de vídeo', 'abc-321')
    expect(broad.rows).toHaveLength(21)
    expect(broad.rows[0]).toEqual({ item_id: idsBySku.get('A-SERIAL'), basis: 'serial_number' })
    expect(new Set(broad.rows.map(({ item_id }) => item_id)).size).toBe(21)
    expect((await stockSnapshot()).rows).toEqual(before.rows)

    const grants = await client.query(`
      select pg_catalog.has_function_privilege('anon', fn, 'execute') as anon_execute,
        pg_catalog.has_function_privilege('authenticated', fn, 'execute') as authenticated_execute
      from (values ('internal.lookup_opening_stock_candidates(uuid,text,text,text)')) as functions(fn)
    `)
    expect(grants.rows).toEqual([{ anon_execute: false, authenticated_execute: false }])
  } finally {
    await client.query('rollback').finally(() => client.end())
  }
})
