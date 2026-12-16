/**
 * Verificação E2E real (App + Supabase efêmero + Chromium headless via CDP) do cartão "Lucro por mês" do Início,
 * com dados 100% sintéticos: dez meses de planilha antes do corte (dois buracos e um prejuízo), uma
 * linha legada no mês do corte, abertura confirmada pela Importação e uma venda do app depois do corte.
 *
 * Prova: antes da abertura o cartão avisa e mantém o gráfico atual; depois dela mostra do primeiro mês ao atual com
 * os centavos exatos do banco, mês vazio como "sem registro", prejuízo com sinal, mês de transição somando planilha e
 * app quando as duas fontes caem no mesmo mês, total do período, lista de 12 com "Ver todos", topo igual
 * à barra do mês, uma leitura por carga, falha de
 * leitura sem derrubar o Início, nova tentativa, e 1440/390 px sem estouro, com capturas em LUCRO_E2E_SHOTS_DIR.
 *
 * Este script NUNCA inicia nem para contêineres Docker/Supabase: consome SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (ou
 * SUPABASE_ANON_KEY), SUPABASE_SERVICE_ROLE_KEY e DATABASE_URL do ambiente.
 */
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

const { Client } = pg
const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_DIR = resolve(SCRIPT_DIR, '..')
const VITE_BIN = resolve(REPO_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
const LEGACY_SHA = 'a'.repeat(64)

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

const pad2 = (n) => String(n).padStart(2, '0')

/** Lote legado sintético com a execução de comando que o sustenta (sem desligar nenhuma restrição). */
async function createLegacyBatch(pgClient, companyId, ownerId) {
  const hash = 'b'.repeat(64)
  const key = `e2e-monthly-${randomUUID()}`
  const execution = await pgClient.query(
    `insert into internal.command_executions (company_id, command_type, idempotency_key, actor_user_id, actor_source,
       request_hash, request_payload, response_payload)
     values ($1, 'e2e_synthetic_legacy_seed', $2, $3, 'user', $4, '{}', '{}') returning id`,
    [companyId, key, ownerId, hash],
  )
  const executionId = execution.rows[0].id
  const { rows } = await pgClient.query(
    `insert into public.import_batches (company_id, command_execution_id, idempotency_key, content_hash,
       review_context_hash, review_version, confirmed_by, audit_files, summary)
     values ($1, $5, $2, $3, $3, $3 || '.' || $3, $4, '[]', '{}') returning id`,
    [companyId, key, hash, ownerId, executionId],
  )
  return { batchId: rows[0].id, executionId }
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
  if (mobileNav && (metrics.navCount !== 5 || !metrics.singleRow || metrics.minW < 44 || metrics.minH < 44 || metrics.maxRight > metrics.width)) {
    throw new Error(`Navegação inferior inválida em "${label}": ${JSON.stringify(metrics)}`)
  }
  return metrics
}

async function login(cdp, email, password, companyName) {
  await waitForText(cdp, 'Entrar no Lote a Lote')
  await setInputByLabel(cdp, 'E-mail', email)
  await setInputByLabel(cdp, 'Senha', password)
  await clickButton(cdp, 'Entrar', 'form', true)
  await waitForText(cdp, companyName)
}

async function fillOpeningFormAndReview(cdp, csvPath, referenceDateIso, description, openingCash, expectedMonthly = null, payable = null) {
  const sidebar = 'aside[aria-label="Navegação lateral do aplicativo"]'
  await clickButton(cdp, 'Importação', sidebar, true)
  await waitForText(cdp, 'Preparar planilhas para importação')

  await uploadFile(cdp, csvPath)
  await clickButton(cdp, 'Avançar para o mapeamento', 'main', false)
  await clickButton(cdp, 'Gerar prévia (não grava nada)', 'main', true)
  await waitForText(cdp, 'Revisar a prévia, que não grava nada')

  // Inclui também a linha 3 (sem custo/data) e a linha 4 (reservado) na seleção da prévia.
  await cdp.eval(`(() => {
    for (const box of document.querySelectorAll('input[type="checkbox"]')) {
      const label = box.getAttribute('aria-label') || '';
      if ((label.includes('Memoria DDR5 Sem Custo E2E') || label.includes('SSD Reservado Revisao E2E')) && !box.checked) {
        box.click();
      }
    }
  })()`)

  await clickButton(cdp, '5. Estoque e saldos iniciais', 'main', true)
  await waitForText(cdp, 'Data de referência e fonte')

  await setInputByLabel(cdp, 'Data de referência', referenceDateIso)
  await setInputByLabel(cdp, 'Descrição da fonte conferida', description)

  // Peça reservada fica em revisão (não vira unidade criada nem reserva); saldos independentes preenchidos.
  await cdp.eval(`(() => {
    const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
    for (const li of document.querySelectorAll('table[aria-label="Unidades em preparação"] tbody > tr')) {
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
      if (legend === 'A pagar' && !${Boolean(payable)}) {
        labels.find((l) => l.innerText.includes('Zero confirmado'))?.click();
      } else {
        labels.find((l) => l.innerText.includes('Informar valor'))?.click();
      }
    }
  })()`)

  if (payable) await setInputByLabel(cdp, 'Valor de a pagar', payable)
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
  if (expectedMonthly) {
    await waitForText(cdp, 'Primeiro mês de referência')
    await waitForText(cdp, 'candidata a ser guardada como prova da abertura')
  } else {
    await waitForText(cdp, 'Não há histórico mensal até o corte.')
  }
}


const APP_PORT = Number(process.env.LUCRO_E2E_APP_PORT || 4391)
const CDP_PORT = Number(process.env.LUCRO_E2E_CDP_PORT || 9391)
const SHOTS_DIR = process.env.LUCRO_E2E_SHOTS_DIR?.trim() || ''
const SIDEBAR = 'aside[aria-label="Navegação lateral do aplicativo"]'
const RECONCILED_RPC = /\/rest\/v1\/rpc\/query_bi04_reconciled_months(?:\?|$)/

const brl = (cents) => {
  const text = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents) / 100)
  return text.replace(/\u00a0/g, ' ')
}
const monthKey = (index) => `${Math.floor(index / 12)}-${pad2((index % 12) + 1)}`
const monthLabelLong = (key) => {
  const names = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
  return `${names[Number(key.slice(5)) - 1]} de ${key.slice(0, 4)}`
}

function check(condition, message) {
  if (!condition) throw new Error(message)
}

/** Linha legada sintética de venda do mês, com valores próprios. */
async function seedHistoryMonth(pgClient, { companyId, ownerId, batch, year, month, rowNumber, revenue, cost }) {
  const id = randomUUID()
  const originKey = `origin-e2e-lucro-${rowNumber}`
  await pgClient.query(
    `insert into public.legacy_confirmed_origins (company_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, record_kind, record_id, batch_id, command_execution_id)
     values ($1, $2, $3, 0, $4, 'legacy_sale', $5, $6, $7)`,
    [companyId, originKey, LEGACY_SHA, rowNumber, id, batch.batchId, batch.executionId],
  )
  await pgClient.query(
    `insert into public.legacy_sales_records (id, company_id, batch_id, command_execution_id, canonical_origin_key,
       content_sha256, sheet_index, row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by,
       product_name, normalized_product_name, date_precision, business_date, competence_year, competence_month,
       quantity, unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents,
       unit_cost_zero_confirmed, original_snapshot)
     values ($5, $1, $6, $11, $2, $3, 0, $4, 'legado.csv', 'Vendas', 'map.v1', now(), $7,
       $8, internal.normalize_migration_text_token($8), 'month_only', null, $9, $10,
       1, $12, $13, $12, $13, true, '{}')`,
    [companyId, originKey, LEGACY_SHA, rowNumber, id, batch.batchId, ownerId,
      `Venda legada sintetica Lucro ${year}-${pad2(month)}`, year, month, batch.executionId, cost, revenue],
  )
}

async function readCard(cdp) {
  return cdp.eval(`(() => {
    const heading = Array.from(document.querySelectorAll('h2')).find((h) => h.textContent.trim() === 'Lucro por mês');
    const card = heading?.closest('section');
    if (!card) return null;
    const clean = (value) => (value || '').replace(/\\u00a0/g, ' ').replace(/[ \\t]+/g, ' ').trim();
    const rows = Array.from(card.querySelectorAll('tbody tr')).map((tr) => {
      const cells = Array.from(tr.querySelectorAll('td'), (td) => clean(td.innerText));
      const [first, ...rest] = cells;
      const [month, ...notes] = first.split('\\n').map(clean).filter(Boolean);
      return { month, notes, sold: rest[0], cost: rest[1], profit: rest[2] };
    });
    const chart = card.querySelector('[role="group"][aria-label^="Gráfico do lucro por mês"]');
    const total = card.querySelector('section[aria-label="Total do período"]');
    const toggle = Array.from(card.querySelectorAll('button')).find((b) => /^Ver /.test(b.innerText.trim()));
    return {
      text: clean(card.innerText),
      rows,
      total: total ? clean(total.innerText.replace(/\\n+/g, ' ')) : null,
      toggle: toggle ? clean(toggle.innerText) : null,
      chart: chart ? {
        months: Array.from(chart.querySelectorAll('[data-month]'), (el) => el.getAttribute('data-month')),
        scrollWidth: chart.scrollWidth,
        clientWidth: chart.clientWidth,
        text: clean(chart.innerText),
      } : null,
      retry: Boolean(Array.from(card.querySelectorAll('button')).find((b) => b.innerText.trim() === 'Tentar novamente')),
    };
  })()`)
}

async function readIndicator(cdp) {
  return cdp.eval(`(() => {
    const region = document.querySelector('section[aria-label="Indicadores do resultado"]');
    const term = Array.from(region?.querySelectorAll('dt') ?? []).find((t) => t.textContent.startsWith('Lucro do mês'));
    return term ? term.parentElement.innerText.replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim() : null;
  })()`)
}

async function shot(cdp, name, { selector = null, full = true } = {}) {
  if (!SHOTS_DIR) return
  // Avisos temporários ("Abertura registrada.") não entram na captura.
  await waitForCondition(cdp, `!(document.body.innerText || '').includes('Abertura registrada')`, 'aviso da abertura some', 15_000)
  await mkdir(SHOTS_DIR, { recursive: true })
  let params = { format: 'png', fromSurface: true }
  // Cabeçalho e navegação fixos se repetiriam no meio de uma captura longa: saem só durante a captura.
  await cdp.eval(`(() => {
    window.__hidden = Array.from(document.querySelectorAll('*')).filter((el) => ['fixed', 'sticky'].includes(getComputedStyle(el).position) && !el.closest('[role="dialog"]'));
    for (const el of window.__hidden) el.style.setProperty('visibility', 'hidden', 'important');
  })()`)
  if (selector) {
    const rect = await cdp.eval(`(() => {
      const heading = Array.from(document.querySelectorAll('h2')).find((h) => h.textContent.trim() === 'Lucro por mês');
      const el = heading?.closest('section');
      if (!el) return null;
      el.scrollIntoView({ block: 'start' });
      const r = el.getBoundingClientRect();
      return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
    })()`)
    check(rect, `Cartão ausente para a captura ${name}`)
    params = { ...params, captureBeyondViewport: true, clip: { ...rect, scale: 1 } }
  } else if (full) {
    const { cssContentSize } = await cdp.send('Page.getLayoutMetrics')
    params = { ...params, captureBeyondViewport: true, clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 } }
  }
  const { data } = await cdp.send('Page.captureScreenshot', params)
  await writeFile(join(SHOTS_DIR, name), Buffer.from(data, 'base64'))
  await cdp.eval(`(() => { for (const el of window.__hidden ?? []) el.style.removeProperty('visibility'); window.__hidden = [] })()`)
}

async function openHome(cdp) {
  await clickButton(cdp, 'Início', SIDEBAR, true)
  await waitForText(cdp, 'Para hoje')
}

async function main() {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const databaseUrl = requireEnv('DATABASE_URL')
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const chromeBin = findChromeBinary()

  const workDir = await mkdtemp(join(tmpdir(), 'hm-lucro-mensal-e2e-'))
  const pgClient = new Client({ connectionString: databaseUrl })
  let viteProc = null
  let chromeProc = null
  let ws = null

  try {
    await pgClient.connect()
    const todayIso = (await pgClient.query(`select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d`)).rows[0].d
    const currentKey = todayIso.slice(0, 7)
    const dayOfMonth = Number(todayIso.slice(8, 10))
    // A venda do app é de hoje, sempre posterior ao corte. No dia 1, o corte pertence ao mês anterior.
    const referenceDateIso = dayOfMonth === 1
      ? `${isoDaysAgo(`${currentKey}-01`, 1).slice(0, 7)}-15`
      : `${currentKey}-${pad2(Math.min(dayOfMonth - 1, 15))}`
    const cutoffKey = referenceDateIso.slice(0, 7)
    const [refYear, refMonth] = referenceDateIso.split('-').map(Number)
    const cutoffIndex = refYear * 12 + (refMonth - 1)
    const fixture = await createSyntheticStockFixture(workDir, isoDaysAgo(referenceDateIso, 15))

    // Dez meses de planilha em doze meses seguidos, com dois buracos e um prejuízo.
    const gaps = new Set([cutoffIndex - 9, cutoffIndex - 4])
    const negative = cutoffIndex - 6
    const history = []
    for (let offset = 12; offset >= 1; offset -= 1) {
      const index = cutoffIndex - offset
      if (gaps.has(index)) continue
      const step = history.length
      history.push(index === negative
        ? { index, revenue: 90_000, cost: 130_000 }
        : { index, revenue: 150_000 + step * 12_500, cost: 90_000 + step * 4_000 })
    }
    check(history.length === 10, `Esperava 10 meses de histórico, tenho ${history.length}`)
    const legacyAtCutoff = { index: cutoffIndex, revenue: 80_000, cost: 50_000 }
    history.push(legacyAtCutoff)

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`
    const password = `SenhaLucroE2E!${suffix}`
    const email = `lucro-a-${suffix}@exemplo.invalid`
    const companyName = `Lucro mensal ${suffix}`
    const owner = await provisionOwner({ supabaseUrl, serviceRoleKey, email, password, companyName, timezone: 'America/Sao_Paulo' })
    const companyId = owner.company.id
    const batch = await createLegacyBatch(pgClient, companyId, owner.userId)
    for (const [i, entry] of history.entries()) {
      await seedHistoryMonth(pgClient, {
        companyId, ownerId: owner.userId, batch, year: Math.floor(entry.index / 12), month: (entry.index % 12) + 1,
        rowNumber: i + 1, revenue: entry.revenue, cost: entry.cost,
      })
    }

    viteProc = spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'], {
      cwd: REPO_DIR,
      env: { ...process.env, VITE_SUPABASE_URL: supabaseUrl, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitForUrl(`http://127.0.0.1:${APP_PORT}/`)
    chromeProc = spawn(chromeBin, [
      '--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${join(workDir, 'chrome-profile')}`, '--window-size=1440,900', `http://127.0.0.1:${APP_PORT}/`,
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    const targets = await (await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/list`, 60_000)).json()
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    check(pageTarget, 'Alvo CDP page não encontrado')
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })
    const cdp = new CdpClient(ws)
    for (const domain of ['Page', 'Runtime', 'DOM', 'Log', 'Network']) await cdp.send(`${domain}.enable`)
    const reconciledCalls = []
    cdp.on('Network.requestWillBeSent', async (params) => {
      if (!RECONCILED_RPC.test(params.request?.url ?? '') || params.request.method !== 'POST') return
      let body = params.request.postData
      if (!body && params.request.hasPostData) body = (await cdp.send('Network.getRequestPostData', { requestId: params.requestId })).postData
      reconciledCalls.push(JSON.parse(body ?? '{}'))
    })
    let blockReconciled = false
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*query_bi04_reconciled_months*', requestStage: 'Request' }] })
    cdp.on('Fetch.requestPaused', async (params) => {
      if (blockReconciled) await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionRefused' })
      else await cdp.send('Fetch.continueRequest', { requestId: params.requestId })
    })
    await setViewport(cdp, 1440, 900, false)

    // 1. Antes da abertura confirmada: o gráfico atual fica, com aviso curto e "Tentar novamente".
    await login(cdp, email, password, companyName)
    await waitForText(cdp, 'Para hoje')
    await waitForCondition(cdp, `Array.from(document.querySelectorAll('h2')).some((h) => h.textContent.trim() === 'Lucro por mês')`, 'cartão Lucro por mês')
    await waitForText(cdp, 'confirme a abertura em Importação')
    const noOpening = await readCard(cdp)
    check(noOpening.retry && noOpening.rows.length === 0, `Sem abertura, o cartão devia avisar: ${JSON.stringify(noOpening)}`)
    check(reconciledCalls.length <= 1, `Leituras do consolidado antes da abertura: ${reconciledCalls.length}`)

    // 2. Confirma a abertura pelo fluxo real da Importação.
    await fillOpeningFormAndReview(cdp, fixture.csvPath, referenceDateIso, 'Conferência E2E Lucro mensal', '2.500,00', {})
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
    check(ackFocused, 'Checkbox de ciência não encontrado')
    await pressKey(cdp, ' ', 'Space', 32, ' ')
    await clickButton(cdp, 'Confirmar abertura', 'main', true)
    await waitForText(cdp, 'Recibo da abertura confirmada', 40_000)

    // 3. Uma venda do app depois do corte: RTX 4070 vendida por R$ 3.490,00 (custo R$ 2.800,00).
    const authClient = createClient(supabaseUrl, publishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
    const signedIn = await authClient.auth.signInWithPassword({ email, password })
    check(!signedIn.error, `Falha ao autenticar: ${signedIn.error?.message}`)
    const item = (await pgClient.query(
      `select id, version from public.inventory_items where company_id = $1 and title = 'RTX 4070 Confirm E2E' limit 1`, [companyId])).rows[0]
    check(item, 'Item da abertura não encontrado')
    const sale = await authClient.rpc('confirm_sale', {
      p_company_id: companyId, p_idempotency_key: `lucro-sale-${suffix}`, p_origin_kind: 'direct', p_delivery_date: todayIso,
      p_items: [{ item_id: item.id, expected_version: item.version, gross_amount_cents: 349_000, discount_amount_cents: null, fee_amount_cents: null, seller_freight_amount_cents: null }],
      p_discount_amount_cents: 0, p_fee_amount_cents: 0, p_fee_counterparty_name: null, p_fee_due_date: null,
      p_seller_freight_amount_cents: 0, p_seller_freight_counterparty_name: null, p_seller_freight_due_date: null,
      p_customer_name: 'Cliente Sintético Lucro', p_customer_contact: null, p_sales_channel: null, p_sales_channel_note: null, p_notes: null,
      p_reservation_id: null, p_expected_reservation_version: null, p_expected_net_deposit_cents: null, p_installments: null,
      p_initial_receipt: { gross_amount_cents: 349_000, effective_date: todayIso, withheld_fee_cents: 0, withheld_freight_cents: 0, payment_method: 'pix', installment_sequence: null, notes: null },
      p_initial_charge_settlements: null,
    })
    check(!sale.error, `Falha ao semear a venda do app: ${sale.error?.message}`)

    // 4. Início, desktop: todos os meses, valores legíveis, total, topo igual à barra.
    const callsBeforeHome = reconciledCalls.length
    await openHome(cdp)
    await waitForCondition(cdp, `Array.from(document.querySelectorAll('h2')).some((h) => h.textContent.trim() === 'Lucro por mês') && document.querySelectorAll('tbody tr').length > 3`, 'tabela de lucro por mês')
    await sleepSettled()
    check(reconciledCalls.length === callsBeforeHome + 1, `Esperava 1 leitura do consolidado ao abrir o Início, houve ${reconciledCalls.length - callsBeforeHome}`)
    const first = reconciledCalls[callsBeforeHome]
    check(first.p_company_id === companyId && first.p_to_month === `${currentKey}-01`, `Leitura com escopo inesperado: ${JSON.stringify(first)}`)

    const profitOf = (entry) => entry.revenue - entry.cost
    const expectedKeys = []
    for (let index = cutoffIndex - 12; monthKey(index) <= currentKey; index += 1) expectedKeys.push(monthKey(index))
    const saleRevenue = 349_000
    const saleCost = 280_000
    const saleProfit = saleRevenue - saleCost
    const sameMonth = cutoffKey === currentKey
    const currentRevenue = saleRevenue + (sameMonth ? legacyAtCutoff.revenue : 0)
    const currentCost = saleCost + (sameMonth ? legacyAtCutoff.cost : 0)
    const currentProfit = currentRevenue - currentCost
    const expectedTotal = history.reduce((sum, entry) => sum + profitOf(entry), 0) + saleProfit
    const expectedRevenue = history.reduce((sum, entry) => sum + entry.revenue, 0) + saleRevenue
    const expectedCost = history.reduce((sum, entry) => sum + entry.cost, 0) + saleCost

    await shot(cdp, 'lucro-mensal-1440-inicio.png')
    await shot(cdp, 'lucro-mensal-1440-cartao.png', { selector: true })
    const card = await readCard(cdp)
    check(card.chart.months.join() === expectedKeys.join(), `Meses do gráfico: ${card.chart.months.join()} esperado ${expectedKeys.join()}`)
    check(/R\$/.test(card.chart.text), 'Gráfico sem valores em R$ visíveis')
    check(card.toggle === `Ver todos os ${expectedKeys.length} meses`, `Botão de ver todos: ${card.toggle}`)
    check(card.rows.length === 12, `Lista devia abrir com 12 meses, abriu com ${card.rows.length}`)
    await clickButton(cdp, `Ver todos os ${expectedKeys.length} meses`, 'main', true)
    await sleepSettled(300)
    const all = await readCard(cdp)
    check(all.rows.length === expectedKeys.length, `Lista completa: ${all.rows.length}`)
    const byMonth = new Map(all.rows.map((row) => [row.month, row]))
    for (const entry of history) {
      const key = monthKey(entry.index)
      const row = byMonth.get(monthLabelLong(key))
      check(row, `Sem linha de ${key}`)
      const revenue = entry.revenue + (key === currentKey ? saleRevenue : 0)
      const cost = entry.cost + (key === currentKey ? saleCost : 0)
      check(row.sold === brl(revenue) && row.cost === brl(cost) && row.profit === brl(revenue - cost),
        `Valores de ${key}: ${JSON.stringify(row)} esperado ${brl(revenue)} / ${brl(cost)} / ${brl(revenue - cost)}`)
    }
    check(byMonth.get(monthLabelLong(monthKey(negative))).profit.startsWith('-R$'), 'Prejuízo sem sinal')
    for (const gap of gaps) {
      const row = byMonth.get(monthLabelLong(monthKey(gap)))
      check(row.notes.includes('Sem registro') && row.sold === '—' && row.profit === '—', `Mês vazio virou outra coisa: ${JSON.stringify(row)}`)
    }
    const current = byMonth.get(monthLabelLong(currentKey))
    check(byMonth.get(monthLabelLong(cutoffKey)).notes.includes('Soma a planilha e o app'), 'Mês do corte sem indicação de transição')
    check(current.notes.includes('Em andamento') && current.notes.includes('Soma a planilha e o app') === sameMonth &&
      current.profit === brl(currentProfit) && current.sold === brl(currentRevenue) && current.cost === brl(currentCost),
      `Mês atual: ${JSON.stringify(current)}`)
    const totalText = all.total ?? ''
    const recordedMonths = history.length + (sameMonth ? 0 : 1)
    check(totalText.includes(`Total em ${recordedMonths} meses`) && totalText.includes(brl(expectedTotal)) && totalText.includes(brl(expectedRevenue)) && totalText.includes(brl(expectedCost)) && totalText.includes('2 meses sem registro'),
      `Total: ${totalText} esperado ${brl(expectedTotal)}`)
    const indicator = await readIndicator(cdp)
    check(indicator?.includes(brl(currentProfit)), `Lucro do mês no topo: ${indicator} esperado ${brl(currentProfit)}`)
    check(await cdp.eval(`!Array.from(document.querySelectorAll('h2')).some((h) => h.textContent.trim() === 'Lucro realizado por mês')`), 'O gráfico antigo continua na tela')
    const noticeShown = () => cdp.eval(`(document.body.innerText || '').includes('é o mês de transição')`)
    check(!(await noticeShown()), 'O aviso da transição devia sumir quando o topo usa o valor somado')
    const appOnly = await cdp.eval(`Array.from(document.querySelectorAll('#hm-dash-analyses p')).filter((p) => p.textContent.trim() === 'Só vendas lançadas no app, sem as planilhas.').length`)
    check(appOnly === 2, `Esperava o texto "só app" duas vezes em Ver análises, achei ${appOnly}`)
    const desktop = await assertLayout(cdp, 'Início 1440', false)
    await shot(cdp, 'lucro-mensal-1440-cartao-todos.png', { selector: true })

    // 5. Falha de leitura: o resto do Início segue, o gráfico atual volta, "Tentar novamente" recupera.
    blockReconciled = true
    cdp.allowSimulatedNetworkErrors = true
    const callsBeforeRefresh = reconciledCalls.length
    await clickButton(cdp, 'Atualizar', 'main', true)
    await waitForText(cdp, 'Não foi possível ler o lucro de todos os meses')
    const failed = await readCard(cdp)
    check(failed.retry, 'Sem "Tentar novamente" depois da falha')
    check(await noticeShown(), 'Com a leitura falha, o topo lê só o app e o aviso da transição devia voltar')
    check(await cdp.eval(`!Array.from(document.querySelectorAll('#hm-dash-analyses p')).some((p) => p.textContent.includes('Só vendas lançadas no app'))`), 'O texto "só app" não vale sem o cartão novo')
    check(await cdp.eval(`Array.from(document.querySelectorAll('h2')).some((h) => h.textContent.trim() === 'Para hoje')`), 'A falha derrubou o resto do Início')
    check(reconciledCalls.length === callsBeforeRefresh + 1, 'Atualizar devia fazer uma única leitura')
    await shot(cdp, 'lucro-mensal-1440-erro.png', { selector: true })
    blockReconciled = false
    await clickButton(cdp, 'Tentar novamente', 'main', true)
    await waitForCondition(cdp, `document.querySelectorAll('tbody tr').length > 3`, 'tabela depois de tentar de novo')
    cdp.allowSimulatedNetworkErrors = false
    check(reconciledCalls.length === callsBeforeRefresh + 2, 'Tentar de novo devia fazer uma única leitura')
    check(!(await noticeShown()), 'Depois de recuperar, o aviso da transição devia sumir de novo')

    // 6. Celular de 390 px, com a página aberta já nessa largura.
    await setViewport(cdp, 390, 844, true)
    const loaded = new Promise((res) => {
      const off = cdp.on('Page.loadEventFired', () => { off(); res() })
    })
    await cdp.send('Page.reload', { ignoreCache: false })
    await loaded
    await waitForText(cdp, 'Para hoje')
    await waitForCondition(cdp, `document.querySelectorAll('tbody tr').length > 3`, 'tabela no celular')
    await sleepSettled(500)
    const mobile = await readCard(cdp)
    check(mobile.rows.length === 12 && mobile.toggle === `Ver todos os ${expectedKeys.length} meses`, `Lista no celular: ${mobile.rows.length} / ${mobile.toggle}`)
    check(mobile.chart.scrollWidth > mobile.chart.clientWidth, 'No celular o gráfico devia rolar dentro do cartão')
    const atEnd = await cdp.eval(`(() => {
      const chart = document.querySelector('[role="group"][aria-label^="Gráfico do lucro por mês"]');
      return chart.scrollLeft + chart.clientWidth >= chart.scrollWidth - 2;
    })()`)
    check(atEnd, 'O gráfico devia abrir mostrando os meses mais recentes')
    const compact = await cdp.eval(`(() => {
      const table = document.querySelector('table[aria-label^="Lucro por mês"]');
      const rows = Array.from(table.querySelectorAll('tbody tr'));
      const box = (el) => el.getBoundingClientRect();
      const measure = (tr) => {
        const name = tr.querySelector('.hm-profit-name');
        const lucro = tr.querySelector('td.hm-profit-lucro');
        const sold = tr.querySelector('td.hm-profit-sold');
        const cost = tr.querySelector('td.hm-profit-cost');
        return {
          month: name.textContent.trim(), height: Math.round(box(tr).height), kind: tr.dataset.kind,
          nameTop: Math.round(box(name).top), nameLeft: Math.round(box(name).left),
          profitTop: lucro.offsetParent ? Math.round(box(lucro).top) : null, profitRight: lucro.offsetParent ? Math.round(box(lucro).right) : null,
          profitWeight: Number(getComputedStyle(lucro).fontWeight),
          soldTop: sold.offsetParent ? Math.round(box(sold).top) : null, costTop: cost.offsetParent ? Math.round(box(cost).top) : null,
          soldLabel: getComputedStyle(sold, '::before').content, costLabel: getComputedStyle(cost, '::before').content,
          rowRight: Math.round(box(tr).right),
        };
      };
      return { rows: rows.map(measure), listHeight: Math.round(box(table).height) };
    })()`)
    const currentLabel = monthLabelLong(currentKey)
    const cutoffLabel = monthLabelLong(cutoffKey)
    const recordedRow = compact.rows.find((row) => row.kind === 'recorded' && row.month !== currentLabel && row.month !== cutoffLabel)
    const currentRow = compact.rows.find((row) => row.month === currentLabel)
    const cutoffRow = compact.rows.find((row) => row.month === cutoffLabel)
    const emptyRow = compact.rows.find((row) => row.kind === 'empty')
    check(recordedRow && emptyRow, 'Sem linha de mês com valor e linha de mês vazio no celular')
    check(recordedRow.height <= 72, `Linha de mês alta demais: ${JSON.stringify(recordedRow)}`)
    check(currentRow && currentRow.height <= 96, `Linha do mês atual (com notas) alta demais: ${JSON.stringify(currentRow)}`)
    check(cutoffRow && cutoffRow.height <= 96, `Linha do mês do corte (com notas) alta demais: ${JSON.stringify(cutoffRow)}`)
    check(Math.abs(recordedRow.nameTop - recordedRow.profitTop) <= 8 && recordedRow.profitRight > 300 && recordedRow.profitRight <= recordedRow.rowRight,
      `Mês e lucro devem ficar na mesma linha, lucro à direita: ${JSON.stringify(recordedRow)}`)
    check(recordedRow.profitWeight >= 700, `Lucro devia estar em negrito: ${recordedRow.profitWeight}`)
    check(recordedRow.soldTop !== null && recordedRow.soldTop === recordedRow.costTop && recordedRow.soldTop > recordedRow.nameTop,
      `Vendido e custo devem dividir a segunda linha: ${JSON.stringify(recordedRow)}`)
    check(recordedRow.soldLabel.includes('Vendido') && recordedRow.costLabel.includes('Custo'), `Rótulos da segunda linha: ${recordedRow.soldLabel} ${recordedRow.costLabel}`)
    check(emptyRow.height <= 44 && emptyRow.soldTop === null && emptyRow.profitTop === null, `Mês sem registro devia ocupar uma linha: ${JSON.stringify(emptyRow)}`)
    check(compact.listHeight <= 12 * 78, `Lista de 12 meses alta demais no celular: ${compact.listHeight}px`)
    const phone = await assertLayout(cdp, 'Início 390', true)
    check(phone.scrollWidth <= 390, `A página estourou em 390 px: ${phone.scrollWidth}`)
    await shot(cdp, 'lucro-mensal-390-inicio.png')
    await shot(cdp, 'lucro-mensal-390-cartao.png', { selector: true })
    await clickButton(cdp, `Ver todos os ${expectedKeys.length} meses`, 'main', true)
    await sleepSettled(300)
    const overflowing = await cdp.eval(`(() => {
      const heading = Array.from(document.querySelectorAll('h2')).find((h) => h.textContent.trim() === 'Lucro por mês');
      const card = heading.closest('section');
      const box = card.getBoundingClientRect();
      return Array.from(card.querySelectorAll('td, th, h2, p, dd, dt, button')).filter((el) => el.getBoundingClientRect().right > box.right + 1).map((el) => el.tagName + ':' + (el.textContent || '').slice(0, 30));
    })()`)
    check(overflowing.length === 0, `Elementos para fora do cartão em 390 px: ${overflowing.join(' | ')}`)
    await shot(cdp, 'lucro-mensal-390-cartao-todos.png', { selector: true })
    await setViewport(cdp, 1440, 900, false)

    check(cdp.errors.length === 0, `Erros no navegador: ${cdp.errors.join(' | ')}`)
    console.log(JSON.stringify({
      ok: true, months: expectedKeys.length, history: history.length, total: brl(expectedTotal), currentMonth: current,
      desktopScrollWidth: desktop.scrollWidth, phoneScrollWidth: phone.scrollWidth, chartScroll: [mobile.chart.scrollWidth, mobile.chart.clientWidth],
      mobileList: { rowHeight: recordedRow.height, emptyRowHeight: emptyRow.height, listHeight: compact.listHeight },
      reconciledCalls: reconciledCalls.length, shots: SHOTS_DIR || null,
    }, null, 2))
  } finally {
    try { ws?.close() } catch { /* ignore */ }
    try { chromeProc?.kill('SIGKILL') } catch { /* ignore */ }
    try { viteProc?.kill('SIGKILL') } catch { /* ignore */ }
    await pgClient.end().catch(() => {})
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function sleepSettled(ms = 800) {
  await sleep(ms)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
