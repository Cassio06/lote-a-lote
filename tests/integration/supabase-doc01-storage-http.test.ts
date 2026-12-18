import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { expect, it } from 'vitest'
import { provisionOwner } from '../../scripts/provision-owner.mjs'

it('serve o arquivo privado apenas à empresa dona pela API real de Storage', async () => {
  const url = new URL(process.env.SUPABASE_URL!)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Use Supabase descartável local.')
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY!
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!
  const client = () => createClient(url.origin, key, { auth: { persistSession: false, autoRefreshToken: false } })

  async function signIn() {
    const email = `doc01-${randomUUID()}@exemplo.invalid`
    const password = `Doc01!${randomUUID()}`
    const { company } = await provisionOwner({
      supabaseUrl: url.origin, serviceRoleKey, email, password,
      companyName: 'DOC-01 synthetic', timezone: 'America/Sao_Paulo',
    })
    const supabase = client()
    expect((await supabase.auth.signInWithPassword({ email, password })).error).toBeNull()
    return { companyId: company.id, client: supabase, bucket: supabase.storage.from('documents') }
  }

  const [a, b] = await Promise.all([signIn(), signIn()])
  const prefix = `${a.companyId}/2026/12`
  const objectPath = `${prefix}/${randomUUID()}.txt`
  const content = 'Texto de teste'
  const text = new Blob([content], { type: 'text/plain' })
  expect((await b.bucket.upload(objectPath, text)).error).not.toBeNull()
  expect((await a.bucket.upload(`${prefix}/${randomUUID()}.html`, new Blob(['teste'], { type: 'text/html' }))).error).not.toBeNull()
  expect((await a.bucket.upload(objectPath, new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'text/plain' }))).error).not.toBeNull()
  const { data: { session } } = await a.client.auth.getSession()
  const rawUpload = await fetch(`${url.origin}/storage/v1/object/documents/${objectPath}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${session!.access_token}`, 'Content-Type': text.type, 'x-upsert': 'false' },
    body: text,
  })
  expect(rawUpload.ok, await rawUpload.text()).toBe(true)
  const registration = {
    p_company_id: a.companyId, p_idempotency_key: randomUUID(), p_storage_path: objectPath,
    p_original_name: 'Teste.txt', p_mime: 'text/plain', p_size_bytes: text.size, p_sha256: 'a'.repeat(64),
    p_document_type: 'other', p_reference_month: '2026-12-01',
  }
  const first = await a.client.rpc('register_document', registration)
  expect(first).toMatchObject({ error: null, data: { duplicate: false } })
  expect((await a.client.rpc('register_document', registration)).data).toEqual(first.data)
  expect((await a.bucket.list(prefix)).data).toHaveLength(1)
  expect((await b.bucket.list(prefix)).data).toEqual([])
  expect((await b.bucket.download(objectPath)).error).not.toBeNull()
  expect((await b.bucket.createSignedUrl(objectPath, 60)).error).not.toBeNull()
  expect((await client().storage.from('documents').download(objectPath)).error).not.toBeNull()
  const signed = await a.bucket.createSignedUrl(objectPath, 60, { download: 'Teste.txt' })
  expect(signed.error).toBeNull()
  const response = await fetch(signed.data!.signedUrl)
  expect(response.ok).toBe(true)
  expect(await response.text()).toBe(content)
  expect((await a.client.rpc('archive_document', {
    p_company_id: a.companyId, p_document_id: first.data.id, p_idempotency_key: randomUUID(),
  })).error).toBeNull()
  expect((await a.client.rpc('query_documents', { p_company_id: a.companyId })).data).toEqual({ rows: [], has_more: false })
}, 60_000)
