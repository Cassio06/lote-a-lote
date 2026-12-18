import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { callRpc, createOwner, type Scope } from './mig03-opening-fixtures'

const db = new Client({ connectionString: process.env.DATABASE_URL })
let owner: Scope
let outsider: Scope

beforeAll(() => db.connect())
afterAll(() => db.end())
beforeEach(async () => {
  await db.query('begin')
  owner = await createOwner(db, 'DOC-01 sintética')
  outsider = await createOwner(db, 'DOC-01 isolada')
})
afterEach(() => db.query('rollback'))

const metadata = { mimetype: 'text/plain', size: 12 }

function path(companyId: string) {
  return `${companyId}/2026/12/${randomUUID()}.txt`
}

function args(storagePath: string, overrides: Record<string, unknown> = {}) {
  return {
    p_company_id: owner.company, p_idempotency_key: randomUUID(), p_storage_path: storagePath,
    p_original_name: 'Documento sintético.txt', p_mime: 'text/plain', p_size_bytes: 12,
    p_sha256: 'a'.repeat(64), p_document_type: 'cnpj', p_reference_month: '2026-12-01',
    p_description: 'Cadastro de dezembro', ...overrides,
  }
}

async function asOwner<T>(user: string, operation: () => Promise<T>) {
  await db.query('savepoint storage_test')
  try {
    await db.query('set local role authenticated')
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user])
    return await operation()
  } finally {
    // Recover a failed assertion/statement and discard any policy probe.
    await db.query('rollback to savepoint storage_test')
    await db.query('release savepoint storage_test')
  }
}

function insertObject(storagePath: string, objectMetadata = metadata) {
  return db.query("insert into storage.objects (bucket_id,name,metadata) values ('documents',$1,$2)",
    [storagePath, objectMetadata])
}

it('aplica propriedade, formato, MIME e tamanho tanto na política como no registro', async () => {
  const objectPath = path(owner.company)
  expect((await db.query("select public, file_size_limit::integer, allowed_mime_types from storage.buckets where id='documents'")).rows[0])
    .toMatchObject({ public: false, file_size_limit: 10485760, allowed_mime_types: expect.arrayContaining(['text/plain', 'application/xml']) })
  await expect(asOwner(owner.user, () => insertObject(objectPath))).resolves.toMatchObject({ rowCount: 1 })
  await expect(asOwner(outsider.user, () => insertObject(objectPath))).rejects.toMatchObject({ code: '42501' })
  await expect(asOwner(owner.user, () => insertObject(`${owner.company}/arquivo.txt`))).rejects.toMatchObject({ code: '42501' })
  await expect(asOwner(owner.user, () => insertObject(objectPath, { ...metadata, mimetype: 'application/pdf' }))).rejects.toMatchObject({ code: '42501' })
  await expect(asOwner(owner.user, () => insertObject(objectPath, { ...metadata, size: 10485761 }))).rejects.toMatchObject({ code: '42501' })
  await insertObject(objectPath)

  const request = args(objectPath)
  for (const invalid of [{ p_size_bytes: 10485761 }, { p_size_bytes: 11 }, { p_mime: 'text/html' }, { p_storage_path: path(outsider.company) }]) {
    expect((await callRpc(db, owner.user, 'register_document', { ...request, ...invalid })).error?.code).toBe('22023')
  }
  const outsiderSupplier = await callRpc<{ supplierId: string }>(db, outsider.user, 'manage_suppliers', {
    p_company_id: outsider.company, p_idempotency_key: randomUUID(), p_action: 'create',
    p_kind: 'company', p_name: 'Fornecedor de outra empresa',
  })
  expect(outsiderSupplier.error).toBeNull()
  expect((await callRpc(db, owner.user, 'register_document', {
    ...request, p_link_type: 'supplier', p_link_id: outsiderSupplier.data!.supplierId,
  })).error?.code).toBe('23503')
})

it('deduplica por vínculo, filtra, arquiva de forma idempotente e isola dados e objetos', async () => {
  const firstPath = path(owner.company)
  await insertObject(firstPath)
  const chosenSupplier = await callRpc<{ supplierId: string }>(db, owner.user, 'manage_suppliers', {
    p_company_id: owner.company, p_idempotency_key: randomUUID(), p_action: 'create',
    p_kind: 'company', p_name: 'Fornecedor sintético',
  })
  expect(chosenSupplier.error).toBeNull()
  const supplierId = chosenSupplier.data!.supplierId
  const register = args(firstPath, { p_link_type: 'supplier', p_link_id: supplierId })
  const first = await callRpc<{ id: string; duplicate: boolean }>(db, owner.user, 'register_document', register)
  expect(first).toMatchObject({ error: null, data: { duplicate: false } })
  expect(await callRpc(db, owner.user, 'register_document', register)).toEqual(first)
  expect(await callRpc(db, owner.user, 'register_document', {
    ...register, p_idempotency_key: randomUUID(), p_storage_path: path(owner.company),
  })).toMatchObject({ error: null, data: { id: first.data!.id, duplicate: true } })

  const secondPath = path(owner.company)
  await insertObject(secondPath)
  const second = await callRpc(db, owner.user, 'register_document', args(secondPath))
  expect(second).toMatchObject({ error: null, data: { duplicate: false } })

  const filters = {
    p_company_id: owner.company, p_year: 2026, p_month: 12, p_document_type: 'cnpj',
    p_link_type: 'supplier', p_link_id: supplierId, p_supplier_id: supplierId, p_text: 'DEZEMBRO',
  }
  expect(await callRpc(db, owner.user, 'query_documents', filters))
    .toMatchObject({ error: null, data: { rows: [{ id: first.data!.id }], has_more: false } })
  expect(await callRpc(db, owner.user, 'query_documents', { p_company_id: owner.company, p_limit: 1 }))
    .toMatchObject({ error: null, data: { rows: [expect.any(Object)], has_more: true } })
  expect(await callRpc(db, outsider.user, 'query_documents', filters)).toMatchObject({ error: { code: '42501' } })
  const archive = { p_company_id: owner.company, p_document_id: first.data!.id, p_idempotency_key: randomUUID() }
  expect(await callRpc(db, outsider.user, 'archive_document', archive)).toMatchObject({ error: { code: '42501' } })
  const archived = await callRpc(db, owner.user, 'archive_document', archive)
  expect(archived).toMatchObject({ error: null, data: { id: first.data!.id } })
  expect(await callRpc(db, owner.user, 'archive_document', archive)).toEqual(archived)
  expect(await callRpc(db, owner.user, 'archive_document', { ...archive, p_idempotency_key: randomUUID() })).toEqual(archived)
  expect(await callRpc(db, owner.user, 'query_documents', filters)).toMatchObject({ error: null, data: { rows: [] } })
  expect(await asOwner(owner.user, () => db.query('select id from public.documents'))).toMatchObject({ rowCount: 2 })
  expect(await asOwner(outsider.user, () => db.query('select id from public.documents'))).toMatchObject({ rowCount: 0 })
  expect(await asOwner(outsider.user, () => db.query("select name from storage.objects where bucket_id='documents'")))
    .toMatchObject({ rowCount: 0 })
})
