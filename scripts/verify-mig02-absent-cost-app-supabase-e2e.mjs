import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const APP_PORT = 4294
const CDP_PORT = 9344

function requireEnv(name, fallbackName) {
  const value = process.env[name]?.trim() || (fallbackName ? process.env[fallbackName]?.trim() : '')
  if (!value) {
    throw new Error(`Variável obrigatória ausente: ${name}`)
  }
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
      const dirs = readdirSync(root).filter((d) => d.startsWith('chromium-'))
      for (const dir of dirs) {
        const winPath = join(root, dir, 'chrome-win64', 'chrome.exe')
        if (existsSync(winPath)) return winPath
        const linuxPath = join(root, dir, 'chrome-linux', 'chrome')
        if (existsSync(linuxPath)) return linuxPath
      }
    } catch {
      // ignore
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


async function sha256File(filePath) {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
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
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 2200)`)
  throw new Error(`Texto não encontrado dentro de ${timeoutMs}ms: "${text}"\nTela:\n${snippet}`)
}

async function clickButtonByText(cdp, textOrAria, scopeSelector = 'body', exact = false, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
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
    if (clicked) return
    await new Promise((r) => setTimeout(r, 120))
  }
  const available = await cdp.eval(
    `Array.from((document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body).querySelectorAll('button')).map(b => ({ text: (b.innerText || '').trim(), aria: b.getAttribute('aria-label'), disabled: b.disabled }))`,
  )
  throw new Error(
    `Botão não encontrado ou desabilitado em "${scopeSelector}" dentro de ${timeoutMs}ms: "${textOrAria}". Disponíveis: ${JSON.stringify(available).slice(0, 1400)}`,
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
      input.scrollIntoView({ block: 'center', inline: 'center' });
      input.click();
    }
    return true;
  })()`)
  if (!ok) {
    throw new Error(`Checkbox com rótulo "${labelText}" não encontrado.`)
  }
}

async function attachFilesToInput(cdp, selector, filePaths) {
  const doc = await cdp.send('DOM.getDocument', { depth: 1 })
  const queryRes = await cdp.send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector,
  })
  if (!queryRes.nodeId) {
    throw new Error(`Input de arquivo não encontrado: ${selector}`)
  }
  await cdp.send('DOM.setFileInputFiles', {
    nodeId: queryRes.nodeId,
    files: filePaths,
  })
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

const KEY_CODES = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Escape: { code: 'Escape', vk: 27 },
  Tab: { code: 'Tab', vk: 9 },
  ' ': { code: 'Space', vk: 32, text: ' ' },
}

/** Tecla real via CDP (Enter ativa botão, Tab move o foco, Escape fecha o detalhe), sem atalho por script. */
async function pressKey(cdp, key, { shift = false } = {}) {
  const def = KEY_CODES[key]
  if (!def) throw new Error(`Tecla não suportada no E2E: ${key}`)
  const base = {
    key,
    code: def.code,
    windowsVirtualKeyCode: def.vk,
    nativeVirtualKeyCode: def.vk,
    modifiers: shift ? 8 : 0,
  }
  await cdp.send('Input.dispatchKeyEvent', { type: def.text ? 'keyDown' : 'rawKeyDown', ...base, ...(def.text ? { text: def.text } : {}) })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

async function waitForCondition(cdp, expression, description, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await cdp.eval(expression)) return
    await new Promise((r) => setTimeout(r, 120))
  }
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(0, 1600)`)
  throw new Error(`Condição não atendida em ${timeoutMs}ms: ${description}\nTela:\n${snippet}`)
}


const CSV_NAME = 'vendas-sem-custo-2026-10.csv'

const PRODUCT_COST_KNOWN = 'Placa Com Custo MIG02'
const PRODUCT_ABSENT_ROW = 'Fonte Sem Custo MIG02 çãõ'
const PRODUCT_ABSENT_BULK = 'Cabo Sem Custo Lote MIG02'
const PRODUCT_ZERO = 'Brinde Zero MIG02'

async function createFixtures(dir) {
  const csv =
    '﻿Produto Vendido;Custo Unitário;Quantidade;Preço de Venda Unitário\r\n' +
    `"${PRODUCT_COST_KNOWN}";R$ 500,00;1;R$ 700,00\r\n` +
    `"${PRODUCT_ABSENT_ROW}";;1;R$ 410,00\r\n` +
    `"${PRODUCT_ABSENT_BULK}";;2;R$ 35,00\r\n` +
    `"${PRODUCT_ZERO}";R$ 0,00;1;R$ 50,00\r\n`
  const csvPath = join(dir, CSV_NAME)
  await writeFile(csvPath, csv, 'utf8')
  return { csvPath, hashBefore: await sha256File(csvPath) }
}

/** Marca a linha de revisão do produto como "Confirmar no histórico legado" (gesto da pessoa). */
async function confirmRowDisposition(cdp, product) {
  await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('table[aria-label="Linhas e despesas em revisão"] tbody > tr'));
    const row = items.find((li) => (li.innerText || '').includes(${JSON.stringify(product)}));
    if (!row) throw new Error('Linha não encontrada na revisão: ${product}');
    const label = Array.from(row.querySelectorAll('label')).find((l) => (l.innerText || '').includes('O que fazer com esta linha'));
    const el = label && document.getElementById(label.getAttribute('for'));
    if (!el) throw new Error('Select de disposição não encontrado: ${product}');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
    setter.call(el, 'confirm_legacy_sale');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
}

/** Localiza o checkbox de uma linha da revisão pelo texto do rótulo; devolve o id para foco e teclado. */
async function findRowCheckboxId(cdp, product, labelText) {
  const id = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('table[aria-label="Linhas e despesas em revisão"] tbody > tr'));
    const row = items.find((li) => (li.innerText || '').includes(${JSON.stringify(product)}));
    if (!row) return null;
    const label = Array.from(row.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    return label ? label.getAttribute('for') : null;
  })()`)
  if (!id) throw new Error(`Checkbox "${labelText}" não encontrado na linha ${product}.`)
  return id
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey = requireEnv('SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const databaseUrl = requireEnv('DATABASE_URL')
  const chromeBin = findChromeBinary()

  const runId = Date.now()
  const email = `e2e-mig02-ausente-${runId}@exemplo.invalid`
  const password = `Sintetica!MIG02A#${runId}`
  const companyName = `Loja E2E MIG-02 custo ausente ${runId}`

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
  const chromeProfileDir = await mkdtemp(join(tmpdir(), 'hm-mig02-ausente-e2e-'))
  const fixturesDir = await mkdtemp(join(tmpdir(), 'hm-mig02-ausente-fixtures-'))

  try {
    const { csvPath, hashBefore } = await createFixtures(fixturesDir)

    viteProc = spawn(
      process.execPath,
      [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'],
      {
        cwd: REPO_DIR,
        env: { ...process.env, VITE_SUPABASE_URL: supabaseUrl, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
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

    const targetsRes = await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)
    const targets = await targetsRes.json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget) throw new Error(`Alvo CDP page não encontrado: ${JSON.stringify(targets)}`)

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((resolveWs, rejectWs) => {
      ws.addEventListener('open', resolveWs, { once: true })
      ws.addEventListener('error', rejectWs, { once: true })
    })

    const cdp = new CdpClient(ws)
    await cdp.send('Page.enable')
    await cdp.send('DOM.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })

    // === 1. Celular 390 px: login, arquivo, prévia e revisão ===
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await waitForText(cdp, 'Entrar no Lote a Lote')
    await setInputByLabel(cdp, 'E-mail', email)
    await setInputByLabel(cdp, 'Senha', password)
    await clickButtonByText(cdp, 'Entrar', 'form', true)
    await waitForText(cdp, companyName)

    await clickButtonByText(cdp, 'Mais', 'nav[aria-label="Navegação inferior"]')
    await clickButtonByText(cdp, 'Importação', 'dialog', true)
    await waitForText(cdp, 'Preparar planilhas para importação')
    await attachFilesToInput(cdp, '#migration-file-input', [csvPath])
    await waitForText(cdp, CSV_NAME)
    await clickButtonByText(cdp, 'Avançar para o mapeamento')
    await waitForText(cdp, 'Conferir o mapeamento e a competência')
    await clickButtonByText(cdp, 'Gerar prévia (não grava nada)')
    await waitForText(cdp, 'Revisar a prévia, que não grava nada')
    await waitForText(cdp, PRODUCT_ABSENT_ROW)

    // Inclui na revisão as linhas que a prévia deixa pendentes (sem custo e custo zero).
    for (const product of [PRODUCT_ABSENT_ROW, PRODUCT_ABSENT_BULK, PRODUCT_ZERO]) {
      await cdp.eval(`(() => {
        const checks = Array.from(document.querySelectorAll('table[aria-label="Linhas da prévia"] input[type="checkbox"]'));
        const box = checks.find((c) => (c.getAttribute('aria-label') || '').includes(${JSON.stringify(product)}));
        if (!box) throw new Error('Checkbox da prévia não encontrado: ${product}');
        if (!box.checked) box.click();
      })()`)
    }
    await clickButtonByText(cdp, 'Continuar para a revisão')
    await waitForText(cdp, 'Revisar, corrigir e confirmar o histórico')
    for (const product of [PRODUCT_COST_KNOWN, PRODUCT_ABSENT_ROW, PRODUCT_ABSENT_BULK, PRODUCT_ZERO]) {
      await confirmRowDisposition(cdp, product)
    }

    // === 2. Em branco sem escolha continua pendente; zero sem confirmação também ===
    await clickButtonByText(cdp, 'Conferir o lote')
    await waitForText(cdp, 'O lote ainda tem pendências')
    await waitForText(cdp, 'Custo unitário não informado')
    await waitForText(cdp, 'Falta confirmar o zero')
    const blockedLayout = await assertViewportLayout(cdp, 'Revisão com custo pendente (390px)', true)
    const confirmWhileBlocked = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('Confirmar lote no histórico legado'))`,
    )
    if (confirmWhileBlocked) throw new Error('A confirmação não pode aparecer com custo sem escolha.')

    // === 3. Escolha por linha, pelo teclado (foco no checkbox + barra de espaço) ===
    const absentRowBoxId = await findRowCheckboxId(cdp, PRODUCT_ABSENT_ROW, 'Não sei quanto custou')
    await cdp.eval(`document.getElementById(${JSON.stringify(absentRowBoxId)}).scrollIntoView({ block: 'center' })`)
    await cdp.eval(`document.getElementById(${JSON.stringify(absentRowBoxId)}).focus()`)
    await pressKey(cdp, ' ')
    await waitForCondition(
      cdp,
      `Boolean(document.getElementById(${JSON.stringify(absentRowBoxId)})?.checked)`,
      'escolha "Não sei quanto custou" por linha pelo teclado',
    )
    // O custo continua vazio: ausente nunca vira zero.
    const costFieldValue = await cdp.eval(`(() => {
      const items = Array.from(document.querySelectorAll('table[aria-label="Linhas e despesas em revisão"] tbody > tr'));
      const row = items.find((li) => (li.innerText || '').includes(${JSON.stringify(PRODUCT_ABSENT_ROW)}));
      const label = Array.from(row.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === 'Custo unitário');
      return document.getElementById(label.getAttribute('for')).value;
    })()`)
    if (costFieldValue !== '') throw new Error(`Custo ausente deveria ficar vazio, ficou "${costFieldValue}".`)

    // === 4. Escolha em lote para as demais vendas selecionadas sem custo ===
    await clickButtonByText(cdp, 'Não sei quanto custou: marcar as 1 vendas sem custo')
    const bulkBoxId = await findRowCheckboxId(cdp, PRODUCT_ABSENT_BULK, 'Não sei quanto custou')
    await waitForCondition(cdp, `Boolean(document.getElementById(${JSON.stringify(bulkBoxId)})?.checked)`, 'escolha em lote')
    // O zero continua exigindo confirmação própria, e o lote ainda não confirma.
    await clickButtonByText(cdp, 'Conferir o lote de novo')
    await waitForText(cdp, 'Falta confirmar o zero')
    await setCheckboxByLabel(cdp, 'Confirmo que o custo unitário é R$ 0,00 nesta linha', true)
    await clickButtonByText(cdp, 'Conferir o lote de novo')
    await waitForText(cdp, 'Entendo o efeito e quero confirmar este lote')
    await waitForText(cdp, 'Vendas com custo desconhecido')
    await waitForText(cdp, '2 venda(s) ficam com custo desconhecido')
    const readyLayout = await assertViewportLayout(cdp, 'Revisão pronta com custo ausente (390px)', true)

    await setCheckboxByLabel(cdp, 'Entendo o efeito e quero confirmar este lote', true)
    await clickButtonByText(cdp, 'Confirmar lote no histórico legado')
    await waitForText(cdp, 'Relatório do lote confirmado')
    await waitForText(cdp, 'custo desconhecido (não vale R$ 0,00)')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 680, deviceScaleFactor: 2, mobile: true })
    const reportLayout = await assertViewportLayout(cdp, 'Relatório com custo ausente (320px)', true)

    // === 5. Banco: ausente, zero confirmado e custo conhecido são coisas distintas ===
    const db = await pgClient.query(
      `select product_name, unit_cost_cents::text as unit_cost, total_cost_cents::text as total_cost,
              total_revenue_cents::text as revenue, unit_cost_zero_confirmed as zero, unit_cost_absent_confirmed as absent
       from public.legacy_sales_records where company_id = $1 order by product_name collate "C"`,
      [companyId],
    )
    const byName = new Map(db.rows.map((row) => [row.product_name, row]))
    if (db.rows.length !== 4) throw new Error(`Esperadas 4 vendas históricas, obtidas ${db.rows.length}.`)
    const expectRow = (name, expected) => {
      const row = byName.get(name)
      if (!row || JSON.stringify([row.unit_cost, row.total_cost, row.revenue, row.zero, row.absent]) !== JSON.stringify(expected)) {
        throw new Error(`Registro inválido para ${name}: ${JSON.stringify(row)} (esperado ${JSON.stringify(expected)})`)
      }
    }
    expectRow(PRODUCT_COST_KNOWN, ['50000', '50000', '70000', false, false])
    expectRow(PRODUCT_ABSENT_ROW, [null, null, '41000', false, true])
    expectRow(PRODUCT_ABSENT_BULK, [null, null, '7000', false, true])
    expectRow(PRODUCT_ZERO, ['0', '0', '5000', true, false])
    const batches = await pgClient.query(
      'select contract_version, summary from public.import_batches where company_id = $1',
      [companyId],
    )
    if (batches.rows.length !== 1 || batches.rows[0].contract_version !== 'mig-02-contract.v2') {
      throw new Error(`Lote inesperado: ${JSON.stringify(batches.rows)}`)
    }
    if (batches.rows[0].summary.confirmedAbsentCostCount !== 2 || batches.rows[0].summary.confirmedZeroFieldsCount !== 1) {
      throw new Error(`Resumo do lote inesperado: ${JSON.stringify(batches.rows[0].summary)}`)
    }
    const operational = await pgClient.query(
      `select (select count(*) from public.sales where company_id = $1)::int as sales,
              (select count(*) from public.inventory_items where company_id = $1)::int as items`,
      [companyId],
    )
    if (operational.rows[0].sales !== 0 || operational.rows[0].items !== 0) {
      throw new Error(`A importação histórica não pode criar efeito operacional: ${JSON.stringify(operational.rows[0])}`)
    }

    if ((await sha256File(csvPath)) !== hashBefore) throw new Error('O arquivo de origem foi alterado.')
    if (cdp.errors.length > 0) throw new Error(`Erros de console/runtime: ${cdp.errors.join(' | ')}`)

    console.log(
      JSON.stringify(
        { ok: true, companyId, blockedLayout, readyLayout, reportLayout, legacySalesPersisted: db.rows.length, absentCostRows: 2, consoleErrors: cdp.errors.length },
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
    await pgClient.end().catch(() => {})
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    if (provisioned.userId) await adminClient.auth.admin.deleteUser(provisioned.userId).catch(() => {})
    await rm(chromeProfileDir, { recursive: true, force: true }).catch(() => {})
    await rm(fixturesDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('FALHA E2E MIG-02 custo ausente App + Supabase:', err)
  process.exit(1)
})
