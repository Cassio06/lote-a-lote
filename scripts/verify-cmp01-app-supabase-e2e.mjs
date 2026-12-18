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
  const email = `cmp01-${crypto.randomUUID()}@exemplo.invalid`
  const password = `Cmp01!${crypto.randomUUID()}`
  const { company } = await provisionOwner({ supabaseUrl, serviceRoleKey, email, password, companyName: `CMP ${width}` })
  const client = createClient(supabaseUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const login = await client.auth.signInWithPassword({ email, password })
  if (login.error) throw login.error
  async function rpc(name, args = {}) {
    const { data, error } = await client.rpc(name, { p_company_id: company.id, ...args })
    if (error) throw error
    return data
  }
  const supplier = await rpc('manage_suppliers', { p_idempotency_key: crypto.randomUUID(), p_action: 'create',
    p_kind: 'person', p_name: 'Fornecedor sintético' })
  const { serverBusinessDate: today } = await rpc('query_opening_cash_position')
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: width === 768 ? 'dark' : 'light' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(20_000)
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  const field = name => page.getByLabel(name, { exact: true })
  const heading = name => page.getByRole('heading', { name, exact: true })
  const paidTitle = 'Placa sintética paga'
  const openTitle = 'Placa sintética a pagar'
  async function navigate(name) {
    const nav = page.locator('nav:visible').getByRole('button', { name, exact: true })
    if (await nav.count()) await nav.click()
    else {
      await page.getByRole('navigation', { name: 'Navegação inferior' }).getByRole('button', { name: 'Mais', exact: true }).click()
      await page.locator('#mobile-more[open]').getByRole('button', { name, exact: true }).click()
    }
  }
  async function layout(state) {
    assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
      `Overflow na página ${state} (${width}px)`)
    const dialog = page.getByRole('dialog')
    if (await dialog.count()) assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth),
      `Overflow no diálogo ${state} (${width}px)`)
  }
  async function quick(title, paid) {
    await click('Compra rápida')
    await heading('Compra rápida').waitFor()
    await field('Título').fill(title)
    await field('Categoria').fill('GPU')
    await field('Custo (R$)').fill('120,01')
    await field('Data da compra').fill(today)
    if (paid) {
      const select = field('Fornecedor (opcional)')
      await expect(select).toBeEnabled()
      await select.selectOption(supplier.supplierId)
      await page.getByText('Mais detalhes', { exact: true }).click()
      await field('Frete adicional (R$)').fill('9,99')
      await field('Preço anunciado (R$)').fill('180,55')
      await field('Procedência').fill('Recibo sintético')
      if (width === 320) await page.route('**/rpc/create_acquisition_with_provenance', async route => {
        assert.equal((await route.fetch()).status(), 200)
        await route.abort('failed')
      }, { times: 1 })
    } else {
      await field('Pagamento').selectOption('open')
      await field('Vencimento').fill(today)
    }
    await layout('compra rápida')
    await click('Salvar compra')
    if (paid && width === 320) await click('Verificar se já foi gravada')
    await heading(title).waitFor()
    await layout('compra salva')
    await click('Voltar às aquisições')
  }

  try {
    await page.goto(url)
    await page.locator('input[type=email]').fill(email)
    await page.locator('input[type=password]').fill(password)
    await click('Entrar')
    await page.locator('nav:visible').first().waitFor()
    await navigate('Aquisições')
    await quick(paidTitle, true)
    await quick(openTitle, false)
    const { data: units } = await client.from('inventory_items').select('id,sku,title').throwOnError()
    assert.equal(units.length, 2)
    const unit = units.find(row => row.title === paidTitle)
    assert.ok(unit)
    await navigate('Estoque')
    const rowAction = `Mudar situação de ${unit.sku}`
    await click(rowAction)
    await field('Nova situação').selectOption('in_testing')
    await layout('mudança para teste')
    await click('Confirmar mudança')
    await expect(page.getByText('Em teste', { exact: true }).filter({ visible: true }).first()).toBeVisible()
    await click(rowAction)
    await field('Nova situação').selectOption('own_use')
    await expect(button('Confirmar mudança')).toBeDisabled()
    await field('Motivo').fill('Bancada própria')
    await layout('retirada para uso próprio')
    await click('Confirmar mudança')
    await expect(button(rowAction)).toHaveCount(0)
    await page.getByRole('button', { name: /^Filtros/ }).click()
    await field('Situação').selectOption('own_use')
    await click('Aplicar busca e filtros')
    await expect(page.getByText('Uso próprio', { exact: true }).filter({ visible: true }).first()).toBeVisible()

    await navigate('Financeiro')
    await expect(heading(/^Retirado em produto: R\$\s*130,00 \(custo\)$/)).toBeVisible()
    await expect(page.getByText('Bancada própria', { exact: false })).toBeVisible()
    await layout('retiradas e aportes')
    await navigate('Estoque')
    await page.getByLabel(`Ver detalhe de ${paidTitle} (${unit.sku})`, { exact: true }).first().click()
    await click('Mudar situação')
    await expect(field('Nova situação').locator('option')).toHaveCount(1)
    await field('Motivo').fill('Voltou para venda')
    await click('Confirmar mudança')
    await expect(page.getByText('Motivo: Voltou para venda')).toBeVisible()
    await layout('unidade após estorno')
    await navigate('Financeiro')
    await expect(heading(/^Retirado em produto: R\$\s*0,00 \(custo\)$/)).toBeVisible()
    await expect(page.getByText(/Estornado em .*Voltou para venda/)).toBeVisible()
    assert.deepEqual(errors, [])
    console.log(`CMP-01 OK ${width}px`)
  } finally {
    await page.close()
  }
}

process.env.VITE_SUPABASE_URL = supabaseUrl
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = key
const server = await createServer({ server: { host: '127.0.0.1', port: 57434, strictPort: true }, logLevel: 'error' })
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
