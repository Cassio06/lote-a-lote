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
const APP_PORT = 4181
const CDP_PORT = 9231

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

  for (const cmd of ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium', 'chrome', 'msedge']) {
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
      `Boolean(document.body && document.body.innerText.includes(${JSON.stringify(text)}))`,
    )
    if (found) return
    await new Promise((r) => setTimeout(r, 140))
  }
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 1400)`)
  throw new Error(`Texto não encontrado dentro de ${timeoutMs}ms: "${text}"\nTela:\n${snippet}`)
}

async function clickButtonByText(cdp, exactOrRegexText, scopeSelector = 'body', exact = false) {
  const clickWhenReady = `(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
    if (!scope) return false;
    const target = ${JSON.stringify(exactOrRegexText)};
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
  })()`
  const timeoutMs = 10_000
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cdp.eval(clickWhenReady)) return
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  const available = await cdp.eval(`Array.from((document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body)?.querySelectorAll('button') ?? []).map(b => ({ text: (b.innerText || '').trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`)
  throw new Error(
    `Botão não encontrado ou desabilitado em "${scopeSelector}" dentro de ${timeoutMs}ms: "${exactOrRegexText}". Disponíveis: ${JSON.stringify(available).slice(0, 1200)}`,
  )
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

async function setCheckboxByLabel(cdp, labelText, checked) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const label = labels.find((l) => (l.innerText || '').trim().includes(${JSON.stringify(labelText)}));
    if (!label) return false;
    const forId = label.getAttribute('for');
    const input = forId ? document.getElementById(forId) : label.querySelector('input[type="checkbox"]');
    if (!input) return false;
    if (Boolean(input.checked) !== ${JSON.stringify(checked)}) {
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

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-neg02-${runId}@exemplo.invalid`
  const password = `Sintetica!NEG02#${runId}`
  const companyName = `Loja E2E NEG-02 ${runId}`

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
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-neg02-real-e2e-'))

  try {
    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data da empresa no PostgreSQL.')
    const prevDate = addDaysIso(companyToday, -3)
    const plusFiveDays = addDaysIso(companyToday, 5)

    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    // Helper para criar unidade disponível com custo atribuído e reparo opcional
    async function seedUnit(key, title, category, allocatedCostCents, directRepairCents = 0) {
      const { data: acqData, error: acqErr } = await authClient.rpc(
        'create_acquisition_with_items',
        {
          p_company_id: companyId,
          p_idempotency_key: `neg02-e2e-acq-${key}-${runId}`,
          p_acquisition_type: 'single_item',
          p_title: `Compra ${title}`,
          p_competence_date: addDaysIso(companyToday, -12),
          p_contracted_amount_cents: allocatedCostCents,
          p_allocation_mode: allocatedCostCents === null ? 'unknown_cost' : 'manual',
          p_notes: null,
          p_items: [
            {
              category,
              title,
              condition: 'used',
              allocated_cost_cents: allocatedCostCents,
              listed_price_cents: 100000,
            },
          ],
        },
      )
      if (acqErr) throw new Error(`Falha ao semear ${title}: ${acqErr.message}`)
      const row = Array.isArray(acqData) ? acqData[0] : acqData
      const item = row.response_payload.items[0]

      const { error: techErr } = await authClient.rpc('record_inventory_item_technical_event', {
        p_company_id: companyId,
        p_idempotency_key: `neg02-e2e-tech-${key}-${runId}`,
        p_item_id: item.id,
        p_expected_version: 1,
        p_record_kind: directRepairCents > 0 ? 'maintenance_complete' : 'inspection',
        p_business_date: addDaysIso(companyToday, -8),
        p_summary: directRepairCents > 0 ? `Reparo pré-venda ${title}` : `Triagem ${title}`,
        p_target_status: 'available',
        p_direct_cost_cents: directRepairCents > 0 ? directRepairCents : null,
        p_cost_description: directRepairCents > 0 ? `Reparo ${title}` : null,
      })
      if (techErr) throw new Error(`Falha ao disponibilizar ${title}: ${techErr.message}`)
      return item
    }

    const unitRetida = await seedUnit('retida', 'RTX 4070 CA08 Retida', 'GPU', 60000, 5000)
    const unitSeparada = await seedUnit('separada', 'RX 7800 XT CA08 Separada', 'GPU', 60000, 5000)
    const unitKitZero = await seedUnit('kitzero', 'SSD Custo Zero Confirmado', 'SSD', 0, 0)
    const unitKitNull = await seedUnit('kitnull', 'RAM Custo Ausente', 'RAM', null, 0)
    const unitReserva = await seedUnit('reserva', 'RTX 4080 Reserva CA06', 'GPU', 100000, 0)
    const unitRecarga = await seedUnit('recarga', 'Fonte Recarga E2E', 'Fonte', 20000, 0)

    // Semeia reserva vigente da NEG-01 (R$ 1.500 com sinal de R$ 500 em data anterior)
    const resVerQ = await pgClient.query(
      `select version from public.inventory_items where id = $1`,
      [unitReserva.id],
    )
    const { data: resData, error: resErr } = await authClient.rpc('create_reservation', {
      p_company_id: companyId,
      p_idempotency_key: `neg02-e2e-res-${runId}`,
      p_items: [{ item_id: unitReserva.id, expected_version: resVerQ.rows[0].version }],
      p_agreed_amount_cents: 150000,
      p_expires_on: plusFiveDays,
      p_customer_name: 'Cliente Reserva CA06 E2E',
      p_initial_payment: {
        amount_cents: 50000,
        effective_date: prevDate,
        payment_method: 'pix',
      },
    })
    if (resErr) throw new Error(`Falha ao criar reserva inicial: ${resErr.message}`)
    const resRow = Array.isArray(resData) ? resData[0] : resData
    const originalDepositCashId = resRow.response_payload.initial_cash_entry_id

    // Inicia Vite real conectado ao Supabase efêmero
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
    if (!target?.webSocketDebuggerUrl) {
      throw new Error('Alvo CDP do Chromium não encontrado.')
    }

    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolveOpen, rejectOpen) => {
      ws.addEventListener('open', resolveOpen, { once: true })
      ws.addEventListener('error', rejectOpen, { once: true })
    })

    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Sao_Paulo' })
    await cdp.send('Network.enable')

    // === 1. Mobile 320px: login e verificação da navegação inferior ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 720,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })
    await waitForText(cdp, 'Entrar no Lote a Lote')

    await setInputValueBySelector(cdp, 'input[type="email"]', email)
    await setInputValueBySelector(cdp, 'input[type="password"]', password)
    await clickButtonByText(cdp, 'Entrar')
    await waitForText(cdp, companyName)
    const mobile320Nav = await assertViewportLayout(cdp, 'Início (320px)', true)

    // === 2. Fluxo Estoque -> "Vender unidade" -> Venda direta CA-08 com taxa retida na fonte (320px) ===
    await clickButtonByText(cdp, 'Estoque', 'nav[aria-label="Navegação inferior"]')
    await waitForText(cdp, 'RTX 4070 CA08 Retida')
    await clickButtonByText(cdp, 'Ver detalhe de RTX 4070 CA08 Retida')
    await waitForText(cdp, 'Vender unidade')
    await clickButtonByText(cdp, 'Vender unidade')
    await waitForText(cdp, 'Nova venda')
    await waitForText(cdp, '1 unidade selecionada')
    await clickButtonByText(cdp, 'Mais opções')
    await waitForText(cdp, `Valor de venda de ${unitRetida.sku}`)

    await setInputByLabel(cdp, `Valor de venda de ${unitRetida.sku}`, '900,00')
    await setInputByLabel(cdp, 'Taxa de venda', '30,00')
    await setInputValueBySelector(cdp, '#sale-customer', 'Cliente Retida E2E')
    await setCheckboxByLabel(cdp, 'Já recebi um valor do cliente', true)
    await setInputByLabel(cdp, 'Valor pago pelo cliente', '900,00')
    await setInputByLabel(cdp, 'Taxa descontada deste pagamento', '30,00')
    await clickButtonByText(cdp, 'Revisar venda')
    await waitForText(cdp, 'Confirmar venda')
    await assertViewportLayout(cdp, 'Revisão venda direta CA-08 (320px)', true)
    await clickButtonByText(cdp, 'Confirmar venda')
    await waitForText(cdp, 'Venda para Cliente Retida E2E')
    await cdp.eval('document.querySelector("#titulo-unidades-vendidas").closest("details").open = true')
    await waitForText(cdp, '870,00')
    await waitForText(cdp, '220,00')
    const detailFocusId = await cdp.eval(`document.activeElement?.id ?? ''`)
    if (detailFocusId !== 'titulo-detalhe-venda') {
      throw new Error(`Esperava foco no título do detalhe da venda, obteve "${detailFocusId}".`)
    }
    await assertViewportLayout(cdp, 'Detalhe venda direta CA-08 (320px)', true)

    // Confere ligação à origem (unidade no estoque -> retorno limpo para Vendas)
    await clickButtonByText(cdp, `Ver no estoque: ${unitRetida.sku}`)
    await waitForText(cdp, 'RTX 4070 CA08 Retida')
    await waitForText(cdp, 'Voltar às vendas')
    await clickButtonByText(cdp, 'Voltar às vendas')
    await waitForText(cdp, 'Totais do recorte')
    await waitForText(cdp, 'Cliente Retida E2E')

    // === 3. Mobile 390px: Venda em kit com desconto + custo nulo vs custo zero ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação inferior"]')
    await waitForText(cdp, 'Totais do recorte')
    const mobile390Nav = await assertViewportLayout(cdp, 'Lista de vendas (390px)', true)

    await clickButtonByText(cdp, 'Nova venda')
    await waitForText(cdp, 'SSD Custo Zero Confirmado')
    await setCheckboxByLabel(cdp, unitKitZero.sku, true)
    await setCheckboxByLabel(cdp, unitKitNull.sku, true)
    await clickButtonByText(cdp, 'Mais opções')
    await setCheckboxByLabel(cdp, 'Já recebi um valor do cliente', false)
    await setInputByLabel(cdp, `Valor de venda de ${unitKitZero.sku}`, '500,00')
    await setInputByLabel(cdp, `Valor de venda de ${unitKitNull.sku}`, '500,00')
    await setInputByLabel(cdp, 'Desconto (R$)', '100,00')
    await setInputValueBySelector(cdp, '#sale-customer', 'Cliente Kit Nulo Zero E2E')
    await clickButtonByText(cdp, 'Revisar venda')
    await waitForText(cdp, 'Confirmar venda')
    await clickButtonByText(cdp, 'Confirmar venda')
    await waitForText(cdp, 'Venda para Cliente Kit Nulo Zero E2E')
    await waitForText(cdp, '900,00')
    await waitForText(cdp, 'Indisponível')
    await waitForText(cdp, '0,00')
    await assertViewportLayout(cdp, 'Detalhe venda kit parcial (390px)', true)

    // === 4. Conversão de reserva vigente via atalho em Reservas -> "Converter em venda" (CA-06) ===
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Reservas', '[role="tablist"]')
    await waitForText(cdp, 'Cliente Reserva CA06 E2E')
    await clickButtonByText(cdp, 'Abrir reserva: Cliente Reserva CA06 E2E', 'table[aria-label="Reservas"]')
    await waitForText(cdp, 'Converter em venda')
    await clickButtonByText(cdp, 'Converter em venda')
    await waitForText(cdp, 'Converter reserva em venda')
    await waitForText(cdp, '500,00')

    await setInputByLabel(cdp, `Valor de venda de ${unitReserva.sku}`, '1.500,00')
    await clickButtonByText(cdp, 'Revisar venda')
    await waitForText(cdp, 'Confirmar venda')
    await clickButtonByText(cdp, 'Confirmar venda')
    await waitForText(cdp, 'Venda para Cliente Reserva CA06 E2E')
    await waitForText(cdp, '1.000,00')

    // Registra o recebimento restante de R$ 1.000,00
    await clickButtonByText(cdp, 'Registrar recebimento')
    await setInputByLabel(cdp, 'Valor pago pelo cliente', '1.000,00')
    await clickButtonByText(cdp, 'Revisar recebimento')
    await waitForText(cdp, 'Confirmar recebimento')
    await clickButtonByText(cdp, 'Confirmar recebimento')
    await waitForText(cdp, 'Recebida integralmente')

    // Navega à origem da reserva convertida e volta para a venda
    await cdp.eval('document.querySelector("#titulo-sinal-reserva").closest("details").open = true')
    await clickButtonByText(cdp, 'Ver reserva')
    await waitForText(cdp, 'Convertida em venda')
    await clickButtonByText(cdp, 'Abrir venda')
    await waitForText(cdp, 'Venda para Cliente Reserva CA06 E2E')

    // === 5. Desktop 1280px: Venda com recebimento parcial + encargo pago em separado + Financeiro ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Totais do recorte')
    const desktopMetrics = await assertViewportLayout(cdp, 'Lista de vendas (1280px)', false)

    await clickButtonByText(cdp, 'Nova venda')
    await waitForText(cdp, 'RX 7800 XT CA08 Separada')
    await setCheckboxByLabel(cdp, unitSeparada.sku, true)
    await clickButtonByText(cdp, 'Mais opções')
    await setCheckboxByLabel(cdp, 'Já recebi um valor do cliente', false)
    await setInputByLabel(cdp, `Valor de venda de ${unitSeparada.sku}`, '900,00')
    await setInputByLabel(cdp, 'Taxa de venda', '30,00')
    await setInputValueBySelector(cdp, '#sale-customer', 'Cliente Separada E2E')
    await clickButtonByText(cdp, 'Revisar venda')
    await waitForText(cdp, 'Confirmar venda')
    await clickButtonByText(cdp, 'Confirmar venda')
    await waitForText(cdp, 'Venda para Cliente Separada E2E')

    // Recebimento parcial de R$ 400,00 sem retenção
    await clickButtonByText(cdp, 'Registrar recebimento')
    await setInputByLabel(cdp, 'Valor pago pelo cliente', '400,00')
    await clickButtonByText(cdp, 'Revisar recebimento')
    await waitForText(cdp, 'Confirmar recebimento')
    await clickButtonByText(cdp, 'Confirmar recebimento')
    await waitForText(cdp, 'Parcialmente recebida')

    // Liquida taxa de R$ 30,00 em separado
    await clickButtonByText(cdp, 'Pagar taxa ou frete')
    await setInputByLabel(cdp, 'Valor pago (R$)', '30,00')
    await clickButtonByText(cdp, 'Revisar pagamento')
    await waitForText(cdp, 'Confirmar pagamento')
    await clickButtonByText(cdp, 'Confirmar pagamento')
    await waitForText(cdp, 'Taxa e frete pagos')

    // Confere Financeiro: valores e direções reais no DOM e navegação Ver venda -> Voltar ao financeiro
    await clickButtonByText(cdp, 'Financeiro', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Movimentos de caixa')
    await waitForText(cdp, '870,00')
    const financeText = await cdp.eval(`(document.body.innerText || '').replace(/\\s+/g, ' ')`)
    for (const expectedLine of [
      'Entrada de R$ 500,00',
      'Entrada de R$ 870,00',
      'Entrada de R$ 1.000,00',
      'Entrada de R$ 400,00',
      'Saída de R$ 30,00',
    ]) {
      if (!financeText.includes(expectedLine)) {
        throw new Error(`Movimento esperado não encontrado no Financeiro: "${expectedLine}".`)
      }
    }
    await clickButtonByText(cdp, 'Ver venda')
    await waitForText(cdp, 'Voltar ao financeiro')
    await clickButtonByText(cdp, 'Voltar ao financeiro')
    await waitForText(cdp, 'Movimentos de caixa')

    // === 6. Filtros, "Totais do recorte" e distinção de recorte vazio vs lista sem vendas ===
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Totais do recorte')
    await waitForText(cdp, 'Somam 4 vendas')

    // Recorte filtrado com resultado: prova que "Totais do recorte" soma só o recorte
    await clickButtonByText(cdp, 'Filtros', 'form[aria-label="Busca e filtros"]', true)
    await setInputValueBySelector(cdp, 'form[aria-label="Busca e filtros"] input[type="search"]', 'Cliente Retida E2E')
    await clickButtonByText(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, 'Somam 1 venda')

    // Recorte filtrado sem resultado: distingue de "Nenhuma venda registrada"
    await setInputValueBySelector(cdp, 'form[aria-label="Busca e filtros"] input[type="search"]', 'TermoInexistenteNEG02')
    await clickButtonByText(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, 'Nenhuma venda corresponde à busca e aos filtros.')
    const showedWrongEmpty = await cdp.eval(
      `document.body.innerText.includes('Nenhuma venda registrada')`,
    )
    if (showedWrongEmpty) {
      throw new Error('Recorte vazio exibiu indevidamente "Nenhuma venda registrada".')
    }
    await clickButtonByText(cdp, 'Limpar filtros')
    await waitForText(cdp, 'Somam 4 vendas')
    await waitForText(cdp, 'Cliente Retida E2E')

    // === 7. Perda de resposta + recarga da página + reconciliação sem duplicação (venda + saída + caixa 1x) ===
    await clickButtonByText(cdp, 'Nova venda')
    await waitForText(cdp, 'Fonte Recarga E2E')
    await setCheckboxByLabel(cdp, unitRecarga.sku, true)
    await clickButtonByText(cdp, 'Mais opções')
    await setInputByLabel(cdp, `Valor de venda de ${unitRecarga.sku}`, '350,00')
    await setInputValueBySelector(cdp, '#sale-customer', 'Cliente Recarga E2E')
    await setCheckboxByLabel(cdp, 'Já recebi um valor do cliente', true)
    await setInputByLabel(cdp, 'Valor pago pelo cliente', '100,00')
    await clickButtonByText(cdp, 'Revisar venda')
    await waitForText(cdp, 'Confirmar venda')

    // Intercepta apenas a RESPOSTA do POST /rest/v1/rpc/confirm_sale após o commit no servidor
    // (preflight CORS OPTIONS e demais respostas seguem via Fetch.continueResponse).
    cdp.allowSimulatedNetworkErrors = true
    let interceptedPost = false
    const unsubscribeFetch = cdp.on('Fetch.requestPaused', async (params) => {
      try {
        if (params.request?.method === 'POST' && !interceptedPost) {
          interceptedPost = true
          await cdp.send('Fetch.failRequest', {
            requestId: params.requestId,
            errorReason: 'ConnectionReset',
          })
          return
        }
        await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
      } catch {
        // ignore if request already finished
      }
    })
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*/rest/v1/rpc/confirm_sale*', requestStage: 'Response' }],
    })

    await clickButtonByText(cdp, 'Confirmar venda')
    await waitForText(cdp, 'Confirmação pendente')
    await waitForText(cdp, 'Verificar no servidor')

    await cdp.send('Fetch.disable')
    unsubscribeFetch()
    cdp.allowSimulatedNetworkErrors = false

    if (!interceptedPost) {
      throw new Error('Interceptação CDP não capturou o POST de confirm_sale.')
    }

    // Recarrega a página real e aguarda Page.loadEventFired + "Prévia indisponível"
    // (evita corrida com o botão "Verificar no servidor" ainda presente no DOM pré-reload)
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
    await waitForText(cdp, 'Prévia indisponível')
    await waitForText(cdp, 'Verificar no servidor')
    await clickButtonByText(cdp, 'Verificar no servidor')
    await waitForText(cdp, 'A venda já estava gravada e foi recuperada sem duplicação')
    await waitForText(cdp, 'Somam 5 vendas')
    await clickButtonByText(cdp, 'Abrir venda')
    await waitForText(cdp, 'Venda para Cliente Recarga E2E')

    // === 8. Prova direta no PostgreSQL: valores exatos, direções de caixa e zero duplicação ===
    const cashCheck = await pgClient.query(
      `
        select entry_direction, entry_origin, amount_cents::text, id
        from public.cash_entries
        where company_id = $1
        order by recorded_at asc, id asc
      `,
      [companyId],
    )
    const entries = cashCheck.rows
    const byOriginDir = entries.map((e) => `${e.entry_origin}:${e.entry_direction}:${e.amount_cents}`)

    // Esperados exatos:
    // 1) reservation_receipt:inflow:50000 (preservado uma única vez, com ID original!)
    // 2) sale_receipt:inflow:87000 (CA-08 retida — 1 lançamento líquido sem saída duplicada!)
    // 3) sale_receipt:inflow:100000 (restante da conversão de reserva!)
    // 4) sale_receipt:inflow:40000 (recebimento parcial da venda separada!)
    // 5) sale_fee_settlement:outflow:3000 (taxa paga em separado!)
    // 6) sale_receipt:inflow:10000 (recebimento inicial da venda recuperada após queda + F5 — exatamente 1x!)
    const expectedEntries = [
      'reservation_receipt:inflow:50000',
      'sale_receipt:inflow:87000',
      'sale_receipt:inflow:100000',
      'sale_receipt:inflow:40000',
      'sale_fee_settlement:outflow:3000',
      'sale_receipt:inflow:10000',
    ]
    if (JSON.stringify(byOriginDir) !== JSON.stringify(expectedEntries)) {
      throw new Error(
        `Caixa divergente no Postgres! Esperado=${JSON.stringify(expectedEntries)} Obtido=${JSON.stringify(byOriginDir)}`,
      )
    }
    if (!entries.some((e) => e.id === originalDepositCashId)) {
      throw new Error('ID original do movimento de sinal da reserva não foi preservado!')
    }

    const reloadProof = await pgClient.query(
      `
        select
          (select count(*)::int from public.sales where company_id = $1 and customer_name = 'Cliente Recarga E2E') as sales_count,
          (select count(*)::int from public.sale_lines where company_id = $1 and item_id = $2) as lines_count,
          (select count(*)::int from public.inventory_item_events where company_id = $1 and item_id = $2 and event_type = 'sold') as sold_events_count,
          (select operational_status from public.inventory_items where company_id = $1 and id = $2) as item_status,
          (select count(*)::int from public.cash_entries ce
            join public.sales s on s.id = ce.origin_sale_id
            where ce.company_id = $1 and s.customer_name = 'Cliente Recarga E2E') as cash_count
      `,
      [companyId, unitRecarga.id],
    )
    const rp = reloadProof.rows[0]
    if (
      rp.sales_count !== 1 ||
      rp.lines_count !== 1 ||
      rp.sold_events_count !== 1 ||
      rp.item_status !== 'sold' ||
      rp.cash_count !== 1
    ) {
      throw new Error(`Reconciliação após F5 inconsistente no Postgres: ${JSON.stringify(rp)}`)
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          mobile320Nav,
          mobile390Nav,
          desktopMetrics,
          cashEntriesVerified: byOriginDir,
          reconciledAfterF5: rp,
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
    try {
      chromeProc?.kill('SIGTERM')
    } catch {
      // ignore
    }
    try {
      viteProc?.kill('SIGTERM')
    } catch {
      // ignore
    }
    await pgClient.end().catch(() => {})
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    if (provisioned.userId) {
      await adminClient.auth.admin.deleteUser(provisioned.userId).catch(() => {})
    }
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
