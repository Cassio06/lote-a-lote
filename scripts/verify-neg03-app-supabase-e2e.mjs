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
const APP_PORT = 4182
const CDP_PORT = 9232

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
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 1600)`)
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
      metrics.navCount !== 6 ||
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

async function assertFinanceVisualBaseInTheme(cdp, expectedTheme, companyToday, earlierDate) {
  await setInputValueBySelector(cdp, '#finance-date-from', companyToday)
  await setInputValueBySelector(cdp, '#finance-date-to', earlierDate)
  await clickButtonByText(cdp, 'Aplicar recorte')
  await waitForText(cdp, 'A data inicial não pode ser posterior à data final.')

  const result = await cdp.eval(`(() => {
    const theme = document.documentElement.dataset.theme;
    const invalidEl = document.getElementById('finance-date-from');
    const validEl = document.getElementById('finance-origin');
    if (!invalidEl || !validEl) return { ok: false, reason: 'missing_elements' };
    invalidEl.focus();

    const probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
    probe.style.color = 'var(--hm-attention)';
    const expectedAttentionRgb = getComputedStyle(probe).color;
    probe.style.color = 'var(--hm-action)';
    const expectedActionRgb = getComputedStyle(probe).color;
    probe.style.color = 'var(--hm-border)';
    const neutralBorderRgb = getComputedStyle(probe).color;
    probe.remove();

    const invalidFocusedBorder = getComputedStyle(invalidEl).borderTopColor;
    const validBlurredBorder = getComputedStyle(validEl).borderTopColor;
    validEl.focus();
    const validFocusedBorder = getComputedStyle(validEl).borderTopColor;
    validEl.blur();
    return {
      ok: true,
      theme,
      ariaInvalid: invalidEl.getAttribute('aria-invalid'),
      expectedAttentionRgb,
      expectedActionRgb,
      neutralBorderRgb,
      invalidFocusedBorder,
      validBlurredBorder,
      validFocusedBorder,
    };
  })()`)

  if (!result.ok) {
    throw new Error(`Falha ao inspecionar contraste do Financeiro (${expectedTheme}): ${JSON.stringify(result)}`)
  }
  if (result.theme !== expectedTheme) {
    throw new Error(`Tema esperado "${expectedTheme}", obtido "${result.theme}".`)
  }
  if (result.ariaInvalid !== 'true') {
    throw new Error(`#finance-date-from deveria estar com aria-invalid="true" em ${expectedTheme}.`)
  }
  if (result.invalidFocusedBorder !== result.expectedAttentionRgb) {
    throw new Error(
      `Regressão visual-base (${expectedTheme}): campo inválido focado no Financeiro perdeu borda de atenção! esperado=${result.expectedAttentionRgb} obtido=${result.invalidFocusedBorder}`,
    )
  }
  if (result.validBlurredBorder === result.expectedAttentionRgb || result.validBlurredBorder === result.neutralBorderRgb) {
    throw new Error(
      `Regressão visual-base (${expectedTheme}): campo válido #finance-origin não aplicou contraste 3:1 da base visual! obtido=${result.validBlurredBorder}`,
    )
  }
  if (result.validFocusedBorder !== result.expectedActionRgb) {
    throw new Error(
      `Regressão visual-base (${expectedTheme}): campo válido focado #finance-origin não aplicou borda --hm-action! esperado=${result.expectedActionRgb} obtido=${result.validFocusedBorder}`,
    )
  }

  // Limpa filtro inválido para deixar o Financeiro pronto
  await setInputValueBySelector(cdp, '#finance-date-from', '')
  await setInputValueBySelector(cdp, '#finance-date-to', '')
  await clickButtonByText(cdp, 'Aplicar recorte')
  await waitForText(cdp, 'Movimentos de caixa')
  return result
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-neg03-${runId}@exemplo.invalid`
  const password = `Sintetica!NEG03#${runId}`
  const companyName = `Loja E2E NEG-03 ${runId}`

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
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-neg03-real-e2e-'))

  try {
    const todayRes = await pgClient.query(
      `select (now() at time zone 'America/Sao_Paulo')::date::text as today`,
    )
    const companyToday = todayRes.rows[0]?.today
    if (!companyToday) throw new Error('Falha ao obter data da empresa no PostgreSQL.')
    const entryDate = addDaysIso(companyToday, -10)
    const exchangeDate = addDaysIso(companyToday, -4)
    const bootEffectiveDate = addDaysIso(companyToday, -2)

    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

    // Helper para semear aquisição com 1 ou mais unidades disponíveis
    async function seedLot(key, acqTitle, itemsSpec) {
      const totalCents = itemsSpec.reduce((acc, it) => acc + it.cost, 0)
      const { data: acqData, error: acqErr } = await authClient.rpc(
        'create_acquisition_with_items',
        {
          p_company_id: companyId,
          p_idempotency_key: `neg03-e2e-acq-${key}-${runId}`,
          p_acquisition_type: itemsSpec.length > 1 ? 'lot' : 'single_item',
          p_title: acqTitle,
          p_competence_date: entryDate,
          p_contracted_amount_cents: totalCents,
          p_allocation_mode: 'manual',
          p_notes: null,
          p_items: itemsSpec.map((it) => ({
            category: it.category,
            title: it.title,
            condition: 'used',
            allocated_cost_cents: it.cost,
            listed_price_cents: it.listed ?? 120000,
          })),
        },
      )
      if (acqErr) throw new Error(`Falha ao semear ${acqTitle}: ${acqErr.message}`)
      const row = Array.isArray(acqData) ? acqData[0] : acqData
      const created = row.response_payload.items

      for (let i = 0; i < created.length; i += 1) {
        const item = created[i]
        const { error: techErr } = await authClient.rpc('record_inventory_item_technical_event', {
          p_company_id: companyId,
          p_idempotency_key: `neg03-e2e-tech-${key}-${i}-${runId}`,
          p_item_id: item.id,
          p_expected_version: 1,
          p_record_kind: 'inspection',
          p_business_date: addDaysIso(companyToday, -8),
          p_summary: `Triagem ${item.title}`,
          p_target_status: 'available',
          p_direct_cost_cents: null,
          p_cost_description: null,
        })
        if (techErr) throw new Error(`Falha ao disponibilizar ${item.title}: ${techErr.message}`)
      }
      return created
    }

    // 1) Unidade CA-51 (1:1 com volta R$ 300 em data independente -> custo carregado R$ 700 -> revenda a prazo)
    const [unitCa51] = await seedLot('ca51', 'Lote CA-51 E2E', [
      { category: 'GPU', title: 'RTX 4060 Troca CA51', cost: 100000 },
    ])

    // 2) Lote CA-09 (2 unidades da mesma aquisição: R$ 1.000 + R$ 500 = R$ 1.500 -> troca multi-unidade)
    const [unitCa09A, unitCa09B] = await seedLot('ca09', 'Lote CA-09 E2E', [
      { category: 'GPU', title: 'RX 6750 XT Lote CA09', cost: 100000 },
      { category: 'Fonte', title: 'Fonte 750W Lote CA09', cost: 50000 },
    ])

    // 3) Unidade CA-10 (queda de rede após commit + F5 + reconciliação sem duplicação)
    const [unitCa10] = await seedLot('ca10', 'Lote CA-10 Recarga E2E', [
      { category: 'Fonte', title: 'Fonte Recarga Troca E2E', cost: 40000 },
    ])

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
          VITE_APP_NAME: 'Hardware Manager',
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
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    // === 1. Mobile 320px: login e verificação da navegação inferior (6 botões em 1 linha) ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 720,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })
    await waitForText(cdp, 'Entrar no Hardware Manager')

    await setInputValueBySelector(cdp, 'input[type="email"]', email)
    await setInputValueBySelector(cdp, 'input[type="password"]', password)
    await clickButtonByText(cdp, 'Entrar')
    await waitForText(cdp, companyName)
    const mobile320Nav = await assertViewportLayout(cdp, 'Início (320px)', true)

    // === 2. CA-51 (320px): Estoque -> "Trocar unidade" -> Troca 1:1 com volta em data independente ===
    await clickButtonByText(cdp, 'Estoque', 'nav[aria-label="Navegação inferior"]')
    await waitForText(cdp, 'RTX 4060 Troca CA51')
    await clickButtonByText(cdp, 'Ver detalhe de RTX 4060 Troca CA51')
    await waitForText(cdp, 'Trocar unidade')
    await clickButtonByText(cdp, 'Trocar unidade')
    await waitForText(cdp, 'Nova troca')
    await waitForText(cdp, `Valor atribuído a ${unitCa51.sku} (R$)`)

    await setInputByLabel(cdp, `Valor atribuído a ${unitCa51.sku} (R$)`, '1.100,00')
    await setInputByLabel(cdp, 'SKU da unidade recebida 1', 'GPU-CA51-REC')
    await setInputByLabel(cdp, 'Nome da unidade recebida 1', 'RTX 4070 Recebida CA51')
    await setInputByLabel(cdp, 'Categoria da unidade recebida 1', 'GPU')
    await setInputByLabel(cdp, 'Condição da unidade recebida 1', 'used')
    await setInputByLabel(cdp, 'Valor atribuído da unidade recebida 1 (R$)', '800,00')
    await clickRadioByLabel(cdp, 'Disponível para venda/troca')
    await setInputValueBySelector(cdp, '#exchange-date', exchangeDate)
    await clickRadioByLabel(cdp, 'Volta recebida na data efetiva')
    await setInputValueBySelector(cdp, '#exchange-boot-amount', '300,00')
    await setInputValueBySelector(cdp, '#exchange-boot-date', bootEffectiveDate)
    await setInputValueBySelector(cdp, '#exchange-counterparty', 'Parceiro CA-51 E2E')

    await clickButtonByText(cdp, 'Revisar troca')
    await waitForText(cdp, 'Revise antes de confirmar')
    await waitForText(cdp, '700,00')
    await waitForText(cdp, '300,00')
    await assertViewportLayout(cdp, 'Revisão troca CA-51 (320px)', true)

    await setCheckboxByLabel(cdp, 'Conferi a divisão do custo', true)
    await clickButtonByText(cdp, 'Confirmar troca')
    await waitForText(cdp, 'Parceiro CA-51 E2E')
    await waitForText(cdp, 'Cadeia e caixa em datas reais')
    await waitForText(cdp, '700,00')
    await assertViewportLayout(cdp, 'Detalhe troca CA-51 (320px)', true)

    // === 3. CA-09 (390px): Início -> "Abrir trocas" -> Troca multi-unidade (proporcional + ajuste manual) ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await clickButtonByText(cdp, 'Início', 'nav[aria-label="Navegação inferior"]')
    await waitForText(cdp, 'Abrir trocas')
    const mobile390Nav = await assertViewportLayout(cdp, 'Início (390px)', true)
    await clickButtonByText(cdp, 'Abrir trocas')
    await waitForText(cdp, 'Parceiro CA-51 E2E')
    await assertViewportLayout(cdp, 'Lista de trocas (390px)', true)

    await clickButtonByText(cdp, 'Nova troca')
    await waitForText(cdp, 'RX 6750 XT Lote CA09')
    await setCheckboxByLabel(cdp, unitCa09A.sku, true)
    await setCheckboxByLabel(cdp, unitCa09B.sku, true)
    await setInputByLabel(cdp, `Valor atribuído a ${unitCa09A.sku} (R$)`, '1.500,00')
    await setInputByLabel(cdp, `Valor atribuído a ${unitCa09B.sku} (R$)`, '850,00')

    await setInputByLabel(cdp, 'SKU da unidade recebida 1', 'GPU-CA09-1')
    await setInputByLabel(cdp, 'Nome da unidade recebida 1', 'RTX 4070 Ti CA09')
    await setInputByLabel(cdp, 'Categoria da unidade recebida 1', 'GPU')
    await setInputByLabel(cdp, 'Condição da unidade recebida 1', 'used')
    await setInputByLabel(cdp, 'Valor atribuído da unidade recebida 1 (R$)', '1.600,00')
    await clickRadioByLabel(cdp, 'Disponível para venda/troca (Unidade recebida 1)')

    await clickButtonByText(cdp, 'Adicionar unidade recebida')
    await setInputByLabel(cdp, 'SKU da unidade recebida 2', 'RAM-CA09-2')
    await setInputByLabel(cdp, 'Nome da unidade recebida 2', 'Memória DDR5 16GB CA09')
    await setInputByLabel(cdp, 'Categoria da unidade recebida 2', 'RAM')
    await setInputByLabel(cdp, 'Condição da unidade recebida 2', 'used')
    await setInputByLabel(cdp, 'Valor atribuído da unidade recebida 2 (R$)', '200,00')
    await clickRadioByLabel(cdp, 'Disponível para venda/troca (Unidade recebida 2)')

    await setInputValueBySelector(cdp, '#exchange-date', exchangeDate)
    await clickRadioByLabel(cdp, 'Volta recebida na data efetiva')
    await setInputValueBySelector(cdp, '#exchange-boot-amount', '550,00')
    await setInputValueBySelector(cdp, '#exchange-boot-date', bootEffectiveDate)
    await setInputValueBySelector(cdp, '#exchange-counterparty', 'Parceiro CA-09 E2E')

    await clickButtonByText(cdp, 'Revisar troca')
    await waitForText(cdp, 'Revise antes de confirmar')
    // Sugestão proporcional exata de CA-09:
    // 1.333,33 / 488,89 / 844,44 e 166,67 / 61,11 / 105,56
    await waitForText(cdp, '1.333,33')
    await waitForText(cdp, '488,89')
    await waitForText(cdp, '844,44')
    await waitForText(cdp, '166,67')
    await waitForText(cdp, '61,11')
    await waitForText(cdp, '105,56')

    // Exercita ajuste manual explícito conferido pelo servidor e retorno à sugestão proporcional
    await clickButtonByText(cdp, 'Ajustar divisão manualmente')
    await setInputByLabel(cdp, 'Custo de origem de GPU-CA09-1 (R$)', '1.200,00')
    await setInputByLabel(cdp, 'Parcela da volta de GPU-CA09-1 (R$)', '400,00')
    await setInputByLabel(cdp, 'Custo de origem de RAM-CA09-2 (R$)', '300,00')
    await setInputByLabel(cdp, 'Parcela da volta de RAM-CA09-2 (R$)', '150,00')
    await clickButtonByText(cdp, 'Conferir ajuste')
    await waitForText(cdp, 'Ajustado manualmente.')
    await waitForText(cdp, '800,00')
    await waitForText(cdp, '150,00')

    await clickButtonByText(cdp, 'Voltar à divisão proporcional')
    await waitForText(cdp, '844,44')
    await waitForText(cdp, '105,56')

    await setCheckboxByLabel(cdp, 'Conferi a divisão do custo', true)
    await clickButtonByText(cdp, 'Confirmar troca')
    await waitForText(cdp, 'Parceiro CA-09 E2E')
    await assertViewportLayout(cdp, 'Detalhe troca CA-09 (390px)', true)

    // === 4. Desktop 1280px: Revenda a prazo (sem caixa) + encerramento físico + retorno simétrico ===
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Nova venda')
    const desktopMetrics = await assertViewportLayout(cdp, 'Vendas (1280px)', false)

    await clickButtonByText(cdp, 'Nova venda')
    await waitForText(cdp, 'RTX 4070 Recebida CA51')
    await setCheckboxByLabel(cdp, 'GPU-CA51-REC', true)
    await setInputByLabel(cdp, 'Valor de venda de GPU-CA51-REC', '1.050,00')
    await setInputValueBySelector(cdp, '#sale-customer', 'Comprador Revenda Prazo E2E')
    // Sem recebimento imediato -> revenda 100% a prazo (saldo a receber R$ 1.050,00)
    await clickButtonByText(cdp, 'Revisar venda')
    await waitForText(cdp, 'Confirmar venda')
    await clickButtonByText(cdp, 'Confirmar venda')
    await waitForText(cdp, 'Venda para Comprador Revenda Prazo E2E')
    await waitForText(cdp, '700,00')
    await waitForText(cdp, '350,00')
    await waitForText(cdp, 'Ver troca de origem')

    // Caminho simétrico 1: Troca aberta pela LISTA -> Abrir venda -> Voltar à troca -> retorna à troca específica!
    await clickButtonByText(cdp, 'Trocas', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Parceiro CA-51 E2E')
    await waitForText(cdp, 'Parceiro CA-09 E2E')
    await clickButtonByText(cdp, 'GPU-CA51-REC')
    await waitForText(cdp, 'Cadeia e caixa em datas reais')
    // Semântica física explícita + saldo a receber em aberto (sem presumir caixa nem congelar D-22)
    await waitForText(cdp, 'Sem peças em estoque · R$ 1.050,00 a receber nas revendas')
    await waitForText(cdp, 'A receber nas revendas')
    await waitForText(cdp, 'D-22')

    await clickButtonByText(cdp, 'Abrir venda')
    await waitForText(cdp, 'Venda para Comprador Revenda Prazo E2E')
    await waitForText(cdp, 'Voltar à troca')
    await clickButtonByText(cdp, 'Voltar à troca')
    // Prova retorno ao detalhe específico da troca CA-51 (e não à lista)
    await waitForText(cdp, 'Parceiro CA-51 E2E')
    await waitForText(cdp, 'Sem peças em estoque · R$ 1.050,00 a receber nas revendas')
    await clickButtonByText(cdp, 'Voltar às trocas')
    await waitForText(cdp, 'Parceiro CA-09 E2E')

    // Caminho simétrico 2: Venda aberta pela LISTA -> Ver troca de origem -> Voltar à venda -> retorna à venda específica!
    await clickButtonByText(cdp, 'Vendas', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Comprador Revenda Prazo E2E')
    await clickButtonByText(cdp, 'Comprador Revenda Prazo E2E')
    await waitForText(cdp, 'Venda para Comprador Revenda Prazo E2E')
    await clickButtonByText(cdp, 'Ver troca de origem')
    await waitForText(cdp, 'Parceiro CA-51 E2E')
    await waitForText(cdp, 'Voltar à venda')
    await clickButtonByText(cdp, 'Voltar à venda')
    await waitForText(cdp, 'Venda para Comprador Revenda Prazo E2E')

    // === 5. Financeiro + Base visual aprovada (claro e escuro, foco/erro aria-invalid="true" e link Ver troca) ===
    await clickButtonByText(cdp, 'Financeiro', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Movimentos de caixa')
    await waitForText(cdp, '300,00')
    await waitForText(cdp, '550,00')
    const financeText = await cdp.eval(`(document.body.innerText || '').replace(/\\s+/g, ' ')`)
    for (const expectedLine of ['Entrada de R$ 300,00', 'Entrada de R$ 550,00']) {
      if (!financeText.includes(expectedLine)) {
        throw new Error(`Volta esperada não encontrada no Financeiro: "${expectedLine}".`)
      }
    }
    await clickButtonByText(cdp, 'Ver troca')
    await waitForText(cdp, 'Voltar ao financeiro')
    await clickButtonByText(cdp, 'Voltar ao financeiro')
    await waitForText(cdp, 'Movimentos de caixa')

    // Verifica contraste e borda de erro/foco no tema CLARO
    await clickButtonByText(cdp, 'Aparência', 'nav[aria-label="Navegação principal"]')
    await clickButtonByText(cdp, 'Claro')
    await clickButtonByText(cdp, 'Financeiro', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Movimentos de caixa')
    const lightVisualCheck = await assertFinanceVisualBaseInTheme(
      cdp,
      'light',
      companyToday,
      exchangeDate,
    )

    // Verifica contraste e borda de erro/foco no tema ESCURO
    await clickButtonByText(cdp, 'Aparência', 'nav[aria-label="Navegação principal"]')
    await clickButtonByText(cdp, 'Escuro')
    await clickButtonByText(cdp, 'Financeiro', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Movimentos de caixa')
    const darkVisualCheck = await assertFinanceVisualBaseInTheme(
      cdp,
      'dark',
      companyToday,
      exchangeDate,
    )

    // === 6. CA-10 + pós-F5: perda de resposta após commit -> recarga -> "Prévia indisponível" -> recuperação sem duplicação ===
    await clickButtonByText(cdp, 'Trocas', 'nav[aria-label="Navegação principal"]')
    await waitForText(cdp, 'Nova troca')
    await clickButtonByText(cdp, 'Nova troca')
    await waitForText(cdp, 'Fonte Recarga Troca E2E')
    await setCheckboxByLabel(cdp, unitCa10.sku, true)
    await setInputByLabel(cdp, `Valor atribuído a ${unitCa10.sku} (R$)`, '400,00')
    await setInputByLabel(cdp, 'SKU da unidade recebida 1', 'PSU-CA10-REC')
    await setInputByLabel(cdp, 'Nome da unidade recebida 1', 'Fonte 650W Recebida F5')
    await setInputByLabel(cdp, 'Categoria da unidade recebida 1', 'Fonte')
    await setInputByLabel(cdp, 'Condição da unidade recebida 1', 'used')
    await setInputByLabel(cdp, 'Valor atribuído da unidade recebida 1 (R$)', '300,00')
    await clickRadioByLabel(cdp, 'Disponível para venda/troca')
    await setInputValueBySelector(cdp, '#exchange-date', exchangeDate)
    await clickRadioByLabel(cdp, 'Volta recebida na data efetiva')
    await setInputValueBySelector(cdp, '#exchange-boot-amount', '100,00')
    await setInputValueBySelector(cdp, '#exchange-boot-date', bootEffectiveDate)
    await setInputValueBySelector(cdp, '#exchange-counterparty', 'Parceiro Recarga F5 E2E')

    await clickButtonByText(cdp, 'Revisar troca')
    await waitForText(cdp, 'Revise antes de confirmar')
    await setCheckboxByLabel(cdp, 'Conferi a divisão do custo', true)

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
      patterns: [{ urlPattern: '*/rest/v1/rpc/confirm_exchange*', requestStage: 'Response' }],
    })

    await clickButtonByText(cdp, 'Confirmar troca')
    await waitForText(cdp, 'Confirmação pendente')
    await waitForText(cdp, 'Verificar no servidor')

    await cdp.send('Fetch.disable')
    unsubscribeFetch()
    cdp.allowSimulatedNetworkErrors = false

    if (!interceptedPost) {
      throw new Error('Interceptação CDP não capturou o POST de confirm_exchange.')
    }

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
    await waitForText(cdp, 'A troca já estava gravada e foi recuperada sem duplicação')
    await clickButtonByText(cdp, 'Abrir troca')
    await waitForText(cdp, 'Parceiro Recarga F5 E2E')

    // === 7. Prova direta no PostgreSQL: zero duplicação, caixa exato e datas reais ===
    const cashCheck = await pgClient.query(
      `
        select entry_direction, entry_origin, amount_cents::text, effective_date::text
        from public.cash_entries
        where company_id = $1
        order by recorded_at asc, id asc
      `,
      [companyId],
    )
    const byOriginDir = cashCheck.rows.map(
      (e) => `${e.entry_origin}:${e.entry_direction}:${e.amount_cents}:${e.effective_date}`,
    )
    const expectedEntries = [
      `exchange_boot_receipt:inflow:30000:${bootEffectiveDate}`,
      `exchange_boot_receipt:inflow:55000:${bootEffectiveDate}`,
      `exchange_boot_receipt:inflow:10000:${bootEffectiveDate}`,
    ]
    if (JSON.stringify(byOriginDir) !== JSON.stringify(expectedEntries)) {
      throw new Error(
        `Caixa divergente no Postgres! Esperado=${JSON.stringify(expectedEntries)} Obtido=${JSON.stringify(byOriginDir)}`,
      )
    }

    const dbProof = await pgClient.query(
      `
        select
          (select count(*)::int from public.exchanges where company_id = $1) as exchanges_total,
          (select count(*)::int from public.exchanges where company_id = $1 and counterparty_name = 'Parceiro Recarga F5 E2E') as f5_exchanges,
          (select count(*)::int from public.inventory_items where company_id = $1 and sku = 'PSU-CA10-REC') as f5_received_items,
          (select count(*)::int from public.inventory_item_events where company_id = $1 and item_id = $2 and event_type = 'traded_out') as f5_traded_out,
          (select operational_status from public.inventory_items where company_id = $1 and id = $2) as f5_delivered_status
      `,
      [companyId, unitCa10.id],
    )
    const proof = dbProof.rows[0]
    if (
      proof.exchanges_total !== 3 ||
      proof.f5_exchanges !== 1 ||
      proof.f5_received_items !== 1 ||
      proof.f5_traded_out !== 1 ||
      proof.f5_delivered_status !== 'traded'
    ) {
      throw new Error(`Estado inconsistente no Postgres após NEG-03 E2E: ${JSON.stringify(proof)}`)
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E NEG-03: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyId,
          mobile320Nav,
          mobile390Nav,
          desktopMetrics,
          lightVisualCheck: {
            theme: lightVisualCheck.theme,
            invalidFocusedBorder: lightVisualCheck.invalidFocusedBorder,
            validBlurredBorder: lightVisualCheck.validBlurredBorder,
            validFocusedBorder: lightVisualCheck.validFocusedBorder,
          },
          darkVisualCheck: {
            theme: darkVisualCheck.theme,
            invalidFocusedBorder: darkVisualCheck.invalidFocusedBorder,
            validBlurredBorder: darkVisualCheck.validBlurredBorder,
            validFocusedBorder: darkVisualCheck.validFocusedBorder,
          },
          cashEntries: byOriginDir,
          dbProof: proof,
          consoleErrors: cdp.errors.length,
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
    if (chromeProc && !chromeProc.killed) {
      chromeProc.kill('SIGTERM')
    }
    if (viteProc && !viteProc.killed) {
      viteProc.kill('SIGTERM')
    }
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await pgClient.end().catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E NEG-03 App + Supabase:', err)
  process.exit(1)
})
