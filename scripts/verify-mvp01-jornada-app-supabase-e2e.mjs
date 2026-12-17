/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) da jornada completa
 * MVP-01 / CA-51 / CA-46, encadeada sobre a mesma unidade e a mesma empresa sintética, a 320 px:
 *
 * 1. Compra (mês M1): "Nova aquisição" pelo assistente, uma placa (GPU) de R$ 1.000,00 paga à vista em M1.
 *    Triagem pela interface: em Estoque, ficha da unidade, "Inspeção / manutenção" (painel técnico), a
 *    unidade passa de pendente de inspeção para disponível em M1 ("Revisar registro" e "Confirmar registro").
 * 2. Troca 1:1 com volta (mês M1): "Trocar unidade" entrega a placa comprada e recebe outra placa (GPU)
 *    com R$ 300,00 de volta recebidos na data efetiva D1 (dentro de M1).
 * 3. Venda (mês M2, o mês atual): a placa recebida é vendida por R$ 900,00 à vista, sem taxa nem despesa.
 * 4. Painel: recorte M2 + GPU, exportação JSON, abertura de um ranking e volta, com as asserções de foco
 *    e filtro de CA-46 (`verifyDashboard`).
 *
 * Valores esperados são constantes escritas aqui (CA-51), nunca lidas do App: custo R$ 1.000,00, volta
 * R$ 300,00 em D1, unidade recebida carrega R$ 700,00, venda R$ 900,00 em M2, lucro R$ 200,00 em M2 e
 * R$ 0,00 em M1. O banco só confere: não há semeadura de aquisição, troca ou venda.
 *
 * Limites declarados:
 * - Nenhuma escrita é feita fora da interface: o script só chama a RPC de leitura do Painel
 *   (`query_bi01_operational_dataset`) com a sessão do proprietário sintético, para conferir o lucro.
 * - Viewport móvel emulado em Chromium headless; não substitui aceite em aparelho físico.
 * - Rolagem e cartão de origem do Painel não são restaurados (fora de CA-46).
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase: consome apenas `SUPABASE_URL`,
 * `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL`
 * do ambiente e remove só os próprios diretórios temporários no `finally`.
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
const APP_PORT = Number(process.env.MVP01_JORNADA_APP_PORT || 4198)
const CDP_PORT = Number(process.env.MVP01_JORNADA_CDP_PORT || 9253)
const COMPANY_TIMEZONE = 'America/Sao_Paulo'
const NAV = 'nav[aria-label="Navegação inferior"]'

// Constantes de CA-51 (centavos), independentes do cálculo do App.
const PURCHASE_COST_CENTS = 100_000
const BOOT_CENTS = 30_000
const CARRIED_COST_CENTS = 70_000
const SALE_CENTS = 90_000
const PROFIT_M2_CENTS = 20_000
const PROFIT_M1_CENTS = 0

const pad2 = (n) => String(n).padStart(2, '0')
const monthKey = (ym) => `${ym.year}-${pad2(ym.month)}`
const isoDay = (ym, day) => `${monthKey(ym)}-${pad2(day)}`
const NBSP = /\u00a0/g
const brl = (cents) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
    .format(Number(cents) / 100)
    .replace(NBSP, ' ')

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

function shiftMonth(ym, delta) {
  const total = ym.year * 12 + (ym.month - 1) + delta
  return { year: Math.floor(total / 12), month: (total % 12) + 1 }
}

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
        const match = /\/rest\/v1\/rpc\/(query_bi01_(?:operational|legacy)_dataset|query_bi02_(?:fact_page|period_coverage)|query_bi03_acquisition_dataset)/.exec(req?.url ?? '')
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

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Lote a Lote')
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
    if (metrics.navCount !== 5 || !metrics.singleRow || metrics.minW < 44 || metrics.minH < 44 || metrics.maxRight > metrics.width) {
      throw new Error(`Navegação inferior inválida em "${label}": ${JSON.stringify(metrics)}`)
    }
    if (metrics.navLabels.includes('Inteligência')) {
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

async function openDashboardAnalyses(cdp) {
  await waitForCondition(cdp, "Boolean(document.querySelector('#hm-dash-analyses > summary'))", 'análises do Início disponíveis')
  await cdp.eval("document.querySelector('#hm-dash-analyses:not([open]) > summary')?.click()")
}

async function verifyDashboard(cdp, { companyId, competenceKey, cashStart, cashEnd, expectedProfitCents }) {
  await waitForText(cdp, 'Abrir inteligência')
  const layout = await assertLayout(cdp, 'Painel (320px)', { mobileNav: true })
  await assertNoClipping(cdp, 'main', 'Painel (320px)')
  await openDashboardAnalyses(cdp)
  const seriesReads = cdp.rpcCalls.filter((call) => call.rpc === 'query_bi01_operational_dataset').length
  await clickButton(cdp, 'Comparar meses', 'main')
  await waitForText(cdp, 'Diferença de resultado')
  await assertLayout(cdp, 'Comparação do Painel (320px)', { mobileNav: true })
  await assertNoClipping(cdp, 'main', 'Comparação do Painel (320px)')
  if (cdp.rpcCalls.filter((call) => call.rpc === 'query_bi01_operational_dataset').length !== seriesReads) {
    throw new Error('A comparação do Painel deve reutilizar os pontos já carregados.')
  }
  await clickButton(cdp, 'Recorte e filtros', 'main')
  await setFieldByLabel(cdp, 'Vendas de', competenceKey)
  await setFieldByLabel(cdp, 'até', competenceKey)
  await setFieldByLabel(cdp, 'Caixa de', cashStart)
  await setFieldByLabel(cdp, 'Caixa até', cashEnd)
  await setFieldByLabel(cdp, 'Categoria', 'GPU')
  const firstRequest = cdp.rpcCalls.length
  await clickButton(cdp, 'Aplicar recorte', 'main')
  await waitForCondition(cdp, `Array.from(document.querySelectorAll('main button')).some((button) =>
    button.textContent.trim() === 'Exportar JSON' && button.getAttribute('aria-disabled') === 'false')`,
  'recorte do Painel pronto para exportar')

  await cdp.eval(`(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
      URL.createObjectURL = create;
      blob.text().then((contents) => { window.__bi04DownloadContents = contents; });
      return create.call(URL, blob);
    };
  })()`)
  await clickButton(cdp, 'Exportar JSON', 'main')
  await waitForCondition(cdp, 'typeof window.__bi04DownloadContents === "string"', 'exportação do Painel')
  const json = JSON.parse(await cdp.eval('window.__bi04DownloadContents'))
  await cdp.eval('delete window.__bi04DownloadContents')
  const { metadata, rows } = json
  if (metadata.companyId !== companyId || metadata.source !== 'operational' ||
      metadata.filters.category !== 'GPU' ||
      metadata.temporalAxes.competencePeriod.startMonth !== competenceKey ||
      metadata.temporalAxes.competencePeriod.endMonth !== competenceKey ||
      metadata.temporalAxes.cashWindow.startDate !== cashStart || metadata.temporalAxes.cashWindow.endDate !== cashEnd) {
    throw new Error(`Escopo da exportação BI-04 divergiu do Painel: ${JSON.stringify(metadata)}`)
  }
  const profit = rows.find((row) => row.metricKey === 'month_realized_profit')
  if (profit?.rawValue !== String(expectedProfitCents)) throw new Error(`Lucro por competência do Painel divergente: ${JSON.stringify(profit)}`)
  const panel = await bodyText(cdp)
  if (!panel.includes(brl(expectedProfitCents))) throw new Error('O lucro exportado não apareceu no Painel.')
  const calls = cdp.rpcCalls.slice(firstRequest)
  if (!calls.some((call) => call.rpc === 'query_bi01_operational_dataset' &&
    call.body.p_company_id === companyId && call.body.p_category === 'GPU' &&
    call.body.p_start_month === competenceKey && call.body.p_end_month === competenceKey)) {
    throw new Error('A consulta ao servidor não aplicou o recorte de competência e categoria do Painel.')
  }

  const rankingsRequestStart = cdp.rpcCalls.length
  await clickButton(cdp, 'Abrir ranking (Maior lucro total)', 'main')
  await waitForText(cdp, 'Inteligência · rankings')
  await clickButton(cdp, 'Ver cálculo de GPU', 'main')
  await waitForText(cdp, 'Detalhe do cálculo')
  const rankingCategory = await cdp.eval(`document.querySelector('[aria-label="Consulta de rankings"] input[id$="-cat"]')?.value`)
  const rankingCall = cdp.rpcCalls.slice(rankingsRequestStart).find(
    (call) => call.rpc === 'query_bi02_fact_page',
  )
  if (rankingCategory !== 'GPU' || !rankingCall || rankingCall.body.p_company_id !== companyId ||
      rankingCall.body.p_start_date !== `${competenceKey}-01` ||
      !rankingCall.body.p_end_date?.startsWith(competenceKey)) {
    throw new Error(`Ranking não recebeu o recorte do Painel: ${JSON.stringify(rankingCall)}`)
  }
  const returnRequestStart = cdp.rpcCalls.length
  await clickButton(cdp, 'Voltar ao início', 'main')
  await waitForText(cdp, 'Abrir inteligência')
  await waitForCondition(cdp, 'document.querySelector(\'button[aria-label="Remover filtro de categoria"]\') !== null', 'filtro restaurado no Painel')
  await openDashboardAnalyses(cdp)
  // CA-46: a volta preserva competência, valor, recorte da consulta e origem (foco).
  await waitForCondition(cdp, `(document.body.innerText ?? '').replace(/\\u00a0/g, ' ').includes(${JSON.stringify(brl(expectedProfitCents))})`,
    'lucro do recorte exibido no Painel após a volta')
  await sleep(1500) // tempo para qualquer consulta tardia da volta ser registrada
  // Lido antes de abrir o recorte, que moveria o foco. O app promete foco em #conteudo-principal ao voltar (App.tsx, focusAfterDashboardLink); não restaura rolagem nem o cartão.
  const returnFocus = await cdp.eval('document.activeElement?.id ?? null')
  if (returnFocus !== 'conteudo-principal') {
    throw new Error(`A volta ao Painel deveria focar #conteudo-principal; foco em: ${returnFocus}`)
  }
  const readWrappedField = (labelText) => cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    const el = label ? (label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input, select, textarea')) : null;
    return el ? el.value : null;
  })()`)
  if (await readWrappedField('Vendas de') === null) {
    await clickButton(cdp, 'Recorte e filtros', 'main')
    await waitForCondition(cdp, `Array.from(document.querySelectorAll('label')).some((l) => (l.innerText || '').trim() === 'Vendas de')`,
      'campos do recorte visíveis no Painel após a volta')
  }
  const returnedFrom = await readWrappedField('Vendas de')
  const returnedTo = await readWrappedField('até')
  if (returnedFrom !== competenceKey || returnedTo !== competenceKey) {
    throw new Error(`A volta ao Painel perdeu a competência aplicada: de=${returnedFrom} até=${returnedTo}, esperado ${competenceKey}.`)
  }
  if (!(await bodyText(cdp)).includes(brl(expectedProfitCents))) {
    throw new Error('A volta ao Painel não mostrou o mesmo lucro do recorte aplicado.')
  }
  const strayCall = cdp.rpcCalls.slice(returnRequestStart).find((call) =>
    call.rpc === 'query_bi01_operational_dataset' && (call.body.p_category !== 'GPU' ||
      call.body.p_start_month !== competenceKey || call.body.p_end_month !== competenceKey))
  if (strayCall) {
    throw new Error(`Consulta após a volta ao Painel usou outro recorte: ${JSON.stringify(strayCall.body)}`)
  }
  return { layout, competenceKey, cashStart, cashEnd, exportedRows: rows.length, rankingFilter: rankingCategory }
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

function assertEqual(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: esperado ${JSON.stringify(expected)}, obtido ${JSON.stringify(actual)}`)
  }
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-mvp01-jornada-${runId}@exemplo.invalid`
  const password = `Sintetica!MVP01#${runId}`
  const companyName = `Loja E2E MVP-01 Jornada ${runId}`

  const provisioned = await provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email,
    password,
    companyName,
    timezone: COMPANY_TIMEZONE,
  })
  const companyId = provisioned.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-mvp01-jornada-e2e-'))

  try {
    // Datas de negócio no fuso da empresa (PostgreSQL): M2 = mês atual, M1 = mês anterior.
    const today = (
      await pgClient.query(`select (now() at time zone $1)::date::text as today`, [COMPANY_TIMEZONE])
    ).rows[0].today
    const [todayYear, todayMonth] = today.split('-').map(Number)
    const m2 = { year: todayYear, month: todayMonth }
    const m1 = shiftMonth(m2, -1)
    const m1Key = monthKey(m1)
    const m2Key = monthKey(m2)
    const purchaseDate = isoDay(m1, 5) // compra e pagamento em M1
    const triageDate = isoDay(m1, 6)
    const exchangeDate = isoDay(m1, 15)
    const bootDate = isoDay(m1, 20) // D1, dentro de M1
    const saleDate = today // entrega e recebimento em M2

    const purchasedTitle = `RTX 4060 Comprada MVP01 ${runId}`
    const receivedTitle = `RTX 4070 Recebida MVP01 ${runId}`
    const receivedSku = `GPU-MVP01-${String(runId).slice(-6)}`

    const authClient = createClient(supabaseUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { error: signInErr } = await authClient.auth.signInWithPassword({ email, password })
    if (signInErr) throw new Error(`Falha ao autenticar usuário sintético: ${signInErr.message}`)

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
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: COMPANY_TIMEZONE })
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 720,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${APP_PORT}/` })
    await login(cdp, email, password, companyName)
    await assertLayout(cdp, 'Início (320px)', { mobileNav: true })

    // === 1. Compra em M1 (wizard "Nova aquisição", pagamento à vista em M1) ===
    await clickButton(cdp, 'Mais', NAV, { exact: false })
    await clickButton(cdp, 'Aquisições', '#mobile-more[open]')
    await waitForText(cdp, 'Nova aquisição')
    await clickButton(cdp, 'Nova aquisição', 'main')
    await waitForText(cdp, 'Nova aquisição — Dados da compra')
    await setInputValueBySelector(cdp, '#acq-title', `Compra Jornada MVP01 ${runId}`)
    await setInputValueBySelector(cdp, '#acq-date', purchaseDate)
    await setInputValueBySelector(cdp, '#acq-amount', '1000,00')
    await setInputValueBySelector(cdp, '#acq-supplier-pay-mode', 'paid_now')
    await setInputValueBySelector(cdp, '#acq-supplier-pay-date', purchaseDate)
    await clickButton(cdp, 'Continuar para unidades', 'body', { exact: false })
    await waitForText(cdp, 'Unidades físicas e alocação do custo')
    await setInputValueBySelector(cdp, 'input[id^="unit-title-"]', purchasedTitle)
    await setInputValueBySelector(cdp, 'input[id^="unit-category-"]', 'GPU')
    await clickButton(cdp, 'Revisar antes de confirmar', 'body', { exact: false })
    await waitForText(cdp, 'Revisão financeira e saídas efetivas no caixa')
    await assertLayout(cdp, 'Revisão da compra (320px)', { mobileNav: true })
    await clickButton(cdp, 'Confirmar aquisição', 'body', { exact: false })
    await waitForText(cdp, 'Aquisição confirmada com 1 unidade física')

    // A unidade nasce pendente de inspeção em M1.
    const purchased = (
      await pgClient.query(
        `select id, sku, version, operational_status, allocated_cost_cents::text as cost, entry_date::text as entry_date
           from public.inventory_items where company_id = $1`,
        [companyId],
      )
    ).rows
    assertEqual(purchased.length, 1, 'Unidades após a compra')
    assertEqual(purchased[0].operational_status, 'pending_inspection', 'Situação da unidade logo após a compra')
    assertEqual(purchased[0].cost, String(PURCHASE_COST_CENTS), 'Custo da unidade comprada')
    assertEqual(purchased[0].entry_date, purchaseDate, 'Data de entrada da unidade comprada')
    const purchasedItem = purchased[0]

    // === 1b. Triagem pela interface: Estoque, ficha da unidade, painel técnico (pendente de inspeção para disponível) ===
    await clickButton(cdp, 'Estoque', NAV)
    await waitForText(cdp, purchasedTitle)
    await clickButton(cdp, `Ver detalhe de ${purchasedTitle}`, 'body', { exact: false })
    await waitForText(cdp, 'Inspeção / manutenção')
    await clickButton(cdp, 'Inspeção / manutenção', 'body', { exact: false })
    await waitForText(cdp, 'Registrar inspeção, avaria ou manutenção')
    await setInputValueBySelector(cdp, '#est03-data-negocio', triageDate)
    await setInputValueBySelector(cdp, '#est03-resumo', 'Triagem da jornada MVP-01')
    await setInputValueBySelector(cdp, '#est03-situacao-alvo', 'available')
    await clickButton(cdp, 'Revisar registro', 'body', { exact: false })
    await waitForText(cdp, 'Revisar registro de inspeção, avaria ou manutenção')
    await assertLayout(cdp, 'Revisão do registro técnico (320px)', { mobileNav: true })
    await clickButton(cdp, 'Confirmar registro', 'body', { exact: false })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const row = (
        await pgClient.query(`select operational_status from public.inventory_items where company_id = $1 and id = $2`, [
          companyId,
          purchasedItem.id,
        ])
      ).rows[0]
      if (row.operational_status === 'available') break
      if (attempt === 99) throw new Error(`Triagem pela interface não gravou: situação ${row.operational_status}`)
      await sleep(150)
    }
    const triage = (
      await pgClient.query(
        `select i.operational_status,
                (select count(*)::int from public.inventory_item_events e
                  where e.company_id = i.company_id and e.item_id = i.id and e.event_type = 'inspected') as inspected,
                (select count(*)::int from public.inventory_item_events e
                  where e.company_id = i.company_id and e.item_id = i.id and e.event_type = 'inspected'
                    and e.previous_status = 'pending_inspection' and e.new_status = 'available') as to_available
           from public.inventory_items i where i.company_id = $1 and i.id = $2`,
        [companyId, purchasedItem.id],
      )
    ).rows[0]
    assertEqual(
      [triage.operational_status, triage.inspected, triage.to_available],
      ['available', 1, 1],
      'Triagem pela interface (situação e evento técnico único)',
    )

    // === 2. Troca 1:1 com volta de R$ 300,00 em D1 (CA-51) ===
    await clickButton(cdp, 'Estoque', NAV)
    await waitForText(cdp, purchasedTitle)
    await clickButton(cdp, `Ver detalhe de ${purchasedTitle}`, 'body', { exact: false })
    await waitForText(cdp, 'Trocar unidade')
    await clickButton(cdp, 'Trocar unidade', 'body', { exact: false })
    await waitForText(cdp, 'Nova troca')
    await waitForText(cdp, `Valor combinado a ${purchasedItem.sku} (R$)`)
    await setInputByLabel(cdp, `Valor combinado a ${purchasedItem.sku} (R$)`, '1.100,00')
    await setInputByLabel(cdp, 'SKU da unidade recebida 1', receivedSku)
    await setInputByLabel(cdp, 'Nome da unidade recebida 1', receivedTitle)
    await setInputByLabel(cdp, 'Categoria da unidade recebida 1', 'GPU')
    await setInputByLabel(cdp, 'Condição da unidade recebida 1', 'used')
    await setInputByLabel(cdp, 'Valor combinado da unidade recebida 1 (R$)', '800,00')
    await clickRadioByLabel(cdp, 'Disponível para venda/troca')
    await setInputValueBySelector(cdp, '#exchange-date', exchangeDate)
    await clickRadioByLabel(cdp, 'Volta recebida na data efetiva')
    await setInputValueBySelector(cdp, '#exchange-boot-amount', '300,00')
    await setInputValueBySelector(cdp, '#exchange-boot-date', bootDate)
    await setInputValueBySelector(cdp, '#exchange-counterparty', 'Parceiro Jornada MVP01')
    await clickButton(cdp, 'Revisar troca', 'body', { exact: false })
    await waitForText(cdp, 'Revise antes de confirmar')
    await waitForText(cdp, '700,00')
    await waitForText(cdp, '300,00')
    await assertLayout(cdp, 'Revisão da troca (320px)', { mobileNav: true })
    await setCheckboxByLabel(cdp, 'Conferi a divisão do custo', true)
    await clickButton(cdp, 'Confirmar troca', 'body', { exact: false })
    await waitForText(cdp, 'Parceiro Jornada MVP01')
    await waitForText(cdp, 'Cadeia e caixa em datas reais')
    await assertLayout(cdp, 'Detalhe da troca (320px)', { mobileNav: true })

    // === 3. Venda da unidade recebida em M2, R$ 900,00 à vista ===
    await clickButton(cdp, 'Estoque', NAV)
    await waitForText(cdp, receivedTitle)
    await clickButton(cdp, `Ver detalhe de ${receivedTitle}`, 'body', { exact: false })
    await waitForText(cdp, 'Vender unidade')
    await clickButton(cdp, 'Vender unidade', 'body', { exact: false })
    await waitForText(cdp, 'Nova venda')
    await waitForText(cdp, '1 unidade selecionada')
    await clickButton(cdp, 'Mais opções')
    await waitForText(cdp, `Valor de venda de ${receivedSku}`)
    await setInputByLabel(cdp, `Valor de venda de ${receivedSku}`, '900,00')
    await setInputValueBySelector(cdp, '#sale-delivery-date', saleDate)
    await setInputValueBySelector(cdp, '#sale-customer', 'Cliente Jornada MVP01')
    await setCheckboxByLabel(cdp, 'Já recebi um valor do cliente', true)
    await setInputByLabel(cdp, 'Valor pago pelo cliente', '900,00')
    await setInputValueBySelector(cdp, '#sale-receipt-date', saleDate)
    await clickButton(cdp, 'Revisar venda', 'body', { exact: false })
    await waitForText(cdp, 'Confirmar venda')
    await assertLayout(cdp, 'Revisão da venda (320px)', { mobileNav: true })
    await clickButton(cdp, 'Confirmar venda', 'body', { exact: false })
    await waitForText(cdp, 'Venda para Cliente Jornada MVP01')
    await waitForText(cdp, '900,00')
    await assertLayout(cdp, 'Detalhe da venda (320px)', { mobileNav: true })

    // === 4. Prova no PostgreSQL: linhagem, custo, caixa por data efetiva e lucro por competência ===
    const q = async (sql, params = [companyId]) => (await pgClient.query(sql, params)).rows

    const items = await q(
      `select i.id, i.sku, i.title, i.operational_status, i.allocated_cost_cents::text as cost,
              i.origin_exchange_id, i.chain_depth, i.origin_acquisition_id
         from public.inventory_items i where i.company_id = $1 order by i.chain_depth`,
    )
    assertEqual(items.length, 2, 'Unidades da empresa')
    const [boughtRow, receivedRow] = items
    assertEqual(boughtRow.id, purchasedItem.id, 'Unidade de chain_depth 0 é a comprada')
    assertEqual(boughtRow.operational_status, 'traded', 'Unidade comprada sai do estoque por troca')
    assertEqual(boughtRow.cost, String(PURCHASE_COST_CENTS), 'Custo atribuído da unidade comprada')
    assertEqual(receivedRow.sku, receivedSku, 'SKU da unidade recebida')
    assertEqual(receivedRow.operational_status, 'sold', 'Unidade recebida vendida')
    assertEqual(receivedRow.cost, String(CARRIED_COST_CENTS), 'Custo carregado pela unidade recebida')
    assertEqual(receivedRow.chain_depth, 1, 'Profundidade da cadeia da unidade recebida')
    assertEqual(receivedRow.origin_acquisition_id, boughtRow.origin_acquisition_id, 'Aquisição de origem preservada')

    const exchanges = await q(
      `select id, exchange_date::text as exchange_date, boot_kind, boot_received_cents::text as boot,
              boot_effective_date::text as boot_date, origin_cost_basis_total_cents::text as origin_cost,
              carried_cost_basis_total_cents::text as carried
         from public.exchanges where company_id = $1`,
    )
    assertEqual(exchanges.length, 1, 'Quantidade de trocas')
    const exchange = exchanges[0]
    assertEqual(
      [exchange.exchange_date, exchange.boot_kind, exchange.boot, exchange.boot_date, exchange.origin_cost, exchange.carried],
      [exchangeDate, 'received_now', String(BOOT_CENTS), bootDate, String(PURCHASE_COST_CENTS), String(CARRIED_COST_CENTS)],
      'Termos da troca',
    )
    assertEqual(receivedRow.origin_exchange_id, exchange.id, 'Unidade recebida nasce da troca')
    const lines = await q(
      `select direction, item_id from public.exchange_lines where company_id = $1 order by direction`,
    )
    assertEqual(
      lines.map((l) => [l.direction, l.item_id]),
      [['in', receivedRow.id], ['out', boughtRow.id]],
      'Linhas da troca (entregue = comprada, recebida = vendida)',
    )
    const tradedOut = await q(
      `select count(*)::int as n from public.inventory_item_events
        where company_id = $1 and event_type = 'traded_out'`,
    )
    assertEqual(tradedOut[0].n, 1, 'Eventos traded_out')

    const saleLines = await q(
      `select sl.item_id, sl.gross_amount_cents::text as gross, sl.charged_amount_cents::text as charged,
              sl.fee_amount_cents::text as fee, sl.seller_freight_amount_cents::text as freight,
              sl.cost_state, sl.allocated_cost_cents::text as allocated, sl.direct_cost_cents::text as direct,
              sl.total_cost_cents::text as total_cost, sl.profit_cents::text as profit,
              sl.delivery_date::text as delivery_date, sl.competence_year, sl.competence_month
         from public.sale_lines sl where sl.company_id = $1`,
    )
    assertEqual(saleLines.length, 1, 'Linhas de venda (exatamente uma venda de uma unidade)')
    const sale = saleLines[0]
    assertEqual(sale.item_id, receivedRow.id, 'A unidade vendida é a recebida na troca')
    assertEqual(
      [sale.gross, sale.charged, sale.fee, sale.freight, sale.cost_state, sale.allocated, sale.direct, sale.total_cost, sale.profit],
      [String(SALE_CENTS), String(SALE_CENTS), '0', '0', 'known', String(CARRIED_COST_CENTS), '0', String(CARRIED_COST_CENTS), String(PROFIT_M2_CENTS)],
      'Valores da linha de venda',
    )
    assertEqual([sale.delivery_date, sale.competence_year, sale.competence_month], [saleDate, m2.year, m2.month], 'Competência da venda')
    const salesCount = await q(`select count(*)::int as n from public.sales where company_id = $1`)
    assertEqual(salesCount[0].n, 1, 'Quantidade de vendas')
    const soldBought = await q(
      `select count(*)::int as n from public.sale_lines where company_id = $1 and item_id = $2`,
      [companyId, boughtRow.id],
    )
    assertEqual(soldBought[0].n, 0, 'A unidade comprada não tem venda')

    // Custo reconhecido uma vez: nenhum custo direto extra; custo da venda + volta = custo da compra.
    const costEntries = await q(`select count(*)::int as n from public.item_cost_entries where company_id = $1`)
    assertEqual(costEntries[0].n, 0, 'Lançamentos de custo adicionais')
    assertEqual(Number(sale.total_cost) + BOOT_CENTS, PURCHASE_COST_CENTS, 'Custo na venda + volta = custo da compra')
    const allocations = await q(
      `select origin_cost_basis_cents::text as origin_cost, carried_cost_basis_cents::text as carried
         from public.exchange_origin_allocations where company_id = $1`,
    )
    assertEqual(allocations, [{ origin_cost: String(PURCHASE_COST_CENTS), carried: String(CARRIED_COST_CENTS) }], 'Alocação de origem da troca')

    // Caixa por data efetiva: saída da compra em M1, volta em D1 e recebimento da venda em M2. Nada mais.
    const cash = await q(
      `select entry_direction, entry_origin, amount_cents::text as amount, effective_date::text as effective_date
         from public.cash_entries where company_id = $1 order by effective_date, entry_origin`,
    )
    assertEqual(
      cash.map((c) => `${c.entry_origin}:${c.entry_direction}:${c.amount}:${c.effective_date}`),
      [
        `acquisition_supplier:outflow:${PURCHASE_COST_CENTS}:${purchaseDate}`,
        `exchange_boot_receipt:inflow:${BOOT_CENTS}:${bootDate}`,
        `sale_receipt:inflow:${SALE_CENTS}:${saleDate}`,
      ],
      'Caixa por data efetiva',
    )

    // Lucro por competência: R$ 200,00 em M2 e R$ 0,00 em M1.
    const profitByMonth = await q(
      `select competence_year, competence_month, sum(profit_cents)::text as profit
         from public.sale_lines where company_id = $1 group by 1, 2`,
    )
    assertEqual(
      profitByMonth,
      [{ competence_year: m2.year, competence_month: m2.month, profit: String(PROFIT_M2_CENTS) }],
      'Lucro realizado por competência (sem lucro em M1)',
    )
    assertEqual(PROFIT_M1_CENTS, 0, 'Lucro esperado em M1')

    // Mesma leitura pelo RPC do Painel, com a sessão do proprietário.
    const { data: dataset, error: datasetErr } = await authClient.rpc('query_bi01_operational_dataset', {
      p_company_id: companyId,
      p_start_month: m1Key,
      p_end_month: m2Key,
    })
    if (datasetErr) throw new Error(`Falha no RPC do Painel: ${datasetErr.message}`)
    const datasetProfits = []
    const collectProfits = (node) => {
      if (Array.isArray(node)) node.forEach(collectProfits)
      else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          if (key === 'profit_cents' && value !== null) datasetProfits.push(String(value))
          else collectProfits(value)
        }
      }
    }
    collectProfits(dataset)
    assertEqual(datasetProfits, [String(PROFIT_M2_CENTS)], 'Lucros por linha de venda no RPC do Painel (M1 a M2)')

    // === 5. Painel (320 px): recorte M2 + GPU, ranking e volta (CA-46) ===
    await clickButton(cdp, 'Início', NAV)
    const dashboard = await verifyDashboard(cdp, {
      companyId,
      competenceKey: m2Key,
      cashStart: isoDay(m2, 1),
      cashEnd: today,
      expectedProfitCents: PROFIT_M2_CENTS,
    })

    if (cdp.errors.length > 0) {
      throw new Error(`Erros de console/runtime durante a jornada MVP-01: ${cdp.errors.join(' | ')}`)
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyId,
          months: { m1: m1Key, m2: m2Key },
          dates: { purchaseDate, exchangeDate, bootDate, saleDate },
          cash: cash.map((c) => `${c.entry_origin}:${c.entry_direction}:${c.amount}:${c.effective_date}`),
          carriedCostCents: receivedRow.cost,
          profitM2Cents: sale.profit,
          dashboard,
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
      // ignora
    }
    if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGTERM')
    if (viteProc && !viteProc.killed) viteProc.kill('SIGTERM')
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await pgClient.end().catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MVP-01 jornada App + Supabase:', err)
  process.exit(1)
})
