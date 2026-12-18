import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = Number(process.env.FIN01_E2E_APP_PORT || 4178)
const CDP_PORT = Number(process.env.FIN01_E2E_CDP_PORT || 9228)

function requireEnv(name, fallbackName) {
  const value = process.env[name]?.trim() || (fallbackName ? process.env[fallbackName]?.trim() : '')
  if (!value) {
    throw new Error(`Variável obrigatória ausente: ${name}`)
  }
  return value
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  for (const cmd of ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium']) {
    const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
      encoding: 'utf8',
    })
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim().split(/\r?\n/)[0].trim()
    }
  }

  throw new Error(
    'Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN ou instale google-chrome/chromium.',
  )
}

class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.errors = []
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message))
        else res(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails
        this.errors.push(`${d?.text ?? 'Runtime exception'}: ${d?.exception?.description ?? ''}`)
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params?.entry
        if (entry?.level === 'error' && !(entry.url ?? '').endsWith('/favicon.ico')) {
          this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
        }
      }
    })
  }

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(
        `Eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`,
      )
    }
    return res.result?.value
  }
}

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timeout aguardando ${url}`)
}

async function waitForText(cdp, text, timeoutMs = 15000, selector = 'body') {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const found = await cdp.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(text)})`)
    if (found) return
    await new Promise((r) => setTimeout(r, 150))
  }
  const snippet = await cdp.eval(`document.body.innerText.slice(0, 800)`)
  throw new Error(
    `Texto não encontrado: "${text}". Erros: ${JSON.stringify(cdp.errors)}. Body:\n${snippet}`,
  )
}

async function waitForSelector(cdp, selector, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const found = await cdp.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
    if (found) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Seletor não encontrado: ${selector}`)
}

async function clickButtonByText(cdp, label, containerSelector = null) {
  const ok = await cdp.eval(`(() => {
    const root = ${containerSelector ? `document.querySelector(${JSON.stringify(containerSelector)})` : 'document'};
    if (!root) return false;
    const btns = Array.from(root.querySelectorAll('button')).filter(b => !b.disabled && b.offsetParent !== null);
    const target = btns.find(b =>
      b.innerText.trim().includes(${JSON.stringify(label)}) ||
      (b.getAttribute('aria-label') || '').includes(${JSON.stringify(label)})
    );
    if (!target) return false;
    target.scrollIntoView({ block: 'center' });
    target.click();
    return true;
  })()`)
  if (!ok) {
    const visible = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null).map(b => ({ text: b.innerText.trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`,
    )
    throw new Error(
      `Botão não encontrado/habilitado: "${label}". Visíveis: ${JSON.stringify(visible)}`,
    )
  }
}

async function setInputValueBySelector(cdp, selector, value) {
  const ok = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'SELECT'
      ? HTMLSelectElement.prototype
      : el.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Campo não encontrado: ${selector}`)
  }
}

async function assertNoHorizontalOverflow(cdp, contextLabel, checkMobileNav = false) {
  await new Promise((r) => setTimeout(r, 120))
  const metrics = await cdp.eval(`(() => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth;
    const nav = document.querySelector('nav[aria-label="Navegação inferior"]');
    const navBtns = nav ? Array.from(nav.querySelectorAll('button')).map(b => {
      const r = b.getBoundingClientRect();
      return { text: b.innerText.trim(), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right) };
    }) : [];
    const uniqueTops = [...new Set(navBtns.map(b => b.top))];
    return {
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      overflow,
      navCount: navBtns.length,
      singleRow: uniqueTops.length === 1,
      minW: navBtns.length ? Math.min(...navBtns.map(b => b.w)) : 0,
      minH: navBtns.length ? Math.min(...navBtns.map(b => b.h)) : 0,
      maxRight: navBtns.length ? Math.max(...navBtns.map(b => b.right)) : 0,
    };
  })()`)

  if (metrics.overflow) {
    throw new Error(
      `Overflow horizontal em "${contextLabel}": scrollWidth=${metrics.scrollWidth} > width=${metrics.width}`,
    )
  }
  if (checkMobileNav) {
    if (
      metrics.navCount !== 5 ||
      !metrics.singleRow ||
      metrics.minW < 44 ||
      metrics.minH < 44 ||
      metrics.maxRight > metrics.width
    ) {
      throw new Error(`Navegação mobile inválida em "${contextLabel}": ${JSON.stringify(metrics)}`)
    }
  }
  return metrics
}

async function verifyRecurringExpenses(cdp) {
  for (const width of [320, 768, 1280]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 })
    await waitForSelector(cdp, '#recurring button:enabled')
    await clickButtonByText(cdp, 'Adicionar DAS do MEI', '#recurring')
    await waitForSelector(cdp, '#recurring form')
    const defaults = await cdp.eval("Object.fromEntries(new FormData(document.querySelector('#recurring form')))")
    if (defaults.category !== 'das_mei' || defaults.day !== '20' || defaults.offset !== '1' ||
        defaults.description !== 'DAS do MEI' || defaults.start !== '2027-01' || defaults.amount) {
      throw new Error('Padrões incorretos no DAS')
    }
    await assertNoHorizontalOverflow(cdp, 'DAS ' + width)
    await clickButtonByText(cdp, 'Cancelar', '#recurring form')
    await clickButtonByText(cdp, 'Nova despesa fixa', '#recurring')
    await waitForSelector(cdp, '#recurring form')
    const description = 'Internet sintética ' + width
    for (const [name, value] of Object.entries({ description, category: 'software_internet', amount: '35,90', day: '8' })) {
      await setInputValueBySelector(cdp, '#recurring [name=' + name + ']', value)
    }
    await clickButtonByText(cdp, 'Salvar', '#recurring form')
    await waitForSelector(cdp, '#expenses li button:enabled')
    await waitForText(cdp, description)
    await assertNoHorizontalOverflow(cdp, 'Despesas geradas ' + width)
    await clickButtonByText(cdp, 'Pular este mês', '#expenses')
    await waitForSelector(cdp, '#expenses [name=reason]')
    await setInputValueBySelector(cdp, '#expenses [name=reason]', 'Isenção sintética')
    await assertNoHorizontalOverflow(cdp, 'Pular mês ' + width)
    await clickButtonByText(cdp, 'Confirmar cancelamento', '#expenses')
    await waitForSelector(cdp, '#recurring button:enabled')
    const skipped = await cdp.eval("Array.from(document.querySelectorAll('#expenses li')).filter(el => el.innerText.includes('Cancelada')).length")
    if (skipped !== [320, 768, 1280].indexOf(width) + 1) throw new Error('Cancelamento não confirmado em ' + width)
  }
}

async function verifyCashBoxes(cdp, authClient, pgClient, { companyId, companyToday, runId }) {
  const { data: acquisition, error: acquisitionError } = await authClient.rpc('create_acquisition_with_items', {
    p_company_id: companyId, p_idempotency_key: 'fin04-acquisition-' + runId,
    p_acquisition_type: 'single_item', p_title: 'Aquisição sintética FIN-04',
    p_competence_date: companyToday, p_contracted_amount_cents: 60000, p_allocation_mode: 'manual',
    p_items: [{ category: 'GPU', title: 'GPU sintética FIN-04', condition: 'used', allocated_cost_cents: 60000 }],
  })
  if (acquisitionError) throw new Error('Aquisição sintética FIN-04: ' + acquisitionError.message)
  const itemId = acquisition[0].response_payload.items[0].id
  const { error: inspectionError } = await authClient.rpc('record_inventory_item_technical_event', {
    p_company_id: companyId, p_idempotency_key: 'fin04-inspection-' + runId,
    p_item_id: itemId, p_expected_version: 1, p_record_kind: 'inspection',
    p_business_date: companyToday, p_summary: 'Inspeção sintética FIN-04', p_target_status: 'available',
  })
  if (inspectionError) throw new Error('Inspeção sintética FIN-04: ' + inspectionError.message)
  const { rows: [item] } = await pgClient.query(
    'select version from public.inventory_items where company_id = $1 and id = $2', [companyId, itemId],
  )
  const { error } = await authClient.rpc('confirm_sale', {
    p_company_id: companyId, p_idempotency_key: 'fin04-sale-' + runId, p_origin_kind: 'direct', p_delivery_date: companyToday,
    p_items: [{ item_id: itemId, expected_version: item.version, gross_amount_cents: 349_000 }],
    p_discount_amount_cents: 0, p_fee_amount_cents: 0, p_seller_freight_amount_cents: 0,
    p_customer_name: 'Cliente sintético FIN-04',
    p_initial_receipt: { gross_amount_cents: 349_000, effective_date: companyToday,
      withheld_fee_cents: 0, withheld_freight_cents: 0, payment_method: 'pix' },
  })
  if (error) throw new Error('Venda sintética FIN-04: ' + error.message)

  const panel = '#cash-boxes'
  const month = companyToday.slice(0, 7)
  const cashSnapshot = async () => (await pgClient.query(
    'select id, entry_direction, amount_cents from public.cash_entries where company_id = $1 order by id', [companyId],
  )).rows
  const before = await cashSnapshot()
  await waitForText(cdp, 'Começar com 4% em janeiro de 2027')
  await clickButtonByText(cdp, 'Começar com 4% em janeiro de 2027', panel)
  const initial = await cdp.eval("Object.fromEntries(new FormData(document.querySelector('#cash-boxes form')))")
  if (initial.rate !== '4' || initial.month !== '2027-01') throw new Error('Atalho de percentual FIN-04 divergente')
  await clickButtonByText(cdp, 'Salvar percentual', panel)
  await waitForText(cdp, month < '2027-01' ? 'Em janeiro de 2027: 4%.' : 'Percentual do mês: 4%')
  await clickButtonByText(cdp, 'Alterar percentual', panel)
  await setInputValueBySelector(cdp, '#box-rate', '5')
  await setInputValueBySelector(cdp, '#box-month', month)
  await clickButtonByText(cdp, 'Salvar percentual', panel)
  await waitForSelector(cdp, panel + ' button:enabled')
  await waitForText(cdp, 'Percentual do mês: 5%')

  for (const width of [320, 768, 1280]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 })
    await clickButtonByText(cdp, 'Guardar o que falta', panel)
    const defaults = await cdp.eval("Object.fromEntries(new FormData(document.querySelector('#cash-boxes form')))")
    if (defaults.amount !== '174,50' || defaults.source !== 'free' || defaults.target !== 'tax_reserve') {
      throw new Error('Transferência sugerida FIN-04 divergente: ' + JSON.stringify(defaults))
    }
    await assertNoHorizontalOverflow(cdp, 'FIN-04 transferência ' + width, width === 320)
    await clickButtonByText(cdp, 'Confirmar movimento', panel)
    await waitForSelector(cdp, panel + ' li button:enabled')
    const active = panel + ' li:has(button)'
    await clickButtonByText(cdp, 'Desfazer', active)
    const reason = 'Estorno sintético FIN-04 ' + width
    await setInputValueBySelector(cdp, '#box-reason', reason)
    await assertNoHorizontalOverflow(cdp, 'FIN-04 estorno ' + width, width === 320)
    await clickButtonByText(cdp, 'Confirmar estorno', active)
    await waitForText(cdp, reason)
    await assertNoHorizontalOverflow(cdp, 'FIN-04 histórico ' + width, width === 320)
  }

  const { data, error: readError } = await authClient.rpc('query_cash_boxes', {
    p_company_id: companyId, p_month: month + '-01',
  })
  if (readError || data.period.received !== '349000' || data.period.saved !== '0' ||
      data.balances.tax_reserve !== '0' || data.missing !== '17450' || data.events.length !== 6) {
    throw new Error('Totais FIN-04 divergentes: ' + (readError?.message ?? JSON.stringify(data)))
  }
  if (JSON.stringify(await cashSnapshot()) !== JSON.stringify(before)) throw new Error('FIN-04 alterou o extrato')
}

async function verifyFiscalRevenue(cdp, companyToday) {
  const panel = '#fiscal-revenue'
  const year = Number(companyToday.slice(0, 4))
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true })
  await waitForSelector(cdp, panel + ' button:enabled')
  await clickButtonByText(cdp, 'MEI desde 01/01/2027', panel)
  const shortcutDate = await cdp.eval("document.querySelector('#fiscal-revenue [name=startsOn]').value")
  if (shortcutDate !== '2027-01-01') throw new Error('Data do atalho FIS-01 divergente')
  if (year <= 2027) {
    await clickButtonByText(cdp, 'Salvar configuração', panel)
    await waitForText(cdp, 'MEI desde 01/01/2027', 15000, panel + ' p')
    await clickButtonByText(cdp, 'Usar R$ 110.000', panel)
    const shortcutLimit = await cdp.eval("document.querySelector('#fiscal-revenue [name=limit]').value")
    if (shortcutLimit !== '110000,00') throw new Error('Valor do atalho FIS-01 divergente')
    if (year < 2027) {
      await clickButtonByText(cdp, 'Salvar configuração', panel)
      await waitForText(cdp, (110000).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
      for (let y = 2027; y > year; y--) {
        await clickButtonByText(cdp, 'Ano anterior', panel)
        await waitForSelector(cdp, panel + ' button:enabled')
      }
      await clickButtonByText(cdp, 'Cadastrar enquadramento', panel)
    } else {
      await clickButtonByText(cdp, 'Cancelar', panel)
    }
  }
  if (year !== 2027) {
    await setInputValueBySelector(cdp, panel + ' [name=startsOn]', year + '-01-01')
    await clickButtonByText(cdp, 'Salvar configuração', panel)
    await waitForText(cdp, 'MEI desde 01/01/' + year, 15000, panel + ' p')
  }

  for (const [width, amount] of [[320, 4800], [768, 4600], [1280, 4300]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 })
    await clickButtonByText(cdp, width === 320 ? 'Cadastrar limite' : 'Editar limite', panel)
    await setInputValueBySelector(cdp, panel + ' [name=limit]', String(amount))
    await assertNoHorizontalOverflow(cdp, 'FIS-01 formulário ' + width, width === 320)
    await clickButtonByText(cdp, 'Salvar configuração', panel)
    const percent = (Math.floor(349000 * 10000 / (amount * 100)) / 100).toLocaleString('pt-BR')
    await waitForText(cdp, percent + '% do limite usado')
    await cdp.eval("document.querySelector('#fiscal-revenue summary').click()")
    await waitForSelector(cdp, panel + ' details[open] dd')
    await assertNoHorizontalOverflow(cdp, 'FIS-01 mês a mês ' + width, width === 320)
    await clickButtonByText(cdp, 'Início')
    const notice = 'a[href="#fiscal-revenue"]'
    await waitForSelector(cdp, notice)
    await waitForText(cdp, 'Limite do MEI: ' + percent + '% usado.')
    await assertNoHorizontalOverflow(cdp, 'FIS-01 aviso do Início ' + width, width === 320)
    await cdp.eval(`document.querySelector(${JSON.stringify(notice)}).click()`)
    await waitForSelector(cdp, panel + ' button:enabled')
    if (await cdp.eval('document.activeElement.id') !== 'fiscal-title') {
      throw new Error('O aviso do Início não levou o foco ao limite do regime em ' + width)
    }
  }
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-fin01-${runId}@exemplo.invalid`
  const password = `Sintetica!E2E#${runId}`
  const companyName = `Loja E2E FIN-01 ${runId}`

  const provisioned = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email,
    password,
    companyName,
    timezone: 'America/Sao_Paulo',
  })

  const companyId = provisioned.company.id
  const userId = provisioned.userId

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-fin01-real-e2e-'))

  try {
    // 1. Semeia 1 aquisição base com 1 unidade física (via RPC real autenticado) + 101 custos diretos EST-03 no Postgres
    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data de negócio da empresa no PostgreSQL.')

    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    const { data: baseAcq, error: baseAcqErr } = await authClient.rpc(
      'create_acquisition_with_items',
      {
        p_company_id: companyId,
        p_idempotency_key: `e2e-base-acq-${runId}`,
        p_acquisition_type: 'single_item',
        p_title: 'Base EST-03 E2E 101',
        p_competence_date: companyToday,
        p_contracted_amount_cents: 60000,
        p_allocation_mode: 'manual',
        p_notes: null,
        p_items: [
          {
            category: 'GPU',
            title: 'RTX 3070 Bancada E2E',
            condition: 'used',
            allocated_cost_cents: 60000,
          },
        ],
      },
    )
    const baseAcqRow = Array.isArray(baseAcq) ? baseAcq[0] : baseAcq
    const baseAcqId = baseAcqRow?.response_payload?.acquisition_id ?? baseAcqRow?.acquisition_id
    if (baseAcqErr || !baseAcqId) {
      throw new Error(
        `Falha ao semear aquisição base: ${baseAcqErr?.message ?? JSON.stringify(baseAcq)}`,
      )
    }

    const itemRes = await pgClient.query(
      `select id, sku from public.inventory_items where company_id = $1 and origin_acquisition_id = $2 limit 1`,
      [companyId, baseAcqId],
    )
    const baseItemId = itemRes.rows[0]?.id
    if (!baseItemId) throw new Error('Unidade base não encontrada após create_acquisition_with_items.')

    const oldestDesc = `Custo Mais Antigo E2E 101`
    const seededRes = await pgClient.query(
      `
        with inserted_events as (
          insert into public.inventory_item_events (
            company_id, item_id, acquisition_id, event_type, previous_status, new_status,
            business_date, actor_user_id, actor_source, summary, details
          )
          select
            $1::uuid,
            $2::uuid,
            $3::uuid,
            'maintenance_completed',
            'available',
            'available',
            case when gs = 1 then ($6::date - interval '400 days')::date else ($6::date - ((102 - gs) || ' days')::interval)::date end,
            $4::uuid,
            'user',
            case when gs = 1 then $5 else 'Manutenção sintética #' || lpad(gs::text, 3, '0') end,
            jsonb_build_object('kind', 'maintenance_complete', 'seq', gs)
          from generate_series(1, 101) as gs
          returning id, business_date, summary
        )
        insert into public.item_cost_entries (
          company_id, item_id, source_event_id, cost_origin, currency_code, amount_cents,
          business_date, description, actor_user_id, actor_source
        )
        select
          $1::uuid,
          $2::uuid,
          e.id,
          'pre_sale_maintenance',
          'BRL',
          5000,
          e.business_date,
          e.summary,
          $4::uuid,
          'user'
        from inserted_events e
        returning id, description
      `,
      [companyId, baseItemId, baseAcqId, userId, oldestDesc, companyToday],
    )
    if (seededRes.rows.length !== 101) {
      throw new Error(`Esperava 101 custos diretos semeados, obteve ${seededRes.rows.length}`)
    }
    const oldestCostEntryId = seededRes.rows.find((r) => r.description === oldestDesc)?.id
    if (!oldestCostEntryId) throw new Error('ID do 101º custo mais antigo não encontrado.')

    // 2. Inicia o App real (Vite) apontando para o Supabase efêmero real
    viteProc = spawn(
      process.execPath,
      [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'],
      {
        cwd: REPO_DIR,
        env: {
          ...process.env,
          VITE_SUPABASE_URL: supabaseUrl,
          VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
          VITE_APP_NAME: 'Lote a Lote',
        },
        stdio: 'pipe',
      },
    )

    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    // 3. Inicia Chromium headless via CDP
    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${chromeProfileDir}`,
        'about:blank',
      ],
      { stdio: 'pipe' },
    )

    await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/version`, 60_000)
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    const pageTarget = targets.find((t) => t.type === 'page')
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Alvo de página CDP não encontrado.')
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })

    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Sao_Paulo' })

    // Viewport estreito 320x700 desde o início
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 700,
      deviceScaleFactor: 1,
      mobile: true,
    })

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })
    await waitForSelector(cdp, '#login-email')

    // 4. Login real no App contra o Supabase Auth efêmero
    await setInputValueBySelector(cdp, '#login-email', email)
    await setInputValueBySelector(cdp, '#login-senha', password)
    await clickButtonByText(cdp, 'Entrar')
    await waitForText(cdp, companyName)

    const navMetrics320 = await assertNoHorizontalOverflow(cdp, 'Início 320px', true)

    // 5. P1.1 — Compra à vista no App real + falha de sessionStorage bloqueia envio (0 efeitos no banco) e recuperação preserva chave
    await clickButtonByText(cdp, 'Mais', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Aquisições', '#mobile-more[open]')
    await waitForText(cdp, 'Base EST-03 E2E 101')
    await clickButtonByText(cdp, 'Nova aquisição', 'main')
    await waitForText(cdp, 'Nova aquisição — Dados da compra')

    const cashPurchaseTitle = `Compra À Vista E2E P1.1 ${runId}`
    await setInputValueBySelector(cdp, '#acq-title', cashPurchaseTitle)
    await setInputValueBySelector(cdp, '#acq-amount', '1000,00')
    await setInputValueBySelector(cdp, '#acq-freight', '50,00')
    await setInputValueBySelector(cdp, '#acq-supplier-pay-mode', 'paid_now')
    await clickButtonByText(cdp, 'Continuar para unidades')
    await waitForText(cdp, 'Unidades físicas e alocação do custo')

    await setInputValueBySelector(cdp, 'input[id^="unit-title-"]', 'RTX 4070 E2E P1.1')
    await setInputValueBySelector(cdp, 'input[id^="unit-category-"]', 'GPU')
    await clickButtonByText(cdp, 'Revisar antes de confirmar')
    await waitForText(cdp, 'Revisão financeira e saídas efetivas no caixa')
    await assertNoHorizontalOverflow(cdp, 'Wizard compra revisão 320px', true)

    // Simula indisponibilidade do sessionStorage antes de confirmar
    await cdp.eval(`(() => {
      window.__hmOrigSetItem = Storage.prototype.setItem;
      window.__hmAttemptedKeys = [];
      Storage.prototype.setItem = function(key, val) {
        if (String(key).startsWith('hm:est01:pending-command:')) {
          try {
            const parsed = JSON.parse(String(val));
            if (parsed && parsed.idempotencyKey) window.__hmAttemptedKeys.push(parsed.idempotencyKey);
          } catch {}
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        }
        return window.__hmOrigSetItem.call(this, key, val);
      };
    })()`)

    await clickButtonByText(cdp, 'Confirmar aquisição')
    await waitForText(
      cdp,
      'Não foi possível salvar o marcador de segurança na sessão do navegador',
    )

    // Prova no Postgres real: 0 aquisições com este título, 0 obrigações, 0 saídas de caixa
    const blockedDbCheck = await pgClient.query(
      `
        select
          (select count(*)::int from public.acquisitions where company_id = $1 and title = $2) as acq_count,
          (select count(*)::int from public.financial_obligations where company_id = $1) as ob_count,
          (select count(*)::int from public.cash_entries where company_id = $1) as cash_count
      `,
      [companyId, cashPurchaseTitle],
    )
    const blockedCounts = blockedDbCheck.rows[0]
    if (
      blockedCounts.acq_count !== 0 ||
      blockedCounts.ob_count !== 0 ||
      blockedCounts.cash_count !== 0
    ) {
      throw new Error(
        `P1.1 falhou: houve efeito no banco mesmo com falha de sessionStorage: ${JSON.stringify(blockedCounts)}`,
      )
    }

    const attemptedKey = await cdp.eval(`window.__hmAttemptedKeys[0] || null`)
    if (!attemptedKey || !String(attemptedKey).startsWith('est01-acq-')) {
      throw new Error(`Chave de idempotência esperada não capturada antes da falha: ${attemptedKey}`)
    }

    // Restabelece sessionStorage e retoma com a mesma chave preservada
    await cdp.eval(`(() => {
      if (window.__hmOrigSetItem) {
        Storage.prototype.setItem = window.__hmOrigSetItem;
      }
    })()`)

    await clickButtonByText(cdp, 'Tentar confirmar novamente')
    await waitForText(cdp, 'Aquisição confirmada com 1 unidade física')

    const committedDbCheck = await pgClient.query(
      `
        select
          a.contracted_amount_cents,
          a.direct_freight_cents,
          a.freight_mode,
          (select count(*)::int from public.financial_obligations fo where fo.origin_acquisition_id = a.id and fo.status = 'paid' and fo.paid_amount_cents = 105000) as paid_ob_count,
          (select count(*)::int from public.cash_entries ce where ce.origin_acquisition_id = a.id and ce.amount_cents = 105000) as cash_count,
          (select count(*)::int from internal.command_executions ex where ex.company_id = $1 and ex.idempotency_key = $3 and ex.status = 'completed') as exec_count
        from public.acquisitions a
        where a.company_id = $1 and a.title = $2
      `,
      [companyId, cashPurchaseTitle, attemptedKey],
    )
    const committed = committedDbCheck.rows[0]
    if (
      !committed ||
      Number(committed.contracted_amount_cents) !== 100000 ||
      Number(committed.direct_freight_cents) !== 5000 ||
      committed.freight_mode !== 'additional' ||
      committed.paid_ob_count !== 1 ||
      committed.cash_count !== 1 ||
      committed.exec_count !== 1
    ) {
      throw new Error(
        `P1.1 pós-recuperação diverge no Postgres real: ${JSON.stringify(committed)}`,
      )
    }

    // 6. P1.2 — 101 custos diretos elegíveis no Financeiro em 320px, paginação até o 101º mais antigo, liquidação e atualização da lista
    await clickButtonByText(cdp, 'Mais', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Financeiro', '#mobile-more[open]')
    await waitForText(cdp, 'Custos de peças sem obrigação vinculada (101)')
    await waitForText(cdp, 'Mostrando 1–25 de 101 custos diretos elegíveis · página 1 de 5.')
    const finPage1Metrics = await assertNoHorizontalOverflow(cdp, 'Financeiro pág 1 (320px)', true)

    const oldestOnPage1 = await cdp.eval(
      `document.body.innerText.includes(${JSON.stringify(oldestDesc)})`,
    )
    if (oldestOnPage1) {
      throw new Error('P1.2: o 101º custo mais antigo não deveria aparecer na página 1.')
    }

    await clickButtonByText(cdp, 'Mais antigos')
    await waitForText(cdp, oldestDesc)
    await waitForText(cdp, 'Mostrando 101–101 de 101 custos diretos elegíveis · página 5 de 5.')
    await assertNoHorizontalOverflow(cdp, 'Financeiro pág 5 (320px)', true)

    await clickButtonByText(cdp, 'Vincular / pagar')
    await waitForText(cdp, 'Revisar vínculo de custo direto')
    await clickButtonByText(cdp, 'Revisar vínculo de custo direto')
    await waitForText(cdp, 'Revisão antes de confirmar')
    await assertNoHorizontalOverflow(cdp, 'Financeiro revisão custo antigo (320px)', true)
    await clickButtonByText(cdp, 'Confirmar vínculo de custo direto')

    // Lista atualiza para 100 e recua automaticamente da página 5 vazia para a página 4 de 4
    await waitForText(cdp, 'Custos de peças sem obrigação vinculada (100)')
    await waitForText(cdp, 'Mostrando 76–100 de 100 custos diretos elegíveis · página 4 de 4.')
    const oldestStillVisible = await cdp.eval(
      `(document.querySelector('section[aria-labelledby="titulo-custos-sem-obrigacao"]')?.innerText || '').includes(${JSON.stringify(oldestDesc)})`,
    )
    if (oldestStillVisible) {
      throw new Error('P1.2: o 101º custo liquidado ainda apareceu na lista elegível.')
    }
    // Confirma também que a obrigação/saída recém-liquidada aparece nas listas financeiras
    const settledInMainLists = await cdp.eval(
      `document.body.innerText.includes(${JSON.stringify(oldestDesc)})`,
    )
    if (!settledInMainLists) {
      throw new Error('P1.2: a obrigação liquidada do 101º custo não apareceu no painel financeiro.')
    }

    // Busca no servidor encontra item específico em qualquer página
    const costFilter = '[aria-label="Buscar custos diretos sem obrigação"]'
    await setInputValueBySelector(cdp, costFilter + ' input[type="search"]', '#002')
    await clickButtonByText(cdp, 'Filtros', costFilter)
    await clickButtonByText(cdp, 'Aplicar busca e filtros', costFilter)
    await waitForText(cdp, 'Manutenção sintética #002')
    await assertNoHorizontalOverflow(cdp, 'Financeiro busca custo direto (320px)', true)

    // Valida no Postgres real que o 101º custo antigo foi liquidado com obrigação + caixa exatos
    const oldestDbCheck = await pgClient.query(
      `
        select
          fo.status,
          fo.original_amount_cents,
          fo.paid_amount_cents,
          (fo.original_amount_cents - fo.paid_amount_cents) as remaining_amount_cents,
          (select count(*)::int from public.cash_entries ce where ce.obligation_id = fo.id and ce.amount_cents = 5000) as cash_count
        from public.financial_obligations fo
        where fo.company_id = $1 and fo.origin_cost_entry_id = $2
      `,
      [companyId, oldestCostEntryId],
    )
    if (oldestDbCheck.rows.length !== 1) {
      throw new Error(
        `P1.2: esperava 1 obrigação vinculada ao 101º custo, encontrou ${oldestDbCheck.rows.length}`,
      )
    }
    const oldestOb = oldestDbCheck.rows[0]
    if (
      oldestOb.status !== 'paid' ||
      Number(oldestOb.original_amount_cents) !== 5000 ||
      Number(oldestOb.paid_amount_cents) !== 5000 ||
      Number(oldestOb.remaining_amount_cents) !== 0 ||
      oldestOb.cash_count !== 1
    ) {
      throw new Error(`P1.2: estado da obrigação no Postgres diverge: ${JSON.stringify(oldestOb)}`)
    }

    // FIN-02. O extrato e os totais devem acompanhar o estorno sem apagar o original.
    async function checkTransferTargets() {
      const small = await cdp.eval(`Array.from(document.querySelectorAll(
        '#owner-transfers button, #owner-transfers input, form[aria-labelledby="owner-form-title"] :is(button,input,select,textarea)'
      )).filter(el => {
        const rect = el.getBoundingClientRect()
        return rect.width < 44 || rect.height < 44
      }).map(el => el.id || el.textContent)`)
      if (small.length) throw new Error('FIN-02: alvos menores que 44px: ' + small.join(', '))
    }
    for (const [kind, amount, note] of [
      ['withdrawal', '999999999999,99', 'W'.repeat(500)],
      ['contribution', '500,00', 'Aporte sintético'],
    ]) {
      await clickButtonByText(cdp, 'Retirada ou aporte')
      await waitForSelector(cdp, '#owner-amount')
      await setInputValueBySelector(cdp, '#owner-kind', kind)
      await setInputValueBySelector(cdp, '#owner-amount', amount)
      await setInputValueBySelector(cdp, '#owner-method', 'pix')
      await setInputValueBySelector(cdp, '#owner-note', note)
      await assertNoHorizontalOverflow(cdp, 'FIN-02 formulário a 320px', true)
      await checkTransferTargets()
      await clickButtonByText(cdp, 'Confirmar movimento')
      await waitForText(cdp, note)
      await assertNoHorizontalOverflow(cdp, 'FIN-02 histórico a 320px', true)
    }
    await clickButtonByText(cdp, 'Desfazer', '#owner-transfers li:last-child')
    await waitForSelector(cdp, '#owner-reason')
    await setInputValueBySelector(cdp, '#owner-reason', 'Correção sintética')
    await assertNoHorizontalOverflow(cdp, 'FIN-02 confirmação a 320px', true)
    await checkTransferTargets()
    await clickButtonByText(cdp, 'Confirmar estorno', '#owner-transfers')
    await waitForText(cdp, 'Motivo: Correção sintética')
    const totals = await cdp.eval(`Array.from(document.querySelectorAll('#owner-transfers dd'), el => el.textContent)`)
    if (totals.length !== 2 || totals[0].replace(/\s/g, '') !== 'R$0,00' || totals[1].replace(/\s/g, '') !== 'R$500,00') {
      throw new Error(`FIN-02: totais divergentes após estorno: ${JSON.stringify(totals)}`)
    }
    for (const width of [320, 390, 1024, 1280]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 768 })
      await assertNoHorizontalOverflow(cdp, 'FIN-02 histórico e estorno a ' + width + 'px')
      await checkTransferTargets()
    }

    await verifyRecurringExpenses(cdp)
    await verifyCashBoxes(cdp, authClient, pgClient, { companyId, companyToday, runId })
    await verifyFiscalRevenue(cdp, companyToday)

    // Verificação complementar em desktop 1280x800
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    const desktopMetrics = await assertNoHorizontalOverflow(cdp, 'Financeiro desktop 1280px', false)

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E real: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          status: 'FIN01_REAL_APP_SUPABASE_E2E_OK',
          p1_1_storage_blocked_db_counts: blockedCounts,
          p1_1_recovered_same_key_verified: true,
          p1_2_oldest_101st_settled_and_clamped_to_page_4_of_4: true,
          fin04_viewports: [320, 768, 1280],
          fis01_viewports: [320, 768, 1280],
          nav320: navMetrics320,
          finance320: finPage1Metrics,
          desktop1280: desktopMetrics,
        },
        null,
        2,
      ),
    )
  } finally {
    try {
      ws?.close()
    } catch {
      // ignore
    }
    if (chromeProc) chromeProc.kill('SIGKILL')
    if (viteProc) viteProc.kill('SIGKILL')
    await pgClient.end().catch(() => undefined)
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err))
  process.exitCode = 1
})
