import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createClient } from '@supabase/supabase-js'
import { createServer } from 'vite'
import { provisionOwner } from './provision-owner.mjs'

const require = createRequire(new URL('../.agents/tools/playwright/package.json', import.meta.url))
const { chromium } = require('playwright')
const { SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey } = process.env
const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY
assert.ok(key && serviceRoleKey && supabaseUrl)
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(supabaseUrl).hostname))

async function journey(browser, url, width) {
  const email = 'obr01-' + crypto.randomUUID() + '@exemplo.invalid'
  const password = 'Obr01!' + crypto.randomUUID()
  const { company } = await provisionOwner({ supabaseUrl, serviceRoleKey, email, password, companyName: 'OBR ' + width })
  const client = createClient(supabaseUrl, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const login = await client.auth.signInWithPassword({ email, password })
  if (login.error) throw login.error
  async function rpc(name, args = {}) {
    const { data, error } = await client.rpc(name, { p_company_id: company.id, ...args })
    if (error) throw error
    return data
  }
  function monthOffset(today, offset) {
    return new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + offset, 1)).toISOString().slice(0, 10)
  }
  const idempotency = () => ({ p_idempotency_key: crypto.randomUUID() })
  const today = (await rpc('query_mei_obligations')).businessDate
  const year = String(Number(today.slice(0, 4)) - 1)
  const lastMonth = monthOffset(today, -1).slice(0, 7)
  await rpc('manage_fiscal_settings', { ...idempotency(), p_regime: 'mei', p_starts_on: year + '-11-01' })
  const acquisition = await rpc('create_acquisition_with_items', {
    ...idempotency(), p_acquisition_type: 'single_item', p_title: 'Compra OBR ' + width,
    p_competence_date: today, p_contracted_amount_cents: 50000, p_allocation_mode: 'manual',
    p_items: [{ title: 'Placa ' + width, category: 'GPU', condition: 'used',
      allocated_cost_cents: 50000, listed_price_cents: 90000 }],
  })
  const item = acquisition[0].response_payload.items[0]
  await rpc('record_inventory_item_technical_event', {
    ...idempotency(), p_item_id: item.id, p_expected_version: 1, p_record_kind: 'inspection',
    p_business_date: today, p_summary: 'Triagem OBR', p_target_status: 'available',
  })

  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: width === 768 ? 'dark' : 'light' })
  page.setDefaultTimeout(15000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  async function nav(name) {
    const direct = page.locator('nav:visible').getByRole('button', { name, exact: true })
    if (name === 'Financeiro' && !await direct.isVisible()) {
      await page.getByRole('navigation', { name: 'Navegação inferior' }).getByRole('button', { name: 'Mais', exact: true }).click()
      await page.locator('#mobile-more[open]').getByRole('button', { name, exact: true }).click()
    } else {
      await direct.click()
    }
  }
  const panel = page.getByRole('region', { name: 'Obrigações do MEI', exact: true })
  const monthly = panel.getByRole('region', { name: 'Relatório Mensal de Receitas Brutas' })
  const annual = panel.getByRole('region', { name: 'Preparação da DASN-SIMEI' })
  const reminder = 'Caixa Postal OBR ' + width
  async function layout(state) {
    assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
      'Overflow em ' + state + ' (' + width + ' px)')
  }
  try {
    await page.goto(url)
    await page.locator('input[type=email]').fill(email)
    await page.locator('input[type=password]').fill(password)
    await click('Entrar')
    const notice = page.getByRole('region', { name: 'Pendências do MEI' })
    const homeLink = notice.getByRole('link', { name: 'Abrir central de obrigações' })
    await homeLink.waitFor()
    assert.equal(await notice.getByRole('listitem').count(), 3)
    await layout('início')
    await homeLink.click()
    await panel.getByText('O app organiza e lembra. O envio oficial é no Portal do Empreendedor.').waitFor()
    await monthly.getByRole('table').waitFor()
    await layout('central')

    await monthly.getByRole('button', { name: 'Preenchi e guardei o relatório' }).click()
    await page.getByLabel('Observação (opcional)').fill('Guardei o relatório')
    if (width === 320) {
      await page.route('**/rpc/manage_mei_obligations', async route => {
        assert.equal((await route.fetch()).status(), 200)
        await route.abort('failed')
      }, { times: 1 })
    }
    await click('Confirmar conclusão')
    if (width === 320) await click('Verificar no servidor')
    await monthly.getByRole('button', { name: 'Preenchi e guardei o relatório' }).waitFor({ state: 'detached' })
    await panel.getByText('Confirmações registradas', { exact: true }).click()
    await click('Desfazer')
    await page.getByLabel('Motivo do estorno').fill('Reabrir o relatório sintético')
    await click('Estornar confirmação')
    await monthly.getByRole('button', { name: 'Preenchi e guardei o relatório' }).waitFor()
    assert.ok((await rpc('query_mei_obligations')).items.some(i => i.kind === 'monthly_report' && i.period === lastMonth))

    await panel.locator('summary').filter({ hasText: /^Lembretes$/ }).click()
    await click('Novo lembrete')
    await page.getByLabel('Título', { exact: true }).fill(reminder)
    await page.getByRole('combobox', { name: /Frequência/ }).selectOption('quarterly')
    await layout('formulário de lembrete')
    await click('Salvar lembrete')
    await panel.getByRole('button', { name: 'Feito', exact: true }).click()
    await click('Confirmar conclusão')
    await panel.getByRole('button', { name: 'Feito', exact: true }).waitFor({ state: 'detached' })
    const update = page.waitForResponse(response => response.url().endsWith('/rpc/manage_mei_obligations') &&
      response.request().postDataJSON()?.p_change?.operation === 'set_employee')
    await annual.getByLabel('Teve empregado?').selectOption('true')
    const employeeStatus = () => rpc('query_mei_obligations', { p_year: Number(year) })
    assert.equal((await update).status(), 200)
    assert.equal((await employeeStatus()).annualReport.hadEmployee, true)

    await nav('Vendas')
    await click('Nova venda')
    await page.getByRole('checkbox', { name: new RegExp(item.sku) }).check()
    const invoice = page.getByLabel('Nota fiscal emitida?')
    assert.equal(await invoice.inputValue(), 'no')
    await invoice.selectOption('yes')
    await click('Mais opções')
    assert.equal(await invoice.inputValue(), 'yes')
    await layout('venda')
    await click('Revisar venda')
    await click('Confirmar venda')
    await button('Corrigir para sem nota fiscal').waitFor()
    const report = () => rpc('query_mei_obligations', { p_month: monthOffset(today, 0) })
    assert.equal((await report()).monthReport.withInvoiceCents, '90000')
    await click('Corrigir para sem nota fiscal')
    await button('Marcar nota fiscal como emitida').waitFor()
    assert.equal((await report()).monthReport.withoutInvoiceCents, '90000')

    await nav('Financeiro')
    await monthly.getByRole('button', { name: 'Próximo mês do relatório' }).click()
    await monthly.getByRole('table').getByText('R$ 900,00').first().waitFor()
    const file = page.waitForEvent('download')
    await monthly.getByRole('button', { name: 'Baixar CSV' }).click()
    const download = await file
    assert.match(download.suggestedFilename(), /^relatorio-receitas-mei-/)
    assert.match(await readFile(await download.path(), 'utf8'), /Comércio \(revenda\);R\$\s900,00;R\$\s0,00;R\$\s900,00/)
    await page.context().addInitScript(() => { globalThis.print = () => {} })
    const opened = page.waitForEvent('popup')
    await monthly.getByRole('button', { name: 'Imprimir ou salvar PDF' }).click()
    const print = await opened
    await print.getByRole('heading', { name: /Relatório Mensal de Receitas Brutas/ }).waitFor()
    assert.equal((await print.pdf()).subarray(0, 4).toString(), '%PDF')
    await print.close()
    await layout('relatório')
    assert.deepEqual(pageErrors, [])
    console.log('OBR-01 OK', width)
  } finally {
    await page.close()
  }
}

process.env.VITE_SUPABASE_URL = supabaseUrl
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = key
const server = await createServer({ server: { host: '127.0.0.1', port: 57432, strictPort: true }, logLevel: 'error' })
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
