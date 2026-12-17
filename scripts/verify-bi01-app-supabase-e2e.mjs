/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) da tela de Inteligência
 * (BI-01, BI-02 e BI-03), com dados 100% sintéticos.
 *
 * Cobre: separação operacional/legado, filtro de competência, caixa por data efetiva, kit misto com
 * caixa sem atribuição, custo desconhecido versus zero confirmado, mês sem fechamento, atalhos para
 * Venda/Estoque/Aquisição com retorno à consulta, janela inicial no fuso da empresa (com o fuso do
 * navegador forçado a ser outro), teclado, tema escuro, 320/1280 px e isolamento entre empresas
 * e sessões. A tela é somente leitura: o script prova no PostgreSQL que nada foi gravado.
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase: consome apenas `SUPABASE_URL`,
 * `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`), `SUPABASE_SERVICE_ROLE_KEY` e `DATABASE_URL`
 * do ambiente e remove só os próprios usuários sintéticos e diretórios temporários no `finally`.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
const APP_PORT = Number(process.env.BI01_E2E_APP_PORT || 4187)
const CDP_PORT = Number(process.env.BI01_E2E_CDP_PORT || 9237)
const SEED_ONLY = process.env.BI01_E2E_SEED_ONLY === '1'

const NBSP = /\u00a0/g
const pad2 = (n) => String(n).padStart(2, '0')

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
// Datas de negócio no fuso de cada empresa (calculadas pelo PostgreSQL, nunca pelo computador).
// ---------------------------------------------------------------------------------------------
function shiftMonth(ym, delta) {
  const total = ym.year * 12 + (ym.month - 1) + delta
  return { year: Math.floor(total / 12), month: (total % 12) + 1 }
}
const monthKey = (ym) => `${ym.year}-${pad2(ym.month)}`
const isoDay = (ym, day) => `${ym.year}-${pad2(ym.month)}-${pad2(day)}`
const MONTH_ABBR = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const monthShort = (ym) => `${MONTH_ABBR[ym.month - 1]}/${ym.year}`
const monthLong = (ym) => `${MONTH_NAMES[ym.month - 1]} de ${ym.year}`
const brl = (cents) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents) / 100).replace(NBSP, ' ')

async function companyMonths(pgClient, timezone) {
  const res = await pgClient.query(`select (now() at time zone $1)::date::text as today`, [timezone])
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

async function fieldValue(cdp, labelText) {
  return cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    const el = label ? document.getElementById(label.htmlFor) : null;
    return el ? el.value : null;
  })()`)
}

async function pressKey(cdp, key, code, windowsVirtualKeyCode, text) {
  const base = { key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode }
  await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

const setViewport = (cdp, width, height, mobile) =>
  cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })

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

/** Linhas do razão mensal pela chave do mês: { texto, células } com NBSP normalizado. */
async function ledgerRow(cdp, key) {
  return cdp.eval(`(() => {
    const row = document.querySelector('table [data-month-key="${key}"]')?.closest('tr');
    if (!row) return null;
    const cells = {};
    for (const td of row.querySelectorAll('td[data-label]')) cells[td.getAttribute('data-label')] = td.innerText.replace(/\\u00a0/g, ' ').trim();
    return { text: row.innerText.replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim(), cells };
  })()`)
}

async function ledgerKeys(cdp) {
  return cdp.eval(`Array.from(document.querySelectorAll('table [data-month-key]')).map((r) => r.getAttribute('data-month-key'))`)
}

async function cashTable(cdp) {
  return cdp.eval(`(() => {
    const table = Array.from(document.querySelectorAll('table')).find((t) => (t.getAttribute('aria-label') || '').includes('Entradas, saídas e saldo de caixa por mês'));
    if (!table) return null;
    return Array.from(table.querySelectorAll('tbody tr')).map((tr) => Array.from(tr.children).map((c) => c.innerText.replace(/\\u00a0/g, ' ').trim()));
  })()`)
}

async function applyQuery(cdp) {
  const controls = '[aria-label="Consulta de inteligência"]'
  if (await cdp.eval('Boolean(document.querySelector(\'[aria-label="Consulta de inteligência"] button[aria-expanded="false"]\'))')) {
    await clickButton(cdp, 'Filtros', controls, { exact: false })
  }
  await clickButton(cdp, 'Aplicar busca e filtros', '[aria-label="Consulta de inteligência"]')
  await waitForCondition(
    cdp,
    `Boolean(document.body) && !document.querySelector('[aria-label="Consulta de inteligência"] button[type="submit"]')?.disabled && !/Consultando/.test(document.body.innerText ?? '')`,
    'consulta aplicada',
  )
}

async function waitSeries(cdp) {
  await waitForCondition(
    cdp,
    `Boolean(document.body) && Boolean(document.querySelector('table [data-month-key]')) && !/Consultando|Carregando a inteligência/.test(document.body.innerText ?? '')`,
    'série mensal carregada',
    20_000,
  )
}

async function dashboardJson(cdp) {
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
  return json
}

async function openDashboardAnalyses(cdp) {
  await waitForCondition(cdp, "Boolean(document.querySelector('#hm-dash-analyses > summary'))", 'análises do Início disponíveis')
  await cdp.eval("document.querySelector('#hm-dash-analyses:not([open]) > summary')?.click()")
}

async function verifyTransition(cdp, key) {
  await openDashboardAnalyses(cdp)
  await clickButton(cdp, 'Recorte e filtros', 'main')
  await cdp.eval(`(() => {
    const source = document.querySelector('form[aria-label="Recorte e filtros do Painel"] select')
    source.value = 'reconciled'
    source.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await clickButton(cdp, 'Aplicar recorte', 'main')
  const selector = 'li[data-competence="' + key + '"]'
  const tile = 'document.querySelector(' + JSON.stringify(selector) + ')?.innerText'
  await waitForCondition(cdp, tile + ".includes('Mês de transição')", 'mês de transição no Painel')
  for (const width of [320, 1280]) {
    await setViewport(cdp, width, width === 320 ? 680 : 900, width === 320)
    await assertNoClipping(cdp, selector, 'Mês de transição em ' + width)
    const text = (await cdp.eval(tile)).replace(NBSP, ' ')
    for (const value of ['Histórico', 'Operação', 'Resultado provisório', 'cobertura atestada', brl(20_000), brl(40_000), brl(60_000), brl(140_000), brl(80_000)]) {
      if (!text.includes(value)) throw new Error('Transição sem ' + value + ' em ' + width)
    }
    const { metadata, rows } = await dashboardJson(cdp)
    const get = (metric) => rows.find((r) => r.dimensionKey === key && r.metricKey === 'reconciled_' + metric)
    if (metadata.source !== 'reconciled' || get('month_result')?.label !== 'Resultado provisório' ||
        get('month_result')?.reasonCode !== 'general_expenses_coverage_unattested' ||
        !get('month_realized_profit')?.label.includes('Mês de transição')) throw new Error('Cobertura divergente no JSON')
    for (const [metric, cents] of Object.entries({ history_profit: 20_000, operation_profit: 40_000,
      month_net_revenue: 140_000, month_cost: 80_000, month_realized_profit: 60_000, month_result: 60_000 })) {
      if (get(metric)?.rawValue !== String(cents)) throw new Error('JSON diverge do Painel em ' + metric)
    }
  }
}

async function verifyPosition(cdp, expectedCents) {
  const selector = 'section[aria-labelledby="hm-dash-position"]'
  await openDashboardAnalyses(cdp)
  await waitForText(cdp, 'Posição empresarial')
  for (const width of [320, 1280]) {
    await setViewport(cdp, width, width === 320 ? 680 : 900, width === 320)
    await waitForCondition(cdp, `window.innerWidth === ${width}`, 'largura do Painel')
    await assertNoClipping(cdp, selector, `Posição empresarial (${width}px)`)
    const { text, net, components } = await cdp.eval(`(() => {
      const card = document.querySelector(${JSON.stringify(selector)});
      const label = [...card.querySelectorAll('p')].find(el => el.innerText === 'Posição líquida');
      return {
        text: card.innerText,
        net: label?.nextElementSibling?.innerText ?? null,
        components: card.querySelector('dl').querySelectorAll('dt').length,
      };
    })()`)
    // Com abertura confirmada, o restante a receber e a pagar aparece em linhas próprias.
    const opening = ['Abertura ainda a receber', 'Abertura ainda a pagar'].filter((label) => text.includes(label)).length
    const expectedOpening = expectedCents === null ? 0 : 2
    if (components !== 6 + expectedOpening || opening !== expectedOpening || !text.includes('O histórico da posição da empresa ainda não está disponível.')) {
      throw new Error(`Posição incompleta na tela de ${width}px`)
    }
    if (expectedCents === null) {
      if (net !== null || !text.includes('Total incompleto') || !text.includes('saldo inicial do caixa')) {
        throw new Error(`Posição sem abertura deve explicar a lacuna e omitir o total em ${width}px`)
      }
    } else if (net?.replace(NBSP, ' ') !== brl(expectedCents) || text.includes('Total incompleto')) {
      throw new Error(`Posição em ${width}px esperada ${brl(expectedCents)}, exibida ${net}`)
    }
  }
}

async function verifyDashboard(cdp, { companyId, competenceKey, cashStart, cashEnd }) {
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

  const json = await dashboardJson(cdp)
  const { metadata, rows } = json
  if (metadata.companyId !== companyId || metadata.source !== 'operational' ||
      metadata.filters.category !== 'GPU' ||
      metadata.temporalAxes.competencePeriod.startMonth !== competenceKey ||
      metadata.temporalAxes.competencePeriod.endMonth !== competenceKey ||
      metadata.temporalAxes.cashWindow.startDate !== cashStart || metadata.temporalAxes.cashWindow.endDate !== cashEnd) {
    throw new Error(`Escopo da exportação BI-04 divergiu do Painel: ${JSON.stringify(metadata)}`)
  }
  const profit = rows.find((row) => row.metricKey === 'month_realized_profit')
  if (profit?.rawValue !== '50000') throw new Error(`Lucro por competência do Painel divergente: ${JSON.stringify(profit)}`)
  const panel = await bodyText(cdp)
  if (!panel.includes(brl(50_000))) throw new Error('O lucro exportado não apareceu no Painel.')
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
  await waitForCondition(cdp, `(document.body.innerText ?? '').replace(/\\u00a0/g, ' ').includes(${JSON.stringify(brl(50_000))})`,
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
  if (!(await bodyText(cdp)).includes(brl(50_000))) {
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

async function selectSource(cdp, value) {
  const ok = await cdp.eval(`(() => { const r = Array.from(document.querySelectorAll('input[type="radio"]')).find((x) => x.value === ${JSON.stringify(value)}); if (!r || r.disabled) return false; if (!r.checked) r.click(); return true; })()`)
  if (!ok) throw new Error(`Fonte "${value}" indisponível no formulário.`)
}

function lastCall(cdp, rpc) {
  return [...cdp.rpcCalls].reverse().find((call) => call.rpc === rpc)?.body ?? null
}

async function verifyRankings(cdp, { companyId, today, start, end, category, netUnits, viewport }) {
  const nav = 'nav[aria-label="Seções da Inteligência"]'
  const form = '[aria-label="Consulta de rankings"]'
  const firstRequest = cdp.rpcCalls.length
  await clickButton(cdp, 'Rankings', nav)
  await waitForText(cdp, 'Cobertura e contabilidade do recorte')

  const initial = cdp.rpcCalls.slice(firstRequest).find((call) => call.rpc === 'query_bi02_fact_page')?.body
  const initialStart = new Date(Date.parse(today) - 29 * 86_400_000).toISOString().slice(0, 10)
  if (initial?.p_company_id !== companyId || initial.p_start_date !== initialStart || initial.p_end_date !== today) {
    throw new Error(`Janela inicial de rankings divergente do dia de negócio: ${JSON.stringify(initial)}`)
  }

  await clickButton(cdp, 'Filtros', form)
  await setFieldByLabel(cdp, 'Data inicial', start)
  await setFieldByLabel(cdp, 'Data final', end)
  const filteredRequest = cdp.rpcCalls.length
  await clickButton(cdp, 'Aplicar busca e filtros', form)
  const dateLabel = (day) => day.split('-').reverse().join('/')
  await waitForText(cdp, `${dateLabel(start)} a ${dateLabel(end)}`)
  const rankingGroup = `[data-ranking="volume"] [data-group-key="category:${category}"]`
  const displayedUnits = await cdp.eval(`document.querySelector(${JSON.stringify(rankingGroup)})?.closest('tr')?.querySelector('td[data-label="Mais vendidos"]')?.textContent.trim()`)
  if (displayedUnits !== `${netUnits} un.`) {
    throw new Error(`Ranking de ${category}: esperado "${netUnits} un.", exibido "${displayedUnits}".`)
  }

  const reads = cdp.rpcCalls.slice(firstRequest).filter((call) => call.rpc.startsWith('query_bi02_'))
  const filteredReads = cdp.rpcCalls.slice(filteredRequest).filter((call) => call.rpc.startsWith('query_bi02_'))
  if (reads.some((call) => call.body.p_company_id !== companyId) ||
      !filteredReads.some((call) => call.rpc === 'query_bi02_fact_page') ||
      !filteredReads.some((call) => call.rpc === 'query_bi02_period_coverage') ||
      filteredReads.some((call) => call.body.p_start_date !== start || call.body.p_end_date !== end)) {
    throw new Error('Os rankings devem consultar fatos e cobertura da empresa no recorte aplicado.')
  }
  await clickButton(cdp, `Ver cálculo de ${category}`, 'main')
  await waitForText(cdp, 'Caixa líquido atribuído')
  await assertLayout(cdp, `Rankings (${viewport}px)`, { mobileNav: viewport < 768 })
  await assertNoClipping(cdp, 'main', `Rankings (${viewport}px)`)
  await clickButton(cdp, 'Visão mensal', nav)
  await waitForText(cdp, 'Série mensal')
  return { viewport, category, displayedUnits, initialStart, businessDate: initial.p_end_date }
}

async function readOnlySnapshot(pgClient, companyId) {
  const res = await pgClient.query(
    `select
       (select count(*)::int from public.acquisitions where company_id = $1) as acquisitions,
       (select count(*)::int from public.inventory_items where company_id = $1) as inventory_items,
       (select count(*)::int from public.inventory_item_events where company_id = $1) as inventory_item_events,
       (select count(*)::int from public.sales where company_id = $1) as sales,
       (select count(*)::int from public.sale_lines where company_id = $1) as sale_lines,
       (select count(*)::int from public.sale_receipts where company_id = $1) as sale_receipts,
       (select count(*)::int from public.cash_entries where company_id = $1) as cash_entries,
       (select coalesce(sum(amount_cents), 0)::text from public.cash_entries where company_id = $1) as cash_total,
       (select count(*)::int from public.financial_obligations where company_id = $1) as financial_obligations,
       (select count(*)::int from public.import_batches where company_id = $1) as import_batches,
       (select count(*)::int from public.legacy_sales_records where company_id = $1) as legacy_sales_records,
       (select md5(coalesce(jsonb_agg(to_jsonb(c) order by c.id)::text, '[]'))
          from public.monthly_period_closings c where c.company_id = $1) as monthly_period_closings,
       (select md5(coalesce(jsonb_agg(to_jsonb(a) order by a.id)::text, '[]'))
          from public.sale_adjustments a where a.company_id = $1) as sale_adjustments,
       (select md5(coalesce(jsonb_agg(to_jsonb(i) order by i.item_id, i.cycle_number)::text, '[]'))
          from public.inventory_item_cycles i where i.company_id = $1) as inventory_item_cycles`,
    [companyId],
  )
  return res.rows[0]
}

async function verifyAcquisitionPerformance(cdp, { companyId, title, otherTitle, receivedCents, viewport }) {
  const nav = 'nav[aria-label="Seções da Inteligência"]'
  const callIndex = cdp.rpcCalls.length
  await clickButton(cdp, 'Desempenho das aquisições', nav)
  await waitForText(cdp, 'Rankings definitivos')
  const read = cdp.rpcCalls.slice(callIndex).find((call) => call.rpc === 'query_bi03_acquisition_dataset')
  if (read?.body.p_company_id !== companyId) throw new Error('A consulta de desempenho deve usar a empresa da sessão.')

  await clickButton(cdp, 'Em andamento (', 'main', { exact: false })
  if ((await bodyText(cdp)).includes(otherTitle)) {
    throw new Error('A lista de aquisições mostrou título de outra empresa.')
  }
  await clickButton(cdp, `Ver ficha de ${title}`, 'main')
  await waitForText(cdp, `Ficha · ${title}`)
  const detailText = await cdp.eval(`(() => {
    const article = Array.from(document.querySelectorAll('main article')).find(
      (node) => node.getClientRects().length && node.innerText.includes(${JSON.stringify(`Ficha · ${title}`)})
    );
    return article?.innerText.replace(/\\u00a0/g, ' ') ?? '';
  })()`)
  if (!detailText.includes('Recuperação do principal pago') ||
      !detailText.includes('Cobertura do contratado') ||
      !detailText.includes(brl(receivedCents)) ||
      detailText.includes(otherTitle)) {
    throw new Error(`A ficha de ${title} não conferiu pelo caixa, pelas duas bases ou pelo escopo da empresa.`)
  }

  await assertLayout(cdp, `Desempenho das aquisições (${viewport}px)`, { mobileNav: viewport < 768 })
  await assertNoClipping(cdp, 'main', `Desempenho das aquisições (${viewport}px)`)
  await clickButton(cdp, 'Abrir aquisição', 'main')
  await clickButton(cdp, 'Voltar à inteligência', 'main')
  await waitForText(cdp, `Ficha · ${title}`)
  await waitForCondition(
    cdp,
    `(document.activeElement?.textContent ?? '').trim() === ${JSON.stringify(`Ficha · ${title}`)}`,
    'foco na ficha restaurada',
  )
  const reads = cdp.rpcCalls.slice(callIndex).filter((call) => call.rpc === 'query_bi03_acquisition_dataset')
  if (reads.length < 2 || reads.some((call) => call.body.p_company_id !== companyId)) {
    throw new Error('A abertura e o retorno ao desempenho devem consultar somente a empresa da sessão.')
  }
  await clickButton(cdp, 'Visão mensal', nav)
  await waitForText(cdp, 'Série mensal')
  return { title, receivedCents, viewport }
}

// ---------------------------------------------------------------------------------------------
// Semeadura sintética
// ---------------------------------------------------------------------------------------------
function rpcData(res, label) {
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  const row = Array.isArray(res.data) ? res.data[0] : res.data
  return row?.response_payload ?? row
}

async function seedOpening(client, companyId, referenceDate, runId) {
  const review = {
    companyId,
    cutoff: { referenceDate, sourceKind: 'manual_conference', sourceDescription: 'Abertura sintética BI-04' },
    auditFiles: [], stockUnits: [], unselectedCandidateUnitsCount: 0,
    balances: ['cash', 'receivable', 'payable'].map((nature) => ({
      nature,
      amount: nature === 'cash' ? { kind: 'declared', cents: 500_000 } : { kind: 'confirmed_zero', confirmedByUser: true },
      conferredByUser: true, conferenceNote: null, breakdown: null,
    })),
    overlapDecisions: [], straddlingMonthDecisions: [],
  }
  const args = { p_company_id: companyId, p_review: review }
  const preview = rpcData(await client.rpc('review_migration_opening', args), 'Revisão da abertura BI-04')
  rpcData(await client.rpc('confirm_migration_opening', {
    ...args,
    p_idempotency_key: `bi04-opening-${runId}`,
    p_expected_review_version: `${preview.contentHash}.${preview.reviewContextHash}`,
    p_user_confirmed_effect: true,
  }), 'Confirmação da abertura BI-04')
}

async function createAcquisition(client, companyId, runId, { key, title, type = 'single_item', date, contracted, mode = 'manual', items }) {
  const res = await client.rpc('create_acquisition_with_items', {
    p_company_id: companyId,
    p_idempotency_key: `bi01-e2e-acq-${key}-${runId}`,
    p_acquisition_type: type,
    p_title: title,
    p_competence_date: date,
    p_contracted_amount_cents: contracted,
    p_allocation_mode: mode,
    p_notes: null,
    p_items: items,
  })
  const payload = rpcData(res, `Falha ao criar aquisição ${key}`)
  return { acquisitionId: payload.acquisition_id ?? payload.acquisitionId, items: payload.items }
}

async function makeAvailable(client, companyId, runId, key, itemId, date) {
  const res = await client.rpc('record_inventory_item_technical_event', {
    p_company_id: companyId,
    p_idempotency_key: `bi01-e2e-tech-${key}-${runId}`,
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

async function sellItems(client, pgClient, companyId, runId, { key, deliveryDate, items, feeCents = 0, receipt, channel = null }) {
  const lines = []
  for (const { id, price } of items) {
    const version = (await pgClient.query(`select version from public.inventory_items where id = $1`, [id])).rows[0].version
    lines.push({
      item_id: id,
      expected_version: version,
      gross_amount_cents: price,
      discount_amount_cents: null,
      fee_amount_cents: null,
      seller_freight_amount_cents: null,
    })
  }
  const res = await client.rpc('confirm_sale', {
    p_company_id: companyId,
    p_idempotency_key: `bi01-e2e-sale-${key}-${runId}`,
    p_origin_kind: 'direct',
    p_delivery_date: deliveryDate,
    p_items: lines,
    p_discount_amount_cents: 0,
    p_fee_amount_cents: feeCents,
    p_fee_counterparty_name: feeCents > 0 ? 'Marketplace sintético BI-01' : null,
    p_fee_due_date: null,
    p_seller_freight_amount_cents: 0,
    p_seller_freight_counterparty_name: null,
    p_seller_freight_due_date: null,
    p_customer_name: `Cliente sintético ${key}`,
    p_customer_contact: null,
    p_sales_channel: channel,
    p_sales_channel_note: null,
    p_notes: null,
    p_reservation_id: null,
    p_expected_reservation_version: null,
    p_expected_net_deposit_cents: null,
    p_installments: null,
    p_initial_receipt: receipt
      ? {
          gross_amount_cents: receipt.gross,
          effective_date: receipt.effectiveDate,
          withheld_fee_cents: receipt.withheldFee ?? 0,
          withheld_freight_cents: 0,
          payment_method: 'pix',
          installment_sequence: null,
          notes: null,
        }
      : null,
    p_initial_charge_settlements: null,
  })
  const payload = rpcData(res, `Falha ao vender ${key}`)
  return payload.sale_id ?? payload.saleId
}

async function seedLegacySale(client, companyId, runId, { tag, ym, product, costCents, zeroConfirmed = false, revenueCents, rowNumber }) {
  const contentSha256 = createHash('sha256').update(`bi01-e2e-${companyId}-${runId}-${tag}`).digest('hex')
  const competence = { precision: 'month_only', businessDate: null, competenceYear: ym.year, competenceMonth: ym.month }
  const provenance = {
    fileName: `legado-${tag}.xlsx`,
    contentSha256,
    sheetName: `Competencia ${pad2(ym.month)}-${ym.year}`,
    sheetIndex: 0,
    rowNumber,
    mappingVersion: 'mig-01-mapping.v1',
    preparedAt: '2026-12-11T18:00:00.000Z',
  }
  const auditFiles = [
    {
      fileName: provenance.fileName,
      contentSha256,
      sheetName: provenance.sheetName,
      sheetIndex: 0,
      mappingVersion: provenance.mappingVersion,
      preparedAt: provenance.preparedAt,
    },
  ]
  const costKnown = costCents !== null
  const salesRow = {
    rowId: `legacy-${tag}-r${rowNumber}`,
    selected: true,
    provenance,
    original: {
      rawProductName: product,
      normalizedProductName: product,
      isNumericProductName: false,
      rawQuantity: '1',
      quantity: 1,
      rawUnitCost: costKnown ? String(costCents / 100) : '',
      unitCostCents: costCents,
      isExplicitZeroCost: costCents === 0,
      rawUnitSalePrice: String(revenueCents / 100),
      unitSalePriceCents: revenueCents,
      isExplicitZeroSalePrice: false,
      informedTotalCostCents: costCents,
      informedTotalCostSource: costKnown ? 'formula_cache' : 'none',
      informedTotalRevenueCents: revenueCents,
      informedTotalRevenueSource: 'formula_cache',
      suggestedCompetence: competence,
      originalIssues: [],
    },
    revised: {
      productName: product,
      numericProductNameConfirmed: false,
      quantity: 1,
      unitCostCents: costCents,
      unitSalePriceCents: revenueCents,
      zeroConfirmations: { unitCostZeroConfirmed: zeroConfirmed, unitSalePriceZeroConfirmed: false },
      subtotalDivergenceConfirmed: false,
      competence,
      notes: null,
    },
    disposition: 'confirm_legacy_sale',
    conflictResolution: null,
    ongoingAcquisitionRef: null,
  }
  const args = { p_company_id: companyId, p_audit_files: auditFiles, p_sales_rows: [salesRow], p_expense_rows: [], p_unselected_candidate_rows_count: 0 }
  const rev = await client.rpc('review_migration_batch', args)
  if (rev.error || !rev.data?.canConfirm) {
    throw new Error(`Falha ao revisar legado sintético (${tag}): ${rev.error?.message ?? JSON.stringify(rev.data).slice(0, 600)}`)
  }
  const conf = await client.rpc('confirm_migration_batch', {
    ...args,
    p_idempotency_key: `bi01-e2e-legacy-${tag}-${runId}`,
    p_expected_review_version: rev.data.reviewVersion,
    p_user_confirmed_effect: true,
  })
  if (conf.error) throw new Error(`Falha ao confirmar legado sintético (${tag}): ${conf.error.message}`)
}

async function signedClient(supabaseUrl, publishableKey, email, password) {
  const client = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { error } = await client.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`Falha ao autenticar ${email}: ${error.message}`)
  return client
}

// ---------------------------------------------------------------------------------------------
async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = SEED_ONLY ? null : findChromeBinary()

  const runId = Date.now()
  const password = `Sintetica!BI01#${runId}`
  const A = { email: `e2e-bi01-a-${runId}@exemplo.invalid`, name: `Loja E2E BI-01 Alfa ${runId}`, timezone: 'America/Sao_Paulo' }
  const B = { email: `e2e-bi01-b-${runId}@exemplo.invalid`, name: `Loja E2E BI-01 Beta ${runId}`, timezone: 'Pacific/Kiritimati' }

  A.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: A.email, password, companyName: A.name, timezone: A.timezone })
  B.owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email: B.email, password, companyName: B.name, timezone: B.timezone })
  A.id = A.owner.company.id
  B.id = B.owner.company.id

  const pgClient = new pg.Client({ connectionString: databaseUrl })
  await pgClient.connect()

  let viteProc = null
  let chromeProc = null
  let ws = null
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-bi01-e2e-'))

  try {
    const a = await companyMonths(pgClient, A.timezone)
    const b = await companyMonths(pgClient, B.timezone)
    const [m0, m1, m2, m3, m4, m5] = [0, 1, 2, 3, 4, 5].map((n) => a.m(n))

    // === 1. Semeadura da Empresa A (operacional) ===
    const authA = await signedClient(supabaseUrl, publishableKey, A.email, password)

    const acqP = await createAcquisition(authA, A.id, runId, {
      key: 'p', title: 'Compra Placa Simples E2E', date: isoDay(m4, 5), contracted: 100_000,
      items: [{ category: 'GPU', title: 'RTX 4070 Operacional E2E', condition: 'used', allocated_cost_cents: 100_000, listed_price_cents: 160_000 }],
    })
    await makeAvailable(authA, A.id, runId, 'p', acqP.items[0].id, isoDay(m4, 6))
    // Venda em m3, recebimento só em m2: competência e caixa em meses diferentes.
    await sellItems(authA, pgClient, A.id, runId, {
      key: 'p', deliveryDate: isoDay(m3, 10), channel: 'whatsapp',
      items: [{ id: acqP.items[0].id, price: 150_000 }],
      receipt: { gross: 150_000, effectiveDate: isoDay(m2, 10) },
    })

    const acqX = await createAcquisition(authA, A.id, runId, {
      key: 'x', title: 'Lote X do Kit Misto E2E', date: isoDay(m4, 7), contracted: 70_000,
      items: [{ category: 'GPU', title: 'GPU do Kit Misto X', condition: 'used', allocated_cost_cents: 70_000, listed_price_cents: 100_000 }],
    })
    const acqY = await createAcquisition(authA, A.id, runId, {
      key: 'y', title: 'Lote Y do Kit Misto E2E', date: isoDay(m4, 7), contracted: 60_000,
      items: [{ category: 'Memória RAM', title: 'RAM do Kit Misto Y', condition: 'like_new', allocated_cost_cents: 60_000, listed_price_cents: 90_000 }],
    })
    await makeAvailable(authA, A.id, runId, 'x', acqX.items[0].id, isoDay(m4, 8))
    await makeAvailable(authA, A.id, runId, 'y', acqY.items[0].id, isoDay(m4, 8))
    await sellItems(authA, pgClient, A.id, runId, {
      key: 'kit', deliveryDate: isoDay(m2, 12), feeCents: 10_000, channel: 'mercado_livre',
      items: [{ id: acqX.items[0].id, price: 100_000 }, { id: acqY.items[0].id, price: 100_000 }],
      receipt: { gross: 120_000, effectiveDate: isoDay(m1, 8), withheldFee: 10_000 },
    })

    const acqU = await createAcquisition(authA, A.id, runId, {
      key: 'u', title: 'Compra sem Custo Apurado E2E', date: isoDay(m3, 5), contracted: null, mode: 'unknown_cost',
      items: [{ category: 'Fonte', title: 'Fonte sem custo apurado E2E', condition: 'used', allocated_cost_cents: null, listed_price_cents: 120_000 }],
    })
    await makeAvailable(authA, A.id, runId, 'u', acqU.items[0].id, isoDay(m3, 6))
    await sellItems(authA, pgClient, A.id, runId, {
      key: 'u', deliveryDate: isoDay(m1, 14),
      items: [{ id: acqU.items[0].id, price: 80_000 }],
      receipt: { gross: 80_000, effectiveDate: isoDay(m1, 14) },
    })

    const acqZ = await createAcquisition(authA, A.id, runId, {
      key: 'z', title: 'Brinde Recebido Custo Zero E2E', date: isoDay(m2, 5), contracted: 0,
      items: [{ category: 'Acessório', title: 'Brinde custo zero confirmado E2E', condition: 'like_new', allocated_cost_cents: 0, listed_price_cents: 30_000 }],
    })
    await makeAvailable(authA, A.id, runId, 'z', acqZ.items[0].id, isoDay(m2, 6))
    await sellItems(authA, pgClient, A.id, runId, {
      key: 'z', deliveryDate: a.today,
      items: [{ id: acqZ.items[0].id, price: 20_000 }],
      receipt: { gross: 20_000, effectiveDate: a.today },
    })

    // === 2. Semeadura do legado da Empresa A (MIG-02, só com mês) ===
    await seedLegacySale(authA, A.id, runId, { tag: 'a-m3', ym: m3, product: 'Legado Placa E2E', costCents: 120_000, revenueCents: 200_000, rowNumber: 2 })
    await seedLegacySale(authA, A.id, runId, { tag: 'a-m5', ym: m5, product: 'Legado SSD E2E', costCents: 20_000, revenueCents: 30_000, rowNumber: 3 })
    await seedLegacySale(authA, A.id, runId, { tag: 'a-m4', ym: m4, product: 'Legado custo zero confirmado E2E', costCents: 0, zeroConfirmed: true, revenueCents: 15_000, rowNumber: 4 })

    // === 3. Semeadura da Empresa B (fuso Pacific/Kiritimati; dados próprios) ===
    const authB = await signedClient(supabaseUrl, publishableKey, B.email, password)
    const [b0, b1, b2, b3] = [0, 1, 2, 3].map((n) => b.m(n))
    await seedLegacySale(authB, B.id, runId, { tag: 'b-transition', ym: b1, product: 'Histórico de transição', costCents: 30_000, revenueCents: 50_000, rowNumber: 3 })
    await seedOpening(authB, B.id, isoDay(b1, 5), runId)
    const acqB = await createAcquisition(authB, B.id, runId, {
      key: 'b', title: 'Compra Exclusiva da Empresa B', date: isoDay(b3, 5), contracted: 50_000,
      items: [{ category: 'SSD', title: 'Peça Exclusiva Empresa B', condition: 'used', allocated_cost_cents: 50_000, listed_price_cents: 90_000 }],
    })
    await makeAvailable(authB, B.id, runId, 'b', acqB.items[0].id, isoDay(b3, 6))
    await sellItems(authB, pgClient, B.id, runId, {
      key: 'b', deliveryDate: isoDay(b1, 9),
      items: [{ id: acqB.items[0].id, price: 90_000 }],
      receipt: { gross: 90_000, effectiveDate: isoDay(b1, 9) },
    })
    await seedLegacySale(authB, B.id, runId, { tag: 'b-m2', ym: b2, product: 'Legado Exclusivo Empresa B', costCents: 40_000, revenueCents: 77_700, rowNumber: 2 })
    void b0

    // Caixa esperado por mês (dado do banco, independente da tela).
    const cashRows = (await pgClient.query(
      `select to_char(effective_date, 'YYYY-MM') as ym, sum(case when entry_direction = 'inflow' then amount_cents else -amount_cents end)::text as net, count(*)::int as n
         from public.cash_entries where company_id = $1 group by 1 order by 1`, [A.id])).rows
    const cashNetByMonth = new Map(cashRows.map((row) => [row.ym, { net: BigInt(row.net), n: row.n }]))
    if (cashNetByMonth.get(monthKey(m3))) throw new Error('Semente inválida: a venda de m3 só recebe em m2, m3 não pode ter caixa.')
    if (!cashNetByMonth.get(monthKey(m2))) throw new Error('Semente inválida: o recebimento da venda de m3 deveria cair em m2.')

    console.log(`Semente pronta. Empresa A: ${A.id}, B: ${B.id}. Meses: m0=${monthKey(m0)} m3=${monthKey(m3)}.`)
    if (SEED_ONLY) return

    const snapshotABefore = await readOnlySnapshot(pgClient, A.id)
    const snapshotBBefore = await readOnlySnapshot(pgClient, B.id)

    // === 4. Vite (App real) + Chromium headless ===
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

    // O fuso do navegador é forçado a um fuso cuja data difere da data da empresa neste instante.
    const spHour = Number((await pgClient.query(`select extract(hour from now() at time zone 'America/Sao_Paulo')::int as h`)).rows[0].h)
    const browserTzForA = spHour >= 8 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago'
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: browserTzForA })
    const browserDateA = await cdp.eval(`new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())`)
    if (browserDateA === a.today) throw new Error('O fuso forçado do navegador deveria dar uma data diferente da data da empresa A.')

    await setViewport(cdp, 1280, 900, false)

    // === 5. Login A, janela inicial no fuso da empresa e separação operacional ===
    await login(cdp, A.email, password, A.name)
    await verifyPosition(cdp, null)
    const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
    await clickButton(cdp, 'Inteligência', sidebar)
    await waitForText(cdp, 'Série mensal')
    await waitSeries(cdp)
    const firstOp = lastCall(cdp, 'query_bi01_operational_dataset')
    if (!firstOp || firstOp.p_company_id !== A.id) throw new Error(`Primeira consulta operacional inesperada: ${JSON.stringify(firstOp)}`)
    if (firstOp.p_end_month !== monthKey(m0) || firstOp.p_start_month !== monthKey(m5)) {
      throw new Error(`Janela inicial deveria ser ${monthKey(m5)}..${monthKey(m0)} (fuso da empresa), veio ${firstOp.p_start_month}..${firstOp.p_end_month}. Data do navegador forçado: ${browserDateA}.`)
    }
    const keys0 = await ledgerKeys(cdp)
    if (JSON.stringify(keys0) !== JSON.stringify([m5, m4, m3, m2, m1, m0].map(monthKey))) throw new Error(`Meses do razão inesperados: ${keys0}`)

    // 5a. Competência x caixa: o lucro da venda de m3 fica em m3; o recebimento (1.500) só aparece em m2.
    const rowM3 = await ledgerRow(cdp, monthKey(m3))
    if (!rowM3.cells['Resultado das peças vendidas'].includes(brl(50_000))) throw new Error(`Lucro de m3 deveria ser ${brl(50_000)}: ${JSON.stringify(rowM3)}`)
    if (!/Fechamento pendente/.test(rowM3.text)) throw new Error(`Mês sem fechamento deveria ficar pendente: ${rowM3.text}`)
    if (!/Sem movimento/.test(rowM3.cells['Caixa efetivo (saldo)'])) throw new Error(`m3 não pode ter caixa (recebimento só em m2): ${JSON.stringify(rowM3)}`)
    const rowM2 = await ledgerRow(cdp, monthKey(m2))
    const cashM2 = cashNetByMonth.get(monthKey(m2))
    if (!rowM2.cells['Caixa efetivo (saldo)'].includes(brl(cashM2.net))) throw new Error(`Caixa de m2 deveria ser ${brl(cashM2.net)}: ${JSON.stringify(rowM2)}`)
    for (const ym of [m5, m4, m3, m2, m1, m0]) {
      const expected = cashNetByMonth.get(monthKey(ym))
      const row = await ledgerRow(cdp, monthKey(ym))
      const cell = row.cells['Caixa efetivo (saldo)']
      if (expected ? !cell.includes(brl(expected.net)) : !/Sem movimento/.test(cell)) {
        throw new Error(`Caixa de ${monthKey(ym)} diverge do banco (${expected ? brl(expected.net) : 'sem movimento'}): ${cell}`)
      }
    }
    const cashTbl = await cashTable(cdp)
    for (const [label, inflow, outflow, net] of cashTbl) {
      const entry = [m5, m4, m3, m2, m1, m0].find((ym) => monthShort(ym) === label)
      const expected = entry && cashNetByMonth.get(monthKey(entry))
      if (expected && !net.includes(brl(expected.net))) throw new Error(`Tabela de caixa ${label} diverge: ${inflow}/${outflow}/${net}`)
    }

    // 5b. Meses sem dados não viram R$ 0,00.
    for (const ym of [m5, m4]) {
      const row = await ledgerRow(cdp, monthKey(ym))
      if (!/Sem dados/.test(row.text)) throw new Error(`${monthKey(ym)} deveria estar "Sem dados": ${row.text}`)
      if (row.cells['Resultado das peças vendidas'].includes('R$ 0,00')) throw new Error(`${monthKey(ym)} fabricou R$ 0,00: ${JSON.stringify(row)}`)
    }

    // 5c. Custo desconhecido (m1) versus zero confirmado (m0).
    const rowM1 = await ledgerRow(cdp, monthKey(m1))
    if (!/Custo pendente/.test(rowM1.text) || rowM1.cells['Resultado das peças vendidas'].includes('R$ 0,00')) throw new Error(`m1 deveria sinalizar custo pendente sem fabricar zero: ${rowM1.text}`)
    await clickButton(cdp, `Ver evidências de ${monthLong(m1)}`, 'main', { exact: true })
    await waitForText(cdp, `Evidências de ${monthLong(m1)}`)
    await waitForText(cdp, 'Custo desconhecido / pendente')
    const m1Text = await bodyText(cdp)
    if (!/Unidades sem custo apurado\s*1/.test(m1Text.replace(/\n/g, ' '))) throw new Error('m1 deveria contar 1 unidade sem custo apurado.')
    const unknownUnit = await cdp.eval(`(() => { const li = Array.from(document.querySelectorAll('li')).find((n) => n.innerText.includes('Fonte sem custo apurado E2E') || n.innerText.includes('Custo desconhecido / pendente')); return li ? li.innerText.replace(/\\u00a0/g, ' ') : null })()`)
    if (!unknownUnit || unknownUnit.includes('Resultado das peças vendidas: R$ 0,00')) throw new Error(`Custo desconhecido virou zero: ${unknownUnit}`)
    await clickButton(cdp, `Ver evidências de ${monthLong(m0)}`, 'main', { exact: true })
    await waitForText(cdp, `Evidências de ${monthLong(m0)}`)
    await waitForText(cdp, 'Custo zero confirmado')
    const zeroUnit = await cdp.eval(`(() => { const li = Array.from(document.querySelectorAll('li')).find((n) => n.innerText.includes('Custo zero confirmado') && n.innerText.includes('Resultado das peças vendidas')); return li ? li.innerText.replace(/\\u00a0/g, ' ') : null })()`)
    if (!zeroUnit || !zeroUnit.includes(brl(20_000))) throw new Error(`Custo zero confirmado deveria apurar lucro de ${brl(20_000)}: ${zeroUnit}`)

    // === 6. Filtro de competência ===
    await clickButton(cdp, 'Filtros', '[aria-label="Consulta de inteligência"]')
    await setFieldByLabel(cdp, 'Mês inicial', monthKey(m3))
    await setFieldByLabel(cdp, 'Mês final', monthKey(m2))
    await applyQuery(cdp)
    await waitForCondition(cdp, `document.querySelectorAll('table [data-month-key]').length === 2`, 'janela de dois meses')
    const filtered = lastCall(cdp, 'query_bi01_operational_dataset')
    if (filtered.p_start_month !== monthKey(m3) || filtered.p_end_month !== monthKey(m2)) throw new Error(`Filtro de competência não chegou ao servidor: ${JSON.stringify(filtered)}`)
    const keysFiltered = await ledgerKeys(cdp)
    if (JSON.stringify(keysFiltered) !== JSON.stringify([m3, m2].map(monthKey))) throw new Error(`Meses filtrados inesperados: ${keysFiltered}`)
    await clickButton(cdp, 'Últimos 6 meses', '[aria-label="Consulta de inteligência"]')
    await waitForCondition(cdp, `document.querySelectorAll('table [data-month-key]').length === 6`, 'janela de seis meses restaurada')

    // === 7. Kit misto: caixa sem atribuição ao filtrar uma das aquisições ===
    await clickButton(cdp, 'Filtrar a tela por Lote X do Kit Misto E2E', 'main', { exact: false })
    await waitForText(cdp, 'Só o que é verificável para a aquisição filtrada')
    await waitForText(cdp, 'movimento(s) de venda mista ou sem vínculo verificável')
    const gapsText = await cdp.eval(`(document.querySelector('ul[aria-label="Valores sem origem identificada"]')?.innerText ?? '').replace(/\\u00a0/g, ' ')`)
    if (!/Movimentos de caixa sem atribuição/.test(gapsText)) throw new Error(`Lacuna do kit misto não exibida: ${gapsText}`)
    const xFilter = lastCall(cdp, 'query_bi01_operational_dataset')
    if (!xFilter.p_acquisition_id) throw new Error('O filtro de aquisição não chegou ao servidor.')
    await clickButton(cdp, 'Limpar filtros', '[aria-label="Consulta de inteligência"]')
    await waitForCondition(cdp, `Boolean(document.body) && !(document.body.innerText ?? '').includes('Só o que é verificável para a aquisição filtrada')`, 'filtro de aquisição removido')

    // === 8. Fonte legada separada da operacional ===
    await selectSource(cdp, 'legacy')
    await applyQuery(cdp)
    await waitForText(cdp, 'Caixa: não se aplica ao legado')
    await waitSeries(cdp)
    const legM3 = await ledgerRow(cdp, monthKey(m3))
    if (!legM3.cells['Resultado das peças vendidas'].includes(brl(80_000))) throw new Error(`Legado de m3 deveria apurar ${brl(80_000)} (e não o operacional ${brl(50_000)}): ${JSON.stringify(legM3)}`)
    if (!/Só o mês/.test(legM3.text)) throw new Error(`Legado só com mês deveria sinalizar "Só o mês": ${legM3.text}`)
    const legM5 = await ledgerRow(cdp, monthKey(m5))
    if (!legM5.cells['Resultado das peças vendidas'].includes(brl(10_000))) throw new Error(`Legado de m5 deveria apurar ${brl(10_000)}: ${JSON.stringify(legM5)}`)
    // O MIG-02 bloqueia a confirmação de venda legada sem custo; só o zero confirmado explícito chega ao legado.
    const legM4 = await ledgerRow(cdp, monthKey(m4))
    if (!legM4.cells['Resultado das peças vendidas'].includes(brl(15_000))) throw new Error(`Legado com custo zero confirmado deveria apurar ${brl(15_000)}: ${JSON.stringify(legM4)}`)
    const legCalls = lastCall(cdp, 'query_bi01_legacy_dataset')
    if (!legCalls || legCalls.p_company_id !== A.id) throw new Error('A fonte legada não consultou a RPC legada da empresa A.')
    // A Inteligência direciona a consulta consolidada ao Painel.
    await selectSource(cdp, 'reconciled')
    await applyQuery(cdp)
    await waitForText(cdp, 'Consolidado conciliado no Painel')
    if (await cdp.eval(`Boolean(document.querySelector('table [data-month-key]'))`)) throw new Error('A visão conciliada não pode mostrar série somada.')
    await selectSource(cdp, 'operational')
    await applyQuery(cdp)
    await waitSeries(cdp)
    await waitForCondition(cdp, `Boolean(document.body) && (document.body.innerText ?? '').includes('Caixa efetivo') && !(document.body.innerText ?? '').includes('Caixa: não se aplica ao legado')`, 'volta à fonte operacional')

    // === 9. Atalhos com retorno à consulta (filtro de categoria preservado) ===
    await setFieldByLabel(cdp, 'Categoria', 'GPU')
    await applyQuery(cdp)
    await waitForText(cdp, 'Categoria: GPU')
    await clickButton(cdp, `Ver evidências de ${monthLong(m3)}`, 'main', { exact: true })
    await waitForText(cdp, `Evidências de ${monthLong(m3)}`)
    const returnChecks = []
    for (const [label, expectation] of [
      ['Ver venda de', 'sale'],
      ['Ver unidade', 'item'],
      ['Ver aquisição de origem de', 'acquisition'],
    ]) {
      await clickButton(cdp, label, 'main', { exact: false })
      await waitForText(cdp, 'Voltar à inteligência')
      await clickButton(cdp, 'Voltar à inteligência', 'main')
      await waitForText(cdp, `Evidências de ${monthLong(m3)}`)
      await waitSeries(cdp)
      const categoryValue = await fieldValue(cdp, 'Categoria')
      const scope = await bodyText(cdp)
      if (categoryValue !== 'GPU' || !scope.includes('Categoria: GPU')) throw new Error(`Filtro de categoria perdido na volta (${expectation}).`)
      returnChecks.push(expectation)
    }
    const returned = lastCall(cdp, 'query_bi01_operational_dataset')
    if (returned.p_category !== 'GPU' || returned.p_start_month !== monthKey(m5) || returned.p_end_month !== monthKey(m0)) {
      throw new Error(`A consulta restaurada difere da original: ${JSON.stringify(returned)}`)
    }

    // === 10. Teclado ===
    await cdp.eval(`document.activeElement?.blur?.()`)
    await cdp.eval(`document.querySelector('table [data-month-key="${monthKey(m2)}"]')?.closest('tr')?.querySelector('button.hm-table-open')?.focus()`)
    await pressKey(cdp, 'Enter', 'Enter', 13, '\r')
    await waitForText(cdp, `Evidências de ${monthLong(m2)}`)
    await waitForCondition(cdp, `document.activeElement?.tagName === 'H2' || document.activeElement?.tagName === 'H3'`, 'foco no título das evidências')
    await pressKey(cdp, 'Tab', 'Tab', 9)
    const focusInfo = await cdp.eval(`(() => {
      const el = document.activeElement; const s = el ? getComputedStyle(el) : null;
      return el && s ? { tag: el.tagName, inMain: Boolean(el.closest('main')), outline: s.outlineStyle + ' ' + s.outlineWidth, shadow: s.boxShadow } : null;
    })()`)
    if (!focusInfo || !focusInfo.inMain) throw new Error(`Tab deveria seguir dentro da tela: ${JSON.stringify(focusInfo)}`)
    if (/^none/.test(focusInfo.outline) && focusInfo.shadow === 'none') throw new Error(`Foco por teclado sem indicador visível: ${JSON.stringify(focusInfo)}`)
    await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('main button')).find((x) => (x.getAttribute('aria-label') || '').startsWith(${JSON.stringify(monthLong(m3))})); b?.focus(); })()`)
    await pressKey(cdp, ' ', 'Space', 32, ' ')
    await waitForText(cdp, `Evidências de ${monthLong(m3)}`)

    // === 11. Tema escuro fixo (desktop) ===
    const theme = 'dark'
    {
      const applied = await cdp.eval(`document.documentElement.dataset.theme`)
      if (applied !== theme) throw new Error(`Tema ${theme} não aplicado: ${applied}`)
      await clickButton(cdp, 'Inteligência', sidebar)
      await waitForText(cdp, 'Série mensal')
      await waitSeries(cdp)
      await assertLayout(cdp, `Inteligência (${theme}, 1280px)`, { mobileNav: false })
      const lowContrast = await lowContrastTexts(cdp, 'main')
      if (lowContrast.length > 0) throw new Error(`Contraste insuficiente no tema ${theme}: ${JSON.stringify(lowContrast)}`)
    }
    const desktop1280 = await assertLayout(cdp, 'Inteligência (1280px)', { mobileNav: false })
    await assertNoClipping(cdp, 'main', 'Inteligência (1280px)')

    // === 12. 320 px: acesso pelo Início, cinco botões na barra e alvos de toque ===
    await setViewport(cdp, 320, 680, true)
    await clickButton(cdp, 'Início', 'nav[aria-label="Navegação inferior"]')
    const dashboardBI04 = await verifyDashboard(cdp, {
      companyId: A.id, competenceKey: monthKey(m3), cashStart: isoDay(m2, 1), cashEnd: isoDay(m2, 28),
    })
    const monthlyRequestStart = cdp.rpcCalls.length
    await clickButton(cdp, 'Abrir inteligência', 'main')
    await waitForText(cdp, 'Série mensal')
    await waitSeries(cdp)
    const monthlyFromDashboard = cdp.rpcCalls.slice(monthlyRequestStart).find(
      (call) => call.rpc === 'query_bi01_operational_dataset',
    )?.body
    if (monthlyFromDashboard?.p_company_id !== A.id || monthlyFromDashboard.p_category !== 'GPU' ||
      monthlyFromDashboard.p_start_month !== monthKey(m3) || monthlyFromDashboard.p_end_month !== monthKey(m3)) {
      throw new Error('A visão mensal não recebeu o recorte do Painel.')
    }
    const mobile320 = await assertLayout(cdp, 'Inteligência (320px)', { mobileNav: true })
    await assertNoClipping(cdp, 'main', 'Inteligência (320px)')
    const tiny = await smallTargets(cdp)
    if (tiny.length > 0) throw new Error(`Alvos interativos com menos de 44 px em 320 px: ${JSON.stringify(tiny)}`)
    await clickButton(cdp, `Ver evidências de ${monthLong(m3)}`, 'main', { exact: true })
    await waitForText(cdp, `Evidências de ${monthLong(m3)}`)
    await assertLayout(cdp, 'Evidências (320px)', { mobileNav: true })
    await assertNoClipping(cdp, 'main', 'Evidências (320px)')
    await clickButton(cdp, 'Ver venda de', 'main', { exact: false })
    await waitForText(cdp, 'Voltar à inteligência')
    await assertLayout(cdp, 'Venda aberta pela Inteligência (320px)', { mobileNav: true })
    await clickButton(cdp, 'Voltar à inteligência', 'main')
    await waitForText(cdp, `Evidências de ${monthLong(m3)}`)

    // A placa avulsa e uma linha do kit misto somam duas unidades GPU na janela.
    const rankingsA = await verifyRankings(cdp, {
      companyId: A.id, today: a.today, start: isoDay(m3, 1), end: isoDay(m2, 28),
      category: 'GPU', netUnits: 2, viewport: 320,
    })
    const performanceA = await verifyAcquisitionPerformance(cdp, {
      companyId: A.id, title: 'Compra Placa Simples E2E', otherTitle: 'Compra Exclusiva da Empresa B',
      receivedCents: 150_000, viewport: 320,
    })
    await setViewport(cdp, 1280, 900, false)

    // === 13. Isolamento: sair, entrar na Empresa B (outro fuso) e conferir que nada de A aparece ===
    const aTitles = ['RTX 4070 Operacional E2E', 'Lote X do Kit Misto E2E', 'Legado Placa E2E', 'Fonte sem custo apurado E2E', 'Brinde custo zero confirmado E2E']
    await clickButton(cdp, 'Sair', sidebar)
    await waitForText(cdp, 'Entrar no Lote a Lote')
    const callsBeforeB = cdp.rpcCalls.length
    const browserTzForB = 'Pacific/Pago_Pago'
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: browserTzForB })
    const browserDateB = await cdp.eval(`new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())`)
    if (browserDateB === b.today) throw new Error('O fuso forçado do navegador deveria dar uma data diferente da data da empresa B.')
    await login(cdp, B.email, password, B.name)
    // Caixa inicial 500.000 + recebimento 90.000. Peça vendida, sem obrigações registradas.
    await verifyPosition(cdp, 590_000)
    await verifyTransition(cdp, monthKey(b1))
    await clickButton(cdp, 'Inteligência', sidebar)
    await waitForText(cdp, 'Série mensal')
    await waitSeries(cdp)
    const bCalls = cdp.rpcCalls.slice(callsBeforeB)
    if (bCalls.length === 0) throw new Error('A Empresa B não consultou o servidor.')
    for (const call of bCalls) {
      if (call.body.p_company_id !== B.id) throw new Error(`Consulta fora da Empresa B: ${JSON.stringify(call.body)}`)
    }
    const bFirst = bCalls.find((call) => call.rpc === 'query_bi01_operational_dataset').body
    if (bFirst.p_end_month !== monthKey(b0) || bFirst.p_start_month !== monthKey(b.m(5))) {
      throw new Error(`Janela da Empresa B deveria ser ${monthKey(b.m(5))}..${monthKey(b0)} (fuso ${B.timezone}), veio ${bFirst.p_start_month}..${bFirst.p_end_month}.`)
    }
    if (bFirst.p_category != null || bFirst.p_acquisition_id != null) throw new Error(`Filtros de A vazaram para B: ${JSON.stringify(bFirst)}`)
    await clickButton(cdp, `Ver evidências de ${monthLong(b1)}`, 'main', { exact: true })
    await waitForText(cdp, 'Peça Exclusiva Empresa B')
    const bBody = await bodyText(cdp)
    for (const title of aTitles) if (bBody.includes(title)) throw new Error(`Dado da Empresa A vazou para B: ${title}`)
    if (!bBody.includes(brl(90_000))) throw new Error(`A Empresa B deveria ver a própria venda de ${brl(90_000)}.`)
    if ((await fieldValue(cdp, 'Categoria')) !== '') throw new Error('Filtro de categoria de A sobreviveu ao logout.')
    // Legado de B isolado do de A.
    await selectSource(cdp, 'legacy')
    await applyQuery(cdp)
    await waitForText(cdp, 'Caixa: não se aplica ao legado')
    await waitSeries(cdp)
    const bLegacy = await ledgerRow(cdp, monthKey(b2))
    if (!bLegacy || !bLegacy.cells['Resultado das peças vendidas'].includes(brl(37_700))) throw new Error(`Legado da Empresa B deveria apurar ${brl(37_700)}: ${JSON.stringify(bLegacy)}`)
    for (const call of cdp.rpcCalls.slice(callsBeforeB)) {
      if (call.body.p_company_id !== B.id) throw new Error('Consulta legada fora da Empresa B.')
    }
    if ((await bodyText(cdp)).includes('Legado Placa E2E')) throw new Error('Legado da Empresa A vazou para B.')
    const rankingsB = await verifyRankings(cdp, {
      companyId: B.id, today: b.today, start: isoDay(b1, 1), end: isoDay(b1, 28),
      category: 'SSD', netUnits: 1, viewport: 1280,
    })
    const performanceB = await verifyAcquisitionPerformance(cdp, {
      companyId: B.id, title: 'Compra Exclusiva da Empresa B', otherTitle: 'Compra Placa Simples E2E',
      receivedCents: 90_000, viewport: 1280,
    })
    await clickButton(cdp, 'Sair', sidebar)
    await waitForText(cdp, 'Entrar no Lote a Lote')

    // === 14. A tela não grava nada ===
    const snapshotAAfter = await readOnlySnapshot(pgClient, A.id)
    const snapshotBAfter = await readOnlySnapshot(pgClient, B.id)
    if (JSON.stringify(snapshotABefore) !== JSON.stringify(snapshotAAfter)) throw new Error(`Mutação inesperada na Empresa A: ${JSON.stringify(snapshotABefore)} -> ${JSON.stringify(snapshotAAfter)}`)
    if (JSON.stringify(snapshotBBefore) !== JSON.stringify(snapshotBAfter)) throw new Error(`Mutação inesperada na Empresa B: ${JSON.stringify(snapshotBBefore)} -> ${JSON.stringify(snapshotBAfter)}`)
    if (cdp.errors.length > 0) throw new Error(`Erros de console/runtime durante os E2Es BI-01/BI-02: ${cdp.errors.join(' | ')}`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyAId: A.id,
          companyBId: B.id,
          windowA: `${monthKey(m5)}..${monthKey(m0)}`,
          browserTimezoneA: browserTzForA,
          companyTodayA: a.today,
          browserDateA,
          windowB: `${monthKey(b.m(5))}..${monthKey(b0)}`,
          browserTimezoneB: browserTzForB,
          returnChecks,
          themes: { dark: { lowContrast: 0 } },
          desktop1280,
          mobile320,
          dashboardBI04,
          rankingsBI02: { companyA: rankingsA, companyB: rankingsB },
          acquisitionsBI03: { companyA: performanceA, companyB: performanceB },
          rpcCalls: cdp.rpcCalls.length,
          readOnlyProof: true,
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
  console.error('FALHA E2E BI-01 App + Supabase:', err)
  process.exit(1)
})
