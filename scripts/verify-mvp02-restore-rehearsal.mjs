#!/usr/bin/env node
/**
 * MVP-02 / CA-19 (parte Postgres): ensaio de backup e restauração com dados sintéticos.
 *
 * O script cria os próprios recursos, usa-os e remove-os pelo id do projeto:
 *   - origem : Supabase local descartável (`supabase start`, projeto `hm-mvp02-<run>`), com as migrations do repo;
 *   - destino: outro servidor Postgres, outro contêiner da mesma imagem (`hm-mvp02-dest-<run>`), sem schemas do app;
 *   - cópia  : `pg_dump`/`pg_restore` da própria imagem, executados dentro dos contêineres.
 *
 * Não lê DATABASE_URL, SUPABASE_URL nem chaves do ambiente: não há como apontá-lo para outra instância.
 * Nada vai ao Git ou ao log além de códigos e contagens: o dump fica num diretório temporário apagado no fim.
 *
 * Uso: node scripts/verify-mvp02-restore-rehearsal.mjs      (exige Docker; sem argumentos)
 * Saída: linhas `OK <código>` / `FAIL <código>`; código de saída 0 só se tudo passar.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'
import { provisionOwner } from './provision-owner.mjs'

process.noDeprecation = true
const REPO_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SCHEMAS = ['public', 'internal']
const SCHEMA_LIST = SCHEMAS.map((name) => `'${name}'`).join(',')
const POSTGRES_IMAGE = 'public.ecr.aws/supabase/postgres:17.12.0.006'
/** Portas de instâncias conhecidas (padrão do Supabase local e do Postgres): nunca são alvo. */
export const WELL_KNOWN_PORTS = new Set([5432, 54320, 54321, 54322, 54323, 54324, 54327, 54329, 54421, 54422, 54522])

const results = []
function check(code, ok, detail = '') {
  results.push({ code, ok })
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${code}${detail ? ` — ${detail}` : ''}`)
  return ok
}

/** Retira do texto qualquer linha que possa carregar credencial. */
export function scrub(text) {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/(key|secret|password|token|jwt|postgres(ql)?:\/\/)/i.test(line))
    .join('\n')
}

export function run(command, args, options = {}) {
  const needsShell = process.platform === 'win32' && command === 'npx'
  return spawnSync(command, args, { encoding: 'utf8', shell: needsShell, maxBuffer: 64 * 1024 * 1024, ...options })
}

export function docker(args) {
  return run('docker', args)
}

export async function freePorts(count) {
  const servers = []
  const ports = []
  for (let i = 0; i < count; i += 1) {
    const server = net.createServer()
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    ports.push(server.address().port)
    servers.push(server)
  }
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))))
  return ports
}

// ---------------------------------------------------------------------------
// Recusa de fonte ou destino que não sejam os recursos efêmeros desta execução
// ---------------------------------------------------------------------------

export function inspectContainer(name) {
  const res = docker(['inspect', name])
  if (res.status !== 0) return null
  const info = JSON.parse(res.stdout)[0]
  const published = Object.values(info.NetworkSettings?.Ports ?? {})
    .flat()
    .filter(Boolean)
    .map((binding) => ({ host: binding.HostIp, port: Number(binding.HostPort) }))
  return { labels: info.Config?.Labels ?? {}, published }
}

/** Lança `Error` com código `NAO_EFEMERO_*` quando o alvo não é, comprovadamente, recurso próprio desta execução. */
export function assertEphemeralPostgres(role, target, own, inspect = inspectContainer) {
  const refuse = (code, why) => {
    throw Object.assign(new Error(`${role}: ${why}`), { code })
  }
  const { host, port, container } = target
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) refuse('NAO_EFEMERO_HOST', 'só loopback é aceito')
  if (WELL_KNOWN_PORTS.has(port)) refuse('NAO_EFEMERO_PORTA_PADRAO', 'porta de instância conhecida')
  if (port !== own.ports[role]) refuse('NAO_EFEMERO_PORTA_DESCONHECIDA', 'porta não alocada por esta execução')
  const expectedName = role === 'origem' ? `supabase_db_${own.projectId}` : `hm-mvp02-dest-${own.runId}`
  if (container !== expectedName) refuse('NAO_EFEMERO_CONTEINER', 'contêiner não é o desta execução')
  const info = inspect(container)
  if (!info) refuse('NAO_EFEMERO_INEXISTENTE', 'contêiner não encontrado')
  const labelOk =
    role === 'origem'
      ? info.labels['com.supabase.cli.project'] === own.projectId
      : info.labels['hm.mvp02.run'] === own.runId
  if (!labelOk) refuse('NAO_EFEMERO_SEM_ROTULO', 'contêiner sem o rótulo desta execução')
  if (!info.published.some((binding) => binding.port === port)) refuse('NAO_EFEMERO_PORTA_NAO_PUBLICADA', 'porta não publicada pelo contêiner')
}

function refusalSelfTest(own) {
  const noContainer = () => null
  const wrongLabel = () => ({ labels: {}, published: [{ host: '127.0.0.1', port: own.ports.origem }] })
  const good = { host: '127.0.0.1', port: own.ports.origem, container: `supabase_db_${own.projectId}` }
  const cases = [
    ['NAO_EFEMERO_HOST', { ...good, host: 'db.exemplo.invalid' }, noContainer],
    ['NAO_EFEMERO_PORTA_PADRAO', { ...good, port: 54322 }, noContainer],
    ['NAO_EFEMERO_PORTA_PADRAO', { ...good, port: 5432 }, noContainer],
    ['NAO_EFEMERO_PORTA_DESCONHECIDA', { ...good, port: own.ports.origem + 1 }, noContainer],
    ['NAO_EFEMERO_CONTEINER', { ...good, container: 'supabase_db_hardware-manager' }, noContainer],
    ['NAO_EFEMERO_INEXISTENTE', good, noContainer],
    ['NAO_EFEMERO_SEM_ROTULO', good, wrongLabel],
  ]
  let allRefused = true
  for (const [expected, target, inspect] of cases) {
    try {
      assertEphemeralPostgres('origem', target, own, inspect)
      allRefused = false
    } catch (error) {
      if (error.code !== expected) allRefused = false
    }
  }
  const destBad = { host: '127.0.0.1', port: own.ports.destino, container: 'supabase_db_hardware-manager' }
  try {
    assertEphemeralPostgres('destino', destBad, own, noContainer)
    allRefused = false
  } catch (error) {
    if (error.code !== 'NAO_EFEMERO_CONTEINER') allRefused = false
  }
  check('RECUSA-NAO-EFEMERO', allRefused, `${cases.length + 1} alvos inválidos recusados com código próprio`)
}

// ---------------------------------------------------------------------------
// Recursos próprios: Supabase efêmero (origem) e Postgres separado (destino)
// ---------------------------------------------------------------------------

export async function writeSourceProject(workdir, projectId, ports) {
  const config = (await readFile(join(REPO_DIR, 'supabase', 'config.jsonc'), 'utf8')).replace(/\r\n/g, '\n')
  const portLine = /^(\s*"(?:port|shadow_port|inspector_port)":\s*)\d+/gm
  const matches = config.match(portLine) ?? []
  if (matches.length !== ports.length) throw new Error(`config.jsonc mudou: esperadas ${ports.length} portas, achadas ${matches.length}.`)
  let index = 0
  const patched = config
    .replace(portLine, (_all, prefix) => `${prefix}${ports[index++]}`)
    .replace(/"project_id":\s*"[^"]*"/, `"project_id": "${projectId}"`)
  await mkdir(join(workdir, 'supabase'), { recursive: true })
  await writeFile(join(workdir, 'supabase', 'config.jsonc'), patched, 'utf8')
  await cp(join(REPO_DIR, 'supabase', 'migrations'), join(workdir, 'supabase', 'migrations'), { recursive: true })
}

export function parseEnv(text) {
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim())
    if (match) out[match[1]] = match[2]
  }
  return out
}

export function pipeDump(container, args, file) {
  return new Promise((done, fail) => {
    const child = spawn('docker', ['exec', container, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = createWriteStream(file)
    let stderr = ''
    child.stdout.pipe(out)
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => (status === 0 ? done() : fail(new Error(`pg_dump saiu com ${status}: ${scrub(stderr)}`))))
  })
}

export function pipeRestore(container, args, file) {
  return new Promise((done, fail) => {
    const child = spawn('docker', ['exec', '-i', container, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.resume()
    child.on('close', (status) => (status === 0 ? done() : fail(new Error(`pg_restore saiu com ${status}: ${scrub(stderr)}`))))
    createReadStream(file).pipe(child.stdin)
  })
}

// ---------------------------------------------------------------------------
// Semeadura sintética pelas RPCs reais (mesmo padrão dos scripts verify-*-e2e)
// ---------------------------------------------------------------------------

function rpcData(res, label) {
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  const row = Array.isArray(res.data) ? res.data[0] : res.data
  return row?.response_payload ?? row
}

export function isoDay(base, delta) {
  const [y, m, d] = base.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10)
}

export async function seedCompany({ client, sourcePg, companyId, runId, key, today, allocated, listed, expenseCents, partial }) {
  const acquisition = rpcData(
    await client.rpc('create_acquisition_with_items', {
      p_company_id: companyId,
      p_idempotency_key: `mvp02-acq-${key}-${runId}`,
      p_acquisition_type: 'single_item',
      p_title: `Compra sintética ${key}`,
      p_competence_date: isoDay(today, -10),
      p_contracted_amount_cents: allocated,
      p_allocation_mode: 'manual',
      p_notes: null,
      p_items: [{ category: 'GPU', title: `Placa sintética ${key}`, condition: 'used', allocated_cost_cents: allocated, listed_price_cents: listed }],
    }),
    `aquisição ${key}`,
  )
  const itemId = acquisition.items[0].id
  rpcData(
    await client.rpc('record_inventory_item_technical_event', {
      p_company_id: companyId,
      p_idempotency_key: `mvp02-tech-${key}-${runId}`,
      p_item_id: itemId,
      p_expected_version: 1,
      p_record_kind: 'inspection',
      p_business_date: isoDay(today, -9),
      p_summary: `Triagem ${key}`,
      p_target_status: 'available',
      p_direct_cost_cents: null,
      p_cost_description: null,
    }),
    `triagem ${key}`,
  )
  const version = (await sourcePg.query('select version from public.inventory_items where id = $1', [itemId])).rows[0].version
  rpcData(
    await client.rpc('confirm_sale', {
      p_company_id: companyId,
      p_idempotency_key: `mvp02-sale-${key}-${runId}`,
      p_origin_kind: 'direct',
      p_delivery_date: isoDay(today, -5),
      p_items: [{ item_id: itemId, expected_version: version, gross_amount_cents: listed, discount_amount_cents: null, fee_amount_cents: null, seller_freight_amount_cents: null }],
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
      p_initial_receipt: { gross_amount_cents: listed, effective_date: isoDay(today, -5), withheld_fee_cents: 0, withheld_freight_cents: 0, payment_method: 'pix', installment_sequence: null, notes: null },
      p_initial_charge_settlements: null,
    }),
    `venda ${key}`,
  )
  const expense = async (label, amount, paid) =>
    rpcData(
      await client.rpc('create_financial_obligation', {
        p_company_id: companyId,
        p_idempotency_key: `mvp02-exp-${label}-${key}-${runId}`,
        p_obligation_origin: 'general_expense',
        p_description: `Despesa sintética ${label} ${key}`,
        p_competence_date: isoDay(today, -3),
        p_original_amount_cents: amount,
        p_due_date: null,
        p_origin_acquisition_id: null,
        p_origin_cost_entry_id: null,
        p_counterparty_name: 'Fornecedor sintético',
        p_notes: null,
        p_initial_payment_cents: paid,
        p_initial_payment_date: isoDay(today, -3),
        p_payment_method: 'pix',
      }),
      `despesa ${label} ${key}`,
    )
  await expense('integral', expenseCents, expenseCents)
  if (partial) await expense('parcial', partial.total, partial.paid)
}

// ---------------------------------------------------------------------------
// Consultas de verificação (as mesmas na origem e no destino)
// ---------------------------------------------------------------------------

const STRUCTURE_SQL = `
with items as (
  select 'relacao' k, format('%s.%s|%s|rls=%s|force=%s|dono=%s|acl=%s', n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner), coalesce(c.relacl, acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))::text) v
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in (${SCHEMA_LIST}) and c.relkind in ('r','p','v','m','S','f')
  union all
  select 'coluna', format('%s.%s|%s|%s|%s|%s|%s', n.nspname, c.relname, row_number() over (partition by c.oid order by a.attnum), a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin, d.adrelid), ''))
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where n.nspname in (${SCHEMA_LIST}) and c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped
  union all
  select 'restricao', format('%s.%s|%s|%s|validada=%s|diferivel=%s', n.nspname, c.relname, k.conname, case when k.contype = 'c' then regexp_replace(pg_get_constraintdef(k.oid), '[()]', '', 'g') else pg_get_constraintdef(k.oid) end, k.convalidated, k.condeferrable)
    from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in (${SCHEMA_LIST})
  union all
  select 'indice', indexdef from pg_indexes where schemaname in (${SCHEMA_LIST})
  union all
  select 'gatilho', format('%s|%s', pg_get_triggerdef(t.oid), t.tgenabled)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where not t.tgisinternal and n.nspname in (${SCHEMA_LIST})
  union all
  select 'politica', format('%s.%s|%s|%s|%s|%s|%s|%s', schemaname, tablename, policyname, permissive, roles, cmd, coalesce(qual, ''), coalesce(with_check, ''))
    from pg_policies where schemaname in (${SCHEMA_LIST})
  union all
  select 'funcao', format('%s|%s|secdef=%s|cfg=%s|dono=%s|acl=%s', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, coalesce(p.proconfig::text, ''), pg_get_userbyid(p.proowner), coalesce(p.proacl, acldefault('f'::"char", p.proowner))::text)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in (${SCHEMA_LIST})
  union all
  select 'tipo', format('%s.%s|%s', n.nspname, t.typname, t.typtype)
    from pg_type t join pg_namespace n on n.oid = t.typnamespace
   where n.nspname in (${SCHEMA_LIST}) and t.typtype in ('e','d')
)
select k, count(*)::int as n, md5(coalesce(string_agg(v, E'\\n' order by v), '')) as h, array_agg(v order by v) as itens from items group by k order by k`

const q = (identifier) => `"${String(identifier).replace(/"/g, '""')}"`

async function tablesOf(client) {
  const res = await client.query(
    `select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in (${SCHEMA_LIST}) and c.relkind in ('r','p') order by 1, 2`,
  )
  return res.rows
}

async function snapshot(client, tables) {
  await client.query("set timezone = 'UTC'")
  const structureRows = (await client.query(STRUCTURE_SQL)).rows
  const structure = Object.fromEntries(structureRows.map((row) => [row.k, `${row.n}:${row.h}`]))
  const structureItems = Object.fromEntries(structureRows.map((row) => [row.k, row.itens]))
  const rows = {}
  for (const { schema, name } of tables) {
    const res = await client.query(
      `select count(*)::text as n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h from ${q(schema)}.${q(name)} t`,
    )
    rows[`${schema}.${name}`] = `${res.rows[0].n}:${res.rows[0].h}`
  }
  const centColumns = (
    await client.query(
      `select c.table_schema as s, c.table_name as t, c.column_name as col
         from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
        where c.table_schema in (${SCHEMA_LIST}) and t.table_type = 'BASE TABLE'
          and c.column_name ~ 'cents' and c.data_type in ('bigint', 'integer', 'numeric') order by 1, 2, 3`,
    )
  ).rows
  const cents = {}
  for (const { s, t, col } of centColumns) {
    const res = await client.query(`select count(${q(col)})::text as n, coalesce(sum(${q(col)}), 0)::text as total from ${q(s)}.${q(t)}`)
    cents[`${s}.${t}.${col}`] = `${res.rows[0].n}:${res.rows[0].total}`
  }
  const sequences = Object.fromEntries(
    (await client.query(`select schemaname || '.' || sequencename as n, coalesce(last_value, 0)::text as v from pg_sequences where schemaname in (${SCHEMA_LIST})`)).rows.map((row) => [row.n, row.v]),
  )
  return { structure, structureItems, rows, cents, sequences }
}

function diff(left, right) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  return [...keys].filter((key) => left[key] !== right[key])
}

/** Referências órfãs: toda FK de `public`/`internal` (inclusive para `auth.users`) sem linha pai. */
async function orphanForeignKeys(client) {
  const fks = (
    await client.query(
      `select k.conname, k.conrelid::regclass::text as child, k.confrelid::regclass::text as parent,
              (select array_agg(a.attname::text order by u.ord) from unnest(k.conkey) with ordinality u(att, ord) join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.att) as child_cols,
              (select array_agg(a.attname::text order by u.ord) from unnest(k.confkey) with ordinality u(att, ord) join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.att) as parent_cols
         from pg_constraint k join pg_namespace n on n.oid = k.connamespace
        where k.contype = 'f' and n.nspname in (${SCHEMA_LIST}) order by 1`,
    )
  ).rows
  const orphans = []
  for (const fk of fks) {
    const present = fk.child_cols.map((col) => `c.${q(col)} is not null`).join(' and ')
    const joined = fk.child_cols.map((col, i) => `p.${q(fk.parent_cols[i])} = c.${q(col)}`).join(' and ')
    const res = await client.query(`select count(*)::int as n from ${fk.child} c where ${present} and not exists (select 1 from ${fk.parent} p where ${joined})`)
    if (res.rows[0].n > 0) orphans.push(`${fk.conname}:${res.rows[0].n}`)
  }
  return { total: fks.length, orphans }
}

async function asUser(client, userId, work) {
  await client.query('begin')
  try {
    await client.query('set local role authenticated')
    // As duas formas de contexto de JWT: auth.uid() lê uma ou outra conforme a versão do schema auth.
    await client.query("select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('request.jwt.claim.role', 'authenticated', true)", [JSON.stringify({ sub: userId, role: 'authenticated' }), userId])
    return await work()
  } finally {
    await client.query('rollback')
  }
}

async function tryQuery(client, sql, params = []) {
  await client.query('savepoint probe')
  try {
    const res = await client.query(sql, params)
    await client.query('release savepoint probe')
    return res
  } catch (error) {
    await client.query('rollback to savepoint probe')
    return { error: error.code ?? 'erro' }
  }
}

/** O que cada usuário enxerga por RLS: nas tabelas do app, linhas próprias, de outra empresa e total. */
async function visibility(client, rlsTables, userId, ownCompany, otherCompany) {
  return asUser(client, userId, async () => {
    const out = {}
    for (const { name, column } of rlsTables) {
      const read = async (where, params) => {
        const res = await tryQuery(client, `select count(*)::int as n from public.${q(name)} ${where}`, params)
        return res.error ?? res.rows[0].n
      }
      out[name] = {
        proprias: await read(`where ${q(column)} = $1`, [ownCompany]),
        outra: await read(`where ${q(column)} = $1`, [otherCompany]),
        total: await read('', []),
      }
    }
    const overview = await tryQuery(client, 'select public.query_company_financial_overview(p_company_id => $1::uuid) as r', [ownCompany])
    const foreign = await tryQuery(client, 'select public.query_company_financial_overview(p_company_id => $1::uuid) as r', [otherCompany])
    return { tabelas: out, resumoFinanceiro: overview.error ?? overview.rows[0].r, resumoDeOutraEmpresa: foreign.error ?? 'LEU' }
  })
}

export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}

/** A imagem sobe um servidor temporário só em socket e reinicia: só a conexão TCP prova que o definitivo está de pé. */
export async function connectWhenReady(config, attempts = 45) {
  for (let i = 0; i < attempts; i += 1) {
    const client = new pg.Client(config)
    client.on('error', () => {})
    try {
      await client.connect()
      await client.query('select 1')
      return client
    } catch {
      await client.end().catch(() => {})
      await new Promise((done) => setTimeout(done, 2000))
    }
  }
  throw new Error('Servidor Postgres não ficou pronto a tempo.')
}

// ---------------------------------------------------------------------------

async function main() {
  if (process.argv.length !== 2) {
    throw new Error('Uso: node scripts/verify-mvp02-restore-rehearsal.mjs')
  }
  if (docker(['info', '--format', '{{.ServerVersion}}']).status !== 0) {
    console.error('Docker indisponível: o ensaio exige Docker local. Nada foi criado.')
    process.exitCode = 2
    return
  }

  const runId = randomBytes(4).toString('hex')
  const projectId = `hm-mvp02-${runId}`
  const destName = `hm-mvp02-dest-${runId}`
  const before = new Set(docker(['ps', '-aq', '--no-trunc']).stdout.split(/\s+/).filter(Boolean))
  const [apiPort, dbPort, shadowPort, poolerPort, studioPort, smtpPort, analyticsPort, inspectorPort, destPort] = await freePorts(9)
  const own = { runId, projectId, ports: { origem: dbPort, destino: destPort } }
  const workdir = await mkdtemp(join(tmpdir(), `${projectId}-`))
  let sourcePg
  let destPg
  let created = { source: false, dest: false }

  try {
    check('INICIO', true, `projeto ${projectId}; nenhuma instância existente é lida ou alterada`)
    refusalSelfTest(own)

    // Ordem das portas = ordem em que aparecem em supabase/config.jsonc: api, db, shadow, pooler, studio, smtp, inspector, analytics.
    await writeSourceProject(workdir, projectId, [apiPort, dbPort, shadowPort, poolerPort, studioPort, smtpPort, inspectorPort, analyticsPort])
    created.source = true
    const start = run('npx', ['supabase', 'start', '--workdir', workdir, '--exclude', 'realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'])
    if (start.status !== 0) throw new Error(`supabase start falhou:\n${scrub(start.stdout + start.stderr).slice(-1500)}`)
    const env = parseEnv(run('npx', ['supabase', 'status', '--workdir', workdir, '-o', 'env']).stdout)
    const apiUrl = env.API_URL
    const databaseUrl = env.DB_URL
    const publishableKey = env.PUBLISHABLE_KEY || env.ANON_KEY
    const serviceRoleKey = env.SERVICE_ROLE_KEY
    if (!apiUrl || !databaseUrl || !publishableKey || !serviceRoleKey) throw new Error('Status do Supabase efêmero incompleto.')

    const sourceUrl = new URL(databaseUrl)
    assertEphemeralPostgres('origem', { host: sourceUrl.hostname, port: Number(sourceUrl.port), container: `supabase_db_${projectId}` }, own)
    const sourceApi = new URL(apiUrl)
    if (sourceApi.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(sourceApi.hostname) ||
        Number(sourceApi.port) !== apiPort || sourceApi.pathname !== '/' || sourceApi.username || sourceApi.password) {
      throw new Error('A API de origem não corresponde à porta local deste ensaio.')
    }
    check('ORIGEM-EFEMERA', true, `Supabase local recém-criado, porta própria`)

    const destPassword = randomBytes(18).toString('hex')
    const dockerRun = docker(['run', '-d', '--name', destName, '--label', `hm.mvp02.run=${runId}`, '-e', `POSTGRES_PASSWORD=${destPassword}`, '-p', `127.0.0.1:${destPort}:5432`, POSTGRES_IMAGE])
    if (dockerRun.status !== 0) throw new Error(`docker run falhou: ${scrub(dockerRun.stderr)}`)
    created.dest = true
    assertEphemeralPostgres('destino', { host: '127.0.0.1', port: destPort, container: destName }, own)
    destPg = await connectWhenReady({ host: '127.0.0.1', port: destPort, user: 'postgres', password: destPassword, database: 'postgres' })
    const destEmpty = await destPg.query("select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','internal')")
    if (!check('DESTINO-EFEMERO-VAZIO', destEmpty.rows[0].n === 0, 'outro servidor, mesma imagem, sem relações do app')) {
      throw new Error('Restauração cancelada antes de escrever no destino: há relações existentes.')
    }
    sourcePg = await connectWhenReady({ connectionString: databaseUrl })

    // --- Semeadura: duas empresas, A e B -----------------------------------
    const today = (await sourcePg.query("select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d")).rows[0].d
    const password = `Sintetica!${randomBytes(9).toString('hex')}`
    const companies = {}
    for (const key of ['a', 'b']) {
      const owner = await provisionOwner({ supabaseUrl: apiUrl, serviceRoleKey, email: `mvp02-${key}-${runId}@exemplo.invalid`, password, companyName: `Ensaio ${key.toUpperCase()} ${runId}`, timezone: 'America/Sao_Paulo' })
      const client = createClient(apiUrl, publishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
      const signIn = await client.auth.signInWithPassword({ email: owner.email, password })
      if (signIn.error) throw new Error(`Login sintético de ${key} falhou.`)
      companies[key] = { client, userId: owner.userId, companyId: owner.company.id }
    }
    // Valores com centavos "quebrados" em B, para denunciar arredondamento.
    await seedCompany({ ...companies.a, sourcePg, runId, key: 'a', today, allocated: 100_000, listed: 150_000, expenseCents: 30_000, partial: { total: 20_000, paid: 5_000 } })
    await seedCompany({ ...companies.b, sourcePg, runId, key: 'b', today, allocated: 60_000, listed: 90_000, expenseCents: 12_345 })
    check('SEMEADURA', true, 'duas empresas com aquisição, venda, recebimento e despesas, pelas RPCs reais')

    const tables = await tablesOf(sourcePg)
    const rlsTables = (
      await sourcePg.query(
        `select c.relname as name, case when c.relname = 'companies' then 'id' else 'company_id' end as col
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
            and (c.relname = 'companies' or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped))
          order by 1`,
      )
    ).rows.map((row) => ({ name: row.name, column: row.col }))

    // --- Backup da origem ---------------------------------------------------
    const appDump = join(workdir, 'app.dump')
    await pipeDump(`supabase_db_${projectId}`, ['pg_dump', '-U', 'postgres', '-d', 'postgres', '-Fc', '-n', 'public', '-n', 'internal'], appDump)
    check('BACKUP', true, 'pg_dump -Fc dos schemas public e internal')

    // --- Restauração no destino --------------------------------------------
    assertEphemeralPostgres('destino', { host: '127.0.0.1', port: destPort, container: destName }, own)
    // A única FK para fora dos schemas do app é company_memberships.user_id -> auth.users(id): o destino
    // recebe só id e e-mail sintético dos usuários referenciados. Contas, identidades e sessões do Auth ficam fora.
    const referenced = (await sourcePg.query('select id, email from auth.users where id in (select user_id from public.company_memberships) order by id')).rows
    for (const user of referenced) await destPg.query('insert into auth.users (id, email) values ($1, $2)', [user.id, user.email])
    check('AUTH-USERS-REFERENCIADOS', referenced.length === 2, `${referenced.length} usuários sintéticos (id e e-mail) para satisfazer a FK`)
    // O dump recria o schema public (com dono e privilégios): o public vazio do destino é removido antes.
    await destPg.query('drop schema public')
    await pipeRestore(destName, ['pg_restore', '-U', 'supabase_admin', '-d', 'postgres', '--exit-on-error', '--single-transaction'], appDump)
    check('RESTAURACAO', true, 'pg_restore em transação única, sem erros')

    // --- Verificações -------------------------------------------------------
    const source = await snapshot(sourcePg, tables)
    const destTables = await tablesOf(destPg)
    const restored = await snapshot(destPg, destTables)

    const sameRelations = stable(tables) === stable(destTables)
    check('RELACOES-LISTA', sameRelations, `${tables.length} tabelas na origem e no destino`)
    const structureDiff = diff(source.structure, restored.structure)
    const structureLines = structureDiff.flatMap((kind) => {
      const left = new Set(source.structureItems[kind])
      const right = new Set(restored.structureItems[kind])
      return [...left].filter((v) => !right.has(v)).slice(0, 2).map((v) => `${kind} só na origem: ${v.slice(0, 200)}`).concat([...right].filter((v) => !left.has(v)).slice(0, 2).map((v) => `${kind} só no destino: ${v.slice(0, 200)}`))
    })
    check('ESTRUTURA', structureDiff.length === 0, structureDiff.length ? `diferem: ${structureDiff.join(', ')}\n${structureLines.join('\n')}` : `categorias idênticas: ${Object.entries(source.structure).map(([k, v]) => `${k}=${v.split(':')[0]}`).join(' ')}`)
    const rowDiff = diff(source.rows, restored.rows)
    const populated = Object.entries(source.rows).filter(([, v]) => !v.startsWith('0:'))
    check('CONTAGENS-E-CONTEUDO', rowDiff.length === 0 && populated.length >= 8, rowDiff.length ? `diferem: ${rowDiff.join(', ')}` : `${populated.length} tabelas com dados; contagem e digest de cada linha idênticos`)
    const centsDiff = diff(source.cents, restored.cents)
    const cashCents = restored.cents['public.cash_entries.amount_cents']
    check('CENTAVOS-COLUNAS', centsDiff.length === 0, centsDiff.length ? `diferem: ${centsDiff.join(', ')}` : `${Object.keys(source.cents).length} colunas *_cents idênticas`)
    check('CENTAVOS-CAIXA-ESPERADO', cashCents === '5:287345', `cash_entries.amount_cents = ${cashCents} (esperado 5 lançamentos, 287345 centavos semeados)`)
    const seqDiff = diff(source.sequences, restored.sequences)
    check('SEQUENCIAS', seqDiff.length === 0, `${Object.keys(source.sequences).length} sequências`)

    const fkSource = await orphanForeignKeys(sourcePg)
    const fkDest = await orphanForeignKeys(destPg)
    check('RELACOES-FK', fkDest.orphans.length === 0 && fkDest.total === fkSource.total && fkDest.total > 20, `${fkDest.total} chaves estrangeiras (inclui auth.users), órfãs no destino: ${fkDest.orphans.length}`)
    const notValid = (await destPg.query(`select count(*)::int as n from pg_constraint k join pg_namespace n on n.oid = k.connamespace where n.nspname in (${SCHEMA_LIST}) and not k.convalidated`)).rows[0].n
    check('RESTRICOES-VALIDADAS', notValid === 0, 'nenhuma restrição NOT VALID no destino')

    const visible = {}
    for (const [label, client] of [['origem', sourcePg], ['destino', destPg]]) {
      visible[label] = {
        a: await visibility(client, rlsTables, companies.a.userId, companies.a.companyId, companies.b.companyId),
        b: await visibility(client, rlsTables, companies.b.userId, companies.b.companyId, companies.a.companyId),
      }
    }
    const visibleDiff = (user) => {
      const o = visible.origem[user]
      const d = visible.destino[user]
      const tableDiffs = Object.keys(o.tabelas).filter((name) => stable(o.tabelas[name]) !== stable(d.tabelas[name]))
      const extra = ['resumoFinanceiro', 'resumoDeOutraEmpresa'].filter((key) => stable(o[key]) !== stable(d[key]))
      return [...tableDiffs, ...extra].map((name) => `${name}: ${stable(o.tabelas[name] ?? o[name]).slice(0, 120)} != ${stable(d.tabelas[name] ?? d[name]).slice(0, 120)}`)
    }
    for (const user of ['a', 'b']) {
      const differences = visibleDiff(user)
      check(`RLS-IGUAL-${user.toUpperCase()}-ORIGEM`, differences.length === 0, differences.length ? differences.slice(0, 4).join('\n') : `${user.toUpperCase()} enxerga no destino exatamente o que enxerga na origem (tabelas, resumo financeiro e recusa da outra empresa)`)
    }
    const leaks = []
    for (const [user, other] of [['a', 'b'], ['b', 'a']]) {
      for (const [table, counts] of Object.entries(visible.destino[user].tabelas)) {
        if (typeof counts.outra === 'number' && counts.outra !== 0) leaks.push(`${user}:${table}`)
        if (typeof counts.total === 'number' && typeof counts.proprias === 'number' && counts.total !== counts.proprias) leaks.push(`${user}:${table}:total`)
      }
      if (visible.destino[user].resumoDeOutraEmpresa === 'LEU') leaks.push(`${user}:resumo-de-${other}`)
    }
    const ownRows = Object.values(visible.destino.a.tabelas).filter((c) => typeof c.proprias === 'number' && c.proprias > 0).length
    check('ISOLAMENTO-AB-DESTINO', leaks.length === 0 && ownRows >= 8, leaks.length ? `vazamentos: ${leaks.join(', ')}` : `${rlsTables.length} tabelas com RLS; nenhuma linha da outra empresa; resumo da outra empresa recusado`)

    const overviewA = visible.destino.a.resumoFinanceiro?.cash_filtered
    const overviewB = visible.destino.b.resumoFinanceiro?.cash_filtered
    const net = (o) => [o?.total_inflows_cents, o?.total_outflows_cents, o?.net_registered_movements_cents].map(String).join('/')
    check('SALDO-A-FIN01', net(overviewA) === '150000/35000/115000', `entradas/saídas/líquido no destino: ${net(overviewA)}`)
    check('SALDO-B-FIN01', net(overviewB) === '90000/12345/77655', `entradas/saídas/líquido no destino: ${net(overviewB)}`)

    // Controle negativo: a mesma verificação precisa acusar uma alteração de 1 centavo.
    await destPg.query('begin')
    await destPg.query("set local session_replication_role = 'replica'")
    await destPg.query('update public.cash_entries set amount_cents = amount_cents + 1 where id = (select id from public.cash_entries order by id limit 1)')
    const tampered = await snapshot(destPg, destTables)
    await destPg.query('rollback')
    check('CONTROLE-NEGATIVO', diff(source.rows, tampered.rows).includes('public.cash_entries') && diff(source.cents, tampered.cents).includes('public.cash_entries.amount_cents'), '+1 centavo no destino é detectado pelo digest e pela soma; desfeito')
  } catch (error) {
    check('EXECUCAO', false, scrub(error?.message ?? String(error)).slice(0, 1200))
  } finally {
    await sourcePg?.end().catch(() => {})
    await destPg?.end().catch(() => {})
    // Encerra só o que esta execução criou, pelo id do projeto e pelo nome do contêiner de destino.
    if (created.dest && inspectContainer(destName)?.labels['hm.mvp02.run'] === runId) {
      docker(['rm', '-f', '-v', destName])
    }
    if (created.source) {
      run('npx', ['supabase', 'stop', '--workdir', workdir, '--project-id', projectId, '--no-backup'])
      const leftovers = docker(['ps', '-aq', '--filter', `label=com.supabase.cli.project=${projectId}`]).stdout.split(/\s+/).filter(Boolean)
      if (leftovers.length) docker(['rm', '-f', '-v', ...leftovers])
    }
    await rm(workdir, { recursive: true, force: true })
    const after = new Set(docker(['ps', '-aq', '--no-trunc']).stdout.split(/\s+/).filter(Boolean))
    const mine = docker(['ps', '-a', '--format', '{{.Names}}']).stdout.split(/\s+/).filter((name) => name.includes(runId))
    const volumes = docker(['volume', 'ls', '-q']).stdout.split(/\s+/).filter((name) => name.includes(projectId))
    const untouched = [...before].every((id) => after.has(id))
    check('LIMPEZA', mine.length === 0 && volumes.length === 0 && untouched, `contêineres/volumes próprios restantes: ${mine.length + volumes.length}; instâncias pré-existentes intactas: ${untouched}`)
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${failed.length === 0 ? 'ENSAIO APROVADO' : 'ENSAIO REPROVADO'} — ${results.length - failed.length}/${results.length} verificações`)
  if (failed.length) process.exitCode = 1
}

const isCliEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isCliEntrypoint) {
  main().catch((error) => {
    console.error(scrub(error instanceof Error ? error.message : 'Erro inesperado no ensaio.'))
    process.exitCode = 1
  })
}
