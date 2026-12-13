/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) dos alertas de estoque parado
 * (ALT-01), com dados 100% sintéticos.
 *
 * Cobre: falha da verificação ao abrir (sem contador inventado) e recuperação, avaliação `app_open` uma vez
 * por abertura, contador da navegação igual à fila, reserva que suspende o aviso (derivada, nunca gravada) e
 * volta ao ser liberada, capital com custo zero declarado separado de custo desconhecido, abrir unidade e
 * categoria no estoque com retorno ao contexto, venda que resolve o aviso, devolução física que abre o ciclo
 * 2 com aviso novo, política versionada com conflito de versão, 320/390/1280 px, foco, contraste e isolamento
 * entre empresas e sessões.
 *
 * Limites declarados: a venda e a devolução usam os mesmos RPCs que os serviços do App (`confirm_sale`,
 * `record_sale_adjustment`), sem passar pelos formulários de Vendas; o bloqueio por unidade que adia um aviso
 * para a próxima avaliação é provado nos testes de integração, não aqui.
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
const APP_PORT = Number(process.env.ALT01_E2E_APP_PORT || 4197)
const CDP_PORT = Number(process.env.ALT01_E2E_CDP_PORT || 9247)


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
        for (const rel of [['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe'], ['chrome-linux', 'chrome']]) {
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
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    findPlaywrightChromium(),
  ].filter(Boolean)
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  for (const cmd of ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium', 'chrome', 'msedge']) {
    const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' })
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split(/\r?\n/)[0].trim()
  }
  throw new Error('Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN.')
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
        if (entry?.level === 'error' && !(entry.url ?? '').endsWith('/favicon.ico')) {
          this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
        }
      } else if (msg.method === 'Network.requestWillBeSent') {
        const req = msg.params?.request
        const match = /\/rest\/v1\/rpc\/(evaluate_stock_aging_alerts|list_stock_aging_alerts|query_stock_aging_report)/.exec(req?.url ?? '')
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

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`)
    }
    return res.result?.value
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForUrl(url, timeoutMs = 25_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // tenta novamente
    }
    await sleep(250)
  }
  throw new Error(`Timeout aguardando ${url}`)
}

function isTransientNavigationEvalError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed/i.test(
    message,
  )
}

async function bodyText(cdp) {
  try {
    return await cdp.eval(`(document.body?.innerText ?? '').replace(/\\u00a0/g, ' ')`)
  } catch (error) {
    if (isTransientNavigationEvalError(error)) return ''
    throw error
  }
}

async function waitForCondition(cdp, expression, description, timeoutMs = 15_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.eval(expression)) return
    } catch (error) {
      if (!isTransientNavigationEvalError(error)) throw error
    }
    await sleep(120)
  }
  const snippet = (await bodyText(cdp)).slice(0, 1800)
  throw new Error(`Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`)
}

async function waitForText(cdp, text, timeoutMs = 15_000) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && (document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`,
    `texto "${text}"`,
    timeoutMs,
  )
}

async function clickButton(cdp, textOrAria, scopeSelector = 'body', { exact = true, timeoutMs = 10_000 } = {}) {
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
      if (!isTransientNavigationEvalError(error)) throw error
    }
    if (clicked) return
    await sleep(120)
  }
  const available = await cdp.eval(
    `(() => { const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body; return scope ? Array.from(scope.querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim().slice(0, 40), aria: b.getAttribute('aria-label'), disabled: b.disabled })).slice(0, 40) : []; })()`,
  )
  throw new Error(`Botão não encontrado/habilitado em "${scopeSelector}": "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1500)}`)
}

async function setFieldByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    if (!label) return false;
    const el = label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input, select, textarea');
    if (!el) return false;
    const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === ${JSON.stringify(value)};
  })()`)
  if (!ok) throw new Error(`Campo "${labelText}" ausente ou sem a opção "${value}".`)
}

const setViewport = (cdp, width, height, mobile) =>
  cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Hardware Manager')
  await setFieldByLabel(cdp, 'E-mail', email)
  await setFieldByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form')
  await waitForText(cdp, companyName)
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
    throw new Error(`Overflow horizontal em "${label}": scrollWidth=${metrics.scrollWidth} > ${metrics.width}`)
  }
  if (mobileNav) {
    if (metrics.navCount !== 6 || !metrics.singleRow || metrics.minW < 44 || metrics.minH < 44 || metrics.maxRight > metrics.width) {
      throw new Error(`Navegação inferior inválida em "${label}": ${JSON.stringify(metrics)}`)
    }
    if (metrics.navLabels.some((text) => /Alertas|Inteligência/.test(text))) {
      throw new Error(`A barra inferior não pode ganhar um sétimo destino ("${label}").`)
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
      // Rolagem horizontal declarada (gráfico mensal e tabelas largas): só o contêiner precisa caber.
      if (el.parentElement?.closest('.overflow-x-auto, .hm-bi-chart')) continue;
      // Cabeçalho só para leitores de tela (recortado a 1 px) não é conteúdo visível.
      const hiddenHead = el.closest('thead');
      if (hiddenHead && getComputedStyle(hiddenHead).clipPath !== 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > limit + 1 || r.left < -1) bad.push({ tag: el.tagName, text: (el.innerText || '').slice(0, 40), left: Math.round(r.left), right: Math.round(r.right) });
    }
    return { limit, count: bad.length, bad: bad.slice(0, 5) };
  })()`)
  if (clipped.missing) throw new Error(`Área "${scopeSelector}" ausente em "${label}".`)
  if (clipped.count > 0) throw new Error(`Conteúdo fora da janela em "${label}": ${JSON.stringify(clipped)}`)
}

/** Alvos interativos em `main` com menos de 44 px de altura (ignora texto corrido e itens ocultos). */
async function smallTargets(cdp) {
  return cdp.eval(`(() => {
    const bad = [];
    for (const el of document.querySelectorAll('main button, main select, main input:not([type="radio"]):not([type="checkbox"]), main a[href]')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5) bad.push({ tag: el.tagName, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40), h: Math.round(r.height), w: Math.round(r.width) });
    }
    return bad.slice(0, 8);
  })()`)
}

/** Contraste WCAG (texto normal >= 4.5) dos textos visíveis do escopo, resolvendo cores via canvas. */
async function lowContrastTexts(cdp, scopeSelector) {
  return cdp.eval(`(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = (css) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const over = (top, bottom) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat([1]); };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const background = (el) => { const stack = []; for (let n = el; n; n = n.parentElement) { const bg = rgba(getComputedStyle(n).backgroundColor); if (bg[3] > 0) stack.push(bg); if (bg[3] >= 1) break; } let acc = [255, 255, 255, 1]; for (const bg of stack.reverse()) acc = over(bg, acc); return acc; };
    const scope = document.querySelector(${JSON.stringify(scopeSelector)});
    const bad = []; const seen = new Set();
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue.trim(); const el = node.parentElement;
      if (!text || !el) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
      const key = style.color + '|' + style.backgroundColor + '|' + (el.className || '');
      if (seen.has(key)) continue; seen.add(key);
      const fg = over(rgba(style.color), background(el));
      const l1 = lum(fg), l2 = lum(background(el));
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      if (ratio < 4.5) bad.push({ text: text.slice(0, 40), ratio: Math.round(ratio * 100) / 100 });
    }
    return bad.slice(0, 8);
  })()`)
}

// ---------------------------------------------------------------------------------------------
// Datas de negócio no fuso da empresa (calculadas pelo PostgreSQL, nunca pelo computador).
// ---------------------------------------------------------------------------------------------
async function businessDate(pgClient, timezone, offsetDays = 0) {
  const res = await pgClient.query(`select (((now() at time zone $1)::date) + $2::integer)::text as d`, [timezone, offsetDays])
  return res.rows[0].d
}

// ---------------------------------------------------------------------------------------------
// Semeadura sintética (RPCs reais, como o App faz)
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

/** Aquisição de uma unidade com a data de entrada `ageDays` dias atrás, já disponível para venda. */
async function seedUnit(ctx, { key, category, title, ageDays, costCents, priceCents }) {
  const { client, pgClient, company, runId } = ctx
  const entry = await businessDate(pgClient, company.timezone, -ageDays)
  const res = await client.rpc('create_acquisition_with_items', {
    p_company_id: company.id,
    p_idempotency_key: `alt01-e2e-acq-${key}-${runId}`,
    p_acquisition_type: 'single_item',
    p_title: `Compra ${title}`,
    p_competence_date: entry,
    p_contracted_amount_cents: costCents,
    p_allocation_mode: costCents === null ? 'unknown_cost' : 'manual',
    p_notes: null,
    p_items: [{ category, title, condition: 'used', allocated_cost_cents: costCents, listed_price_cents: priceCents }],
  })
  const payload = rpcData(res, `Falha ao criar aquisição ${key}`)
  const itemId = payload.items[0].id
  const techDate = await businessDate(pgClient, company.timezone, -Math.max(ageDays - 1, 0))
  const tech = await client.rpc('record_inventory_item_technical_event', {
    p_company_id: company.id,
    p_idempotency_key: `alt01-e2e-tech-${key}-${runId}`,
    p_item_id: itemId,
    p_expected_version: 1,
    p_record_kind: 'inspection',
    p_business_date: techDate,
    p_summary: `Triagem ${key}`,
    p_target_status: 'available',
    p_direct_cost_cents: null,
    p_cost_description: null,
  })
  if (tech.error) throw new Error(`Falha ao disponibilizar ${key}: ${tech.error.message}`)
  const row = (await pgClient.query(`select sku, entry_date::text as entry_date from public.inventory_items where id = $1`, [itemId])).rows[0]
  if (row.entry_date !== entry) throw new Error(`Semente inválida: a unidade ${key} deveria entrar em ${entry}, entrou em ${row.entry_date}.`)
  return { id: itemId, sku: row.sku, title, entry }
}

async function itemVersion(pgClient, itemId) {
  return (await pgClient.query(`select version from public.inventory_items where id = $1`, [itemId])).rows[0].version
}

async function confirmSale(ctx, { key, itemId, priceCents, deliveryDate }) {
  const { client, pgClient, company, runId } = ctx
  const res = await client.rpc('confirm_sale', {
    p_company_id: company.id,
    p_idempotency_key: `alt01-e2e-sale-${key}-${runId}`,
    p_origin_kind: 'direct',
    p_delivery_date: deliveryDate,
    p_items: [
      {
        item_id: itemId,
        expected_version: await itemVersion(pgClient, itemId),
        gross_amount_cents: priceCents,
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
    p_sales_channel: null,
    p_sales_channel_note: null,
    p_notes: null,
    p_reservation_id: null,
    p_expected_reservation_version: null,
    p_expected_net_deposit_cents: null,
    p_installments: null,
    p_initial_receipt: {
      gross_amount_cents: priceCents,
      effective_date: deliveryDate,
      withheld_fee_cents: 0,
      withheld_freight_cents: 0,
      payment_method: 'pix',
      installment_sequence: null,
      notes: null,
    },
    p_initial_charge_settlements: null,
  })
  const payload = rpcData(res, `Falha ao vender ${key}`)
  return payload.sale_id ?? payload.saleId
}

async function physicalReturn(ctx, { key, saleId, itemId, effectiveDate }) {
  const { client, pgClient, company, runId } = ctx
  const line = (await pgClient.query(`select id, charged_amount_cents::text as charged from public.sale_lines where sale_id = $1 and item_id = $2`, [saleId, itemId])).rows[0]
  const sale = (await pgClient.query(`select version from public.sales where id = $1`, [saleId])).rows[0]
  const res = await client.rpc('record_sale_adjustment', {
    p_company_id: company.id,
    p_idempotency_key: `alt01-e2e-return-${key}-${runId}`,
    p_sale_id: saleId,
    p_expected_version: sale.version,
    p_adjustment_kind: 'physical_return',
    p_effective_date: effectiveDate,
    p_reason: 'Devolução sintética do cliente (ALT-01 E2E)',
    p_lines: [
      {
        sale_line_id: line.id,
        physical_return: true,
        expected_item_version: await itemVersion(pgClient, itemId),
        revenue_adjustment_cents: Number(line.charged),
      },
    ],
    p_cancel_receivable_cents: null,
    p_notes: null,
  })
  return rpcData(res, `Falha ao devolver ${key}`)
}

async function alertRows(pgClient, companyId) {
  return (
    await pgClient.query(
      `select a.id, a.item_id, i.title as item_title, a.cycle_number, a.band, a.status, a.resolution_reason, a.deduplication_key,
              a.policy_snapshot
         from public.stock_alerts a join public.inventory_items i on i.id = a.item_id
        where a.company_id = $1 order by a.cycle_number, a.band, i.title`,
      [companyId],
    )
  ).rows
}

// ---------------------------------------------------------------------------------------------
// Ajudantes de tela (Alertas)
// ---------------------------------------------------------------------------------------------
const SIDEBAR = 'aside[aria-label="Navegação lateral do aplicativo"]'

async function clickByLabel(cdp, scopeSelector, pattern, { timeoutMs = 10_000, role = 'button' } = {}) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    let clicked = false
    try {
      clicked = await cdp.eval(`(() => {
        const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
        const re = new RegExp(${JSON.stringify(pattern)});
        const target = Array.from(scope.querySelectorAll(${JSON.stringify(role === 'tab' ? '[role="tab"]' : 'button')})).find((b) => {
          if (b.disabled) return false;
          const r = b.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const label = (b.getAttribute('aria-label') || b.innerText || '').replace(/\\s+/g, ' ').trim();
          return re.test(label);
        });
        if (!target) return false;
        target.scrollIntoView({ block: 'center', inline: 'center' });
        target.click();
        return true;
      })()`)
    } catch (error) {
      if (!isTransientNavigationEvalError(error)) throw error
    }
    if (clicked) return
    await sleep(120)
  }
  const available = await cdp.eval(
    `Array.from((document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body).querySelectorAll('button, [role="tab"]')).map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim().slice(0, 50)).slice(0, 50)`,
  )
  throw new Error(`Controle não encontrado em "${scopeSelector}": /${pattern}/. Disponíveis: ${JSON.stringify(available)}`)
}

const navCounter = (cdp) =>
  cdp.eval(`(() => { const el = document.querySelector('[data-testid="alertas-contador-nav"]'); return el ? el.textContent.trim() : null })()`)

async function waitCounter(cdp, expected, label) {
  await waitForCondition(
    cdp,
    expected === null
      ? `!document.querySelector('[data-testid="alertas-contador-nav"]')`
      : `document.querySelector('[data-testid="alertas-contador-nav"]')?.textContent.trim() === ${JSON.stringify(String(expected))}`,
    `contador da navegação = ${expected === null ? 'ausente' : expected} (${label})`,
  )
}

async function counterLabel(cdp) {
  return cdp.eval(
    `(() => { const b = Array.from(document.querySelectorAll(${JSON.stringify(SIDEBAR)} + ' button')).find((x) => /^Alertas/.test(x.getAttribute('aria-label') || x.innerText)); return b ? (b.getAttribute('aria-label') || b.innerText.trim()) : null })()`,
  )
}

async function openAlertsFromSidebar(cdp) {
  await clickByLabel(cdp, SIDEBAR, '^Alertas')
  await waitForCondition(cdp, `Boolean(document.querySelector('[role="tab"]')) && /Avisos/.test(document.body.innerText)`, 'tela de Alertas aberta')
}

async function waitQueue(cdp) {
  await waitForCondition(
    cdp,
    `Boolean(document.querySelector('ul[aria-label^="Avisos:"], [data-testid="alertas-vazio"]')) || /Nenhum aviso/.test(document.body.innerText)`,
    'fila de avisos carregada',
    20_000,
  )
}

/** Títulos das unidades na fila exibida. */
async function queueTitles(cdp) {
  return cdp.eval(`Array.from(document.querySelectorAll('ul[aria-label^="Avisos:"] article h3')).map((h) => h.textContent.trim())`)
}

/** Espera a fila exibida satisfazer `check(titles)` (a lista recarrega depois do contador). */
async function waitQueueTitles(cdp, checkSource, description) {
  await waitForCondition(
    cdp,
    `(() => { const titles = Array.from(document.querySelectorAll('ul[aria-label^="Avisos:"] article h3')).map((h) => h.textContent.trim()); return (${checkSource})(titles) })()`,
    description,
    20_000,
  )
  return queueTitles(cdp)
}

async function articleText(cdp, title) {
  return cdp.eval(`(() => { const a = Array.from(document.querySelectorAll('article')).find((x) => x.innerText.includes(${JSON.stringify(title)})); return a ? a.innerText.replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ') : null })()`)
}

async function clickInArticle(cdp, title, pattern) {
  const ok = await cdp.eval(`(() => {
    const a = Array.from(document.querySelectorAll('article')).find((x) => x.innerText.includes(${JSON.stringify(title)}));
    if (!a) return false;
    const re = new RegExp(${JSON.stringify(pattern)});
    const b = Array.from(a.querySelectorAll('button')).find((x) => re.test(x.getAttribute('aria-label') || x.innerText));
    if (!b) return false;
    b.scrollIntoView({ block: 'center' });
    b.click();
    return true;
  })()`)
  if (!ok) throw new Error(`Botão /${pattern}/ não encontrado no aviso "${title}".`)
}

async function selectStatusTab(cdp, prefix) {
  await clickByLabel(cdp, 'main', `^${prefix}`, { role: 'tab' })
  await waitQueue(cdp)
}

async function selectViewTab(cdp, prefix) {
  await clickByLabel(cdp, 'main', `^${prefix}`, { role: 'tab' })
}

async function refreshVerification(cdp) {
  const before = cdp.rpcCalls.filter((call) => call.rpc === 'evaluate_stock_aging_alerts').length
  await clickByLabel(cdp, 'main', '^Atualizar verificação')
  const start = Date.now()
  while (cdp.rpcCalls.filter((call) => call.rpc === 'evaluate_stock_aging_alerts').length <= before) {
    if (Date.now() - start > 10_000) throw new Error('A atualização não chamou evaluate_stock_aging_alerts.')
    await sleep(100)
  }
  const last = cdp.rpcCalls.filter((call) => call.rpc === 'evaluate_stock_aging_alerts').at(-1)
  if (last.body.p_trigger !== 'manual_refresh') throw new Error(`A atualização deveria chamar manual_refresh: ${JSON.stringify(last.body)}`)
  await waitForCondition(
    cdp,
    `Array.from(document.querySelectorAll('p')).some((p) => /Verificação concluída/.test(p.innerText))`,
    'verificação manual concluída',
  )
  await waitQueue(cdp)
}

async function setInputInForm(cdp, formLabel, labelPrefix, value) {
  const ok = await cdp.eval(`(() => {
    const form = document.querySelector('form[aria-label=${JSON.stringify(formLabel)}]');
    if (!form) return 'form';
    const label = Array.from(form.querySelectorAll('label')).find((l) => l.innerText.trim().startsWith(${JSON.stringify(labelPrefix)}));
    const el = label ? document.getElementById(label.htmlFor) : null;
    if (!el) return 'label';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === ${JSON.stringify(value)} ? 'ok' : 'value';
  })()`)
  if (ok !== 'ok') throw new Error(`Campo "${labelPrefix}" do formulário "${formLabel}" indisponível (${ok}).`)
}

async function bodyHas(cdp, pattern) {
  return cdp.eval(`new RegExp(${JSON.stringify(pattern)}).test((document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' '))`)
}

async function waitBody(cdp, pattern, description, timeoutMs = 15_000) {
  await waitForCondition(
    cdp,
    `new RegExp(${JSON.stringify(pattern)}).test((document.body.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' '))`,
    description ?? `texto /${pattern}/`,
    timeoutMs,
  )
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

// ---------------------------------------------------------------------------------------------
async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const password = `Sintetica!ALT01#${runId}`
  const A = { email: `e2e-alt01-a-${runId}@exemplo.invalid`, name: `Loja E2E ALT-01 Alfa ${runId}`, timezone: 'America/Sao_Paulo' }
  const B = { email: `e2e-alt01-b-${runId}@exemplo.invalid`, name: `Loja E2E ALT-01 Beta ${runId}`, timezone: 'Pacific/Kiritimati' }

  A.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: A.email, password, companyName: A.name, timezone: A.timezone })
  B.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: B.email, password, companyName: B.name, timezone: B.timezone })
  A.id = A.owner.company.id
  B.id = B.owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-alt01-e2e-'))

  try {
    const today = await businessDate(pgClient, A.timezone, 0)
    const authA = await signedClient(supabaseUrl, publishableKey, A.email, password)
    const ctxA = { client: authA, pgClient, company: A, runId }

    // === 1. Semeadura da Empresa A (RPCs reais; datas no fuso da empresa) ===
    const u1 = await seedUnit(ctxA, { key: 'u1', category: 'GPU', title: 'GPU Crítica E2E ALT-01', ageDays: 52, costCents: 120_000, priceCents: 180_000 })
    const u2 = await seedUnit(ctxA, { key: 'u2', category: 'GPU', title: 'GPU Custo Zero E2E ALT-01', ageDays: 33, costCents: 0, priceCents: 90_000 })
    const u3 = await seedUnit(ctxA, { key: 'u3', category: 'SSD', title: 'SSD Custo Desconhecido E2E ALT-01', ageDays: 18, costCents: null, priceCents: 40_000 })
    const u4 = await seedUnit(ctxA, { key: 'u4', category: 'Memória RAM', title: 'RAM Atenção E2E ALT-01', ageDays: 20, costCents: 15_000, priceCents: 30_000 })
    const u5 = await seedUnit(ctxA, { key: 'u5', category: 'Fonte', title: 'Fonte para GPU Controle E2E ALT-01', ageDays: 10, costCents: 20_000, priceCents: 35_000 })
    const u6 = await seedUnit(ctxA, { key: 'u6', category: 'GPU', title: 'GPU Reservável E2E ALT-01', ageDays: 40, costCents: 80_000, priceCents: 120_000 })

    const authB = await signedClient(supabaseUrl, publishableKey, B.email, password)
    const ctxB = { client: authB, pgClient, company: B, runId }
    const b1 = await seedUnit(ctxB, { key: 'b1', category: 'SSD', title: 'SSD Exclusivo Empresa B ALT-01', ageDays: 25, costCents: 30_000, priceCents: 60_000 })

    const aTitles = [u1, u2, u3, u4, u5, u6].map((unit) => unit.title)
    console.log(`Semente pronta. Empresa A: ${A.id}, B: ${B.id}. Hoje (A): ${today}.`)

    // Nada foi avaliado ainda: a primeira avaliação vem da abertura do app.
    assert((await alertRows(pgClient, A.id)).length === 0, 'Antes de abrir o app não pode haver avisos gravados.')

    // === 2. Vite (App real) + Chromium headless ===
    viteProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
      cwd: REPO_DIR,
      env: { ...process.env, VITE_SUPABASE_URL: supabaseUrl, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)

    chromeProc = spawn(
      chromeBin,
      ['--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${chromeProfileDir}`, '--window-size=1280,900', `http://127.0.0.1:${APP_PORT}/`],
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
    for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) await cdp.send(`${domain}.enable`)
    await setViewport(cdp, 1280, 900, false)

    const evaluateCalls = () => cdp.rpcCalls.filter((call) => call.rpc === 'evaluate_stock_aging_alerts')

    // === 3. Erro primeiro: a verificação ao abrir falha, o Início abre, não há contador inventado ===
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*evaluate_stock_aging_alerts*', requestStage: 'Request' }] })
    cdp.listeners.set('Fetch.requestPaused', [
      (params) => void cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' }).catch(() => {}),
    ])
    await login(cdp, A.email, password, A.name)
    await waitForCondition(cdp, `Boolean(document.querySelector(${JSON.stringify(SIDEBAR)}))`, 'barra lateral')
    await sleep(800)
    assert((await navCounter(cdp)) === null, 'Com a verificação falha, o contador não pode ser inventado.')
    assert((await alertRows(pgClient, A.id)).length === 0, 'A verificação falha não pode gravar avisos.')
    await openAlertsFromSidebar(cdp)
    await waitBody(cdp, 'Não foi possível verificar o estoque agora', 'aviso de falha da verificação')
    assert(!(await bodyHas(cdp, 'Alertas, \\d+ avisos? na fila')), 'Contador visível apesar da falha.')

    // Recupera: remove a interceptação e usa Atualizar verificação.
    await cdp.send('Fetch.disable')
    cdp.listeners.delete('Fetch.requestPaused')
    await clickByLabel(cdp, 'main', '^Atualizar verificação')
    await waitCounter(cdp, 5, 'avaliação inicial depois da falha')
    await waitQueue(cdp)

    // === 4. Reabrir o app: a avaliação app_open roda uma única vez por serviço, usuário e empresa ===
    const callsBeforeReload = evaluateCalls().length
    await cdp.send('Page.reload')
    await waitForText(cdp, A.name)
    await waitCounter(cdp, 5, 'contador logo depois de reabrir o app')
    const openCalls = evaluateCalls().slice(callsBeforeReload)
    assert(openCalls.length === 1 && openCalls[0].body.p_trigger === 'app_open' && openCalls[0].body.p_company_id === A.id, `Reabrir o app deveria chamar app_open uma vez: ${JSON.stringify(openCalls.map((c) => c.body))}`)
    // Navegar entre seções e voltar não repete a verificação.
    await openAlertsFromSidebar(cdp)
    await waitQueue(cdp)
    await clickByLabel(cdp, SIDEBAR, '^Início')
    await openAlertsFromSidebar(cdp)
    await waitQueue(cdp)
    assert(evaluateCalls().slice(callsBeforeReload).length === 1, 'Abrir e fechar a tela de Alertas não pode repetir a verificação app_open.')

    // Banco: a falha não gravou avaliação; houve a atualização manual e uma única app_open depois da reabertura.
    const evaluation = (await pgClient.query(`select last_trigger, evaluation_count::int as n from public.stock_alert_evaluations where company_id = $1`, [A.id])).rows[0]
    assert(evaluation && evaluation.n === 2 && evaluation.last_trigger === 'app_open', `Avaliações gravadas inesperadas: ${JSON.stringify(evaluation)}`)
    const appOpenEvaluations = evaluation.n
    let rows = await alertRows(pgClient, A.id)
    const titlesWithAlert = rows.map((row) => row.item_title).sort()
    assert(
      JSON.stringify(titlesWithAlert) === JSON.stringify([u1, u2, u3, u4, u6].map((u) => u.title).sort()),
      `Unidades com aviso inesperadas: ${JSON.stringify(titlesWithAlert)}`,
    )
    const bandOf = (title) => rows.find((row) => row.item_title === title)?.band
    assert(bandOf(u1.title) === 'critical' && bandOf(u2.title) === 'stalled' && bandOf(u3.title) === 'attention' && bandOf(u4.title) === 'attention' && bandOf(u6.title) === 'stalled', `Faixas inesperadas: ${JSON.stringify(rows.map((r) => [r.item_title, r.band]))}`)
    assert((await counterLabel(cdp)) === 'Alertas, 5 avisos na fila', `Nome acessível do contador: ${await counterLabel(cdp)}`)

    // Fila: ordem do mais grave para o menos grave, contagem igual ao contador.
    let titles = await waitQueueTitles(cdp, `(t) => t.length === 5`, 'fila inicial com cinco avisos')
    assert(titles[0] === u1.title, `Fila inicial inesperada: ${JSON.stringify(titles)}`)

    // === 5. Reserva suspende o aviso sem apagar nem persistir a suspensão ===
    const reservation = rpcData(
      await authA.rpc('create_reservation', {
        p_company_id: A.id,
        p_idempotency_key: `alt01-e2e-res-${runId}`,
        p_items: [{ item_id: u6.id, expected_version: await itemVersion(pgClient, u6.id) }],
        p_agreed_amount_cents: 110_000,
        p_expires_on: await businessDate(pgClient, A.timezone, 5),
        p_customer_name: 'Cliente Reserva E2E ALT-01',
        p_initial_payment: null,
      }),
      'Falha ao reservar u6',
    )
    const reservationId = reservation.reservation_id ?? reservation.reservationId
    assert(reservationId, `Reserva sem id: ${JSON.stringify(reservation)}`)
    await refreshVerification(cdp)
    await waitCounter(cdp, 4, 'reserva suspende o aviso')
    titles = await waitQueueTitles(cdp, `(t) => t.length === 4 && !t.includes(${JSON.stringify(u6.title)})`, 'fila sem a unidade reservada')
    assert(!titles.includes(u6.title), `A fila deveria esconder a unidade reservada: ${JSON.stringify(titles)}`)
    await selectStatusTab(cdp, 'Suspensos')
    const suspendedText = await articleText(cdp, u6.title)
    assert(suspendedText && /reservad/i.test(suspendedText), `Aviso suspenso deveria citar a reserva: ${suspendedText}`)
    rows = await alertRows(pgClient, A.id)
    assert(rows.find((row) => row.item_title === u6.title).status === 'unread', 'A suspensão por reserva é derivada: o aviso continua não lido no banco.')

    // Liberar a reserva traz o mesmo aviso de volta (mesmo registro, sem duplicar).
    const alertIdU6 = rows.find((row) => row.item_title === u6.title).id
    const reservationVersion = (await pgClient.query(`select version from public.reservations where id = $1`, [reservationId])).rows[0].version
    rpcData(
      await authA.rpc('close_reservation', {
        p_company_id: A.id,
        p_idempotency_key: `alt01-e2e-res-close-${runId}`,
        p_reservation_id: reservationId,
        p_expected_version: reservationVersion,
        p_action: 'cancel',
        p_reason: 'Cancelamento sintético ALT-01 E2E',
        p_retained_amount_cents: null,
        p_retention_reason: null,
      }),
      'Falha ao cancelar a reserva de u6',
    )
    await selectStatusTab(cdp, 'Fila')
    await refreshVerification(cdp)
    await waitCounter(cdp, 5, 'reserva liberada devolve o aviso à fila')
    rows = await alertRows(pgClient, A.id)
    assert(rows.filter((row) => row.item_title === u6.title).length === 1 && rows.find((row) => row.item_title === u6.title).id === alertIdU6, 'A reserva liberada não pode duplicar o aviso.')

    // === 6. Capital parado: custo zero declarado separado de custo desconhecido ===
    await selectViewTab(cdp, 'Capital parado')
    await waitBody(cdp, 'Escopo: empresa inteira', 'painel de capital parado')
    const report = rpcData(await authA.rpc('query_stock_aging_report', { p_company_id: A.id, p_category: null }), 'relatório de idade')
    const capitalText = await cdp.eval(`(document.querySelector('main')?.innerText || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ')`)
    assert(/custo zero declarado/i.test(capitalText), `O capital deveria apontar unidades com custo zero declarado: ${capitalText.slice(0, 1500)}`)
    assert(/sem custo conhecido|custo desconhecido/i.test(capitalText), `O capital deveria apontar unidades sem custo conhecido: ${capitalText.slice(0, 1500)}`)
    assert(!/R\$ 0,00 sem custo/i.test(capitalText), 'Custo desconhecido não pode virar R$ 0,00.')
    // Os números semeados fecham no leitor real: seis unidades, cinco com custo (uma delas zero) e uma sem custo.
    const physical = report.buckets.all_physical
    assert(
      physical.item_count === 6 && physical.cost.known_item_count === 5 && physical.cost.declared_zero_item_count === 1 && physical.cost.known_subtotal_cents === '235000' && physical.sale_value.known_subtotal_cents === '495000',
      `Totais do capital inesperados: ${JSON.stringify(physical)}`,
    )
    assert(capitalText.includes('R$ 2.350,00') && capitalText.includes('R$ 4.950,00'), `A tela deveria mostrar o subtotal de custo e o valor de venda do relatório: ${capitalText.slice(0, 1500)}`)

    // === 7. Abrir unidade e categoria no estoque, com retorno ao contexto de alertas ===
    await selectViewTab(cdp, 'Avisos')
    await waitQueue(cdp)
    await clickInArticle(cdp, u4.title, '^Abrir unidade')
    await waitForText(cdp, 'Voltar aos alertas')
    await waitForText(cdp, u4.title)
    await clickButton(cdp, 'Voltar aos alertas', 'main')
    await waitQueue(cdp)
    await waitCounter(cdp, 5, 'contador depois de voltar do estoque')

    await selectViewTab(cdp, 'Capital parado')
    await waitBody(cdp, 'Escopo: empresa inteira')
    await clickByLabel(cdp, 'main', '^Abrir GPU no estoque')
    await waitForText(cdp, 'Voltar aos alertas')
    // A categoria é um filtro exato próprio: a busca textual fica vazia e u5, de outra categoria, só cita GPU no título.
    await waitForText(cdp, 'Categoria aplicada:')
    const searchValue = await cdp.eval(`document.querySelector('main #estoque-busca')?.value ?? null`)
    assert(searchValue === '', `A busca textual deveria começar vazia com a categoria aplicada: ${JSON.stringify(searchValue)}`)
    // As opções de origem podem carregar antes da lista e contêm os títulos das compras.
    const inventoryResults = `Array.from(document.querySelectorAll('main button[aria-label^="Ver detalhe de "]'), (button) => button.getAttribute('aria-label'))`
    const expectedGpuLabels = [u1, u2, u6].map((unit) => `Ver detalhe de ${unit.title} (`)
    await waitForCondition(cdp, `(() => {
      const results = ${inventoryResults};
      return ${JSON.stringify(expectedGpuLabels)}.every((prefix) => results.some((label) => label.startsWith(prefix)));
    })()`, 'estoque filtrado com as três unidades da categoria GPU')
    const gpuList = await cdp.eval(inventoryResults)
    for (const unit of [u3, u4, u5]) {
      assert(!gpuList.some((label) => label.startsWith(`Ver detalhe de ${unit.title} (`)), `A categoria GPU não deveria listar ${unit.title}.`)
    }
    await clickButton(cdp, 'Voltar aos alertas', 'main')
    await waitBody(cdp, 'Escopo: empresa inteira', 'visão de capital preservada ao voltar')

    // === 8. Venda: a transição é efetiva e o contador acompanha ===
    await selectViewTab(cdp, 'Avisos')
    await waitQueue(cdp)
    const saleDate = await businessDate(pgClient, A.timezone, -30)
    const saleId = await confirmSale(ctxA, { key: 'u1', itemId: u1.id, priceCents: 180_000, deliveryDate: saleDate })
    rows = await alertRows(pgClient, A.id)
    const soldAlert = rows.find((row) => row.item_title === u1.title)
    assert(soldAlert.status === 'resolved' && soldAlert.resolution_reason === 'sold', `A venda deveria resolver o aviso com motivo "sold": ${JSON.stringify(soldAlert)}`)
    await refreshVerification(cdp)
    await waitCounter(cdp, 4, 'venda resolve o aviso')
    titles = await waitQueueTitles(cdp, `(t) => !t.includes(${JSON.stringify(u1.title)})`, 'fila sem a unidade vendida')
    assert(!titles.includes(u1.title), 'A unidade vendida não pode continuar na fila.')
    await selectStatusTab(cdp, 'Histórico')
    const soldText = await articleText(cdp, u1.title)
    assert(soldText && /vend/i.test(soldText), `O histórico deveria mostrar a venda: ${soldText}`)

    // === 9. Devolução física: novo ciclo, novo aviso; o aviso do ciclo 1 segue no histórico ===
    const returnDate = await businessDate(pgClient, A.timezone, -20)
    await physicalReturn(ctxA, { key: 'u1', saleId, itemId: u1.id, effectiveDate: returnDate })
    const cycle = (await pgClient.query(`select current_cycle_number, operational_status from public.inventory_items where id = $1`, [u1.id])).rows[0]
    assert(cycle.current_cycle_number === 2 && cycle.operational_status === 'returned_for_inspection', `A devolução deveria abrir o ciclo 2: ${JSON.stringify(cycle)}`)
    await selectStatusTab(cdp, 'Fila')
    await refreshVerification(cdp)
    await waitCounter(cdp, 5, 'devolução abre novo aviso no ciclo 2')
    rows = await alertRows(pgClient, A.id)
    const u1Rows = rows.filter((row) => row.item_title === u1.title)
    assert(u1Rows.length === 2, `A unidade devolvida deveria ter dois avisos (ciclo 1 e ciclo 2): ${JSON.stringify(u1Rows)}`)
    const cycle1 = u1Rows.find((row) => row.cycle_number === 1)
    const cycle2 = u1Rows.find((row) => row.cycle_number === 2)
    assert(cycle1.status === 'resolved' && cycle1.resolution_reason === 'sold', `O aviso do ciclo 1 deveria seguir resolvido por venda: ${JSON.stringify(cycle1)}`)
    assert(cycle2.status === 'unread' && cycle2.band === 'attention' && cycle2.deduplication_key === `${A.id}:${u1.id}:c2:attention`, `Aviso do ciclo 2 inesperado: ${JSON.stringify(cycle2)}`)
    titles = await waitQueueTitles(cdp, `(t) => t.includes(${JSON.stringify(u1.title)})`, 'fila com a unidade devolvida')
    assert(titles.includes(u1.title), 'A unidade devolvida deveria voltar à fila no ciclo 2.')

    // === 10. Política versionada ===
    await selectViewTab(cdp, 'Limites por categoria')
    await clickByLabel(cdp, 'main', '^Nova política')
    await waitForCondition(cdp, `Boolean(document.querySelector('form[aria-label="Nova política de categoria"]'))`, 'formulário de política')
    await setInputInForm(cdp, 'Nova política de categoria', 'Categoria', 'Fonte')
    await setInputInForm(cdp, 'Nova política de categoria', 'Atenção', '7')
    await setInputInForm(cdp, 'Nova política de categoria', 'Parado', '14')
    await setInputInForm(cdp, 'Nova política de categoria', 'Crítico', '21')
    await clickByLabel(cdp, 'form[aria-label="Nova política de categoria"]', '^Criar política')
    await waitBody(cdp, 'Política de Fonte salva \\(versão 1\\)', 'política criada')
    await waitCounter(cdp, 6, 'a política reavalia a fila e cria o aviso da fonte de 10 dias')
    let policy = (await pgClient.query(`select version, attention_min_days, stalled_min_days, critical_min_days from public.stock_aging_category_policies where company_id = $1 and category_key = 'fonte'`, [A.id])).rows[0]
    assert(policy && policy.version === 1 && policy.attention_min_days === 7, `Política da fonte inesperada: ${JSON.stringify(policy)}`)
    rows = await alertRows(pgClient, A.id)
    const fonteAlert = rows.find((row) => row.item_title === u5.title)
    assert(fonteAlert && fonteAlert.policy_snapshot?.thresholds?.attention_min_days === 7 && fonteAlert.policy_snapshot?.matched_category === 'Fonte', `O aviso da fonte deveria guardar o limite versionado: ${JSON.stringify(fonteAlert)}`)

    // Outra sessão altera a política: a edição aberta com a versão 1 vira conflito, sem sobrescrever em silêncio.
    await clickByLabel(cdp, 'main', '^Editar política de Fonte')
    await waitForCondition(cdp, `Boolean(document.querySelector('form[aria-label="Editar política de Fonte"]'))`, 'edição da política')
    const elsewhere = await authA.rpc('upsert_stock_aging_category_policy', {
      p_company_id: A.id, p_category: 'Fonte', p_attention_min_days: 8, p_stalled_min_days: 15, p_critical_min_days: 22,
      p_alert_on_reserved: false, p_alert_on_in_maintenance: false, p_expected_version: 1,
    })
    assert(!elsewhere.error, `Alteração externa da política falhou: ${elsewhere.error?.message}`)
    await setInputInForm(cdp, 'Editar política de Fonte', 'Crítico', '25')
    await clickByLabel(cdp, 'form[aria-label="Editar política de Fonte"]', '^Salvar política')
    await waitBody(cdp, 'A política de Fonte mudou em outra operação', 'conflito de versão exibido')
    await waitBody(cdp, 'A versão atual é a 2')
    policy = (await pgClient.query(`select version, critical_min_days from public.stock_aging_category_policies where company_id = $1 and category_key = 'fonte'`, [A.id])).rows[0]
    assert(policy.version === 2 && policy.critical_min_days === 22, `O conflito não pode gravar nada: ${JSON.stringify(policy)}`)
    await clickByLabel(cdp, 'main', '^Gravar meu rascunho sobre a versão 2')
    await waitBody(cdp, 'Política de Fonte salva \\(versão 3\\)', 'rascunho gravado sobre a versão atual')
    policy = (await pgClient.query(`select version, critical_min_days from public.stock_aging_category_policies where company_id = $1 and category_key = 'fonte'`, [A.id])).rows[0]
    assert(policy.version === 3 && policy.critical_min_days === 25, `Versão final da política inesperada: ${JSON.stringify(policy)}`)

    // === 11. Celular e desktop: dimensões, alvos de toque, contraste e foco ===
    await selectViewTab(cdp, 'Avisos')
    await waitQueue(cdp)
    const layouts = {}
    for (const [width, height] of [[1280, 900], [390, 844], [320, 680]]) {
      const mobile = width < 600
      await setViewport(cdp, width, height, mobile)
      await sleep(250)
      for (const view of ['Avisos', 'Capital parado', 'Limites por categoria']) {
        await selectViewTab(cdp, view)
        await sleep(300)
        const label = `Alertas · ${view} (${width}px)`
        layouts[`${view}@${width}`] = await assertLayout(cdp, label, { mobileNav: mobile })
        await assertNoClipping(cdp, 'main', label)
        const small = await smallTargets(cdp)
        assert(small.length === 0, `Alvos de toque com menos de 44 px em "${label}": ${JSON.stringify(small)}`)
      }
    }
    await setViewport(cdp, 390, 844, true)
    await selectViewTab(cdp, 'Avisos')
    await waitQueue(cdp)

    // Celular: atalho do Início com contador; a barra inferior segue com seis destinos.
    await clickButton(cdp, 'Início', 'nav[aria-label="Navegação inferior"]')
    await waitForText(cdp, 'Abrir alertas')
    const shortcut = await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('main button')).find((x) => /^Abrir alertas/.test(x.getAttribute('aria-label') || x.innerText)); return b ? { name: b.getAttribute('aria-label') || b.innerText.trim(), counter: b.querySelector('[data-testid="alertas-contador-inicio"]')?.textContent.trim() ?? null } : null })()`)
    assert(shortcut && shortcut.counter === '6' && /6 avisos na fila/.test(shortcut.name), `Atalho do Início sem contador coerente: ${JSON.stringify(shortcut)}`)
    await assertLayout(cdp, 'Início (390px)', { mobileNav: true })
    await clickByLabel(cdp, 'main', '^Abrir alertas')
    await waitQueue(cdp)
    await assertLayout(cdp, 'Alertas pelo atalho do Início (390px)', { mobileNav: true })

    // Foco por teclado: o botão de atualizar recebe foco visível.
    await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('main button')).find((x) => /^Atualizar verificação/.test(x.getAttribute('aria-label') || x.innerText)); b?.focus() })()`)
    const focusInfo = await cdp.eval(`(() => { const el = document.activeElement; const cs = getComputedStyle(el); return { tag: el.tagName, label: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 40), outline: cs.outlineStyle + ' ' + cs.outlineWidth, shadow: cs.boxShadow } })()`)
    assert(/Atualizar verificação/.test(focusInfo.label), `Foco não chegou ao botão: ${JSON.stringify(focusInfo)}`)
    assert(!(/^none/.test(focusInfo.outline) && focusInfo.shadow === 'none'), `Foco sem indicador visível: ${JSON.stringify(focusInfo)}`)

    // Temas claro e escuro: contraste do texto.
    await setViewport(cdp, 1280, 900, false)
    const themes = {}
    for (const [theme, button] of [['dark', 'Escuro'], ['light', 'Claro']]) {
      await clickByLabel(cdp, SIDEBAR, '^Aparência')
      await waitForText(cdp, 'Preferência selecionada')
      await clickButton(cdp, button, '[aria-label*="Selecionar tema"]')
      assert((await cdp.eval(`document.documentElement.dataset.theme`)) === theme, `Tema ${theme} não aplicado.`)
      await openAlertsFromSidebar(cdp)
      await waitQueue(cdp)
      for (const view of ['Avisos', 'Capital parado', 'Limites por categoria']) {
        await selectViewTab(cdp, view)
        await sleep(300)
        const low = await lowContrastTexts(cdp, 'main')
        assert(low.length === 0, `Contraste insuficiente (${theme}, ${view}): ${JSON.stringify(low)}`)
      }
      await selectViewTab(cdp, 'Avisos')
      themes[theme] = { lowContrast: 0 }
    }

    // === 12. Isolamento entre empresas e entre sessões ===
    await clickByLabel(cdp, SIDEBAR, '^Sair')
    await waitForText(cdp, 'Entrar no Hardware Manager')
    assert((await navCounter(cdp)) === null, 'O contador de A não pode sobreviver ao logout.')
    const callsBeforeB = cdp.rpcCalls.length
    await login(cdp, B.email, password, B.name)
    await waitCounter(cdp, 1, 'contador da empresa B')
    await openAlertsFromSidebar(cdp)
    await waitQueue(cdp)
    titles = await waitQueueTitles(cdp, `(t) => t.length === 1`, 'fila da empresa B')
    assert(titles.length === 1 && titles[0] === b1.title, `A fila de B deveria ter só a unidade de B: ${JSON.stringify(titles)}`)
    const bBody = await bodyText(cdp)
    for (const title of aTitles) assert(!bBody.includes(title), `Dado da Empresa A vazou para B: ${title}`)
    for (const call of cdp.rpcCalls.slice(callsBeforeB)) {
      assert(call.body.p_company_id === B.id, `Chamada fora da Empresa B: ${JSON.stringify(call.body)}`)
    }
    assert(cdp.rpcCalls.slice(callsBeforeB).some((call) => call.rpc === 'evaluate_stock_aging_alerts' && call.body.p_trigger === 'app_open'), 'A Empresa B deveria ter a própria verificação app_open.')
    await selectViewTab(cdp, 'Limites por categoria')
    await sleep(500)
    assert(!(await bodyHas(cdp, 'Política de Fonte|Editar política de Fonte')), 'A política de A vazou para B.')
    // A API também recusa: a sessão de B não lê nem avalia a empresa A.
    const crossRead = await authB.rpc('list_stock_aging_alerts', { p_company_id: A.id, p_status: 'all', p_band: 'all', p_category: null, p_limit: 25, p_offset: 0 })
    assert(crossRead.error || (Array.isArray(crossRead.data) ? crossRead.data.length === 0 : false), 'A sessão de B não pode ler avisos de A.')
    const crossEval = await authB.rpc('evaluate_stock_aging_alerts', { p_company_id: A.id, p_trigger: 'app_open' })
    assert(crossEval.error, 'A sessão de B não pode avaliar a empresa A.')
    assert((await alertRows(pgClient, B.id)).length === 1, 'A empresa B deveria ter exatamente um aviso.')

    // Volta à empresa A: o contador é o de A, nunca o de B.
    await clickByLabel(cdp, SIDEBAR, '^Sair')
    await waitForText(cdp, 'Entrar no Hardware Manager')
    await login(cdp, A.email, password, A.name)
    await waitCounter(cdp, 6, 'contador de A depois de trocar de empresa')

    // Só as duas falhas provocadas de propósito podem aparecer no console: a verificação derrubada na etapa 3 e o
    // conflito de versão da política (o PostgREST responde HTTP 500 ao SQLSTATE P0411, que o serviço traduz).
    const injected = cdp.errors.filter((message) => /evaluate_stock_aging_alerts/.test(message) && /ERR_FAILED/.test(message))
    const versionConflict = cdp.errors.filter((message) => /upsert_stock_aging_category_policy/.test(message) && /status of 500/.test(message))
    const unexpected = cdp.errors.filter((message) => !injected.includes(message) && !versionConflict.includes(message))
    if (unexpected.length > 0 || injected.length !== 1 || versionConflict.length !== 1) {
      throw new Error(`Erros de console/runtime inesperados no E2E ALT-01 (injetados=${injected.length}, conflito=${versionConflict.length}): ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyAId: A.id,
          companyBId: B.id,
          initialCounter: 5,
          afterReservation: 4,
          afterSale: 4,
          afterReturnCycle2: 5,
          afterPolicy: 6,
          cycle2Key: cycle2.deduplication_key,
          policyFinalVersion: 3,
          themes,
          layouts: Object.keys(layouts).length,
          appOpenCallsAfterReload: openCalls.length,
          appOpenEvaluationsA: appOpenEvaluations,
          rpcCalls: cdp.rpcCalls.length,
          consoleErrors: unexpected.length,
          provokedFailures: { verificationDown: injected.length, versionConflict: versionConflict.length },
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
  console.error('FALHA E2E ALT-01 App + Supabase:', err)
  process.exit(1)
})
