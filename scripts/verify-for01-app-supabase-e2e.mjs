import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createClient } from '@supabase/supabase-js'
import { createServer } from 'vite'
import { provisionOwner } from './provision-owner.mjs'

const require = createRequire(new URL('../.agents/tools/playwright/package.json', import.meta.url))
const { chromium, expect } = require('playwright/test')
const { SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey } = process.env
const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY
assert.ok(key && serviceRoleKey && supabaseUrl)
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(supabaseUrl).hostname))

async function journey(browser, url, width) {
  const email = `for01-${crypto.randomUUID()}@exemplo.invalid`
  const password = `For01!${crypto.randomUUID()}`
  const { company } = await provisionOwner({ supabaseUrl, serviceRoleKey, email, password, companyName: `FOR ${width}` })
  const client = createClient(supabaseUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const login = await client.auth.signInWithPassword({ email, password })
  if (login.error) throw login.error
  async function rpc(name, args = {}) {
    const { data, error } = await client.rpc(name, { p_company_id: company.id, ...args })
    if (error) throw error
    return data
  }
  const { serverBusinessDate: today } = await rpc('query_opening_cash_position')
  const mainName = 'São José Peças'
  const legacyName = 'Sao Jose Pecas'
  const cpf = '00000000191'
  const legacyTitle = `Compra antiga FOR ${width}`
  const newTitle = `Compra nova FOR ${width}`
  const idempotency = () => ({ p_idempotency_key: crypto.randomUUID() })
  const [legacy] = await rpc('create_acquisition_with_items', {
    ...idempotency(), p_acquisition_type: 'single_item', p_title: legacyTitle, p_competence_date: today,
    p_contracted_amount_cents: 12345, p_allocation_mode: 'manual',
    p_items: [{ title: 'Placa sintética', category: 'GPU', condition: 'used', allocated_cost_cents: 12345 }],
    p_payment_setup: { supplier: { mode: 'open', amount_cents: 12345, counterparty_name: legacyName } },
  })
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: width === 768 ? 'dark' : 'light' })
  page.setDefaultTimeout(15000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  const field = name => page.getByLabel(name, { exact: true })
  const heading = name => page.getByRole('heading', { name, exact: true })
  const supplierSelect = page.getByRole('combobox', { name: 'Fornecedor (opcional)', exact: true })
  const provenance = field('Procedência (opcional)')
  async function purchases() {
    const nav = page.locator('nav:visible').getByRole('button', { name: 'Aquisições', exact: true })
    if (await nav.count() === 0) {
      await page.getByRole('navigation', { name: 'Navegação inferior' }).getByRole('button', { name: 'Mais', exact: true }).click()
      await page.locator('#mobile-more[open]').getByRole('button', { name: 'Aquisições', exact: true }).click()
    } else {
      await nav.click()
    }
  }
  async function layout(state) {
    assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), `Overflow em ${state} (${width}px)`)
  }
  try {
    await page.goto(url)
    await page.locator('input[type=email]').fill(email)
    await page.locator('input[type=password]').fill(password)
    await click('Entrar')
    await page.locator('nav:visible').first().waitFor()
    await purchases()
    await click('Fornecedores')
    await click('Novo fornecedor')
    await field('Nome').fill(mainName)
    await field('CPF (opcional)').fill(cpf)
    await click('Salvar fornecedor')
    await heading(mainName).waitFor()
    await page.getByText('000.000.001-91', { exact: true }).waitFor()
    await click('Editar fornecedor')
    await field('Cidade (opcional)').fill('Recife')
    await click('Salvar fornecedor')
    await page.getByText('Recife', { exact: true }).waitFor()
    await layout('ficha')
    await click('Voltar aos fornecedores')
    await page.getByText(`${mainName} · ***.000.001-**`, { exact: true }).waitFor()
    assert.equal(await page.getByText('000.000.001-91', { exact: true }).count(), 0)
    await click(`Criar e ligar ${legacyName}`)
    await click('Salvar e ligar compras')
    await page.getByText('É um destes?', { exact: true }).waitFor()
    await layout('sugestões')
    await click('Ligar a este fornecedor')
    await heading(mainName).waitFor()
    const [supplier] = (await client.from('suppliers').select('id').eq('name', mainName).throwOnError()).data
    await page.getByRole('link', { name: legacyTitle, exact: true }).click()
    await expect(supplierSelect).toHaveValue(supplier.id)
    await provenance.fill('Guardei o recibo da compra antiga.')
    if (width === 320) {
      await page.route('**/rpc/update_acquisition_provenance', async route => {
        assert.equal((await route.fetch()).status(), 200)
        await route.abort('failed')
      }, { times: 1 })
    }
    await click('Salvar fornecedor e procedência')
    if (width === 320) {
      await page.getByText('Há uma gravação de fornecedor ou procedência a verificar.').waitFor()
      await click('Verificar no servidor')
      await page.getByText('Gravação anterior confirmada. Os dados foram atualizados.').waitFor()
    }
    await expect(provenance).toHaveValue('Guardei o recibo da compra antiga.')
    await layout('detalhe da compra antiga')
    await click('Voltar ao fornecedor')
    await click('Arquivar fornecedor')
    await click('Arquivar')
    await page.getByText('Pessoa física · Arquivado', { exact: true }).waitFor()
    await click('Compras')
    await page.getByRole('main').getByRole('button', { name: 'Nova compra', exact: true }).click()
    await field('Nome da compra').fill(newTitle)
    await field('Valor contratado (R$)').fill('230,45')
    await expect(supplierSelect).toBeEnabled()
    assert.equal(await supplierSelect.locator(`option[value="${supplier.id}"]`).count(), 0)
    await click('Cadastrar fornecedor rápido')
    await field('Nome').fill('Fornecedor novo sintético')
    await page.getByRole('combobox', { name: 'Tipo de fornecedor', exact: true }).selectOption('company')
    await click('Salvar fornecedor')
    await expect(supplierSelect.locator('option:checked')).toHaveText('Fornecedor novo sintético')
    await provenance.fill('Nota sintética da compra nova.')
    await layout('cadastro da compra')
    await click('Continuar para unidades')
    await field('Identificação da unidade #1').fill('Uma GPU sintética')
    await page.getByLabel(/^Categoria/).fill('GPU')
    await click('Revisar antes de confirmar')
    await page.getByText('Nota sintética da compra nova.', { exact: true }).waitFor()
    await layout('revisão da compra')
    await click('Confirmar aquisição')
    await heading(newTitle).waitFor()
    await expect(provenance).toHaveValue('Nota sintética da compra nova.')
    await layout('detalhe da compra nova')
    const { data } = await client.from('acquisitions').select('id,supplier_id,provenance_note,contracted_amount_cents').throwOnError()
    assert.equal(data.length, 2)
    const oldRow = data.find(row => row.id === legacy.response_payload.acquisition_id)
    assert.equal(oldRow.supplier_id, supplier.id)
    assert.equal(oldRow.provenance_note, 'Guardei o recibo da compra antiga.')
    assert.equal(BigInt(oldRow.contracted_amount_cents), 12345n)
    const newRow = data.find(row => row.id !== oldRow.id)
    assert.ok(newRow.supplier_id && newRow.supplier_id !== oldRow.supplier_id)
    assert.equal(BigInt(newRow.contracted_amount_cents), 23045n)
    assert.equal(newRow.provenance_note, 'Nota sintética da compra nova.')
    assert.deepEqual(pageErrors, [])
    console.log(`FOR-01 OK ${width}px`)
  } finally {
    await page.close()
  }
}

process.env.VITE_SUPABASE_URL = supabaseUrl
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = key
const server = await createServer({ server: { host: '127.0.0.1', port: 57433, strictPort: true }, logLevel: 'error' })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath })
  for (const width of [320, 768, 1280]) await journey(browser, server.resolvedUrls.local[0], width)
} finally {
  await browser?.close()
  await server.close()
}
