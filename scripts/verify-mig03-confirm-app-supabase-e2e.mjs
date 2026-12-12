/**
 * Verificação E2E real no App + Supabase efêmero + Chromium headless para a confirmação
 * da abertura (MIG-03):
 * - Fluxo real: login → Importação → CSV sintético → mapeamento → prévia → 5. Abertura →
 *   conferência → ciência explícita por teclado (Space) → envio por teclado (Enter).
 * - Resposta perdida (Fetch interceptado em Response após commit no Postgres) → marcador
 *   estritamente opaco em sessionStorage (sem payload) → F5 (Page.reload) → redirecionamento
 *   automático para Importação → "Conteúdo indisponível" → "Verificar abertura no servidor"
 *   com a mesma chave → recibo recuperado sem duplicação + re-leitura de "Abertura vigente".
 * - Isolamento entre empresas A e B, confirmação direta feliz na Empresa B, logout limpo,
 *   zero efeitos colaterais em caixa/obrigações/vendas/reservas e layout 320px / 1280px.
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const { Client } = pg
const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_DIR = resolve(SCRIPT_DIR, '..')
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')

const APP_PORT = 4179
const CDP_PORT = 9228
const CONFIRM_RPC_PATTERN = '/rest/v1/rpc/confirm_migration_opening'

function requireEnv(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Variável obrigatória ausente: ${name}`)
  return value
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error('Nenhum binário do Chrome/Chromium encontrado. Defina CHROME_BIN.')
}

function isoDaysAgo(baseIso, days) {
  const dt = new Date(`${baseIso}T12:00:00Z`)
  dt.setUTCDate(dt.getUTCDate() - days)
  return dt.toISOString().slice(0, 10)
}

async function sha256File(filePath) {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

async function createSyntheticStockFixture(dir, entryDateIso) {
  const csvPath = join(dir, 'estoque-confirm-mig03.csv')
  const rows = [
    'Produto,Categoria,Quantidade,Custo unitario,Data entrada,Situacao,Condicao,Preco anunciado',
    `RTX 4070 Confirm E2E,GPU,1,"2.800,00",${entryDateIso},Disponivel,Usado,"3.490,00"`,
    'Memoria DDR5 Sem Custo E2E,Memoria,1,,,Disponivel,Usado,',
    'SSD Reservado Revisao E2E,SSD,1,"450,00",,Reservado,Usado,"690,00"',
  ]
  await writeFile(csvPath, `${rows.join('\n')}\n`, 'utf8')
  return { csvPath, sha256: await sha256File(csvPath) }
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
            /ERR_CONNECTION_RESET|ERR_FAILED|Failed to load resource/i.test(entry?.text ?? '')
          if (entry?.level === 'error' && !isSimulated && !(entry.url ?? '').endsWith('/favicon.ico')) {
            this.errors.push(`Log error: ${entry.text} (${entry.url ?? ''})`)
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
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`)
    }
    return res.result?.value
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function isTransientEvalError(error) {
  const msg = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated or closed/i.test(msg)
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
  const snippet = await cdp.eval(`(document.body?.innerText ?? '').slice(-4000)`).catch(() => '')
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

async function clickButton(cdp, text, scopeSelector = 'body', exact = true, timeoutMs = 12_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    let clicked = false
    try {
      clicked = await cdp.eval(`(() => {
        const scope = document.querySelector(${JSON.stringify(scopeSelector)}) ?? document.body;
        if (!scope) return false;
        const target = ${JSON.stringify(text)};
        const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => {
          if (b.disabled) return false;
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const match = buttons.find((b) => {
          const t = (b.innerText || '').trim().replace(/\\s+/g, ' ');
          const a = (b.getAttribute('aria-label') || '').trim();
          return ${exact ? 't === target || a === target' : 't.includes(target) || a.includes(target)'};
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
  throw new Error(`Botão não encontrado/habilitado em "${scopeSelector}": "${text}"`)
}

async function setInputByLabel(cdp, labelText, value) {
  const ok = await cdp.eval(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((l) => (l.innerText || '').trim() === ${JSON.stringify(labelText)});
    if (!label) return false;
    const el = label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input, textarea, select');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === ${JSON.stringify(value)};
  })()`)
  if (!ok) throw new Error(`Campo "${labelText}" não encontrado ou rejeitou "${value}"`)
}

async function uploadFile(cdp, filePath) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type="file"]',
  })
  if (!nodeId) throw new Error('Input de arquivo não encontrado')
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] })
}

async function pressKey(cdp, key, code, vk, text) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
  await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

async function setViewport(cdp, width, height, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  })
}

async function assertLayout(cdp, label, mobileNav) {
  await sleep(150)
  const metrics = await cdp.eval(`(() => {
    const nav = document.querySelector('nav[aria-label="Navegação inferior"]');
    const buttons = nav ? Array.from(nav.querySelectorAll('button')).map((b) => {
      const r = b.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right) };
    }) : [];
    return {
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      navCount: buttons.length,
      singleRow: new Set(buttons.map((b) => b.top)).size === 1,
      minW: buttons.length ? Math.min(...buttons.map((b) => b.w)) : 0,
      minH: buttons.length ? Math.min(...buttons.map((b) => b.h)) : 0,
      maxRight: buttons.length ? Math.max(...buttons.map((b) => b.right)) : 0,
    };
  })()`)
  if (metrics.scrollWidth > metrics.width) {
    throw new Error(`Overflow horizontal em "${label}": scrollWidth=${metrics.scrollWidth} > ${metrics.width}`)
  }
  if (mobileNav && (metrics.navCount !== 6 || !metrics.singleRow || metrics.minW < 44 || metrics.minH < 44 || metrics.maxRight > metrics.width)) {
    throw new Error(`Navegação inferior inválida em "${label}": ${JSON.stringify(metrics)}`)
  }
  return metrics
}

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Hardware Manager')
  await setInputByLabel(cdp, 'E-mail', email)
  await setInputByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form', true)
  await waitForText(cdp, companyName)
}

async function fillOpeningFormAndReview(cdp, csvPath, referenceDateIso, description, openingCash) {
  const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
  await clickButton(cdp, 'Importação', sidebar, true)
  await waitForText(cdp, 'Preparar planilhas para importação')

  await uploadFile(cdp, csvPath)
  await clickButton(cdp, 'Avançar para o mapeamento', 'main', false)
  await clickButton(cdp, 'Gerar prévia em memória', 'main', true)
  await waitForText(cdp, 'Revisar a prévia em memória')

  // Inclui também a linha 3 (sem custo/data) e a linha 4 (reservado) na seleção da prévia.
  await cdp.eval(`(() => {
    for (const box of document.querySelectorAll('input[type="checkbox"]')) {
      const label = box.getAttribute('aria-label') || '';
      if ((label.includes('Memoria DDR5 Sem Custo E2E') || label.includes('SSD Reservado Revisao E2E')) && !box.checked) {
        box.click();
      }
    }
  })()`)

  await clickButton(cdp, '5. Abertura', 'main', true)
  await waitForText(cdp, 'Data de referência e fonte')

  await setInputByLabel(cdp, 'Data de referência', referenceDateIso)
  await setInputByLabel(cdp, 'Descrição da fonte conferida', description)

  // Peça reservada fica em revisão (não vira unidade criada nem reserva); saldos independentes preenchidos.
  await cdp.eval(`(() => {
    const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
    for (const li of document.querySelectorAll('ul[aria-label="Unidades em preparação"] > li')) {
      if ((li.innerText || '').includes('SSD Reservado Revisao E2E')) {
        const dispSelect = Array.from(li.querySelectorAll('select')).find((s) =>
          (document.querySelector('label[for="' + s.id + '"]')?.innerText || '').includes('O que fazer com esta unidade'),
        );
        if (dispSelect && selectSetter) {
          selectSetter.call(dispSelect, 'keep_in_review');
          dispSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }
    for (const select of document.querySelectorAll('select')) {
      const label = document.querySelector('label[for="' + select.id + '"]')?.innerText || '';
      if (label.trim() === 'Situação' && select.value === '' && selectSetter) {
        selectSetter.call(select, 'available');
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    for (const fieldset of document.querySelectorAll('fieldset')) {
      const legend = (fieldset.querySelector('legend')?.innerText || '').trim();
      if (!['Caixa', 'A receber', 'A pagar'].includes(legend)) continue;
      const labels = Array.from(fieldset.querySelectorAll('label'));
      if (legend === 'A pagar') {
        labels.find((l) => l.innerText.includes('Zero confirmado'))?.click();
      } else {
        labels.find((l) => l.innerText.includes('Informar valor'))?.click();
      }
    }
  })()`)

  await setInputByLabel(cdp, 'Valor de caixa', openingCash)
  await setInputByLabel(cdp, 'Valor de a receber', '800,00')

  await cdp.eval(`(() => {
    for (const fieldset of document.querySelectorAll('fieldset')) {
      const legend = (fieldset.querySelector('legend')?.innerText || '').trim();
      if (!['Caixa', 'A receber', 'A pagar'].includes(legend)) continue;
      const box = Array.from(fieldset.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Conferi este saldo') ||
        (document.querySelector('label[for="' + el.id + '"]')?.innerText || '').includes('Conferi este saldo'),
      );
      if (box && !box.checked) box.click();
    }
  })()`)

  await clickButton(cdp, 'Conferir a abertura', 'main', true)
  await waitForCondition(
    cdp,
    `Boolean(document.body) && !(document.body.innerText || '').includes('Conferindo a abertura') && (document.body.innerText || '').includes('Resultado da conferência') && (document.body.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura')`,
    'conferência válida concluída e ciência liberada',
  )
  await waitForText(cdp, 'Lançamentos de caixa até o corte')
  await waitForText(cdp, 'Base mensal até o corte')
  await waitForText(cdp, 'Não há histórico mensal até o corte.')
}

async function queryCompanyCounts(pgClient, companyId) {
  const tables = [
    'company_openings',
    'opening_stock_units',
    'opening_balances',
    'opening_cash_coverage_evidence',
    'inventory_items',
    'inventory_item_events',
    'cash_entries',
    'financial_obligations',
    'sales',
    'reservations',
    'acquisitions',
  ]
  const out = {}
  for (const t of tables) {
    const res = await pgClient.query(`select count(*)::int as n from public.${t} where company_id = $1`, [companyId])
    out[t] = res.rows[0].n
  }
  return out
}

async function verifyOpeningCashEvidence(cdp, pgClient, companyId, referenceDateIso, openingCents) {
  const { rows } = await pgClient.query(
    `select o.contract_version as "openingVersion", b.amount_cents::text as "openingCents",
            left(e.bound_review_version, 12) as "reviewPrefix",
            e.reference_date::text as "cutoffDate", (e.bound_review_version = o.review_version) as bound,
            e.cutoff_entry_count::text as count, e.cutoff_inflows_cents::text as inflows,
            e.cutoff_outflows_cents::text as outflows
       from public.company_openings o
       join public.opening_cash_coverage_evidence e on e.company_id = o.company_id and e.opening_id = o.id
       join public.opening_balances b on b.company_id = o.company_id and b.opening_id = o.id and b.nature = 'cash'
      where o.company_id = $1`,
    [companyId],
  )
  const [evidence] = rows
  if (rows.length !== 1 || evidence.openingVersion !== 'mig-03-contract.v4' || !evidence.bound ||
      evidence.cutoffDate !== referenceDateIso || evidence.openingCents !== openingCents ||
      evidence.count !== '0' || evidence.inflows !== '0' || evidence.outflows !== '0') {
    throw new Error(`Evidência do caixa de abertura divergente: ${JSON.stringify(rows)}`)
  }

  const expected = {
    'Data de referência (fim do dia, inclusive)': evidence.cutoffDate,
    'Lançamentos até o corte': evidence.count,
    'Entradas registradas': 'R$\u00a00,00',
    'Saídas registradas': 'R$\u00a00,00',
  }
  await waitForCondition(cdp, `Array.from(document.querySelectorAll('section[aria-label="Evidência de caixa da abertura"]')).some((region) => {
    const facts = Object.fromEntries(Array.from(region.querySelectorAll('dt'), (term) => [term.textContent, term.nextElementSibling?.textContent]));
    return Object.entries(${JSON.stringify(expected)}).every(([label, value]) => facts[label] === value)
      && region.textContent.includes(${JSON.stringify(`vinculada à revisão ${evidence.reviewPrefix}`)});
  })`, 'recibo exibe a evidência de caixa vinculada à revisão gravada')
}

async function verifyDashboardCash(cdp, sidebar, openingCash) {
  await clickButton(cdp, 'Início', sidebar, true)
  await waitForCondition(cdp, `(() => {
    const situation = document.querySelector('section[aria-labelledby="hm-dash-situation"]');
    const tile = Array.from(situation?.querySelectorAll('dt') ?? []).find((dt) => dt.textContent === 'Saldo de caixa');
    const value = tile?.parentElement?.querySelector('[data-state="value"]');
    return Boolean(value && value.textContent.includes(${JSON.stringify(openingCash)}));
  })()`, 'saldo integral da abertura disponível no Painel')
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const databaseUrl = requireEnv('DATABASE_URL')
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const chromeBin = findChromeBinary()

  const workDir = await mkdtemp(join(tmpdir(), 'hm-mig03-confirm-e2e-'))
  const chromeProfileDir = join(workDir, 'chrome-profile')
  const pgClient = new Client({ connectionString: databaseUrl })
  let viteProc = null
  let chromeProc = null
  let ws = null

  try {
    await pgClient.connect()
    const todayIso = (
      await pgClient.query(`select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d`)
    ).rows[0].d
    const referenceDateIso = isoDaysAgo(todayIso, 10)
    const entryDateIso = isoDaysAgo(todayIso, 25)
    const fixture = await createSyntheticStockFixture(workDir, entryDateIso)

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`
    const password = `SenhaMig03ConfirmE2E!${suffix}`
    const emailA = `mig03-conf-a-${suffix}@exemplo.invalid`
    const emailB = `mig03-conf-b-${suffix}@exemplo.invalid`
    const nameA = `MIG-03 Confirm A ${suffix}`
    const nameB = `MIG-03 Confirm B ${suffix}`

    const provA = await provisionOwner({ supabaseUrl, serviceRoleKey, email: emailA, password, companyName: nameA, timezone: 'America/Sao_Paulo' })
    const provB = await provisionOwner({ supabaseUrl, serviceRoleKey, email: emailB, password, companyName: nameB, timezone: 'America/Sao_Paulo' })
    const companyAId = provA.company.id
    const companyBId = provB.company.id

    viteProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
      cwd: REPO_DIR,
      env: { ...process.env, VITE_SUPABASE_URL: supabaseUrl, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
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
    const targets = await (await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget) throw new Error('Alvo CDP page não encontrado')

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })
    const cdp = new CdpClient(ws)
    for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) await cdp.send(`${domain}.enable`)
    await setViewport(cdp, 1280, 900, false)

    // === 1. Empresa A: ciência + envio por teclado + resposta perdida após commit + F5 + recuperação ===
    await login(cdp, emailA, password, nameA)
    await fillOpeningFormAndReview(cdp, fixture.csvPath, referenceDateIso, 'Conferência E2E Confirm A', '2.500,00')

    // Marca a ciência explícita por teclado (foco + Espaço).
    const ackFocused = await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura') ||
        (document.querySelector('label[for="' + el.id + '"]')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura'),
      );
      if (!box) return false;
      box.scrollIntoView({ block: 'center' });
      box.focus();
      return document.activeElement === box;
    })()`)
    if (!ackFocused) throw new Error('Checkbox de ciência explícita não encontrado para foco por teclado')
    await pressKey(cdp, ' ', 'Space', 32, ' ')

    await waitForCondition(
      cdp,
      `Boolean(Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar abertura' && !b.disabled))`,
      'botão Confirmar abertura habilitado após Espaço na ciência',
    )

    // Intercepta a RESPOSTA de confirm_migration_opening (após gravação no Postgres) para simular queda de rede.
    let droppedOnce = false
    cdp.allowSimulatedNetworkErrors = true
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `*${CONFIRM_RPC_PATTERN}*`, requestStage: 'Response' }],
    })
    const offFetch = cdp.on('Fetch.requestPaused', async (params) => {
      if (!droppedOnce && params.request?.method === 'POST' && params.responseStatusCode === 200) {
        droppedOnce = true
        await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionReset' })
        return
      }
      await cdp.send('Fetch.continueResponse', { requestId: params.requestId })
    })

    // Dispara confirmação por teclado (foco no botão + Enter).
    const btnFocused = await cdp.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.innerText || '').trim() === 'Confirmar abertura');
      if (!btn || btn.disabled) return false;
      btn.scrollIntoView({ block: 'center' });
      btn.focus();
      return document.activeElement === btn;
    })()`)
    if (!btnFocused) throw new Error('Botão Confirmar abertura não focado')
    await pressKey(cdp, 'Enter', 'Enter', 13, '\r')

    await waitForText(cdp, 'Confirmação da abertura pendente')
    await waitForText(cdp, 'A resposta do servidor não chegou')
    offFetch()
    await cdp.send('Fetch.disable')
    cdp.allowSimulatedNetworkErrors = false

    // Confere marcador estritamente opaco em sessionStorage (sem payload).
    const markerStorage = await cdp.eval(`(() => {
      const entries = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('hm.mig03.pending-opening.v1:')) entries.push([k, sessionStorage.getItem(k)]);
      }
      return entries;
    })()`)
    if (markerStorage.length !== 1) {
      throw new Error(`Esperava 1 marcador opaco em sessionStorage, encontrou ${JSON.stringify(markerStorage)}`)
    }
    const rawMarker = markerStorage[0][1]
    if (/RTX 4070|250000|Conferência E2E|estoque-confirm-mig03/i.test(rawMarker)) {
      throw new Error(`Marcador vazou payload em sessionStorage: ${rawMarker}`)
    }

    // F5 (Page.reload): volta automaticamente para Importação com Conteúdo indisponível (sem reenvio).
    const loadedPromise = new Promise((res) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off()
        res()
      })
    })
    await cdp.send('Page.reload', { ignoreCache: false })
    await loadedPromise

    await waitForText(cdp, 'Confirmação da abertura pendente')
    await waitForText(cdp, 'Conteúdo indisponível')
    const hasResendAfterF5 = await cdp.eval(
      `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('Reenviar a mesma abertura'))`,
    )
    if (hasResendAfterF5) throw new Error('Após F5 não pode haver botão de reenvio da abertura')

    // Verificar no servidor com a mesma chave recupera o recibo sem duplicação e limpa o marcador.
    await clickButton(cdp, 'Verificar abertura no servidor', 'main', true)
    await waitForText(cdp, 'Recibo da abertura confirmada')
    await waitForText(cdp, 'recibo foi recuperado sem duplicação')

    const markersAfterRecover = await cdp.eval(`(() => {
      let count = 0;
      for (let i = 0; i < sessionStorage.length; i += 1) {
        if ((sessionStorage.key(i) || '').startsWith('hm.mig03.pending-opening.v1:')) count += 1;
      }
      return count;
    })()`)
    if (markersAfterRecover !== 0) throw new Error(`Marcador não foi limpo após recuperação: ${markersAfterRecover}`)

    // Layout 1280px e 320px sobre o recibo recuperado.
    const desktop1280Receipt = await assertLayout(cdp, 'Recibo abertura (1280px)', false)
    await setViewport(cdp, 320, 680, true)
    const mobile320Receipt = await assertLayout(cdp, 'Recibo abertura (320px)', true)
    await setViewport(cdp, 1280, 900, false)

    // Prova no Postgres: 1 abertura, 2 itens criados, reservado em revisão (total 3 opening_stock_units), 3 saldos, zero efeitos colaterais.
    const countsA = await queryCompanyCounts(pgClient, companyAId)
    if (
      countsA.company_openings !== 1 ||
      countsA.opening_stock_units !== 3 ||
      countsA.opening_balances !== 3 ||
      countsA.opening_cash_coverage_evidence !== 1 ||
      countsA.inventory_items !== 2 ||
      countsA.inventory_item_events !== 2 ||
      countsA.cash_entries !== 0 ||
      countsA.financial_obligations !== 0 ||
      countsA.sales !== 0 ||
      countsA.reservations !== 0 ||
      countsA.acquisitions !== 0
    ) {
      throw new Error(`Contagens inesperadas no Postgres para Empresa A: ${JSON.stringify(countsA)}`)
    }
    await verifyOpeningCashEvidence(cdp, pgClient, companyAId, referenceDateIso, '250000')

    // === 2. Logout e confirmação direta feliz na Empresa B ===
    const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
    await verifyDashboardCash(cdp, sidebar, '2.500,00')
    await clickButton(cdp, 'Sair', sidebar, true)
    await waitForText(cdp, 'Entrar no Hardware Manager')

    await login(cdp, emailB, password, nameB)
    await fillOpeningFormAndReview(cdp, fixture.csvPath, referenceDateIso, 'Conferência E2E Confirm B', '1.250,00')
    await cdp.eval(`(() => {
      const box = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) =>
        (el.closest('label')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura') ||
        (document.querySelector('label[for="' + el.id + '"]')?.innerText || '').includes('Entendo o efeito e quero confirmar esta abertura'),
      );
      if (box && !box.checked) box.click();
    })()`)
    await clickButton(cdp, 'Confirmar abertura', 'main', true)
    await waitForText(cdp, 'Recibo da abertura confirmada')
    await waitForText(cdp, 'Esta empresa já tem abertura confirmada')

    const countsB = await queryCompanyCounts(pgClient, companyBId)
    if (countsB.company_openings !== 1 || countsB.opening_cash_coverage_evidence !== 1 ||
        countsB.inventory_items !== 2 || countsB.cash_entries !== 0) {
      throw new Error(`Contagens inesperadas no Postgres para Empresa B: ${JSON.stringify(countsB)}`)
    }
    await verifyOpeningCashEvidence(cdp, pgClient, companyBId, referenceDateIso, '125000')
    await verifyDashboardCash(cdp, sidebar, '1.250,00')

    await clickButton(cdp, 'Sair', sidebar, true)
    await waitForText(cdp, 'Entrar no Hardware Manager')

    const shaAfter = await sha256File(fixture.csvPath)
    if (shaAfter !== fixture.sha256) throw new Error('Arquivo CSV sintético foi alterado!')
    if (cdp.errors.length > 0) throw new Error(`Erros de console/runtime: ${cdp.errors.join(' | ')}`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          companyAId,
          companyBId,
          referenceDateIso,
          lostResponseF5Recovered: true,
          opaqueMarkerVerified: true,
          keyboardAckAndSubmit: true,
          openingCashEvidenceAndDashboardVerified: true,
          countsA,
          countsB,
          desktop1280Receipt,
          mobile320Receipt,
          consoleErrors: 0,
        },
        null,
        2,
      ),
    )
  } finally {
    try { ws?.close() } catch { /* ignore */ }
    try { chromeProc?.kill('SIGKILL') } catch { /* ignore */ }
    try { viteProc?.kill('SIGKILL') } catch { /* ignore */ }
    await pgClient.end().catch(() => {})
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
