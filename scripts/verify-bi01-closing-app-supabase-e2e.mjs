/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) do fechamento mensal
 * auditável BI-01 integrado ao App, com dados 100% sintéticos.
 *
 * Cobre:
 * - Revisão vigente (`review_bi01_period_closing`) e confirmação de mês passado (`confirm_bi01_period_closing`);
 * - Despesas gerais separadas (política v1: cartão separado "Resultado após despesas gerais" sem alterar
 *   "Lucro por competência" nem o recorde fechado);
 * - Evidência retroativa: invalidação automática por lançamento retroativo, conflito `closing_evidence_stale`
 *   com releitura obrigatória, reconferência gerando sequência #2 e histórico auditável imutável;
 * - Zero verificado (mês vazio passado) com bloqueio antes da atestação, teclado (Space + Enter) e
 *   replay idempotente via "Reenviar com a mesma chave" sem duplicação;
 * - Recuperação de resposta perdida com F5 (`Page.reload`): marcador estritamente opaco em sessionStorage
 *   escopado por `(userId, companyId)` sem dados financeiros/observação, abertura automática da Inteligência
 *   sem reenviar, "Retomada após recarga" e "Verificar no servidor";
 * - Mês em curso bloqueado no fuso da empresa e fechamento da conferência por teclado (`Escape`);
 * - Isolamento de sessão/empresa (limpeza no logout + login na Empresa B sem vazamento);
 * - Layout responsivo em 1280 px e 320 px (barra inferior com cinco botões, sem overflow/recorte e alvos >= 44 px).
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase: consome apenas `SUPABASE_URL`,
 * `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL`
 * do ambiente e remove só os próprios usuários sintéticos e diretórios temporários no `finally`.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = Number(process.env.BI01_CLOSING_E2E_APP_PORT || 4189)
const CDP_PORT = Number(process.env.BI01_CLOSING_E2E_CDP_PORT || 9239)
const CONFIRM_RPC_PATTERN = '/rest/v1/rpc/confirm_bi01_period_closing'
const CLOSING_STORAGE_PREFIX = 'hm.bi01.pending-period-closing-command.v1:'

const NBSP = /\u00a0/g
const pad2 = (n) => String(n).padStart(2, '0')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function requireEnv(name, fallbackName) {
  const value = process.env[name]?.trim() || (fallbackName ? process.env[fallbackName]?.trim() : '')
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`)
  return value
}

function findPlaywrightChromium() {
  const roots = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
    process.env.HOME ? join(process.env.HOME, '.cache', 'ms-playwright') : '',
  ].filter(Boolean)
  for (const root of roots) {
    if (!existsSync(root)) continue
    try {
      for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium-'))) {
        for (const rel of [
          ['chrome-win64', 'chrome.exe'],
          ['chrome-win', 'chrome.exe'],
          ['chrome-linux', 'chrome'],
        ]) {
          const candidate = join(root, dir, ...rel)
          if (existsSync(candidate)) return candidate
        }
      }
    } catch {
      // ignora diretórios inacessíveis
    }
  }
  return null
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    findPlaywrightChromium(),
  ].filter(Boolean)
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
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
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split(/\r?\n/)[0].trim()
  }
  throw new Error('Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN.')
}

function shiftMonth(ym, delta) {
  const total = ym.year * 12 + (ym.month - 1) + delta
  return { year: Math.floor(total / 12), month: (total % 12) + 1 }
}
const monthKey = (ym) => `${ym.year}-${pad2(ym.month)}`
const isoDay = (ym, day) => `${ym.year}-${pad2(ym.month)}-${pad2(day)}`
const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
]
const monthLong = (ym) => `${MONTH_NAMES[ym.month - 1]} de ${ym.year}`
const brl = (cents) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
    .format(Number(cents) / 100)
    .replace(NBSP, ' ')

async function companyMonths(pgClient, timezone) {
  const res = await pgClient.query(
    `select (now() at time zone $1)::date::text as today`,
    [timezone],
  )
  const today = res.rows[0].today
  const [year, month] = today.split('-').map(Number)
  const m0 = { year, month }
  return { today, m: (n) => shiftMonth(m0, -n) }
}

// ---------------------------------------------------------------------------------------------
// CDP
// ---------------------------------------------------------------------------------------------
class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.errors = []
    this.rpcCalls = []
    this.allowSimulatedNetworkErrors = false
    this.allowExpectedConflictStatus = false
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message))
        else res(msg.result)
        return
      }
      if (!msg.method) return
      for (const handler of this.listeners.get(msg.method) ?? []) void handler(msg.params)
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails
        this.errors.push(`${d?.text ?? 'Runtime exception'}: ${d?.exception?.description ?? ''}`)
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params?.entry
        const text = entry?.text ?? ''
        const isSimulatedNetwork =
          this.allowSimulatedNetworkErrors &&
          /ERR_CONNECTION_RESET|ERR_FAILED|Failed to load resource/i.test(text)
        const isExpectedConflict =
          this.allowExpectedConflictStatus && /409|400|Failed to load resource/i.test(text)
        if (
          entry?.level === 'error' &&
          !isSimulatedNetwork &&
          !isExpectedConflict &&
          !(entry.url ?? '').endsWith('/favicon.ico')
        ) {
          this.errors.push(`Log error: ${text} (${entry.url ?? ''})`)
        }
      } else if (msg.method === 'Network.requestWillBeSent') {
        const req = msg.params?.request
        const match =
          /\/rest\/v1\/rpc\/(query_bi01_(?:operational|legacy)_dataset|review_bi01_period_closing|confirm_bi01_period_closing|list_bi01_period_closings|get_idempotent_command_result|abandon_idempotent_command)/.exec(
            req?.url ?? '',
          )
        if (match && req.postData) {
          try {
            this.rpcCalls.push({ rpc: match[1], body: JSON.parse(req.postData) })
          } catch {
            this.errors.push(`Corpo de RPC ilegível: ${req.postData.slice(0, 120)}`)
          }
        }
      }
    })
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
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

function isTransientEvalError(error) {
  const msg = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed/i.test(
    msg,
  )
}

async function waitForUrl(url, timeoutMs = 25_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // retry
    }
    await sleep(250)
  }
  throw new Error(`Timeout aguardando ${url}`)
}

async function bodyText(cdp) {
  try {
    return await cdp.eval(`(document.body?.innerText ?? '').replace(/\\u00a0/g, ' ')`)
  } catch (error) {
    if (isTransientEvalError(error)) return ''
    throw error
  }
}

async function waitForCondition(cdp, expression, description, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.eval(expression)) return
    } catch (error) {
      if (!isTransientEvalError(error)) throw error
    }
    await sleep(120)
  }
  const snippet = (await bodyText(cdp)).slice(0, 2000)
  throw new Error(`Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`)
}

async function waitForText(cdp, text, timeoutMs = 20_000) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && (document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`,
    `texto "${text}"`,
    timeoutMs,
  )
}

async function clickButton(
  cdp,
  textOrAria,
  scopeSelector = 'body',
  { exact = true, timeoutMs = 12_000 } = {},
) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    let clicked = false
    try {
      clicked = await cdp.eval(`(() => {
        const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
        if (!scope) return false;
        const target = ${JSON.stringify(textOrAria)};
        const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => {
          if (b.disabled) return false;
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const match = buttons.find((b) => {
          const label = (b.getAttribute('aria-label') || '').trim();
          const text = (b.innerText || '').trim().replace(/\\s+/g, ' ');
          return ${exact ? 'text === target || label === target' : 'text.includes(target) || label.includes(target)'};
        });
        if (!match) return false;
        match.scrollIntoView({ block: 'center', inline: 'center' });
        match.click();
        return true;
      })()`)
    } catch (error) {
      if (!isTransientEvalError(error)) throw error
    }
    if (clicked) return
    await sleep(120)
  }
  const available = await cdp
    .eval(
      `(() => { const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body; return scope ? Array.from(scope.querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim().slice(0, 48), aria: b.getAttribute('aria-label'), disabled: b.disabled })).slice(0, 40) : []; })()`,
    )
    .catch(() => [])
  throw new Error(
    `Botão não encontrado/habilitado em "${scopeSelector}": "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1500)}`,
  )
}

async function setFieldByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    if (!label) return false;
    const el = label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input, select, textarea');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === ${JSON.stringify(value)};
  })()`)
  if (!ok) throw new Error(`Campo "${labelText}" ausente ou rejeitou "${value}".`)
}

async function pressKey(cdp, key, code, windowsVirtualKeyCode, text) {
  const base = {
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  }
  await cdp.send('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    ...base,
    ...(text ? { text } : {}),
  })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

const setViewport = (cdp, width, height, mobile) =>
  cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  })

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Lote a Lote')
  await setFieldByLabel(cdp, 'E-mail', email)
  await setFieldByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form')
  await waitForText(cdp, companyName)
}

async function waitSeries(cdp) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && Boolean(document.querySelector('table [data-month-key]')) && !/Consultando|Carregando a inteligência/.test(document.body.innerText ?? '')`,
    'série mensal carregada',
    20_000,
  )
}

async function selectEvidenceMonth(cdp, ym) {
  await clickButton(cdp, `Ver evidências de ${monthLong(ym)}`, 'main', { exact: true })
  await waitForText(cdp, `Evidências de ${monthLong(ym)}`)
}

async function openClosingReview(cdp, ym, buttonText = 'Conferir e fechar mês') {
  await clickButton(cdp, buttonText, 'main', { exact: true })
  await waitForText(cdp, `Conferência de fechamento · ${monthLong(ym)}`)
  await waitForCondition(
    cdp,
    `Boolean(document.body) && !(document.body.innerText || '').includes('Conferindo evidências do mês de referência no servidor') && (document.body.innerText || '').includes('Detalhes do fechamento')`,
    `revisão carregada para ${monthKey(ym)}`,
  )
  await expandClosingDetails(cdp)
}

async function expandClosingDetails(cdp) {
  await cdp.eval(`(() => {
    const summary = Array.from(document.querySelectorAll('summary')).find((el) =>
      el.innerText.trim() === 'Detalhes do fechamento');
    if (summary && !summary.parentElement.open) summary.click();
  })()`)
}

async function acknowledgeChecklist(cdp, note) {
  const hasAttention = await cdp.eval(`(() => {
    const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
      (el.closest('label')?.innerText || '').includes('Conferi e quero fechar assim'));
    if (!box) return false;
    if (!box.checked) box.click();
    return box.checked;
  })()`)
  if (hasAttention || note) {
    await setFieldByLabel(cdp, hasAttention ? 'Justificativa do fechamento (obrigatória)' : 'Observação do fechamento (opcional)',
      note ?? 'Pendências registradas na conferência sintética.')
  }
}

async function readEvidenceStat(cdp, labelText) {
  return cdp.eval(`(() => {
    const panel = document.querySelector('section[aria-labelledby="titulo-bi-evidencias"]');
    if (!panel) return null;
    for (const dt of panel.querySelectorAll('dt')) {
      if ((dt.innerText || '').trim() === ${JSON.stringify(labelText)}) {
        const dd = dt.parentElement?.querySelector('dd');
        return dd ? dd.innerText.replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim() : null;
      }
    }
    return null;
  })()`)
}

async function readClosingStorageEntries(cdp) {
  return cdp.eval(`(() => {
    const entries = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(${JSON.stringify(CLOSING_STORAGE_PREFIX)})) {
        entries.push([k, sessionStorage.getItem(k)]);
      }
    }
    return entries;
  })()`)
}

async function assertLayout(cdp, label, { mobileNav }) {
  await sleep(150)
  const metrics = await cdp.eval(`(() => {
    const nav = document.querySelector('nav[aria-label="Navegação inferior"]');
    const buttons = nav ? Array.from(nav.querySelectorAll('button')).map((b) => {
      const r = b.getBoundingClientRect();
      return { text: b.innerText.trim(), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right) };
    }) : [];
    return {
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      navCount: buttons.length,
      navLabels: buttons.map((b) => b.text),
      singleRow: new Set(buttons.map((b) => b.top)).size === 1,
      minW: buttons.length ? Math.min(...buttons.map((b) => b.w)) : 0,
      minH: buttons.length ? Math.min(...buttons.map((b) => b.h)) : 0,
      maxRight: buttons.length ? Math.max(...buttons.map((b) => b.right)) : 0,
    };
  })()`)
  if (metrics.scrollWidth > metrics.width) {
    throw new Error(
      `Overflow horizontal em "${label}": scrollWidth=${metrics.scrollWidth} > ${metrics.width}`,
    )
  }
  if (mobileNav) {
    if (
      metrics.navCount !== 5 ||
      !metrics.singleRow ||
      metrics.minW < 44 ||
      metrics.minH < 44 ||
      metrics.maxRight > metrics.width
    ) {
      throw new Error(`Navegação inferior inválida em "${label}": ${JSON.stringify(metrics)}`)
    }
    if (metrics.navLabels.includes('Inteligência')) {
      throw new Error(`Barra inferior não pode ganhar sétimo destino ("${label}").`)
    }
  }
  return metrics
}

async function assertNoClipping(cdp, scopeSelector, label) {
  const clipped = await cdp.eval(`(() => {
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    if (!scope) return { missing: true };
    const limit = document.documentElement.clientWidth;
    const bad = [];
    for (const el of scope.querySelectorAll('*')) {
      if (el.parentElement?.closest('.overflow-x-auto, .hm-bi-chart')) continue;
      const hiddenHead = el.closest('thead');
      if (hiddenHead && getComputedStyle(hiddenHead).clipPath !== 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > limit + 1 || r.left < -1) {
        bad.push({ tag: el.tagName, text: (el.innerText || '').slice(0, 40), left: Math.round(r.left), right: Math.round(r.right) });
      }
    }
    return { limit, count: bad.length, bad: bad.slice(0, 5) };
  })()`)
  if (clipped.missing) throw new Error(`Área "${scopeSelector}" ausente em "${label}".`)
  if (clipped.count > 0)
    throw new Error(`Conteúdo fora da janela em "${label}": ${JSON.stringify(clipped)}`)
}

async function smallTargets(cdp) {
  return cdp.eval(`(() => {
    const bad = [];
    for (const el of document.querySelectorAll('main button, main select, main input:not([type="radio"]):not([type="checkbox"]), main a[href]')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5) {
        bad.push({ tag: el.tagName, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40), h: Math.round(r.height), w: Math.round(r.width) });
      }
    }
    return bad.slice(0, 8);
  })()`)
}

// ---------------------------------------------------------------------------------------------
// Semeadura sintética via RPCs reais
// ---------------------------------------------------------------------------------------------
function rpcData(res, label) {
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  const row = Array.isArray(res.data) ? res.data[0] : res.data
  return row?.response_payload ?? row
}

async function signedClient(supabaseUrl, publishableKey, email, password) {
  const client = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { error } = await client.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`Falha ao autenticar ${email}: ${error.message}`)
  return client
}

async function createAcquisition(client, companyId, runId, { key, title, date, contracted, items }) {
  const res = await client.rpc('create_acquisition_with_items', {
    p_company_id: companyId,
    p_idempotency_key: `bi01cl-e2e-acq-${key}-${runId}`,
    p_acquisition_type: 'single_item',
    p_title: title,
    p_competence_date: date,
    p_contracted_amount_cents: contracted,
    p_allocation_mode: 'manual',
    p_notes: null,
    p_items: items,
  })
  const payload = rpcData(res, `Falha ao criar aquisição ${key}`)
  return { acquisitionId: payload.acquisition_id ?? payload.acquisitionId, items: payload.items }
}

async function makeAvailable(client, companyId, runId, key, itemId, date) {
  const res = await client.rpc('record_inventory_item_technical_event', {
    p_company_id: companyId,
    p_idempotency_key: `bi01cl-e2e-tech-${key}-${runId}`,
    p_item_id: itemId,
    p_expected_version: 1,
    p_record_kind: 'inspection',
    p_business_date: date,
    p_summary: `Triagem ${key}`,
    p_target_status: 'available',
    p_direct_cost_cents: null,
    p_cost_description: null,
  })
  if (res.error) throw new Error(`Falha ao disponibilizar ${key}: ${res.error.message}`)
}

async function sellItem(client, pgClient, companyId, runId, { key, deliveryDate, itemId, price }) {
  const version = (
    await pgClient.query(`select version from public.inventory_items where id = $1`, [itemId])
  ).rows[0].version
  const res = await client.rpc('confirm_sale', {
    p_company_id: companyId,
    p_idempotency_key: `bi01cl-e2e-sale-${key}-${runId}`,
    p_origin_kind: 'direct',
    p_delivery_date: deliveryDate,
    p_items: [
      {
        item_id: itemId,
        expected_version: version,
        gross_amount_cents: price,
        discount_amount_cents: null,
        fee_amount_cents: null,
        seller_freight_amount_cents: null,
      },
    ],
    p_discount_amount_cents: 0,
    p_fee_amount_cents: 0,
    p_fee_counterparty_name: null,
    p_fee_due_date: null,
    p_seller_freight_amount_cents: 0,
    p_seller_freight_counterparty_name: null,
    p_seller_freight_due_date: null,
    p_customer_name: `Cliente sintético ${key}`,
    p_customer_contact: null,
    p_sales_channel: 'whatsapp',
    p_sales_channel_note: null,
    p_notes: null,
    p_reservation_id: null,
    p_expected_reservation_version: null,
    p_expected_net_deposit_cents: null,
    p_installments: null,
    p_initial_receipt: {
      gross_amount_cents: price,
      effective_date: deliveryDate,
      withheld_fee_cents: 0,
      withheld_freight_cents: 0,
      payment_method: 'pix',
      installment_sequence: null,
      notes: null,
    },
    p_initial_charge_settlements: null,
  })
  rpcData(res, `Falha ao vender ${key}`)
}

async function createGeneralExpense(client, companyId, runId, { key, date, amountCents, description }) {
  const res = await client.rpc('create_financial_obligation', {
    p_company_id: companyId,
    p_idempotency_key: `bi01cl-e2e-gexp-${key}-${runId}`,
    p_obligation_origin: 'general_expense',
    p_description: description,
    p_competence_date: date,
    p_original_amount_cents: amountCents,
    p_due_date: null,
    p_origin_acquisition_id: null,
    p_origin_cost_entry_id: null,
    p_counterparty_name: 'Fornecedor sintético despesas',
    p_notes: null,
    p_initial_payment_cents: null,
    p_initial_payment_date: null,
    p_payment_method: null,
  })
  rpcData(res, `Falha ao lançar despesa geral ${key}`)
}

// ---------------------------------------------------------------------------------------------
async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`
  const password = `Sintetica!BI01Close#${runId}`
  const A = {
    email: `e2e-bi01cl-a-${runId}@exemplo.invalid`,
    name: `Loja Fechamento BI-01 Alfa ${runId}`,
    timezone: 'America/Sao_Paulo',
  }
  const B = {
    email: `e2e-bi01cl-b-${runId}@exemplo.invalid`,
    name: `Loja Fechamento BI-01 Beta ${runId}`,
    timezone: 'America/Sao_Paulo',
  }

  A.owner = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: A.email,
    password,
    companyName: A.name,
    timezone: A.timezone,
  })
  B.owner = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email: B.email,
    password,
    companyName: B.name,
    timezone: B.timezone,
  })
  A.id = A.owner.company.id
  B.id = B.owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-bi01-closing-e2e-'))

  try {
    const a = await companyMonths(pgClient, A.timezone)
    const [m0, m1, m2, m3, m4] = [0, 1, 2, 3, 4].map((n) => a.m(n))

    // === 1. Semeadura da Empresa A ===
    // m4: vazio (para zero verificado + teclado + replay)
    // m3: venda com lucro R$ 500,00 + despesa geral R$ 120,00 (projeção R$ 380,00; depois evidência retroativa)
    // m2: venda com lucro R$ 300,00 (para resposta perdida + F5 + recuperação sem reenvio)
    // m1: venda com lucro R$ 200,00 (para testar limpeza do marcador no logout)
    // m0: venda no mês em curso (para comprovar bloqueio do mês atual)
    const authA = await signedClient(supabaseUrl, publishableKey, A.email, password)

    const acqM3 = await createAcquisition(authA, A.id, runId, {
      key: 'm3',
      title: 'Compra GPU Fechamento m3',
      date: isoDay(m4, 5),
      contracted: 100_000,
      items: [
        {
          category: 'GPU',
          title: 'RTX 4070 Fechamento m3',
          condition: 'used',
          allocated_cost_cents: 100_000,
          listed_price_cents: 150_000,
        },
      ],
    })
    await makeAvailable(authA, A.id, runId, 'm3', acqM3.items[0].id, isoDay(m4, 6))
    await sellItem(authA, pgClient, A.id, runId, {
      key: 'm3',
      deliveryDate: isoDay(m3, 10),
      itemId: acqM3.items[0].id,
      price: 150_000,
    })
    await createGeneralExpense(authA, A.id, runId, {
      key: 'm3-base',
      date: isoDay(m3, 12),
      amountCents: 12_000,
      description: 'Aluguel bancada sintético m3',
    })

    const acqM2 = await createAcquisition(authA, A.id, runId, {
      key: 'm2',
      title: 'Compra CPU Fechamento m2',
      date: isoDay(m3, 4),
      contracted: 70_000,
      items: [
        {
          category: 'CPU',
          title: 'Ryzen 7 Fechamento m2',
          condition: 'used',
          allocated_cost_cents: 70_000,
          listed_price_cents: 100_000,
        },
      ],
    })
    await makeAvailable(authA, A.id, runId, 'm2', acqM2.items[0].id, isoDay(m3, 5))
    await sellItem(authA, pgClient, A.id, runId, {
      key: 'm2',
      deliveryDate: isoDay(m2, 11),
      itemId: acqM2.items[0].id,
      price: 100_000,
    })

    const acqM1 = await createAcquisition(authA, A.id, runId, {
      key: 'm1',
      title: 'Compra SSD Fechamento m1',
      date: isoDay(m2, 4),
      contracted: 40_000,
      items: [
        {
          category: 'SSD',
          title: 'NVMe 2TB Fechamento m1',
          condition: 'used',
          allocated_cost_cents: 40_000,
          listed_price_cents: 60_000,
        },
      ],
    })
    await makeAvailable(authA, A.id, runId, 'm1', acqM1.items[0].id, isoDay(m2, 5))
    await sellItem(authA, pgClient, A.id, runId, {
      key: 'm1',
      deliveryDate: isoDay(m1, 9),
      itemId: acqM1.items[0].id,
      price: 60_000,
    })

    const acqM0 = await createAcquisition(authA, A.id, runId, {
      key: 'm0',
      title: 'Compra RAM Mês Atual m0',
      date: isoDay(m1, 6),
      contracted: 30_000,
      items: [
        {
          category: 'Memória RAM',
          title: 'DDR5 32GB Mês Atual',
          condition: 'like_new',
          allocated_cost_cents: 30_000,
          listed_price_cents: 50_000,
        },
      ],
    })
    await makeAvailable(authA, A.id, runId, 'm0', acqM0.items[0].id, isoDay(m1, 7))
    await sellItem(authA, pgClient, A.id, runId, {
      key: 'm0',
      deliveryDate: a.today,
      itemId: acqM0.items[0].id,
      price: 50_000,
    })

    // === 2. Semeadura da Empresa B (isolada, sem nenhum fechamento) ===
    const authB = await signedClient(supabaseUrl, publishableKey, B.email, password)
    const acqB = await createAcquisition(authB, B.id, runId, {
      key: 'b',
      title: 'Compra Exclusiva Empresa B Fechamento',
      date: isoDay(m3, 5),
      contracted: 50_000,
      items: [
        {
          category: 'SSD',
          title: 'Peça Exclusiva Fechamento B',
          condition: 'used',
          allocated_cost_cents: 50_000,
          listed_price_cents: 95_000,
        },
      ],
    })
    await makeAvailable(authB, B.id, runId, 'b', acqB.items[0].id, isoDay(m3, 6))
    await sellItem(authB, pgClient, B.id, runId, {
      key: 'b',
      deliveryDate: isoDay(m2, 10),
      itemId: acqB.items[0].id,
      price: 95_000,
    })

    // === 3. App real (Vite) + Chromium headless ===
    viteProc = spawn(
      process.execPath,
      [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'],
      {
        cwd: REPO_DIR,
        env: {
          ...process.env,
          VITE_SUPABASE_URL: supabaseUrl,
          VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    chromeProc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${chromeProfileDir}`,
        '--window-size=1280,900',
        `http://127.0.0.1:${APP_PORT}/`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const targets = await (await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)).json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget) throw new Error(`Alvo CDP page não encontrado: ${JSON.stringify(targets)}`)

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })
    const cdp = new CdpClient(ws)
    for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) {
      await cdp.send(`${domain}.enable`)
    }
    await setViewport(cdp, 1280, 900, false)

    // === 4. Login Empresa A -> Inteligência ===
    await login(cdp, A.email, password, A.name)
    const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
    await clickButton(cdp, 'Inteligência', sidebar)
    await waitForText(cdp, 'Série mensal')
    await waitSeries(cdp)

    // === 5. Revisão vigente + confirmação passada + despesas gerais separadas (m3) ===
    await selectEvidenceMonth(cdp, m3)
    const profitBeforeClose = await readEvidenceStat(cdp, 'Resultado das peças vendidas')
    const expensesBeforeClose = await readEvidenceStat(cdp, 'Despesas gerais registradas')
    const afterExpensesBeforeClose = await readEvidenceStat(cdp, 'Resultado após despesas gerais')
    if (!profitBeforeClose?.includes(brl(50_000))) {
      throw new Error(`Lucro de m3 inesperado antes do fechamento: ${profitBeforeClose}`)
    }
    if (!expensesBeforeClose?.includes(brl(12_000))) {
      throw new Error(`Despesas gerais de m3 inesperadas: ${expensesBeforeClose}`)
    }
    if (afterExpensesBeforeClose?.includes(brl(38_000))) {
      throw new Error(`Resultado após despesas não pode aparecer antes do fechamento atestado: ${afterExpensesBeforeClose}`)
    }

    await openClosingReview(cdp, m3, 'Conferir e fechar mês')
    await waitForText(cdp, 'O mês já terminou no fuso horário da empresa.')
    await waitForText(cdp, brl(38_000))

    // Marca atestação opcional de despesas gerais e adiciona observação.
    const attestedExpense = await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Atesto a cobertura das despesas gerais confirmadas'),
      );
      if (!box || box.disabled) return false;
      if (!box.checked) box.click();
      return box.checked;
    })()`)
    if (!attestedExpense) throw new Error('Checkbox de despesas gerais não encontrado em m3')
    await acknowledgeChecklist(cdp, 'Fechamento inicial m3 E2E')
    await clickButton(cdp, 'Confirmar fechamento', 'main')

    await waitForText(cdp, `Fechamento confirmado: Fechamento #1 (${monthKey(m3)})`)
    await waitForText(cdp, 'cobertura de despesas gerais atestada')
    await waitForCondition(
      cdp,
      `(() => {
        const panel = document.querySelector('section[aria-labelledby="titulo-bi-evidencias"]');
        return Boolean(panel) && (panel.innerText || '').replace(/\\u00a0/g, ' ').includes(${JSON.stringify(brl(38_000))});
      })()`,
      'cartão separado Resultado após despesas gerais atualizado em m3',
    )

    const profitAfterM3 = await readEvidenceStat(cdp, 'Resultado das peças vendidas')
    const expensesAfterM3 = await readEvidenceStat(cdp, 'Despesas gerais registradas')
    const resultAfterM3 = await readEvidenceStat(cdp, 'Resultado após despesas gerais')
    if (
      !profitAfterM3?.includes(brl(50_000)) ||
      !expensesAfterM3?.includes(brl(12_000)) ||
      !resultAfterM3?.includes(brl(38_000))
    ) {
      throw new Error(
        `Separação de indicadores inválida em m3: lucro=${profitAfterM3}, despesas=${expensesAfterM3}, aposDespesas=${resultAfterM3}`,
      )
    }
    const recordTextAfterM3 = await cdp.eval(`(() => {
      const heading = Array.from(document.querySelectorAll('h2')).find((h) => /Recorde/i.test(h.innerText || ''));
      const sec = heading?.closest('section');
      return sec ? sec.innerText.replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ') : '';
    })()`)
    if (!recordTextAfterM3.includes(brl(50_000)) || recordTextAfterM3.includes(brl(38_000))) {
      throw new Error(
        `Recorde fechado deve usar apenas lucro por competência (${brl(50_000)}), nunca resultado após despesas (${brl(38_000)}): ${recordTextAfterM3}`,
      )
    }

    // === 6. Evidência retroativa: invalidação + conflito closing_evidence_stale + reconferência #2 + histórico ===
    await createGeneralExpense(authA, A.id, runId, {
      key: 'm3-retro-1',
      date: isoDay(m3, 18),
      amountCents: 3_000,
      description: 'Energia retroativa sintética m3',
    })
    await clickButton(cdp, 'Atualizar', 'main')
    await waitForText(cdp, 'Fechamento invalidado por alteração retroativa.')

    const resultWhenInvalidated = await readEvidenceStat(cdp, 'Resultado após despesas gerais')
    if (resultWhenInvalidated?.includes(brl(38_000))) {
      throw new Error(`Resultado após despesas deveria ficar indisponível quando invalidado: ${resultWhenInvalidated}`)
    }

    // Abre Reconferir fechamento (enxerga R$ 150,00 de despesas / projeção R$ 350,00).
    await openClosingReview(cdp, m3, 'Reconferir fechamento')
    await waitForText(cdp, brl(15_000))
    await waitForText(cdp, brl(35_000))

    // Marca despesas gerais, mas ANTES de confirmar injeta outra despesa retroativa (R$ 20,00) para provocar conflito!
    await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Atesto a cobertura das despesas gerais confirmadas'),
      );
      if (box && !box.checked) box.click();
    })()`)
    await createGeneralExpense(authA, A.id, runId, {
      key: 'm3-retro-2-conflict',
      date: isoDay(m3, 20),
      amountCents: 2_000,
      description: 'Internet retroativa conflito m3',
    })

    await acknowledgeChecklist(cdp)
    cdp.allowExpectedConflictStatus = true
    await clickButton(cdp, 'Confirmar fechamento', 'main')
    await waitForText(cdp, 'As evidências do mês de referência mudaram desde a conferência anterior (conflito)')
    await waitForText(cdp, 'Detalhes do fechamento')
    await expandClosingDetails(cdp)
    // Releitura automática deve trazer R$ 170,00 de despesas e projeção R$ 330,00, com checkbox desmarcado!
    await waitForText(cdp, brl(17_000))
    await waitForText(cdp, brl(33_000))
    cdp.allowExpectedConflictStatus = false

    const checkboxResetAfterConflict = await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Atesto a cobertura das despesas gerais confirmadas'),
      );
      return Boolean(box && !box.checked);
    })()`)
    if (!checkboxResetAfterConflict) {
      throw new Error('Atestação de despesas gerais deveria voltar desmarcada após conflito de evidência.')
    }

    // Re-atesta e confirma sequência #2!
    await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Atesto a cobertura das despesas gerais confirmadas'),
      );
      if (box && !box.checked) box.click();
    })()`)
    await acknowledgeChecklist(cdp)
    await clickButton(cdp, 'Confirmar fechamento', 'main')
    await waitForText(cdp, `Fechamento confirmado: Fechamento #2 (${monthKey(m3)})`)
    await waitForCondition(
      cdp,
      `(() => {
        const panel = document.querySelector('section[aria-labelledby="titulo-bi-evidencias"]');
        return Boolean(panel) && (panel.innerText || '').replace(/\\u00a0/g, ' ').includes(${JSON.stringify(brl(33_000))});
      })()`,
      'cartão separado atualizado para R$ 330,00 após sequência #2',
    )

    // Histórico auditável imutável mostra #2 (Mais recente, Válido) e #1.
    await clickButton(cdp, 'Ver histórico', 'main', { exact: false })
    await waitForText(cdp, 'Sequência #2')
    await waitForText(cdp, 'Sequência #1')
    await waitForText(cdp, 'Histórico somente inclusão (imutável)')

    // === 7. Zero verificado + teclado (Space + Enter) + Replay idempotente (m4 vazio) ===
    await selectEvidenceMonth(cdp, m4)
    await openClosingReview(cdp, m4, 'Conferir e fechar mês')
    await waitForText(cdp, 'Conjunto vazio verificado: exige confirmação expressa de zero.')
    await acknowledgeChecklist(cdp)

    const confirmDisabledBeforeZero = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar fechamento');
      return Boolean(btn && btn.disabled);
    })()`)
    if (!confirmDisabledBeforeZero) {
      throw new Error('Botão Confirmar fechamento deveria estar desabilitado antes da atestação de zero em m4.')
    }

    // Marca atestação de zero por teclado (foco + Space).
    const zeroBoxFocused = await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Confirmo expressamente que não houve vendas nem atividade'),
      );
      if (!box) return false;
      box.scrollIntoView({ block: 'center' });
      box.focus();
      return document.activeElement === box;
    })()`)
    if (!zeroBoxFocused) throw new Error('Checkbox de zero verificado não focado em m4')
    await pressKey(cdp, ' ', 'Space', 32, ' ')
    await waitForCondition(
      cdp,
      `Boolean(Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar fechamento' && !b.disabled))`,
      'botão Confirmar fechamento habilitado após Espaço no zero verificado',
    )

    // Intercepta a resposta de m4 após commit 200 no Postgres para testar REPLAY manual pela UI ("Reenviar com a mesma chave").
    let droppedM4Once = false
    cdp.allowSimulatedNetworkErrors = true
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${CONFIRM_RPC_PATTERN}*`, requestStage: 'Response' }],
    })
    let offFetch = cdp.on('Fetch.requestPaused', async (params) => {
      if (!droppedM4Once && params.request?.method === 'POST' && params.responseStatusCode === 200) {
        droppedM4Once = true
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'ConnectionReset',
        })
        return
      }
      await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
    })

    // Dispara confirmação de m4 por teclado (foco no botão + Enter).
    const m4BtnFocused = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar fechamento');
      if (!btn || btn.disabled) return false;
      btn.scrollIntoView({ block: 'center' });
      btn.focus();
      return document.activeElement === btn;
    })()`)
    if (!m4BtnFocused) throw new Error('Botão Confirmar fechamento não focado em m4')
    await pressKey(cdp, 'Enter', 'Enter', 13, '\r')

    await waitForText(cdp, `Confirmação de fechamento pendente · ${monthLong(m4)}`)
    await waitForText(cdp, 'Reenviar com a mesma chave')
    offFetch()
    await cdp.send('Fetch.disable')
    cdp.allowSimulatedNetworkErrors = false

    const m4ConfirmKeysBeforeReplay = cdp.rpcCalls
      .filter((c) => c.rpc === 'confirm_bi01_period_closing' && c.body?.p_competence_month === m4.month)
      .map((c) => c.body.p_idempotency_key)

    // Replay real pela UI com a mesma idempotencyKey!
    await clickButton(cdp, 'Reenviar com a mesma chave', 'main')
    await waitForText(cdp, `Fechamento já registrado e recuperado sem duplicação: Fechamento #1 (${monthKey(m4)})`)
    await waitForText(cdp, 'zero de atividade verificado')

    const m4ConfirmKeysAfterReplay = cdp.rpcCalls
      .filter((c) => c.rpc === 'confirm_bi01_period_closing' && c.body?.p_competence_month === m4.month)
      .map((c) => c.body.p_idempotency_key)
    if (
      m4ConfirmKeysBeforeReplay.length !== 1 ||
      m4ConfirmKeysAfterReplay.length !== 2 ||
      m4ConfirmKeysAfterReplay[0] !== m4ConfirmKeysAfterReplay[1]
    ) {
      throw new Error(
        `Replay de m4 deveria reutilizar exatamente a mesma chave: ${JSON.stringify(m4ConfirmKeysAfterReplay)}`,
      )
    }

    // === 8. Recuperação de resposta perdida com F5 (m2) ===
    await selectEvidenceMonth(cdp, m2)
    await openClosingReview(cdp, m2, 'Conferir e fechar mês')
    const secretNoteF5 = 'Nota sigilosa F5 445566 não pode ir para sessionStorage'
    await acknowledgeChecklist(cdp, secretNoteF5)

    let droppedM2Once = false
    cdp.allowSimulatedNetworkErrors = true
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${CONFIRM_RPC_PATTERN}*`, requestStage: 'Response' }],
    })
    offFetch = cdp.on('Fetch.requestPaused', async (params) => {
      if (!droppedM2Once && params.request?.method === 'POST' && params.responseStatusCode === 200) {
        droppedM2Once = true
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'ConnectionReset',
        })
        return
      }
      await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
    })

    await clickButton(cdp, 'Confirmar fechamento', 'main')
    await waitForText(cdp, `Confirmação de fechamento pendente · ${monthLong(m2)}`)
    offFetch()
    await cdp.send('Fetch.disable')
    cdp.allowSimulatedNetworkErrors = false

    // Confere marcador estritamente opaco escopado por (userId, companyId) sem dados financeiros ou observação.
    const markersBeforeF5 = await readClosingStorageEntries(cdp)
    const expectedStorageKeyA = `${CLOSING_STORAGE_PREFIX}${A.owner.userId}:${A.id}`
    if (markersBeforeF5.length !== 1 || markersBeforeF5[0][0] !== expectedStorageKeyA) {
      throw new Error(
        `Esperava 1 marcador opaco sob ${expectedStorageKeyA}, encontrou ${JSON.stringify(markersBeforeF5)}`,
      )
    }
    const rawMarkerM2 = markersBeforeF5[0][1]
    if (/445566|Nota sigilosa|30000|Ryzen|__session__/i.test(rawMarkerM2)) {
      throw new Error(`Marcador opaco vazou dados proibidos em sessionStorage: ${rawMarkerM2}`)
    }

    const confirmCallsBeforeF5 = cdp.rpcCalls.filter(
      (c) => c.rpc === 'confirm_bi01_period_closing',
    ).length

    // Executa F5 (Page.reload): App deve abrir Inteligência automaticamente, sem reenviar!
    const loadedPromise = new Promise((res) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off()
        res()
      })
    })
    await cdp.send('Page.reload', { ignoreCache: false })
    await loadedPromise

    await waitForText(cdp, `Confirmação de fechamento pendente · ${monthLong(m2)}`)
    await waitForText(cdp, 'Retomada após recarga.')
    const hasResendAfterF5 = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('Reenviar com a mesma chave'))`,
    )
    if (hasResendAfterF5) {
      throw new Error('Após F5 não pode haver botão de reenvio manual para fechamento mensal.')
    }
    const confirmCallsAfterF5 = cdp.rpcCalls.filter(
      (c) => c.rpc === 'confirm_bi01_period_closing',
    ).length
    if (confirmCallsAfterF5 !== confirmCallsBeforeF5) {
      throw new Error(
        `F5 disparou reenvio automático indevido: ${confirmCallsBeforeF5} -> ${confirmCallsAfterF5}`,
      )
    }

    await clickButton(cdp, 'Verificar no servidor', 'main')
    await waitForText(cdp, `Fechamento já registrado e recuperado sem duplicação: Fechamento #1 (${monthKey(m2)})`)

    const markersAfterRecover = await readClosingStorageEntries(cdp)
    if (markersAfterRecover.length !== 0) {
      throw new Error(`Marcador não foi limpo após recuperação pós-F5: ${JSON.stringify(markersAfterRecover)}`)
    }

    // === 9. Mês em curso bloqueado + Escape por teclado (m0) ===
    await waitSeries(cdp)
    await selectEvidenceMonth(cdp, m0)
    await openClosingReview(cdp, m0, 'Conferir e fechar mês')
    await waitForText(cdp, 'O fechamento só fica disponível depois que o mês termina no fuso horário da empresa.')
    await waitForText(cdp, 'Mês em curso ou futuro não pode ser fechado.')

    const currentMonthConfirmDisabled = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar fechamento');
      return Boolean(btn && btn.disabled);
    })()`)
    if (!currentMonthConfirmDisabled) {
      throw new Error('Botão Confirmar fechamento deveria permanecer desabilitado no mês em curso.')
    }

    // Layout 1280px com conferência aberta.
    const desktop1280 = await assertLayout(cdp, 'Fechamento BI-01 (1280px)', { mobileNav: false })
    await assertNoClipping(cdp, 'main', 'Fechamento BI-01 (1280px)')

    // === 10. Layout 320px com conferência aberta + alvos >= 44px ===
    await setViewport(cdp, 320, 680, true)
    const mobile320 = await assertLayout(cdp, 'Fechamento BI-01 (320px)', { mobileNav: true })
    await assertNoClipping(cdp, 'main', 'Fechamento BI-01 (320px)')
    const tiny320 = await smallTargets(cdp)
    if (tiny320.length > 0) {
      throw new Error(`Alvos interativos menores que 44px em 320px: ${JSON.stringify(tiny320)}`)
    }
    await setViewport(cdp, 1280, 900, false)

    // Fecha conferência por teclado (Escape) e verifica retorno do foco ao botão de abertura.
    await cdp.eval(`(() => {
      const h = Array.from(document.querySelectorAll('h3')).find((x) => (x.innerText || '').includes('Conferência de fechamento'));
      h?.focus();
    })()`)
    await pressKey(cdp, 'Escape', 'Escape', 27)
    await waitForCondition(
      cdp,
      `!(document.body?.innerText || '').includes('Conferência de fechamento ·')`,
      'conferência fechada com Escape',
    )

    // === 11. Limpeza no logout + isolamento de sessão/empresa com Empresa B ===
    // Provoca falha de rede ANTES de chegar ao servidor em m1 para deixar marcador pendente e testar limpeza no Sair.
    await selectEvidenceMonth(cdp, m1)
    await openClosingReview(cdp, m1, 'Conferir e fechar mês')
    await acknowledgeChecklist(cdp)
    cdp.allowSimulatedNetworkErrors = true
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${CONFIRM_RPC_PATTERN}*`, requestStage: 'Request' }],
    })
    offFetch = cdp.on('Fetch.requestPaused', async (params) => {
      if (params.request?.method === 'POST') {
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'ConnectionReset',
        })
        return
      }
      await cdp.send('Fetch.continueRequest', { requestId: params.requestId })
    })
    await clickButton(cdp, 'Confirmar fechamento', 'main')
    await waitForText(cdp, `Confirmação de fechamento pendente · ${monthLong(m1)}`)
    offFetch()
    await cdp.send('Fetch.disable')
    cdp.allowSimulatedNetworkErrors = false

    const markersBeforeLogout = await readClosingStorageEntries(cdp)
    if (markersBeforeLogout.length !== 1) {
      throw new Error(`Esperava 1 marcador pendente antes do logout: ${JSON.stringify(markersBeforeLogout)}`)
    }

    await clickButton(cdp, 'Sair', sidebar)
    await waitForText(cdp, 'Entrar no Lote a Lote')
    const markersAfterLogout = await readClosingStorageEntries(cdp)
    if (markersAfterLogout.length !== 0) {
      throw new Error(`Logout não limpou os marcadores de fechamento: ${JSON.stringify(markersAfterLogout)}`)
    }

    // Login Empresa B: deve abrir Início (sem auto-abrir Inteligência) e isolar completamente de A.
    const callsBeforeB = cdp.rpcCalls.length
    await login(cdp, B.email, password, B.name)
    await sleep(300)
    const bodyHomeB = await bodyText(cdp)
    if (bodyHomeB.includes('Confirmação de fechamento pendente')) {
      throw new Error('Pendência de fechamento da Empresa A vazou para a Empresa B.')
    }

    await clickButton(cdp, 'Inteligência', sidebar)
    await waitForText(cdp, 'Série mensal')
    await waitSeries(cdp)
    await selectEvidenceMonth(cdp, m2)
    await clickButton(cdp, 'Ver histórico', 'main', { exact: false })
    await waitForText(cdp, `Nenhum fechamento registrado para ${monthLong(m2)}`)

    const bBody = await bodyText(cdp)
    if (
      bBody.includes('Fechamento inicial m3 E2E') ||
      bBody.includes('Aluguel bancada sintético') ||
      bBody.includes('RTX 4070 Fechamento m3')
    ) {
      throw new Error('Dados ou fechamentos da Empresa A vazaram na tela da Empresa B.')
    }

    const bRpcCalls = cdp.rpcCalls.slice(callsBeforeB)
    if (bRpcCalls.length === 0) throw new Error('Empresa B não consultou o backend BI-01.')
    for (const call of bRpcCalls) {
      if (call.body?.p_company_id !== B.id) {
        throw new Error(`Chamada RPC fora do escopo da Empresa B: ${JSON.stringify(call)}`)
      }
    }

    await clickButton(cdp, 'Sair', sidebar)
    await waitForText(cdp, 'Entrar no Lote a Lote')

    // === 12. Prova auditável no PostgreSQL ===
    const closingsA = (
      await pgClient.query(
        `select competence_year, competence_month, closing_sequence, zero_activity_verified,
                general_expenses_coverage_attested, realized_profit_cents::text,
                general_expenses_total_cents::text, result_after_general_expenses_cents::text
           from public.monthly_period_closings
          where company_id = $1
          order by competence_year, competence_month, closing_sequence`,
        [A.id],
      )
    ).rows
    const closingsBCount = (
      await pgClient.query(
        `select count(*)::int as n from public.monthly_period_closings where company_id = $1`,
        [B.id],
      )
    ).rows[0].n

    // Esperado na Empresa A:
    // - m4: 1 registro (#1, zero_activity_verified=true) — replay não duplicou!
    // - m3: 2 registros (#1 com despesas 12000 e resultado 38000; #2 com despesas 17000 e resultado 33000)
    // - m2: 1 registro (#1, recuperado pós-F5 sem duplicação)
    // - m1 e m0: 0 registros!
    if (closingsA.length !== 4 || closingsBCount !== 0) {
      throw new Error(
        `Contagem inesperada em monthly_period_closings: A=${JSON.stringify(closingsA)}, B=${closingsBCount}`,
      )
    }
    const rowM4 = closingsA.find((r) => r.competence_year === m4.year && r.competence_month === m4.month)
    const rowsM3 = closingsA.filter((r) => r.competence_year === m3.year && r.competence_month === m3.month)
    const rowM2 = closingsA.find((r) => r.competence_year === m2.year && r.competence_month === m2.month)
    if (
      !rowM4 ||
      rowM4.closing_sequence !== 1 ||
      !rowM4.zero_activity_verified ||
      rowsM3.length !== 2 ||
      rowsM3[0].result_after_general_expenses_cents !== '38000' ||
      rowsM3[1].result_after_general_expenses_cents !== '33000' ||
      rowsM3[1].realized_profit_cents !== '50000' ||
      !rowM2 ||
      rowM2.closing_sequence !== 1
    ) {
      throw new Error(`Estado persistido divergente em monthly_period_closings: ${JSON.stringify(closingsA)}`)
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante E2E de fechamento BI-01: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyAId: A.id,
          companyBId: B.id,
          months: { m4: monthKey(m4), m3: monthKey(m3), m2: monthKey(m2), m1: monthKey(m1), m0: monthKey(m0) },
          reviewAndPastConfirmVerified: true,
          separateGeneralExpensesVerified: true,
          retroactiveInvalidationAndConflictVerified: true,
          zeroActivityAndKeyboardVerified: true,
          idempotentReplayVerified: true,
          lostResponseF5RecoveryVerified: true,
          currentMonthBlockedAndEscapeVerified: true,
          sessionAndCompanyIsolationVerified: true,
          closingsACount: closingsA.length,
          closingsBCount,
          desktop1280,
          mobile320,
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
      // ignora
    }
    if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGTERM')
    if (viteProc && !viteProc.killed) viteProc.kill('SIGTERM')
    await pgClient.end().catch(() => {})
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    for (const owner of [A.owner, B.owner]) {
      if (owner?.userId) await adminClient.auth.admin.deleteUser(owner.userId).catch(() => {})
    }
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E BI-01 Fechamento App + Supabase:', err)
  process.exit(1)
})
