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
const APP_PORT = 4185
const CDP_PORT = 9235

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
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  for (const cmd of [
    'google-chrome',
    'google-chrome-stable',
    'chromium-browser',
    'chromium',
    'chrome',
    'msedge',
  ]) {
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

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const yyyy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.errors = []
    this.allowSimulatedNetworkErrors = false
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message))
        else res(msg.result)
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method)
        if (handlers) {
          for (const handler of handlers) {
            void handler(msg.params)
          }
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params?.exceptionDetails
          this.errors.push(`${d?.text ?? 'Runtime exception'}: ${d?.exception?.description ?? ''}`)
        } else if (msg.method === 'Log.entryAdded') {
          const entry = msg.params?.entry
          const isSimulated =
            this.allowSimulatedNetworkErrors &&
            /ERR_CONNECTION_RESET|Failed to load resource/i.test(entry?.text ?? '')
          if (
            entry?.level === 'error' &&
            !isSimulated &&
            !(entry.url ?? '').endsWith('/favicon.ico')
          ) {
            this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
          }
        }
      }
    })
  }

  on(method, handler) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set())
    }
    this.listeners.get(method).add(handler)
    return () => {
      this.listeners.get(method)?.delete(handler)
    }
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
      if (res.ok) return res
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timeout aguardando ${url}`)
}

async function waitForText(cdp, text, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const found = await cdp.eval(
      `Boolean(document.body && (document.body.innerText || '').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)}))`,
    )
    if (found) return
    await new Promise((r) => setTimeout(r, 140))
  }
  const snippet = await cdp.eval(
    `(() => { const t = document.body?.innerText ?? ''; return t.slice(0, 600) + ' [...] ' + t.slice(-1800) })()`,
  )
  throw new Error(`Texto não encontrado dentro de ${timeoutMs}ms: "${text}"\nTela:\n${snippet}`)
}

async function clickButtonByText(cdp, textOrAria, scopeSelector = 'body', exact = false) {
  const clicked = await cdp.eval(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
    const target = ${JSON.stringify(textOrAria)};
    const exactMode = ${JSON.stringify(exact)};
    const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => {
      if (b.disabled) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const match = buttons.find((b) => {
      const label = (b.getAttribute('aria-label') || '').trim();
      const text = (b.innerText || '').trim().replace(/\\s+/g, ' ');
      if (exactMode) return text === target || label === target;
      return text === target || label === target || text.includes(target) || label.includes(target);
    });
    if (!match) return false;
    match.scrollIntoView({ block: 'center', inline: 'center' });
    match.click();
    return true;
  })()`)
  if (!clicked) {
    const available = await cdp.eval(
      `Array.from((document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body).querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`,
    )
    throw new Error(
      `Botão não encontrado ou desabilitado em "${scopeSelector}": "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1200)}`,
    )
  }
}

async function setInputByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const label = labels.find((l) => (l.innerText || '').trim().includes(${JSON.stringify(labelText)}));
    if (!label) return false;
    const forId = label.getAttribute('for');
    const el = forId ? document.getElementById(forId) : label.querySelector('input, textarea, select');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Campo com rótulo "${labelText}" não encontrado para preenchimento.`)
  }
}

async function clickRadioByLabel(cdp, labelText) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const label = labels.find((l) => (l.textContent || '').replace(/\\s+/g, ' ').trim().includes(${JSON.stringify(labelText)}));
    if (!label) return false;
    const input = label.querySelector('input[type="radio"]');
    if (!input) return false;
    input.scrollIntoView({ block: 'center', inline: 'center' });
    input.click();
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Radio com rótulo "${labelText}" não encontrado.`)
  }
}

async function setCheckboxByLabel(cdp, labelText, checked) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const label = labels.find((l) => (l.innerText || '').trim().includes(${JSON.stringify(labelText)}));
    if (!label) return false;
    const forId = label.getAttribute('for');
    const input = forId ? document.getElementById(forId) : label.querySelector('input[type="checkbox"]');
    if (!input) return false;
    if (Boolean(input.checked) !== ${JSON.stringify(checked)}) {
      input.scrollIntoView({ block: 'center', inline: 'center' });
      input.click();
    }
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Checkbox com rótulo "${labelText}" não encontrado.`)
  }
}

async function setInputValueBySelector(cdp, selector, value) {
  const ok = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Elemento "${selector}" não encontrado para preenchimento.`)
  }
}

async function assertViewportLayout(cdp, contextLabel, checkMobileNav) {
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


async function waitForEnabledButton(cdp, text, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const ready = await cdp.eval(`Array.from(document.querySelectorAll('button')).some((b) => {
      if (b.disabled) return false
      const r = b.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return false
      const label = (b.getAttribute('aria-label') || '').trim()
      const t = (b.innerText || '').trim().replace(/\\s+/g, ' ')
      return t.includes(${JSON.stringify(text)}) || label.includes(${JSON.stringify(text)})
    })`)
    if (ready) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Botão visível e habilitado não apareceu em ${timeoutMs}ms: "${text}"`)
}

async function reloadPage(cdp) {
  const reloaded = new Promise((resolveReload, rejectReload) => {
    const timer = setTimeout(() => {
      offLoad()
      rejectReload(new Error('Timeout aguardando Page.loadEventFired após Page.reload.'))
    }, 15_000)
    const offLoad = cdp.on('Page.loadEventFired', () => {
      clearTimeout(timer)
      offLoad()
      resolveReload()
    })
  })
  await cdp.send('Page.reload', { ignoreCache: false })
  await reloaded
}

/** Perde a resposta da primeira chamada RPC `rpcName` depois do commit e executa a ação que a dispara. */
async function withLostResponse(cdp, rpcName, action) {
  cdp.allowSimulatedNetworkErrors = true
  let intercepted = false
  const off = cdp.on('Fetch.requestPaused', async (params) => {
    try {
      if (params.request?.method === 'POST' && !intercepted) {
        intercepted = true
        await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionReset' })
        return
      }
      await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
    } catch {
      // requisição já encerrada
    }
  })
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: `*/rest/v1/rpc/${rpcName}*`, requestStage: 'Response' }],
  })
  try {
    await action()
    await waitForText(cdp, 'Confirmação pendente')
  } finally {
    await cdp.send('Fetch.disable')
    off()
    cdp.allowSimulatedNetworkErrors = false
  }
  if (!intercepted) throw new Error(`Interceptação CDP não capturou o POST de ${rpcName}.`)
}

async function selectFirstRealOption(cdp, labelText) {
  const value = await cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').includes(${JSON.stringify(labelText)}))
    const el = label ? document.getElementById(label.getAttribute('for')) : null
    if (!el) return null
    const opt = Array.from(el.options).find((o) => o.value !== '')
    return opt ? opt.value : null
  })()`)
  if (!value) throw new Error(`Campo "${labelText}" sem opção real.`)
  await setInputByLabel(cdp, labelText, value)
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-neg04-${runId}@exemplo.invalid`
  const password = `Sintetica!NEG04#${runId}`
  const companyName = `Loja E2E NEG-04 ${runId}`

  const provisioned = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email,
    password,
    companyName,
    timezone: 'America/Sao_Paulo',
  })

  const companyId = provisioned.company.id
  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-neg04-real-e2e-'))

  try {
    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const today = todayRes.rows[0]?.today
    if (!today) throw new Error('Falha ao obter data da empresa no PostgreSQL.')
    const entryDate = addDaysIso(today, -25)
    const saleDate = addDaysIso(today, -20)
    const returnDate = addDaysIso(today, -9)
    const evalDate = addDaysIso(today, -8)
    const cancelDate = addDaysIso(today, -7)
    const refundDate1 = addDaysIso(today, -6)
    const refundDate2 = addDaysIso(today, -5)
    const recoveryDate = addDaysIso(today, -4)
    const secondReturnDate = addDaysIso(today, -3)
    const resaleDate = addDaysIso(today, -2)
    const disposalDate = addDaysIso(today, -1)
    const rangeFrom = addDaysIso(today, -30)

    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    // 1) Semeadura: kit de 2 unidades (GPU R$ 700 + fonte R$ 450) disponíveis.
    const { data: acqData, error: acqErr } = await authClient.rpc('create_acquisition_with_items', {
      p_company_id: companyId,
      p_idempotency_key: `neg04-e2e-acq-${runId}`,
      p_acquisition_type: 'lot',
      p_title: 'Lote kit NEG-04 E2E',
      p_competence_date: entryDate,
      p_contracted_amount_cents: 115000,
      p_allocation_mode: 'manual',
      p_notes: null,
      p_items: [
        { category: 'GPU', title: 'RTX 4070 Kit NEG04', condition: 'used', allocated_cost_cents: 70000, listed_price_cents: 120000 },
        { category: 'Fonte', title: 'Fonte 750W Kit NEG04', condition: 'used', allocated_cost_cents: 45000, listed_price_cents: 80000 },
      ],
    })
    if (acqErr) throw new Error(`Falha ao semear aquisição: ${acqErr.message}`)
    const acqRow = Array.isArray(acqData) ? acqData[0] : acqData
    const created = acqRow.response_payload.items
    const gpu = created.find((i) => i.title === 'RTX 4070 Kit NEG04')
    const psu = created.find((i) => i.title === 'Fonte 750W Kit NEG04')
    for (const [index, item] of [gpu, psu].entries()) {
      const { error: techErr } = await authClient.rpc('record_inventory_item_technical_event', {
        p_company_id: companyId,
        p_idempotency_key: `neg04-e2e-tech-${index}-${runId}`,
        p_item_id: item.id,
        p_expected_version: 1,
        p_record_kind: 'inspection',
        p_business_date: addDaysIso(today, -24),
        p_summary: `Triagem ${item.title}`,
        p_target_status: 'available',
        p_direct_cost_cents: null,
        p_cost_description: null,
      })
      if (techErr) throw new Error(`Falha ao disponibilizar ${item.title}: ${techErr.message}`)
    }

    async function itemState(itemId) {
      const r = await pgClient.query(
        `select operational_status, version, current_cycle_number from public.inventory_items where id = $1`,
        [itemId],
      )
      return r.rows[0]
    }

    // Venda original do kit: R$ 2.000 (GPU 1.200 + fonte 800), recebimento bruto R$ 1.000 com taxa R$ 50 retida.
    const gpuState = await itemState(gpu.id)
    const psuState = await itemState(psu.id)
    const { data: saleData, error: saleErr } = await authClient.rpc('confirm_sale', {
      p_company_id: companyId,
      p_idempotency_key: `neg04-e2e-sale-a-${runId}`,
      p_origin_kind: 'direct',
      p_delivery_date: saleDate,
      p_items: [
        { item_id: gpu.id, expected_version: gpuState.version, gross_amount_cents: 120000, discount_amount_cents: null, fee_amount_cents: null, seller_freight_amount_cents: null },
        { item_id: psu.id, expected_version: psuState.version, gross_amount_cents: 80000, discount_amount_cents: null, fee_amount_cents: null, seller_freight_amount_cents: null },
      ],
      p_discount_amount_cents: 0,
      p_fee_amount_cents: 5000,
      p_fee_counterparty_name: 'Gateway E2E NEG-04',
      p_fee_due_date: null,
      p_seller_freight_amount_cents: 0,
      p_seller_freight_counterparty_name: null,
      p_seller_freight_due_date: null,
      p_customer_name: 'Cliente E2E NEG-04 Kit',
      p_customer_contact: null,
      p_sales_channel: null,
      p_sales_channel_note: null,
      p_notes: null,
      p_reservation_id: null,
      p_expected_reservation_version: null,
      p_expected_net_deposit_cents: null,
      p_installments: null,
      p_initial_receipt: {
        gross_amount_cents: 100000,
        effective_date: saleDate,
        withheld_fee_cents: 5000,
        withheld_freight_cents: 0,
        payment_method: 'pix',
        installment_sequence: null,
        notes: null,
      },
      p_initial_charge_settlements: null,
    })
    if (saleErr) throw new Error(`Falha ao semear a venda original: ${saleErr.message}`)
    const saleRow = Array.isArray(saleData) ? saleData[0] : saleData
    const saleId = saleRow.response_payload.sale_id
    if (!saleId) throw new Error(`Venda semeada sem id: ${JSON.stringify(saleRow.response_payload).slice(0, 300)}`)

    async function cashSummary() {
      const r = await pgClient.query(
        `select entry_origin, entry_direction, amount_cents::text as amount, to_char(effective_date,'YYYY-MM-DD') as day
           from public.cash_entries where company_id = $1 order by effective_date, entry_origin, amount_cents`,
        [companyId],
      )
      return r.rows.map((row) => `${row.day}|${row.entry_origin}|${row.entry_direction}|${row.amount}`)
    }
    async function counts() {
      const r = await pgClient.query(
        `select
           (select count(*)::int from public.sale_adjustments where company_id = $1) as adjustments,
           (select count(*)::int from public.sale_refunds where company_id = $1) as refunds,
           (select count(*)::int from public.sale_charge_recoveries where company_id = $1) as recoveries,
           (select count(*)::int from public.inventory_item_disposals where company_id = $1) as disposals,
           (select count(*)::int from public.cash_entries where company_id = $1) as cash_entries`,
        [companyId],
      )
      return r.rows[0]
    }

    const baseCash = await cashSummary()
    if (baseCash.length !== 1 || !baseCash[0].includes('sale_receipt|inflow|95000')) {
      throw new Error(`Caixa inicial inesperado: ${JSON.stringify(baseCash)}`)
    }

    // 2) Servidor Vite + Chromium headless.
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
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${chromeProfileDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const pagesRes = await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)
    const pages = await pagesRes.json()
    const target = pages.find((p) => p.type === 'page') ?? pages[0]
    if (!target?.webSocketDebuggerUrl) throw new Error('Alvo CDP do Chromium não encontrado.')

    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolveOpen, rejectOpen) => {
      ws.addEventListener('open', resolveOpen, { once: true })
      ws.addEventListener('error', rejectOpen, { once: true })
    })
    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    const NAV_MAIN = 'nav[aria-label="Navegação principal"]'
    const NAV_BOTTOM = 'nav[aria-label="Navegação inferior"]'

    // === A. Login (390px) e devolução parcial do kit: só a GPU volta ===
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })
    await waitForText(cdp, 'Entrar no Lote a Lote')
    await setInputValueBySelector(cdp, 'input[type="email"]', email)
    await setInputValueBySelector(cdp, 'input[type="password"]', password)
    await clickButtonByText(cdp, 'Entrar')
    await waitForText(cdp, companyName)
    const mobileNav = await assertViewportLayout(cdp, 'Início (390px)', true)

    await clickButtonByText(cdp, 'Vendas', NAV_BOTTOM)
    await waitForText(cdp, 'Cliente E2E NEG-04 Kit')
    await clickButtonByText(cdp, 'Abrir venda: Cliente E2E NEG-04 Kit', 'table[aria-label="Vendas"]')
    await waitForText(cdp, 'Devolução e estorno')
    await cdp.eval('document.getElementById("ajustes-pos-venda-titulo")?.closest("details")?.setAttribute("open", "")')
    await waitForText(cdp, 'Ajustes pós-venda')
    await setCheckboxByLabel(cdp, 'RTX 4070 Kit NEG04', true)
    await waitForEnabledButton(cdp, 'Continuar com a devolução')
    await clickButtonByText(cdp, 'Continuar com a devolução')
    await waitForText(cdp, 'Datas e valores do ajuste')
    await setInputByLabel(cdp, 'Data efetiva do ajuste', returnDate)
    await setInputByLabel(cdp, 'Contra-receita · RTX 4070 Kit NEG04', '600,00')
    await setInputByLabel(cdp, 'Motivo do ajuste', 'Cliente devolveu só a placa de vídeo')
    await clickButtonByText(cdp, 'Revisar efeitos')
    await waitForText(cdp, 'Revisão do ajuste')
    await assertViewportLayout(cdp, 'Revisão do ajuste (390px)', true)
    await clickButtonByText(cdp, 'Confirmar devolução e ajuste')
    await waitForText(cdp, 'Devolução física com ajuste gerencial confirmado')

    const afterReturn = await pgClient.query(
      `select
         (select operational_status from public.inventory_items where id = $1) as gpu_status,
         (select operational_status from public.inventory_items where id = $2) as psu_status,
         (select current_cycle_number from public.inventory_items where id = $1) as gpu_cycle,
         (select returned_item_count from public.sales where id = $3) as returned_count,
         (select to_char(effective_date,'YYYY-MM-DD') from public.sale_adjustments where sale_id = $3) as adj_date,
         (select revenue_adjustment_cents::text from public.sale_adjustments where sale_id = $3) as adj_total`,
      [gpu.id, psu.id, saleId],
    )
    const ar = afterReturn.rows[0]
    if (ar.gpu_status !== 'returned_for_inspection' || ar.psu_status !== 'sold' || ar.returned_count !== 1 || ar.gpu_cycle !== 2 || ar.adj_date !== returnDate || ar.adj_total !== '60000') {
      throw new Error(`Estado inesperado após devolução parcial do kit: ${JSON.stringify(ar)}`)
    }
    if ((await cashSummary()).length !== 1) throw new Error('A devolução física criou caixa indevido.')

    // === B. Avaliação aprovada e revenda no novo ciclo (semeadas por RPC; a leitura é conferida na tela) ===
    const gpuReturned = await itemState(gpu.id)
    const { error: evalErr } = await authClient.rpc('record_inventory_item_technical_event', {
      p_company_id: companyId,
      p_idempotency_key: `neg04-e2e-eval-${runId}`,
      p_item_id: gpu.id,
      p_expected_version: gpuReturned.version,
      p_record_kind: 'inspection',
      p_business_date: evalDate,
      p_summary: 'Avaliação pós-devolução aprovada',
      p_target_status: 'available',
      p_direct_cost_cents: null,
      p_cost_description: null,
      p_details: { inspection_result: 'approved' },
    })
    if (evalErr) throw new Error(`Falha na avaliação aprovada: ${evalErr.message}`)
    const gpuAvailable = await itemState(gpu.id)
    if (gpuAvailable.operational_status !== 'available' || gpuAvailable.current_cycle_number !== 2) {
      throw new Error(`GPU deveria estar disponível no ciclo 2: ${JSON.stringify(gpuAvailable)}`)
    }
    const { data: resaleData, error: resaleErr } = await authClient.rpc('confirm_sale', {
      p_company_id: companyId,
      p_idempotency_key: `neg04-e2e-sale-b-${runId}`,
      p_origin_kind: 'direct',
      p_delivery_date: resaleDate,
      p_items: [
        { item_id: gpu.id, expected_version: gpuAvailable.version, gross_amount_cents: 90000, discount_amount_cents: null, fee_amount_cents: null, seller_freight_amount_cents: null },
      ],
      p_discount_amount_cents: 0,
      p_fee_amount_cents: 0,
      p_fee_counterparty_name: null,
      p_fee_due_date: null,
      p_seller_freight_amount_cents: 0,
      p_seller_freight_counterparty_name: null,
      p_seller_freight_due_date: null,
      p_customer_name: 'Cliente E2E NEG-04 Revenda',
      p_customer_contact: null,
      p_sales_channel: null,
      p_sales_channel_note: null,
      p_notes: null,
      p_reservation_id: null,
      p_expected_reservation_version: null,
      p_expected_net_deposit_cents: null,
      p_installments: null,
      p_initial_receipt: {
        gross_amount_cents: 90000,
        effective_date: resaleDate,
        withheld_fee_cents: 0,
        withheld_freight_cents: 0,
        payment_method: 'pix',
        installment_sequence: null,
        notes: null,
      },
      p_initial_charge_settlements: null,
    })
    if (resaleErr) throw new Error(`Falha na revenda do ciclo 2: ${resaleErr.message}`)
    const resaleRow = Array.isArray(resaleData) ? resaleData[0] : resaleData
    const resaleId = resaleRow.response_payload.sale_id
    const lineCycles = await pgClient.query(
      `select sl.item_cycle_number, s.id = $2 as is_original
         from public.sale_lines sl join public.sales s on s.id = sl.sale_id
        where sl.item_id = $1 order by sl.item_cycle_number`,
      [gpu.id, saleId],
    )
    if (JSON.stringify(lineCycles.rows.map((r) => [r.item_cycle_number, r.is_original])) !== JSON.stringify([[1, true], [2, false]])) {
      throw new Error(`Ciclos de venda da GPU inesperados: ${JSON.stringify(lineCycles.rows)}`)
    }

    // === C. Desktop: cancelamento de saldo (sem caixa), reembolsos em datas distintas e recuperação de encargo ===
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    // A venda original segue aberta; recarrega para ler a unidade devolvida e a revenda já existente.
    await waitForEnabledButton(cdp, 'Atualizar')
    await clickButtonByText(cdp, 'Atualizar')
    await waitForEnabledButton(cdp, 'Atualizar')
    await waitForText(cdp, 'Devolução e estorno')
    await cdp.eval('document.getElementById("ajustes-pos-venda-titulo")?.closest("details")?.setAttribute("open", "")')
    await waitForText(cdp, 'Ajustes pós-venda')
    await waitForText(cdp, 'Devolvida')

    // C1. Cancelamento do saldo a receber na fonte (sem devolução): contra-receita de R$ 300, sem caixa.
    await waitForEnabledButton(cdp, 'Atualizar')
    await clickRadioByLabel(cdp, 'Cancelamento de saldo a receber')
    await setCheckboxByLabel(cdp, 'Fonte 750W Kit NEG04', true)
    await waitForEnabledButton(cdp, 'Continuar com o cancelamento')
    await clickButtonByText(cdp, 'Continuar com o cancelamento')
    await waitForText(cdp, 'Datas e valores do ajuste')
    await setInputByLabel(cdp, 'Data efetiva do ajuste', cancelDate)
    await setInputByLabel(cdp, 'Contra-receita · Fonte 750W Kit NEG04', '300,00')
    await setInputByLabel(cdp, 'Motivo do ajuste', 'Saldo perdoado em acordo com o cliente')
    await clickButtonByText(cdp, 'Revisar efeitos')
    await waitForText(cdp, 'Revisão do ajuste')
    await clickButtonByText(cdp, 'Confirmar cancelamento de saldo')
    await waitForText(cdp, 'Cancelamento de saldo a receber confirmado')
    const afterCancel = await counts()
    if (afterCancel.adjustments !== 2 || afterCancel.cash_entries !== 2) {
      throw new Error(`Cancelamento de saldo deveria criar ajuste sem caixa: ${JSON.stringify(afterCancel)}`)
    }

    // C2. Reembolso de R$ 200 com resposta perdida -> F5 -> Verificar no servidor, sem duplicar.
    await waitForEnabledButton(cdp, 'Atualizar')
    await waitForEnabledButton(cdp, 'Registrar reembolso efetivo')
    await clickButtonByText(cdp, 'Registrar reembolso efetivo')
    await waitForText(cdp, 'Origem do dinheiro devolvido')
    await selectFirstRealOption(cdp, 'Origem do dinheiro devolvido')
    await setInputByLabel(cdp, 'Data em que o dinheiro saiu', refundDate1)
    await setInputByLabel(cdp, 'Valor devolvido (R$)', '200,00')
    await setInputByLabel(cdp, 'Motivo do reembolso', 'Devolução parcial da placa de vídeo')
    await clickButtonByText(cdp, 'Revisar reembolso')
    await waitForText(cdp, 'Revisão do reembolso')
    await withLostResponse(cdp, 'record_sale_refund', async () => {
      await clickButtonByText(cdp, 'Confirmar reembolso efetivo')
    })
    const committedBeforeReload = await counts()
    if (committedBeforeReload.refunds !== 1 || committedBeforeReload.cash_entries !== 3) {
      throw new Error(`A resposta perdida deveria ter deixado 1 reembolso gravado: ${JSON.stringify(committedBeforeReload)}`)
    }
    await reloadPage(cdp)
    await waitForText(cdp, companyName)
    await clickButtonByText(cdp, 'Vendas', NAV_MAIN)
    await waitForText(cdp, 'Cliente E2E NEG-04 Kit')
    await clickButtonByText(cdp, 'Abrir venda: Cliente E2E NEG-04 Kit', 'table[aria-label="Vendas"]')
    await waitForText(cdp, 'Devolução e estorno')
    await cdp.eval('document.getElementById("ajustes-pos-venda-titulo")?.closest("details")?.setAttribute("open", "")')
    await waitForText(cdp, 'Confirmação pendente')
    await clickButtonByText(cdp, 'Verificar no servidor')
    await waitForText(cdp, 'já estava gravado no caixa e foi recuperado sem duplicação')
    const afterRecovery = await counts()
    if (afterRecovery.refunds !== 1 || afterRecovery.cash_entries !== 3) {
      throw new Error(`Recuperação duplicou o reembolso: ${JSON.stringify(afterRecovery)}`)
    }

    // C3. Segundo reembolso, em outra data (R$ 100).
    await waitForEnabledButton(cdp, 'Atualizar')
    await waitForEnabledButton(cdp, 'Registrar reembolso efetivo')
    await clickButtonByText(cdp, 'Registrar reembolso efetivo')
    await waitForText(cdp, 'Origem do dinheiro devolvido')
    await selectFirstRealOption(cdp, 'Origem do dinheiro devolvido')
    await setInputByLabel(cdp, 'Data em que o dinheiro saiu', refundDate2)
    await setInputByLabel(cdp, 'Valor devolvido (R$)', '100,00')
    await setInputByLabel(cdp, 'Motivo do reembolso', 'Complemento acordado com o cliente')
    await clickButtonByText(cdp, 'Revisar reembolso')
    await waitForText(cdp, 'Revisão do reembolso')
    await clickButtonByText(cdp, 'Confirmar reembolso efetivo')
    await waitForText(cdp, 'Reembolso de R$ 100,00 confirmado com saída no caixa')

    // C4. Recuperação de encargo (R$ 20) em data própria, entrada de caixa distinta dos reembolsos.
    await waitForEnabledButton(cdp, 'Atualizar')
    await waitForEnabledButton(cdp, 'Registrar recuperação de encargo')
    await clickButtonByText(cdp, 'Registrar recuperação de encargo')
    await waitForText(cdp, 'Encargo recuperado')
    await selectFirstRealOption(cdp, 'Encargo recuperado')
    await setInputValueBySelector(cdp, 'input[type="date"]', recoveryDate)
    await setInputByLabel(cdp, 'Valor recuperado (R$)', '20,00')
    await setInputByLabel(cdp, 'Motivo da recuperação', 'Gateway devolveu parte da taxa')
    await clickButtonByText(cdp, 'Revisar recuperação')
    await waitForText(cdp, 'Revisão da recuperação')
    await clickButtonByText(cdp, 'Confirmar recuperação de encargo')
    await waitForText(cdp, 'Recuperação de R$ 20,00')

    // === D. Segunda devolução do kit (fonte) e descarte com resposta perdida ===
    await waitForEnabledButton(cdp, 'Atualizar')
    await clickRadioByLabel(cdp, 'Devolução física com ajuste gerencial')
    await setCheckboxByLabel(cdp, 'Fonte 750W Kit NEG04', true)
    await waitForEnabledButton(cdp, 'Continuar com a devolução')
    await clickButtonByText(cdp, 'Continuar com a devolução')
    await waitForText(cdp, 'Datas e valores do ajuste')
    await setInputByLabel(cdp, 'Data efetiva do ajuste', secondReturnDate)
    await setInputByLabel(cdp, 'Contra-receita · Fonte 750W Kit NEG04', '0,00')
    await setInputByLabel(cdp, 'Motivo do ajuste', 'Fonte também voltou, com defeito')
    await clickButtonByText(cdp, 'Revisar efeitos')
    await waitForText(cdp, 'Revisão do ajuste')
    await clickButtonByText(cdp, 'Confirmar devolução e ajuste')
    await waitForText(cdp, 'Devolução física com ajuste gerencial confirmado')

    await clickButtonByText(cdp, 'Estoque', NAV_MAIN)
    await waitForText(cdp, 'Fonte 750W Kit NEG04')
    await clickButtonByText(cdp, 'Ver detalhe de Fonte 750W Kit NEG04')
    await waitForText(cdp, 'Descartar peça')
    await clickButtonByText(cdp, 'Descartar peça')
    await waitForText(cdp, 'Dados do descarte')
    await setInputByLabel(cdp, 'Data do descarte', disposalDate)
    await setInputByLabel(cdp, 'Motivo do descarte', 'irreparable_defect')
    await setInputByLabel(cdp, 'Observação (opcional)', 'Placa curto-circuitada, sem reparo')
    await clickButtonByText(cdp, 'Revisar efeito do descarte')
    await waitForText(cdp, 'Revisão do descarte')
    await withLostResponse(cdp, 'record_inventory_disposal', async () => {
      await clickButtonByText(cdp, 'Confirmar descarte')
    })
    const afterLostDisposal = await counts()
    if (afterLostDisposal.disposals !== 1) {
      throw new Error(`A resposta perdida deveria ter deixado 1 descarte gravado: ${JSON.stringify(afterLostDisposal)}`)
    }
    await clickButtonByText(cdp, 'Verificar no servidor')
    await waitForText(cdp, 'já estava gravado e foi recuperado sem duplicação')
    const afterDisposal = await counts()
    if (afterDisposal.disposals !== 1) throw new Error(`Recuperação duplicou o descarte: ${JSON.stringify(afterDisposal)}`)

    // === E. Financeiro: resultado gerencial separado do caixa ===
    await clickButtonByText(cdp, 'Financeiro', NAV_MAIN)
    await waitForText(cdp, 'Resultado gerencial por mês de referência')
    await clickButtonByText(cdp, 'Filtros')
    await setInputValueBySelector(cdp, '#finance-date-from', rangeFrom)
    await setInputValueBySelector(cdp, '#finance-date-to', today)
    await clickButtonByText(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, 'Perda gerencial de descartes')
    await waitForText(cdp, 'Ajustes de receita (contra-receita)')
    await waitForText(cdp, 'Recuperações de encargo')
    await waitForText(cdp, '450,00')
    await waitForText(cdp, '900,00')
    await waitForText(cdp, 'Movimentos de caixa')
    await assertViewportLayout(cdp, 'Financeiro com resultado gerencial (1280px)', false)

    // === F. Provas no Postgres: caixa por data e sem vínculo inferido ===
    const finalCash = await cashSummary()
    const expectedCash = [
      `${saleDate}|sale_receipt|inflow|95000`,
      `${resaleDate}|sale_receipt|inflow|90000`,
      `${refundDate1}|sale_refund|outflow|20000`,
      `${refundDate2}|sale_refund|outflow|10000`,
      `${recoveryDate}|sale_charge_recovery|inflow|2000`,
    ].sort()
    if (JSON.stringify([...finalCash].sort()) !== JSON.stringify(expectedCash)) {
      throw new Error(`Caixa divergente! Esperado=${JSON.stringify(expectedCash)} Obtido=${JSON.stringify(finalCash)}`)
    }
    const finalCounts = await counts()
    if (
      finalCounts.adjustments !== 3 ||
      finalCounts.refunds !== 2 ||
      finalCounts.recoveries !== 1 ||
      finalCounts.disposals !== 1 ||
      finalCounts.cash_entries !== 5
    ) {
      throw new Error(`Contagens finais inesperadas: ${JSON.stringify(finalCounts)}`)
    }
    const links = await pgClient.query(
      `select
         (select count(*)::int from public.sale_refunds where company_id = $1 and sale_adjustment_id is not null) as linked_refunds,
         (select count(*)::int from public.sale_charge_recoveries where company_id = $1 and sale_adjustment_id is not null) as linked_recoveries`,
      [companyId],
    )
    if (links.rows[0].linked_refunds !== 0 || links.rows[0].linked_recoveries !== 0) {
      throw new Error(`Fluxos independentes não deveriam inferir vínculo: ${JSON.stringify(links.rows[0])}`)
    }
    const disposal = await pgClient.query(
      `select to_char(d.disposal_date,'YYYY-MM-DD') as day, d.management_loss_cents::text as loss, i.operational_status
         from public.inventory_item_disposals d join public.inventory_items i on i.id = d.item_id where d.company_id = $1`,
      [companyId],
    )
    if (disposal.rows[0]?.day !== disposalDate || disposal.rows[0]?.loss !== '45000' || disposal.rows[0]?.operational_status !== 'discarded') {
      throw new Error(`Descarte inesperado: ${JSON.stringify(disposal.rows)}`)
    }
    const saleTotals = await pgClient.query(
      `select returned_item_count, adjusted_revenue_total_cents::text as adj, cancelled_receivable_cents::text as cancelled,
              refunded_amount_total_cents::text as refunded, charge_recovered_total_cents::text as recovered
         from public.sales where id = $1`,
      [saleId],
    )
    const totals = saleTotals.rows[0]
    if (totals.returned_item_count !== 2 || totals.adj !== '90000' || totals.cancelled !== '90000' || totals.refunded !== '30000' || totals.recovered !== '2000') {
      throw new Error(`Totais da venda original inesperados: ${JSON.stringify(totals)}`)
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E NEG-04: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        { ok: true, companyId, saleId, resaleId, mobileNav, cashEntries: finalCash, counts: finalCounts, disposal: disposal.rows[0], saleTotals: totals, consoleErrors: cdp.errors.length },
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
    if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGTERM')
    if (viteProc && !viteProc.killed) viteProc.kill('SIGTERM')
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await pgClient.end().catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E NEG-04 App + Supabase:', err)
  process.exit(1)
})
