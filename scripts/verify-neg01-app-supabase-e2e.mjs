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
const APP_PORT = 4179
const CDP_PORT = 9229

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
      if (res.ok) return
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
      `Boolean(document.body) && document.body.innerText.replaceAll(String.fromCharCode(160), ' ').includes(${JSON.stringify(text)})`,
    )
    if (found) return
    await new Promise((r) => setTimeout(r, 150))
  }
  const snippet = await cdp.eval(`document.body.innerText.slice(0, 1200)`)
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
  const deadline = Date.now() + 15000
  const click = `(() => {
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
  })()`
  while (Date.now() < deadline) {
    if (await cdp.eval(click)) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  const visible = await cdp.eval(
    `Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null).map(b => ({ text: b.innerText.trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`,
  )
  throw new Error(
    `Botão não encontrado/habilitado: "${label}". Visíveis: ${JSON.stringify(visible)}`,
  )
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

async function toggleCheckboxByLabelText(cdp, labelText) {
  const ok = await cdp.eval(`(() => {
    const labels = Array.from(document.querySelectorAll('label'));
    const target = labels.find(l =>
      l.innerText.replaceAll(String.fromCharCode(160), ' ').includes(${JSON.stringify(labelText)}) &&
      l.offsetParent !== null
    );
    if (!target) return false;
    const input = target.querySelector('input[type="checkbox"]');
    if (!input) return false;
    input.scrollIntoView({ block: 'center' });
    input.click();
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Checkbox não encontrado pelo texto: "${labelText}"`)
  }
}

async function assertViewportLayout(cdp, contextLabel, checkMobileNav = false) {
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
  const email = `e2e-neg01-${runId}@exemplo.invalid`
  const password = `Sintetica!NEG01#${runId}`
  const companyName = `Loja E2E NEG-01 ${runId}`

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
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-neg01-real-e2e-'))

  try {
    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data da empresa no PostgreSQL.')
    const plusFiveDays = addDaysIso(companyToday, 5)

    // Semeia 28 unidades reais via create_acquisition_with_items:
    // - 1 unidade profunda criada primeiro (fica na página 2 do Estoque e do picker, além das 25 primeiras!)
    // - 27 unidades adicionais incluindo as peças dedicadas aos fluxos CA-05, F5, vencimento e concorrência.
    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    // Lote 1 (mais antigo): contém a unidade profunda que ficará além da página 1 (25 itens)
    const deepTitle = 'RTX 3080 Pagina Dois Profunda'
    const { data: deepAcq, error: deepAcqErr } = await authClient.rpc(
      'create_acquisition_with_items',
      {
        p_company_id: companyId,
        p_idempotency_key: `neg01-e2e-deep-${runId}`,
        p_acquisition_type: 'single_item',
        p_title: 'Compra Profunda Pagina Dois',
        p_competence_date: addDaysIso(companyToday, -30),
        p_contracted_amount_cents: 120000,
        p_allocation_mode: 'manual',
        p_notes: null,
        p_items: [
          {
            category: 'GPU',
            title: deepTitle,
            condition: 'used',
            allocated_cost_cents: 120000,
          },
        ],
      },
    )
    if (deepAcqErr) throw new Error(`Falha ao semear unidade profunda: ${deepAcqErr.message}`)
    const deepAcqRow = Array.isArray(deepAcq) ? deepAcq[0] : deepAcq
    const deepAcqId = deepAcqRow?.response_payload?.acquisition_id
    if (!deepAcqId) throw new Error('Aquisição profunda sem ID.')

    // Lote 2 (mais recente): 27 unidades — garante que a unidade profunda fique fora da primeira página (25)!
    const lotItems = [
      { category: 'GPU', title: 'RTX 4070 Reserva CA05', condition: 'used', allocated_cost_cents: 100000 },
      { category: 'GPU', title: 'RX 7800 XT Conflito F5', condition: 'used', allocated_cost_cents: 90000 },
      { category: 'GPU', title: 'RTX 4060 Vencimento E2E', condition: 'used', allocated_cost_cents: 70000 },
    ]
    for (let i = 1; i <= 24; i += 1) {
      lotItems.push({
        category: 'RAM',
        title: `Modulo DDR5 Preenchimento ${String(i).padStart(2, '0')}`,
        condition: 'new_sealed',
        allocated_cost_cents: 25000,
      })
    }
    const lotTotalCents = lotItems.reduce((acc, item) => acc + item.allocated_cost_cents, 0)
    const { data: lotAcq, error: lotAcqErr } = await authClient.rpc(
      'create_acquisition_with_items',
      {
        p_company_id: companyId,
        p_idempotency_key: `neg01-e2e-lot-${runId}`,
        p_acquisition_type: 'lot',
        p_title: 'Lote Principal E2E NEG-01',
        p_competence_date: companyToday,
        p_contracted_amount_cents: lotTotalCents,
        p_allocation_mode: 'manual',
        p_notes: null,
        p_items: lotItems,
      },
    )
    if (lotAcqErr) throw new Error(`Falha ao semear lote principal: ${lotAcqErr.message}`)
    const lotAcqRow = Array.isArray(lotAcq) ? lotAcq[0] : lotAcq
    if (!lotAcqRow?.response_payload?.acquisition_id) {
      throw new Error('Lote principal sem ID.')
    }

    const seededItemsRes = await pgClient.query(
      `select id, sku, title, version from public.inventory_items where company_id = $1`,
      [companyId],
    )
    const itemByTitle = new Map(seededItemsRes.rows.map((row) => [row.title, row]))
    const ca05Item = itemByTitle.get('RTX 4070 Reserva CA05')
    const f5Item = itemByTitle.get('RX 7800 XT Conflito F5')
    const expItem = itemByTitle.get('RTX 4060 Vencimento E2E')
    const deepItem = itemByTitle.get(deepTitle)
    if (!ca05Item || !f5Item || !expItem || !deepItem) {
      throw new Error('Unidades semeadas esperadas não encontradas no Postgres.')
    }
    if (seededItemsRes.rows.length !== 28) {
      throw new Error(`Esperava 28 unidades semeadas, obteve ${seededItemsRes.rows.length}`)
    }
    for (const item of seededItemsRes.rows) {
      const { error } = await authClient.rpc('record_inventory_item_technical_event', {
        p_company_id: companyId,
        p_idempotency_key: `neg01-e2e-inspection-${item.id}`,
        p_item_id: item.id,
        p_expected_version: item.version,
        p_record_kind: 'inspection',
        p_business_date: companyToday,
        p_summary: 'Inspeção aprovada para o teste de reservas',
        p_target_status: 'available',
        p_details: { inspection_result: 'approved' },
      })
      if (error) {
        throw new Error(`Falha ao preparar unidade disponível: ${error.message}`)
      }
    }

    // Sobe Vite apontando para o Supabase efêmero real
    viteProc = spawn(
      process.execPath,
      [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'],
      {
        cwd: REPO_DIR,
        env: {
          ...process.env,
          VITE_SUPABASE_URL: supabaseUrl,
          VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
          VITE_SUPABASE_ANON_KEY: publishableKey,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    // Inicia Chromium headless via CDP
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
    await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)

    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0]
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })

    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')

    // =========================================================================
    // VIEWPORT 320x700 · Login real + validação dos cinco botões em uma fileira
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 700,
      deviceScaleFactor: 1,
      mobile: true,
    })

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })
    await waitForSelector(cdp, '#login-email')
    await setInputValueBySelector(cdp, '#login-email', email)
    await setInputValueBySelector(cdp, '#login-senha', password)
    await clickButtonByText(cdp, 'Entrar')
    await waitForText(cdp, companyName)
    const nav320 = await assertViewportLayout(cdp, 'Início (320px)', true)

    // =========================================================================
    // FLUXO 1 (CA-05) · Reserva de R$ 1.500 com sinal R$ 500 + parcela prevista
    // sem caixa + Estoque fora do disponível + Financeiro -> Ver reserva -> Voltar
    // =========================================================================
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Reservas', '[role="tablist"]')
    await waitForText(cdp, 'Nova reserva')
    await assertViewportLayout(cdp, 'Reservas lista (320px)', true)

    await clickButtonByText(cdp, 'Nova reserva')
    await waitForText(cdp, 'Unidades')
    await assertViewportLayout(cdp, 'Nova reserva (320px)', true)

    // Busca e seleciona RTX 4070 Reserva CA05
    await setInputValueBySelector(cdp, '#eligible-search', ca05Item.sku)
    await clickButtonByText(cdp, 'Buscar', 'section[aria-labelledby="titulo-unidades-reserva"]')
    await waitForText(cdp, ca05Item.title)
    await toggleCheckboxByLabelText(cdp, ca05Item.sku)
    await waitForText(cdp, '1 unidade selecionada')

    await setInputValueBySelector(cdp, '#reservation-price', '1500,00')
    await setInputValueBySelector(cdp, '#reservation-expires', plusFiveDays)
    await setInputValueBySelector(cdp, '#reservation-customer', 'Cliente CA05 Sintetico')

    // Parcela prevista futura (NÃO pode movimentar caixa!)
    await clickButtonByText(cdp, 'Adicionar previsão')
    await waitForSelector(cdp, '#installment-amount-1')
    await setInputValueBySelector(cdp, '#installment-amount-1', '1000,00')
    await setInputValueBySelector(cdp, '#installment-date-1', plusFiveDays)
    await setInputValueBySelector(cdp, '#installment-label-1', 'Saldo na entrega')

    // Sinal imediato de R$ 500 na data da empresa
    await toggleCheckboxByLabelText(cdp, 'Já recebi um sinal')
    await waitForSelector(cdp, '#signal-amount')
    await setInputValueBySelector(cdp, '#signal-amount', '500,00')
    await setInputValueBySelector(cdp, '#signal-date', companyToday)

    await clickButtonByText(cdp, 'Revisar reserva')
    await waitForText(cdp, 'Confirmar reserva')
    await assertViewportLayout(cdp, 'Revisão de reserva CA-05 (320px)', true)

    await clickButtonByText(cdp, 'Confirmar reserva')
    await waitForText(cdp, 'Reserva confirmada')
    await waitForText(cdp, 'Reserva de Cliente CA05 Sintetico')
    await assertViewportLayout(cdp, 'Detalhe reserva CA-05 (320px)', true)

    // Confirma efeitos no Postgres real (CA-05)
    const ca05ResRow = (
      await pgClient.query(
        `select id, status, agreed_amount_cents, total_received_cents,
                total_received_cents - total_refunded_cents as net_received_cents, expires_on::text
         from public.reservations
         where company_id = $1 and customer_name = 'Cliente CA05 Sintetico'`,
        [companyId],
      )
    ).rows
    if (ca05ResRow.length !== 1) {
      throw new Error(`CA-05: esperava 1 reserva, obteve ${ca05ResRow.length}`)
    }
    const ca05ResId = ca05ResRow[0].id
    if (
      Number(ca05ResRow[0].agreed_amount_cents) !== 150000 ||
      Number(ca05ResRow[0].total_received_cents) !== 50000 ||
      Number(ca05ResRow[0].net_received_cents) !== 50000
    ) {
      throw new Error(`CA-05: valores incorretos no banco: ${JSON.stringify(ca05ResRow[0])}`)
    }

    const ca05InstRows = (
      await pgClient.query(
        `select expected_amount_cents, received_amount_cents
         from public.reservation_installments where reservation_id = $1`,
        [ca05ResId],
      )
    ).rows
    if (
      ca05InstRows.length !== 1 ||
      Number(ca05InstRows[0].expected_amount_cents) !== 100000 ||
      Number(ca05InstRows[0].received_amount_cents) !== 0
    ) {
      throw new Error(`CA-05: parcela prevista incorreta: ${JSON.stringify(ca05InstRows)}`)
    }

    const ca05CashRows = (
      await pgClient.query(
        `select entry_direction, entry_origin, amount_cents, effective_date::text
         from public.cash_entries
         where company_id = $1 and origin_reservation_id = $2`,
        [companyId, ca05ResId],
      )
    ).rows
    if (
      ca05CashRows.length !== 1 ||
      ca05CashRows[0].entry_direction !== 'inflow' ||
      ca05CashRows[0].entry_origin !== 'reservation_receipt' ||
      Number(ca05CashRows[0].amount_cents) !== 50000 ||
      ca05CashRows[0].effective_date !== companyToday
    ) {
      throw new Error(
        `CA-05: esperava exatamente 1 entrada de R$ 500,00 no caixa (parcela prevista sem caixa), obteve ${JSON.stringify(ca05CashRows)}`,
      )
    }

    const ca05ItemDb = (
      await pgClient.query(
        `select operational_status, allocated_cost_cents from public.inventory_items where id = $1`,
        [ca05Item.id],
      )
    ).rows[0]
    if (
      ca05ItemDb.operational_status !== 'reserved' ||
      Number(ca05ItemDb.allocated_cost_cents) !== 100000
    ) {
      throw new Error(
        `CA-05: unidade deveria estar reserved com custo 100000 intacto, obteve ${JSON.stringify(ca05ItemDb)}`,
      )
    }

    // Estoque: disponível caiu para 27 enquanto físico permaneceu 28; detalhe mostra "Ver reservas"
    await clickButtonByText(cdp, 'Estoque', 'nav[aria-label="Navegação inferior"]')
    await waitForText(cdp, 'Estoque físico')
    await waitForText(cdp, '28')
    await waitForText(cdp, '27')
    await setInputValueBySelector(cdp, 'form[aria-label="Busca e filtros"] input[type="search"]', ca05Item.sku)
    await clickButtonByText(cdp, 'Filtros')
    await clickButtonByText(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, ca05Item.title)
    await clickButtonByText(cdp, `Ver detalhe de ${ca05Item.title}`)
    await waitForText(cdp, 'Ver reservas')

    // Financeiro -> vê entrada de R$ 500,00 -> clica "Ver reserva" -> volta ao Financeiro
    await clickButtonByText(cdp, 'Mais', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Financeiro', '#mobile-more[open]')
    await waitForText(cdp, 'Financeiro')
    await waitForText(cdp, 'Entrada de R$ 500,00')
    await clickButtonByText(cdp, 'Ver reserva')
    await waitForText(cdp, 'Reserva de Cliente CA05 Sintetico')
    await waitForText(cdp, 'Voltar ao financeiro')
    await clickButtonByText(cdp, 'Voltar ao financeiro')
    await waitForText(cdp, 'Financeiro')

    // =========================================================================
    // FLUXO 2 · Devolução parcial (R$ 200) e total (R$ 300) + cancelamento
    // =========================================================================
    await clickButtonByText(cdp, 'Ver reserva')
    await waitForText(cdp, 'Reserva de Cliente CA05 Sintetico')

    // Devolução parcial R$ 200,00
    await clickButtonByText(cdp, 'Registrar devolução')
    await waitForSelector(cdp, '#refund-amount')
    await setInputValueBySelector(cdp, '#refund-amount', '200,00')
    await setInputValueBySelector(cdp, '#refund-date', companyToday)
    await setInputValueBySelector(cdp, '#refund-reason', 'Devolução parcial E2E')
    await clickButtonByText(cdp, 'Revisar devolução')
    await waitForText(cdp, 'Confirmar devolução')
    await clickButtonByText(cdp, 'Confirmar devolução')
    await waitForText(cdp, 'Ainda devolvível deste recebimento: R$ 300,00')

    // Devolução total restante (R$ 300,00)
    await clickButtonByText(cdp, 'Registrar devolução')
    await waitForSelector(cdp, '#refund-amount')
    await clickButtonByText(cdp, 'Valor total')
    await setInputValueBySelector(cdp, '#refund-reason', 'Devolução total restante E2E')
    await clickButtonByText(cdp, 'Revisar devolução')
    await waitForText(cdp, 'Confirmar devolução')
    await clickButtonByText(cdp, 'Confirmar devolução')
    await waitForText(cdp, 'Ainda devolvível deste recebimento: R$ 0,00')

    // Cancelar reserva após devolução integral -> libera a unidade
    await clickButtonByText(cdp, 'Cancelar reserva')
    await waitForSelector(cdp, '#close-reason')
    await setInputValueBySelector(cdp, '#close-reason', 'Desistência após devolução integral')
    await clickButtonByText(cdp, 'Revisar encerramento')
    await waitForText(cdp, 'Confirmar cancelamento')
    await clickButtonByText(cdp, 'Confirmar cancelamento')
    await waitForText(cdp, 'Reserva cancelada')

    const ca05AfterClose = (
      await pgClient.query(
        `select r.status, r.closed_action, r.total_received_cents, r.total_refunded_cents,
                r.total_received_cents - r.total_refunded_cents as net_received_cents,
                i.operational_status as item_status
         from public.reservations r
         join public.reservation_items ri on ri.reservation_id = r.id
         join public.inventory_items i on i.id = ri.item_id
         where r.id = $1`,
        [ca05ResId],
      )
    ).rows[0]
    if (
      ca05AfterClose.status !== 'cancelled' ||
      ca05AfterClose.closed_action !== 'cancel' ||
      Number(ca05AfterClose.total_refunded_cents) !== 50000 ||
      Number(ca05AfterClose.net_received_cents) !== 0 ||
      ca05AfterClose.item_status !== 'available'
    ) {
      throw new Error(
        `Fluxo 2 (devolução/cancelamento) inconsistente no Postgres: ${JSON.stringify(ca05AfterClose)}`,
      )
    }

    const ca05RefundCashRows = (
      await pgClient.query(
        `select entry_direction, entry_origin, amount_cents
         from public.cash_entries
         where company_id = $1 and origin_reservation_id = $2
         order by recorded_at asc`,
        [companyId, ca05ResId],
      )
    ).rows
    if (ca05RefundCashRows.length !== 3) {
      throw new Error(
        `Fluxo 2: esperava 3 movimentos no caixa (1 entrada 500 + 2 saídas 200/300), obteve ${JSON.stringify(ca05RefundCashRows)}`,
      )
    }

    // =========================================================================
    // VIEWPORT 390x844 · FLUXO 3: Resposta incerta + F5 + recuperação sem duplicar
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    })

    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Reservas', '[role="tablist"]')
    await waitForText(cdp, 'Nova reserva')
    const nav390 = await assertViewportLayout(cdp, 'Reservas lista (390px)', true)

    await clickButtonByText(cdp, 'Nova reserva')
    await waitForText(cdp, 'Unidades')
    await setInputValueBySelector(cdp, '#eligible-search', f5Item.sku)
    await clickButtonByText(cdp, 'Buscar', 'section[aria-labelledby="titulo-unidades-reserva"]')
    await waitForText(cdp, f5Item.title)
    await toggleCheckboxByLabelText(cdp, f5Item.sku)
    await waitForText(cdp, '1 unidade selecionada')

    await setInputValueBySelector(cdp, '#reservation-price', '1200,00')
    await setInputValueBySelector(cdp, '#reservation-expires', plusFiveDays)
    await setInputValueBySelector(cdp, '#reservation-customer', 'Cliente F5 Incerto')
    await toggleCheckboxByLabelText(cdp, 'Já recebi um sinal')
    await waitForSelector(cdp, '#signal-amount')
    await setInputValueBySelector(cdp, '#signal-amount', '400,00')
    await setInputValueBySelector(cdp, '#signal-date', companyToday)

    await clickButtonByText(cdp, 'Revisar reserva')
    await waitForText(cdp, 'Confirmar reserva')

    // Intercepta a RESPOSTA do POST /rest/v1/rpc/create_reservation após commit no servidor
    let interceptedPost = false
    cdp.allowSimulatedNetworkErrors = true
    const offFetch = cdp.on('Fetch.requestPaused', async (params) => {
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
      patterns: [{ urlPattern: '*/rest/v1/rpc/create_reservation*', requestStage: 'Response' }],
    })

    await clickButtonByText(cdp, 'Confirmar reserva')
    await waitForText(cdp, 'Confirmação pendente')
    await waitForText(cdp, 'A resposta do servidor não chegou')

    await cdp.send('Fetch.disable')
    offFetch()
    cdp.allowSimulatedNetworkErrors = false

    if (!interceptedPost) {
      throw new Error('Fluxo 3: interceptação do POST create_reservation não disparou.')
    }

    // Confirma que sessionStorage gravou SOMENTE marcador opaco (sem cliente/valor financeiro!)
    const markerAudit = await cdp.eval(`(() => {
      const keys = Object.keys(window.sessionStorage).filter(k => k.startsWith('hm.neg01.pending-command.v1:'));
      const values = keys.map(k => window.sessionStorage.getItem(k) || '');
      return { keys, values };
    })()`)
    if (markerAudit.keys.length !== 1) {
      throw new Error(`Fluxo 3: esperava 1 marcador opaco em sessionStorage, obteve ${JSON.stringify(markerAudit)}`)
    }
    const rawMarker = markerAudit.values[0]
    if (rawMarker.includes('Cliente F5') || rawMarker.includes('120000') || rawMarker.includes('40000')) {
      throw new Error(`Fluxo 3: marcador vazou payload financeiro/cliente em sessionStorage: ${rawMarker}`)
    }

    // Recarrega a página real (F5) -> App direciona para Reservas com "Confirmação pendente" e "Prévia indisponível"
    await cdp.send('Page.reload')
    await waitForText(cdp, 'Confirmação pendente')
    await waitForText(cdp, 'Prévia indisponível')

    await clickButtonByText(cdp, 'Verificar no servidor')
    await waitForText(cdp, 'A reserva já estava gravada e foi recuperada sem duplicação')

    // Confirma no Postgres: exatamente 1 reserva e 1 entrada de R$ 400,00 (ZERO dupla gravação!)
    const f5ResRows = (
      await pgClient.query(
        `select id from public.reservations where company_id = $1 and customer_name = 'Cliente F5 Incerto'`,
        [companyId],
      )
    ).rows
    if (f5ResRows.length !== 1) {
      throw new Error(`Fluxo 3: esperava 1 reserva após recuperação F5, obteve ${f5ResRows.length}`)
    }
    const f5CashRows = (
      await pgClient.query(
        `select amount_cents from public.cash_entries where company_id = $1 and origin_reservation_id = $2`,
        [companyId, f5ResRows[0].id],
      )
    ).rows
    if (f5CashRows.length !== 1 || Number(f5CashRows[0].amount_cents) !== 40000) {
      throw new Error(`Fluxo 3: caixa duplicado ou divergente: ${JSON.stringify(f5CashRows)}`)
    }

    // =========================================================================
    // FLUXO 4 · Vencimento inclusivo + vencida com retenção explicitamente revisada
    // =========================================================================
    // Usa fusos em lados opostos da linha de data para atravessar o vencimento
    // sem alterar diretamente a validade imutável da reserva.
    const changeCompanyTimezone = async (timezone) => {
      const { rows } = await pgClient.query(
        `update public.companies set timezone = $1 where id = $2
         returning (now() at time zone timezone)::date::text as today`,
        [timezone, companyId],
      )
      return rows[0].today
    }
    const inclusiveDate = await changeCompanyTimezone('Etc/GMT+12')
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Reservas', '[role="tablist"]')
    await waitForText(cdp, 'Nova reserva')
    await clickButtonByText(cdp, 'Nova reserva')
    await waitForText(cdp, 'Unidades')

    await setInputValueBySelector(cdp, '#eligible-search', expItem.sku)
    await clickButtonByText(cdp, 'Buscar', 'section[aria-labelledby="titulo-unidades-reserva"]')
    await waitForText(cdp, expItem.title)
    await toggleCheckboxByLabelText(cdp, expItem.sku)
    await waitForText(cdp, '1 unidade selecionada')

    await setInputValueBySelector(cdp, '#reservation-price', '900,00')
    await setInputValueBySelector(cdp, '#reservation-expires', inclusiveDate)
    await setInputValueBySelector(cdp, '#reservation-customer', 'Cliente Vencimento E2E')
    await toggleCheckboxByLabelText(cdp, 'Já recebi um sinal')
    await waitForSelector(cdp, '#signal-amount')
    await setInputValueBySelector(cdp, '#signal-amount', '300,00')
    await setInputValueBySelector(cdp, '#signal-date', inclusiveDate)

    await clickButtonByText(cdp, 'Revisar reserva')
    await waitForText(cdp, 'Confirmar reserva')
    await clickButtonByText(cdp, 'Confirmar reserva')
    await waitForText(cdp, 'Reserva confirmada')
    await waitForText(cdp, 'Reserva de Cliente Vencimento E2E')

    // No próprio dia de vencimento (inclusivo): ainda está Aberta e a ação é "Cancelar reserva"
    await waitForText(cdp, 'Cancelar reserva')
    const isMarkedExpiredToday = await cdp.eval(
      `document.body.innerText.includes('Vencida — pendente de tratamento')`,
    )
    if (isMarkedExpiredToday) {
      throw new Error('Fluxo 4: reserva com expires_on = hoje NÃO pode ser vencida no dia inclusivo.')
    }

    // Avança a data de negócio com o fuso da empresa e reconsulta a reserva.
    const expResId = (
      await pgClient.query(
        `select id from public.reservations where company_id = $1 and customer_name = 'Cliente Vencimento E2E'`,
        [companyId],
      )
    ).rows[0]?.id
    if (!expResId) throw new Error('Fluxo 4: reserva de vencimento não encontrada no Postgres.')

    const afterExpiryDate = await changeCompanyTimezone('Pacific/Kiritimati')
    if (afterExpiryDate <= inclusiveDate) {
      throw new Error('Fluxo 4: o fuso do teste não mudou a data de negócio.')
    }
    await clickButtonByText(cdp, 'Atualizar')
    await waitForText(cdp, 'Vencida — pendente de tratamento')
    await waitForText(cdp, 'Encerrar reserva vencida')

    await clickButtonByText(cdp, 'Encerrar reserva vencida')
    await waitForSelector(cdp, '#close-reason')
    await setInputValueBySelector(cdp, '#close-reason', 'Prazo vencido sem retirada')

    // Tenta revisar SEM confirmar retenção -> bloqueado!
    await clickButtonByText(cdp, 'Revisar encerramento')
    await waitForText(cdp, 'A liberação fica bloqueada enquanto o sinal não é tratado')

    // Marca confirmação explícita de retenção + informa motivo -> revisa e confirma
    await toggleCheckboxByLabelText(cdp, 'Confirmo a retenção de R$ 300,00')
    await waitForSelector(cdp, '#close-retention-reason')
    await setInputValueBySelector(cdp, '#close-retention-reason', 'Retenção acordada por vencimento')
    await clickButtonByText(cdp, 'Revisar encerramento')
    await waitForText(cdp, 'Confirmar encerramento')
    await clickButtonByText(cdp, 'Confirmar encerramento')
    await waitForText(cdp, 'Reserva vencida encerrada')

    const expDb = (
      await pgClient.query(
        `select r.status, r.closed_action, r.retained_amount_cents, r.retention_confirmed_at,
                i.operational_status as item_status,
                (select count(*)::int from public.cash_entries ce where ce.origin_reservation_id = r.id) as cash_count
         from public.reservations r
         join public.reservation_items ri on ri.reservation_id = r.id
         join public.inventory_items i on i.id = ri.item_id
         where r.id = $1`,
        [expResId],
      )
    ).rows[0]
    if (
      expDb.status !== 'expired' ||
      expDb.closed_action !== 'expire' ||
      Number(expDb.retained_amount_cents) !== 30000 ||
      !expDb.retention_confirmed_at ||
      expDb.item_status !== 'available' ||
      Number(expDb.cash_count) !== 1
    ) {
      throw new Error(
        `Fluxo 4 (vencimento/retenção) inconsistente no Postgres: ${JSON.stringify(expDb)}`,
      )
    }
    await changeCompanyTimezone('America/Sao_Paulo')

    // =========================================================================
    // VIEWPORT 1280x800 · FLUXO 5: Seleção direta a partir do Estoque (além da pág. 1)
    // + tentativa concorrente com item indisponível + limpeza ao sair
    // =========================================================================
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })

    await clickButtonByText(cdp, 'Estoque', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Estoque físico')
    await assertViewportLayout(cdp, 'Estoque desktop (1280px)', false)

    // Busca unidade profunda (28ª, fora da 1ª página do Estoque/picker) e abre "Reservar unidade"
    await setInputValueBySelector(cdp, 'form[aria-label="Busca e filtros"] input[type="search"]', deepItem.sku)
    await clickButtonByText(cdp, 'Filtros')
    await clickButtonByText(cdp, 'Aplicar busca e filtros')
    await waitForText(cdp, deepTitle)
    await clickButtonByText(cdp, `Ver detalhe de ${deepTitle}`)
    await waitForText(cdp, 'Reservar unidade')

    await clickButtonByText(cdp, 'Reservar unidade')
    await waitForText(cdp, 'Nova reserva')
    // Consulta pontual por ID (getEligibleItemsByIds) pré-seleciona a unidade profunda!
    await waitForText(cdp, '1 unidade selecionada')
    await waitForText(cdp, deepItem.sku)

    // Simula indisponibilidade concorrente no banco ANTES da confirmação!
    await pgClient.query(
      `update public.inventory_items
          set operational_status = 'reserved',
              version = version + 1
        where id = $1`,
      [deepItem.id],
    )

    await setInputValueBySelector(cdp, '#reservation-price', '1800,00')
    await setInputValueBySelector(cdp, '#reservation-expires', plusFiveDays)
    await setInputValueBySelector(cdp, '#reservation-customer', 'Cliente Item Indisponivel')
    await clickButtonByText(cdp, 'Revisar reserva')
    await waitForText(cdp, 'Confirmar reserva')

    // O PostgREST sinaliza a rejeição de domínio P0422 com HTTP 500.
    // Verifica o código antes de desconsiderar apenas o log correspondente.
    const reservationRpcUrl = `${supabaseUrl}/rest/v1/rpc/create_reservation`
    let unavailableResponse = null
    const errorOffset = cdp.errors.length
    const offUnavailable = cdp.on('Fetch.requestPaused', async (params) => {
      try {
        if (params.request.method === 'POST' && params.request.url === reservationRpcUrl) {
          const response = await cdp.send('Fetch.getResponseBody', { requestId: params.requestId })
          const body = response.base64Encoded
            ? Buffer.from(response.body, 'base64').toString('utf8')
            : response.body
          unavailableResponse = { status: params.responseStatusCode, code: JSON.parse(body).code }
        }
      } catch {
        unavailableResponse = null
      } finally {
        await cdp.send('Fetch.continueResponse', { requestId: params.requestId }).catch(() => {})
      }
    })
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: reservationRpcUrl, requestStage: 'Response' }],
    })
    try {
      await clickButtonByText(cdp, 'Confirmar reserva')
      await waitForText(cdp, 'Nada foi gravado')
      await waitForText(cdp, 'não está mais disponível')
    } finally {
      await cdp.send('Fetch.disable')
      offUnavailable()
    }
    if (unavailableResponse?.code !== 'P0422') {
      throw new Error('Fluxo 5: o servidor não respondeu com a rejeição esperada de unidade indisponível.')
    }
    if (unavailableResponse.status === 500) {
      const resourceLog = cdp.errors.findIndex(
        (error, index) =>
          index >= errorOffset &&
          error.startsWith('Log error: Failed to load resource:') &&
          error.includes('status of 500') &&
          error.endsWith(`(${reservationRpcUrl})`),
      )
      if (resourceLog !== -1) cdp.errors.splice(resourceLog, 1)
    }

    const unavailableResCount = Number(
      (
        await pgClient.query(
          `select count(*)::int as cnt from public.reservations where company_id = $1 and customer_name = 'Cliente Item Indisponivel'`,
          [companyId],
        )
      ).rows[0]?.cnt ?? -1,
    )
    if (unavailableResCount !== 0) {
      throw new Error(
        `Fluxo 5: tentativa com unidade indisponível gravou ${unavailableResCount} reservas indevidamente.`,
      )
    }

    // Sai da sessão e confirma que sessionStorage não guarda marcadores de reserva
    await clickButtonByText(cdp, 'Sair', 'aside[aria-label="Navegação lateral do aplicativo"]')
    await waitForSelector(cdp, '#login-email')
    const leftoverMarkers = await cdp.eval(
      `Object.keys(window.sessionStorage).filter(k => k.startsWith('hm.neg01.pending-command.v1:'))`,
    )
    if (leftoverMarkers.length !== 0) {
      throw new Error(`Marcadores NEG-01 permaneceram após sair: ${JSON.stringify(leftoverMarkers)}`)
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E NEG-01: ${JSON.stringify(cdp.errors)}`)
    }

    console.log(
      JSON.stringify(
        {
          status: 'NEG01_REAL_APP_SUPABASE_E2E_OK',
          viewports: { mobile320: nav320, mobile390: nav390, desktop1280: true },
          flows: {
            ca05DepositForecastCashAndCrossNav: true,
            partialAndFullRefundThenCancelReleasesUnit: true,
            uncertainNetworkDropAndF5RecoveryZeroDoubleWrite: true,
            inclusiveExpiryAndExplicitRetentionReview: true,
            directInventoryShortcutBeyondPage1AndUnavailableRejection: true,
            signOutMarkerCleanup: true,
          },
          consoleErrors: 0,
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
    if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGTERM')
    if (viteProc && !viteProc.killed) viteProc.kill('SIGTERM')
    await pgClient.end().catch(() => undefined)
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

main().catch((err) => {
  console.error('[NEG-01 Real App+Supabase E2E FAILED]', err)
  process.exit(1)
})
