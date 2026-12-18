// GAR-01 · npm ci --ignore-scripts --prefix .agents/tools/playwright
// Usa o Chromium local (CHROME_BIN), o do CI ou o cache do Playwright fixado no projeto.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createClient } from '@supabase/supabase-js'
import { createServer } from 'vite'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const { chromium } = createRequire(new URL('../.agents/tools/playwright/package.json', import.meta.url))('playwright')
const {
  SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey,
  DATABASE_URL: connectionString, CHROME_BIN, GAR01_SCREENSHOTS,
} = process.env
const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY
assert.ok(key && serviceRoleKey && connectionString && supabaseUrl)
for (const url of [connectionString, supabaseUrl]) assert.ok(['127.0.0.1','localhost'].includes(new URL(url).hostname))
const executablePath = [CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p))
const db = new pg.Client({ connectionString })
const id = crypto.randomUUID()
const email = 'gar01-' + id + '@exemplo.invalid'
const password = 'Gar01!' + crypto.randomUUID()
const client = createClient(supabaseUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })

async function seed(companyId, width, today) {
  const { data, error } = await client.rpc('create_acquisition_with_items', {
    p_company_id: companyId, p_idempotency_key: crypto.randomUUID(),
    p_acquisition_type: 'single_item', p_title: 'Compra GAR ' + width,
    p_competence_date: today, p_contracted_amount_cents: 50000, p_allocation_mode: 'manual',
    p_items: [{ title: 'Placa ' + width, category: 'GPU', condition: 'used',
      allocated_cost_cents: 50000, listed_price_cents: 90000 }],
  })
  if (error) throw error
  const item = data[0].response_payload.items[0]
  const tech = await client.rpc('record_inventory_item_technical_event', {
    p_company_id: companyId, p_idempotency_key: crypto.randomUUID(), p_item_id: item.id,
    p_expected_version: 1, p_record_kind: 'inspection', p_business_date: today,
    p_summary: 'Triagem GAR', p_target_status: 'available',
  })
  if (tech.error) throw tech.error
  return item.sku
}

async function journey(browser, url, companyId, width, today, expiry) {
  const sku = await seed(companyId, width, today)
  const page = await browser.newPage({
    viewport: { width, height: 900 }, colorScheme: width === 390 || width === 1280 ? 'dark' : 'light',
  })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  const sales = () => page.locator('nav:visible').getByRole('button', { name: 'Vendas', exact: true }).click()
  const openWarranty = () => page.locator('summary').filter({ hasText: /^Garantia/ }).click()
  const panel = page.getByRole('region', { name: 'Garantia da venda', exact: true })
  const problem = 'Sem imagem ' + width
  const outcome = 'Teste concluído ' + width
  async function layout(state, area = panel) {
    await area.waitFor()
    assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), state + ' ' + width)
    if (GAR01_SCREENSHOTS) await area.screenshot({ path: GAR01_SCREENSHOTS + '/' + width + '-' + state + '.png' })
  }
  await page.goto(url)
  await page.locator('input[type="email"]').fill(email)
  await page.locator('input[type="password"]').fill(password)
  await click('Entrar')
  await sales()
  await click('Nova venda')
  await page.getByRole('checkbox', { name: new RegExp(sku) }).check()
  await page.getByLabel('Preço final (R$)').fill('900,00')
  await page.locator('#sale-customer').fill('Cliente ' + width)
  await click('Revisar venda')
  await click('Confirmar venda')
  await openWarranty()
  await panel.getByText('Não informada', { exact: true }).waitFor()
  await layout('inicial')
  await button('Informar garantia').press('Enter')
  await page.getByRole('heading', { name: 'Informar garantia' }).waitFor()
  assert.equal(await page.evaluate(() => globalThis.document.activeElement.innerText), 'Informar garantia')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => globalThis.document.activeElement.tagName), 'SELECT')
  await page.getByLabel('Prazo', { exact: true }).fill('15')
  await page.getByLabel('Termos (opcional)').fill('Atendimento em loja')
  await layout('prazo')
  await click('Salvar garantia')
  await panel.getByText('Vence em ' + expiry).waitFor()
  await click('Voltar às vendas')
  await click('Ver alertas de garantia')
  const openSale = 'Abrir venda de Placa ' + width
  await button(openSale).waitFor()
  await layout('alertas', page.locator('main'))
  await click(openSale)
  await openWarranty()
  await click('Novo atendimento')
  await page.getByLabel('Descrição do problema').fill(problem)
  // A barra de ações sai na renderização seguinte à abertura do formulário.
  await button('Registrar recebimento').waitFor({ state: 'detached' })
  await layout('atendimento')
  let writes = 0
  page.on('request', r => { if (r.url().endsWith('/rpc/record_sale_warranty') && r.method() === 'POST') writes++ })
  if (width === 320) {
    await page.route('**/rpc/record_sale_warranty', async route => {
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      await route.abort('failed')
    }, { times: 1 })
  }
  await click('Registrar atendimento')
  if (width === 320) {
    await button('Verificar no servidor').waitFor()
    const marker = await page.evaluate(() => JSON.stringify(sessionStorage))
    assert.ok(marker.includes('record_sale_warranty') && !marker.includes(problem))
    await page.reload()
    await click('Verificar no servidor')
    await page.getByText(/Registro recuperado sem duplicação/).waitFor()
    assert.ok(!await page.evaluate(() => JSON.stringify(sessionStorage).includes('record_sale_warranty')))
    await click('Abrir venda')
    await openWarranty()
  }
  await panel.getByText(problem).waitFor()
  assert.equal(writes, 1)
  if ([320, 768, 1280].includes(width)) {
    const costs = panel.getByRole('region', { name: 'Custos do atendimento' })
    await costs.getByRole('button', { name: 'Adicionar custo' }).click()
    await costs.getByLabel('Descrição do custo').fill('Peça GAR-02 ' + width)
    await costs.getByLabel('Valor do custo (R$)').fill('25,00')
    await layout('custo-pago')
    if (width === 320) {
      await page.route('**/rpc/manage_warranty_cost', async route => {
        assert.equal((await route.fetch()).status(), 200)
        await route.abort('failed')
      }, { times: 1 })
    }
    await click('Registrar custo')
    if (width === 320) await click('Verificar custo no servidor')
    await costs.getByText('Peça GAR-02 ' + width, { exact: true }).waitFor()
    await costs.getByRole('button', { name: 'Adicionar custo' }).click()
    await costs.getByLabel('Tipo de custo').selectOption('shipping')
    await costs.getByLabel('Descrição do custo').fill('Frete GAR-02 ' + width)
    await costs.getByLabel('Valor do custo (R$)').fill('10,00')
    await costs.getByLabel('Pagamento', { exact: true }).selectOption('later')
    await costs.getByLabel('Vencimento').fill(today)
    await layout('custo-a-pagar')
    await click('Registrar custo')
    await costs.getByText('Frete GAR-02 ' + width, { exact: true }).waitFor()
    await click('Cancelar custo')
    await costs.getByLabel('Motivo do cancelamento').fill('Lançamento duplicado')
    await click('Confirmar cancelamento')
    await costs.getByText('Motivo do cancelamento · Lançamento duplicado').waitFor()
    assert.equal(await costs.getByRole('button', { name: 'Cancelar custo' }).count(), 0)
    await layout('custos')
  }
  await click('Voltar às ' + (width === 320 ? 'vendas' : 'garantias'))
  if (width === 320) await click('Garantias')
  await page.getByLabel('Filtrar garantias').selectOption('open')
  await page.getByText('1 atendimento aberto', { exact: true }).waitFor()
  await click(openSale)
  await openWarranty()
  await click('Encerrar atendimento')
  await page.getByLabel('Desfecho').fill(outcome)
  await click('Confirmar encerramento')
  await panel.getByText(new RegExp(outcome)).waitFor()
  await page.reload()
  await sales()
  await click('Garantias')
  await click(openSale)
  await openWarranty()
  await panel.getByText(new RegExp(outcome)).waitFor()
  await panel.getByText(/Dentro da garantia/).waitFor()
  await layout('encerrado')
  assert.equal(await button('Encerrar atendimento').count(), 0)
  const proof = await db.query(`
    select count(*)::int as n from public.warranty_cases a
    join public.warranty_case_closures x on x.case_id = a.id and x.company_id = a.company_id
    where a.company_id = $1 and a.problem = $2 and x.outcome = $3`, [companyId, problem, outcome])
  assert.equal(proof.rows[0].n, 1)
  if ([320, 768, 1280].includes(width)) {
    const intelligence = page.locator('nav:visible').getByRole('button', { name: 'Inteligência', exact: true })
    if (await intelligence.isVisible()) await intelligence.click()
    else {
      await page.getByRole('navigation', { name: 'Navegação inferior' }).getByRole('button', { name: 'Mais', exact: true }).click()
      await page.locator('#mobile-more[open]').getByRole('button', { name: 'Inteligência', exact: true }).click()
    }
    await page.getByRole('navigation', { name: 'Seções da Inteligência' }).getByRole('button', { name: 'Garantias', exact: true }).click()
    const report = page.getByRole('region', { name: 'Custo das garantias' })
    await report.getByText('Placa ' + width, { exact: true }).waitFor()
    await report.getByText('Custo sobre o faturamento').waitFor()
    await layout('relatorio-garantias', report)
    await report.getByLabel('Período').selectOption('custom')
    await report.getByLabel('Data inicial').fill(today)
    await report.getByLabel('Data final').fill(today)
    await click('Consultar período')
    await report.getByText('Placa ' + width, { exact: true }).waitFor()
    await layout('relatorio-intervalo', report)
    console.log('GAR-02 OK', width)
  }
  assert.deepEqual(errors, [])
  await page.close()
  console.log('GAR-01 OK', width)
}

let browser, server
try {
  await db.connect()
  const { company } = await provisionOwner({ supabaseUrl, serviceRoleKey, email, password, companyName: 'GAR ' + id })
  const login = await client.auth.signInWithPassword({ email, password })
  if (login.error) throw login.error
  const { rows: [day] } = await db.query(`
    select d::text today, to_char(d + 15,'DD/MM/YYYY') expiry
    from (select (now() at time zone timezone)::date d from public.companies where id = $1) t`, [company.id])
  process.env.VITE_SUPABASE_URL = supabaseUrl
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = key
  server = await createServer({ server: { host: '127.0.0.1', port: 57431, strictPort: true }, logLevel: 'error' })
  await server.listen()
  browser = await chromium.launch({ executablePath })
  for (const width of [1280, 320, 390, 768, 1024]) {
    await journey(browser, server.resolvedUrls.local[0], company.id, width, day.today, day.expiry)
  }
} finally {
  await browser?.close()
  await server?.close()
  await db.end()
}
