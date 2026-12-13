/**
 * BI-04 / CA-43 · Prova SQL de `internal.compute_bi04_monthly_overlap_evidence`
 * (migration 20261212100000), com dados 100% sintéticos.
 *
 * Isolamento deliberado:
 *   - FORA do GitHub Actions: sobe a PRÓPRIA stack descartável (`supabase start` num diretório
 *     temporário, projeto `hm-bi04ov-<run>`, portas livres, só o Postgres é usado) e a derruba no
 *     fim. Nesse modo NÃO lê DATABASE_URL, SUPABASE_URL nem chaves do ambiente: não há como
 *     apontá-lo para outra instância, e recusa qualquer porta que não tenha sido alocada por ela;
 *   - NO GitHub Actions (`GITHUB_ACTIONS=true`): reutiliza a stack que o job já iniciou, só se
 *     `DATABASE_URL` for loopback e o contêiner `supabase_db_<project_id de supabase/config.jsonc>`
 *     existir, tiver o rótulo do projeto e publicar exatamente essa porta (mesma checagem usada na
 *     stack própria). Nada é iniciado nem parado nesse modo; só há transações sintéticas revertidas;
 *   - cada caso roda em UMA transação sintética com `set local session_replication_role = replica`
 *     (só ali os gatilhos e FKs ficam fora) e termina sempre em ROLLBACK: nada persiste e nenhum
 *     guard é desabilitado fora da transação.
 *
 * Uso: npx vitest run --config vitest.integration.config.ts tests/integration/supabase-bi04-monthly-overlap-evidence.test.ts
 *      (exige Docker)
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client as PgClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REPO_DIR = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const WELL_KNOWN_PORTS = new Set([5432, 54320, 54321, 54322, 54323, 54324, 54327, 54329, 54421, 54422, 54522])
const EXCLUDE = 'realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'

function run(command: string, args: string[]) {
  const shell = process.platform === 'win32' && command === 'npx'
  return spawnSync(command, args, { encoding: 'utf8', shell, maxBuffer: 64 * 1024 * 1024 })
}

async function freePorts(count: number): Promise<number[]> {
  const servers: net.Server[] = []
  const ports: number[] = []
  for (let i = 0; i < count; i += 1) {
    const server = net.createServer()
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()))
    ports.push((server.address() as net.AddressInfo).port)
    servers.push(server)
  }
  await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))))
  return ports
}

// -----------------------------------------------------------------------------
// Stack própria
// -----------------------------------------------------------------------------

const runId = randomBytes(4).toString('hex')
const projectId = `hm-bi04ov-${runId}`
const inCi = process.env.GITHUB_ACTIONS === 'true'
let workdir = ''
let started = false
let dbPort = 0
let pg: PgClient

interface ContainerInfo {
  readonly labels: Record<string, string>
  readonly running: boolean
  readonly publishedPorts: readonly number[]
}

function inspectContainer(name: string): ContainerInfo | null {
  const res = run('docker', ['inspect', name])
  if (res.status !== 0) return null
  const info = JSON.parse(res.stdout)[0] as {
    Config?: { Labels?: Record<string, string> }
    State?: { Running?: boolean }
    NetworkSettings?: { Ports?: Record<string, Array<{ HostPort: string }> | null> }
  }
  return {
    labels: info.Config?.Labels ?? {},
    running: info.State?.Running === true,
    publishedPorts: Object.values(info.NetworkSettings?.Ports ?? {})
      .flat()
      .filter((binding): binding is { HostPort: string } => Boolean(binding))
      .map((binding) => Number(binding.HostPort)),
  }
}

/** Recusa qualquer alvo que não seja, comprovadamente, o Postgres do projeto Supabase esperado, em loopback. */
function assertStackIdentity(
  databaseUrl: string,
  expectedProjectId: string,
  inspect: (name: string) => ContainerInfo | null = inspectContainer,
): void {
  const url = new URL(databaseUrl)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Alvo recusado: só loopback é aceito.')
  }
  const port = Number(url.port)
  if (!Number.isInteger(port) || port <= 0) throw new Error('Alvo recusado: porta ausente.')
  const info = inspect(`supabase_db_${expectedProjectId}`)
  if (!info) throw new Error('Alvo recusado: contêiner do projeto esperado não encontrado.')
  if (!info.running) throw new Error('Alvo recusado: contêiner do projeto esperado não está em execução.')
  if (info.labels['com.supabase.cli.project'] !== expectedProjectId) {
    throw new Error('Alvo recusado: contêiner sem o rótulo do projeto esperado.')
  }
  if (!info.publishedPorts.includes(port)) {
    throw new Error('Alvo recusado: a porta não é a publicada pelo contêiner do projeto esperado.')
  }
}

async function ciProjectId(): Promise<string> {
  const config = await readFile(join(REPO_DIR, 'supabase', 'config.jsonc'), 'utf8')
  const match = /"project_id":\s*"([^"]+)"/.exec(config)
  if (!match) throw new Error('project_id ausente em supabase/config.jsonc.')
  return match[1]!
}

async function writeProject(dir: string, ports: number[]): Promise<void> {
  const config = (await readFile(join(REPO_DIR, 'supabase', 'config.jsonc'), 'utf8')).replace(/\r\n/g, '\n')
  const portLine = /^(\s*"(?:port|shadow_port|inspector_port)":\s*)\d+/gm
  const matches = config.match(portLine) ?? []
  if (matches.length !== ports.length) {
    throw new Error(`config.jsonc mudou: esperadas ${ports.length} portas, achadas ${matches.length}.`)
  }
  let index = 0
  const patched = config
    .replace(portLine, (_all, prefix: string) => `${prefix}${ports[index++]}`)
    .replace(/"project_id":\s*"[^"]*"/, `"project_id": "${projectId}"`)
  await mkdir(join(dir, 'supabase'), { recursive: true })
  await writeFile(join(dir, 'supabase', 'config.jsonc'), patched, 'utf8')
  await cp(join(REPO_DIR, 'supabase', 'migrations'), join(dir, 'supabase', 'migrations'), { recursive: true })
}

async function connectWhenReady(port: number): Promise<PgClient> {
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const client = new PgClient({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' })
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
  throw new Error('Postgres efêmero não ficou pronto a tempo.')
}

beforeAll(async () => {
  if (run('docker', ['info', '--format', '{{.ServerVersion}}']).status !== 0) {
    throw new Error('Docker indisponível: a prova SQL precisa validar o contêiner do Postgres.')
  }
  if (inCi) {
    // Reuso restrito ao job do GitHub Actions: stack já iniciada pelo workflow, validada acima.
    const databaseUrl = process.env.DATABASE_URL?.trim()
    if (!databaseUrl) throw new Error('GITHUB_ACTIONS sem DATABASE_URL: nada a reutilizar.')
    assertStackIdentity(databaseUrl, await ciProjectId())
    pg = new PgClient({ connectionString: databaseUrl })
    pg.on('error', () => {})
    await pg.connect()
    return
  }
  // Ordem das portas = ordem em config.jsonc: api, db, shadow, pooler, studio, smtp, inspector, analytics.
  const ports = await freePorts(8)
  dbPort = ports[1]!
  if (WELL_KNOWN_PORTS.has(dbPort)) throw new Error('Porta alocada coincide com instância conhecida.')
  workdir = await mkdtemp(join(tmpdir(), `${projectId}-`))
  await writeProject(workdir, [ports[0]!, ports[1]!, ports[2]!, ports[3]!, ports[4]!, ports[5]!, ports[6]!, ports[7]!])
  started = true
  const start = run('npx', ['supabase', 'start', '--workdir', workdir, '--exclude', EXCLUDE])
  if (start.status !== 0) {
    throw new Error(`supabase start falhou:\n${String(start.stdout + start.stderr).slice(-1500)}`)
  }
  pg = await connectWhenReady(dbPort)
}, 900_000)

afterAll(async () => {
  await pg?.end().catch(() => {})
  if (!inCi && started) {
    run('npx', ['supabase', 'stop', '--workdir', workdir, '--project-id', projectId, '--no-backup'])
    const leftovers = run('docker', ['ps', '-aq', '--filter', `label=com.supabase.cli.project=${projectId}`]).stdout
      .split(/\s+/)
      .filter(Boolean)
    if (leftovers.length) run('docker', ['rm', '-f', '-v', ...leftovers])
  }
  if (!inCi && workdir) await rm(workdir, { recursive: true, force: true })
}, 300_000)

// -----------------------------------------------------------------------------
// Fixtures sintéticas (transação descartável)
// -----------------------------------------------------------------------------

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const hex = (c: string): string => c.repeat(64)

const COMPANY_A = uid(1)
const COMPANY_B = uid(2)
const OPENING_A = uid(10)
const OPENING_B = uid(11)
const ACTOR = uid(900)
const BATCH = uid(901)
const EXEC = uid(902)
const CONFIRMED_AT = '2026-05-10T12:00:00Z'
const BEFORE = '2026-04-01T00:00:00Z'
const AFTER = '2026-06-01T00:00:00Z'

type PairState = 'linked' | 'pending_value_decision' | 'distinct' | 'unreconciled'
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>

async function synthetic<T>(work: (q: Query) => Promise<T>): Promise<T> {
  await pg.query('begin')
  try {
    await pg.query('set local session_replication_role = replica')
    return await work((sql, params) => pg.query(sql, params))
  } finally {
    await pg.query('rollback')
  }
}

async function addOpening(
  q: Query,
  o: {
    id: string
    company: string
    reviews: unknown
    coverage?: unknown
    confirmedAt?: string
    /** Substitui `legacyReviews` pelo valor bruto (ou o remove com `undefined` explícito em `omitReviews`). */
    omitReviews?: boolean
  },
): Promise<void> {
  const summary: Record<string, unknown> = {}
  if (!o.omitReviews) summary.legacyReviews = o.reviews
  if (o.coverage !== undefined) summary.lookupCoverage = o.coverage
  else summary.lookupCoverage = { stock: 'complete', legacy: 'complete', operational: 'complete' }
  await q(
    `insert into public.company_openings (
       id, company_id, command_execution_id, idempotency_key, contract_version, content_hash,
       review_context_hash, review_version, reference_date, server_timezone, server_business_date,
       source_kind, source_description, audit_files, confirmed_by, confirmed_at, summary)
     values ($1, $2, $3, $4, 'mig-03-contract.v4', $5, $6, $5 || '.' || $6, date '2026-03-31',
       'America/Sao_Paulo', date '2026-06-01', 'manual_conference', 'sintética', '[]'::jsonb, $7, $8, $9::jsonb)`,
    [o.id, o.company, o.id, `k-${o.id}`, hex('a'), hex('b'), ACTOR, o.confirmedAt ?? CONFIRMED_AT, JSON.stringify(summary)],
  )
}

let rowSeq = 0
async function addLegacy(
  q: Query,
  l: { id: string; company: string; year: number; month: number; importedAt?: string },
): Promise<void> {
  rowSeq += 1
  await q(
    `insert into public.legacy_sales_records (
       id, company_id, batch_id, command_execution_id, canonical_origin_key, content_sha256, sheet_index,
       row_number, file_name, sheet_name, mapping_version, prepared_at, imported_by, imported_at,
       product_name, normalized_product_name, date_precision, competence_year, competence_month,
       quantity, unit_cost_cents, unit_sale_price_cents, total_cost_cents, total_revenue_cents, original_snapshot)
     values ($1, $2, $3, $4, $5, $6, 0, $7, 'f.xlsx', 's', 'v1', $8, $9, $10,
       'produto sintético', 'produto sintetico', 'month_only', $11, $12, 1, 100, 150, 100, 150, '{}'::jsonb)`,
    [l.id, l.company, BATCH, EXEC, `origin-${l.id}`, hex('c'), rowSeq, BEFORE, ACTOR, l.importedAt ?? BEFORE, l.year, l.month],
  )
}

async function addSale(q: Query, s: { id: string; company: string; year: number; month: number }): Promise<void> {
  await q(
    `insert into public.sales (
       id, company_id, origin_kind, delivery_date, competence_year, competence_month, gross_amount_cents,
       charged_amount_cents, total_charges_cents, net_revenue_amount_cents, cost_completeness,
       known_cost_item_count, unknown_cost_item_count, command_execution_id)
     values ($1, $2, 'direct', make_date($3, $4, 10), $3, $4, 10000, 10000, 0, 10000, 'unknown', 0, 1, $5)`,
    [s.id, s.company, s.year, s.month, EXEC],
  )
}

const DECISION: Record<PairState, { decision: string; diverge: boolean }> = {
  linked: { decision: 'link_same_fact', diverge: false },
  pending_value_decision: { decision: 'link_same_fact', diverge: true },
  distinct: { decision: 'distinct_occurrences', diverge: false },
  unreconciled: { decision: 'keep_unreconciled', diverge: false },
}

async function addDecision(
  q: Query,
  d: { company: string; opening: string; legacy: string; sale: string; state: PairState },
): Promise<void> {
  const { decision, diverge } = DECISION[d.state]
  await q(
    `insert into public.opening_overlap_decisions (
       company_id, opening_id, pair_key, legacy_record_id, operational_sale_id, decision, state, basis,
       values_diverge, field_comparisons, acknowledged_pair_keys)
     values ($1::uuid, $2::uuid, 'overlap:' || $3::uuid::text || '::' || $4::uuid::text, $3::uuid, $4::uuid, $5, $6, '[]'::jsonb, $7, '[]'::jsonb, '[]'::jsonb)`,
    [d.company, d.opening, d.legacy, d.sale, decision, d.state, diverge],
  )
}

/** Entrada `legacyReviews` como o confirm persiste (um estado por candidato exibido). */
function review(legacyId: string, states: PairState[], over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    legacyRecordId: legacyId,
    coverage: 'complete',
    totalCandidateCount: states.length,
    countKind: 'exact',
    shownCandidateCount: states.length,
    status: 'has_candidates',
    position: 'before_cutoff',
    states,
    ...over,
  }
}

interface Evidence {
  contractVersion: string
  companyId: string
  openingId: string
  competenceYear: number
  competenceMonth: number
  legacyRecordCount: number
  linkDigest: string
  linkCounts: {
    linked: number
    pendingValueDecision: number
    distinct: number
    unreconciled: number
    verifiedNoCandidate: number
    notReviewed: number
    linkedCrossMonth: number
  }
  coverage: { legacy: string | null; operational: string | null }
  diagnostics: {
    reviewSourceWellFormed: boolean
    multiPairPocketCount: number
    recordsAfterConfirmationCount: number
    structuralAmbiguityCount: number
  }
}

async function evidence(q: Query, company: string, opening: string, year: number, month: number): Promise<Evidence> {
  const res = await q('select internal.compute_bi04_monthly_overlap_evidence($1, $2, $3, $4) as e', [company, opening, year, month])
  return res.rows[0]!.e as Evidence
}

/** Texto JSONB (separadores ", ") de uma lista de escalares/listas, para recomputar o digest fora do SQL. */
function jsonbText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(', ')}]`
  return JSON.stringify(value)
}
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

const sumOutcomes = (e: Evidence): number => {
  const c = e.linkCounts
  return c.linked + c.pendingValueDecision + c.distinct + c.unreconciled + c.verifiedNoCandidate + c.notReviewed
}

// -----------------------------------------------------------------------------
// Casos
// -----------------------------------------------------------------------------

describe('internal.compute_bi04_monthly_overlap_evidence', () => {
  describe.skipIf(inCi)('identidade do alvo (mesma checagem usada no reuso do CI)', () => {
    it('aceita só o contêiner do projeto esperado, em loopback e na porta publicada', () => {
      const url = `postgresql://postgres:x@127.0.0.1:${dbPort}/postgres`
      expect(() => assertStackIdentity(url, projectId)).not.toThrow()
      expect(() => assertStackIdentity(url.replace('127.0.0.1', 'db.exemplo.invalid'), projectId)).toThrow(/loopback/)
      expect(() => assertStackIdentity(url.replace(`:${dbPort}`, `:${dbPort + 1}`), projectId)).toThrow(/porta/)
      expect(() => assertStackIdentity(url, 'hm-bi04ov-outro')).toThrow(/não encontrado/)
      expect(() => assertStackIdentity(url, projectId, () => ({ labels: {}, running: true, publishedPorts: [dbPort] }))).toThrow(/rótulo/)
      expect(() => assertStackIdentity(url, projectId, () => ({ labels: { 'com.supabase.cli.project': projectId }, running: false, publishedPorts: [dbPort] }))).toThrow(/execução/)
    })
  })

  describe('assinatura, privilégios e recusas', () => {
    it('é STABLE, SECURITY INVOKER, retorna jsonb e não tem EXECUTE para clientes', async () => {
      const meta = await pg.query(
        `select p.prosecdef, p.provolatile, pg_catalog.pg_get_function_result(p.oid) as result,
                pg_catalog.pg_get_function_identity_arguments(p.oid) as args, p.oid
           from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'internal' and p.proname = 'compute_bi04_monthly_overlap_evidence'`,
      )
      expect(meta.rows).toHaveLength(1)
      const row = meta.rows[0]!
      expect(row.prosecdef).toBe(false)
      expect(row.provolatile).toBe('s')
      expect(row.result).toBe('jsonb')
      expect(row.args).toBe('p_company_id uuid, p_opening_id uuid, p_year integer, p_month integer')
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const priv = await pg.query('select pg_catalog.has_function_privilege($1, $2::oid, \'execute\') as ok', [role, row.oid])
        expect(priv.rows[0]!.ok, role).toBe(false)
      }
      const publicPriv = await pg.query(
        `select exists (select 1 from pg_catalog.pg_proc p, lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
                         where p.oid = $1::oid and a.grantee = 0) as granted_to_public`,
        [row.oid],
      )
      expect(publicPriv.rows[0]!.granted_to_public).toBe(false)
    })

    it('recusa parâmetros nulos ou competência inválida com 22023', async () => {
      await synthetic(async (q) => {
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [] })
        const bad: Array<[string | null, string | null, number | null, number | null]> = [
          [null, OPENING_A, 2026, 2],
          [COMPANY_A, null, 2026, 2],
          [COMPANY_A, OPENING_A, null, 2],
          [COMPANY_A, OPENING_A, 1969, 2],
          [COMPANY_A, OPENING_A, 2101, 2],
          [COMPANY_A, OPENING_A, 2026, null],
          [COMPANY_A, OPENING_A, 2026, 0],
          [COMPANY_A, OPENING_A, 2026, 13],
        ]
        for (const args of bad) {
          await q('savepoint s')
          await expect(
            q('select internal.compute_bi04_monthly_overlap_evidence($1::uuid, $2::uuid, $3::int, $4::int)', args),
          ).rejects.toMatchObject({ code: '22023' })
          await q('rollback to savepoint s')
        }
      })
    })

    it('recusa abertura de outra empresa ou inexistente com P0002', async () => {
      await synthetic(async (q) => {
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [] })
        await addOpening(q, { id: OPENING_B, company: COMPANY_B, reviews: [] })
        for (const [company, opening] of [
          [COMPANY_A, OPENING_B],
          [COMPANY_B, OPENING_A],
          [COMPANY_A, uid(777)],
        ] as const) {
          await q('savepoint s')
          await expect(
            q('select internal.compute_bi04_monthly_overlap_evidence($1, $2, 2026, 2)', [company, opening]),
          ).rejects.toMatchObject({ code: 'P0002' })
          await q('rollback to savepoint s')
        }
      })
    })
  })

  describe('cobertura que prova (ou não) a ausência de candidatos', () => {
    it('mês sem registros legados: contagens zero e digest do conjunto vazio', async () => {
      const e = await synthetic(async (q) => {
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [] })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.contractVersion).toBe('bi04-monthly-overlap-evidence.v1')
      expect(e.legacyRecordCount).toBe(0)
      expect(Object.values(e.linkCounts).every((n) => n === 0)).toBe(true)
      expect(e.linkDigest).toBe(sha256('[]'))
      expect(e.coverage).toEqual({ legacy: 'complete', operational: 'complete' })
    })

    it('verifiedNoCandidate só com cobertura legado E operacional completas', async () => {
      const results = await synthetic(async (q) => {
        const out: Record<string, Evidence> = {}
        const coverages: Record<string, unknown> = {
          complete: { stock: 'complete', legacy: 'complete', operational: 'complete' },
          legacyPartial: { stock: 'complete', legacy: 'partial_bounded', operational: 'complete' },
          operationalPartial: { stock: 'complete', legacy: 'complete', operational: 'not_reviewed' },
          legacyNotReviewed: { stock: 'complete', legacy: 'not_reviewed', operational: 'complete' },
          missing: {},
        }
        let n = 100
        for (const [label, coverage] of Object.entries(coverages)) {
          n += 10
          const company = uid(n)
          const opening = uid(n + 1)
          await addOpening(q, { id: opening, company, reviews: [], coverage })
          await addLegacy(q, { id: uid(n + 2), company, year: 2026, month: 2 })
          out[label] = await evidence(q, company, opening, 2026, 2)
        }
        return out
      })
      expect(results.complete!.linkCounts.verifiedNoCandidate).toBe(1)
      expect(results.complete!.linkCounts.notReviewed).toBe(0)
      for (const label of ['legacyPartial', 'operationalPartial', 'legacyNotReviewed', 'missing']) {
        expect(results[label]!.linkCounts.verifiedNoCandidate, label).toBe(0)
        expect(results[label]!.linkCounts.notReviewed, label).toBe(1)
      }
    })

    it('summary sem lookupCoverage nem legacyReviews nunca prova ausência', async () => {
      const e = await synthetic(async (q) => {
        await q(
          `insert into public.company_openings (id, company_id, command_execution_id, idempotency_key, contract_version, content_hash,
             review_context_hash, review_version, reference_date, server_timezone, server_business_date, source_kind,
             source_description, audit_files, confirmed_by, confirmed_at, summary)
           values ($1, $2, $1, 'k', 'mig-03-contract.v4', $3, $4, $3 || '.' || $4, date '2026-03-31', 'America/Sao_Paulo',
             date '2026-06-01', 'manual_conference', 'sintética', '[]'::jsonb, $5, $6, '{}'::jsonb)`,
          [OPENING_A, COMPANY_A, hex('a'), hex('b'), ACTOR, CONFIRMED_AT],
        )
        await addLegacy(q, { id: uid(20), company: COMPANY_A, year: 2026, month: 2 })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts.notReviewed).toBe(1)
      expect(e.coverage).toEqual({ legacy: null, operational: null })
    })
  })

  describe('resultado por registro legado', () => {
    it('um candidato: linked, pending, distinct, unreconciled decidido e unreconciled sem decisão', async () => {
      const e = await synthetic(async (q) => {
        const states: PairState[] = ['linked', 'pending_value_decision', 'distinct', 'unreconciled']
        const reviews: unknown[] = []
        for (const [i, state] of states.entries()) {
          await addLegacy(q, { id: uid(30 + i), company: COMPANY_A, year: 2026, month: 2 })
          await addSale(q, { id: uid(50 + i), company: COMPANY_A, year: 2026, month: 2 })
          await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(30 + i), sale: uid(50 + i), state })
          reviews.push(review(uid(30 + i), [state]))
        }
        // Candidato revisado e mantido sem decisão persistida: o estado padrão é unreconciled.
        await addLegacy(q, { id: uid(40), company: COMPANY_A, year: 2026, month: 2 })
        reviews.push(review(uid(40), ['unreconciled']))
        // Registro sem candidato e fora da lista de revisão, com cobertura completa.
        await addLegacy(q, { id: uid(41), company: COMPANY_A, year: 2026, month: 2 })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toEqual({
        linked: 1,
        pendingValueDecision: 1,
        distinct: 1,
        unreconciled: 2,
        verifiedNoCandidate: 1,
        notReviewed: 0,
        linkedCrossMonth: 0,
      })
      expect(e.legacyRecordCount).toBe(6)
      expect(sumOutcomes(e)).toBe(e.legacyRecordCount)
    })

    it('bolsão de múltiplos pares: nunca promove um par; só distinct total fica distinct', async () => {
      const e = await synthetic(async (q) => {
        const scenarios: Array<[number, PairState[]]> = [
          [60, ['linked', 'distinct']],
          [61, ['linked', 'unreconciled']],
          [62, ['distinct', 'distinct', 'distinct']],
          [63, ['pending_value_decision', 'distinct']],
        ]
        const reviews: unknown[] = []
        for (const [base, states] of scenarios) {
          await addLegacy(q, { id: uid(base), company: COMPANY_A, year: 2026, month: 2 })
          for (const [i, state] of states.entries()) {
            const sale = uid(base * 10 + i)
            await addSale(q, { id: sale, company: COMPANY_A, year: 2026, month: 2 })
            if (state !== 'unreconciled') {
              await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(base), sale, state })
            }
          }
          reviews.push(review(uid(base), states))
        }
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ linked: 0, pendingValueDecision: 0, distinct: 1, unreconciled: 3, notReviewed: 0 })
      expect(e.diagnostics.multiPairPocketCount).toBe(4)
      expect(sumOutcomes(e)).toBe(e.legacyRecordCount)
    })

    it('registro com revisão truncada, ambígua ou incoerente cai em notReviewed', async () => {
      const e = await synthetic(async (q) => {
        const cases: Record<number, unknown> = {
          70: review(uid(70), ['linked'], { coverage: 'partial_bounded', status: 'candidates_truncated', totalCandidateCount: 25, shownCandidateCount: 20 }),
          71: review(uid(71), ['distinct'], { countKind: 'lower_bound' }),
          72: review(uid(72), ['distinct', 'distinct'], { totalCandidateCount: 3 }),
          73: review(uid(73), ['distinct'], { states: 'distinct' }),
          74: review(uid(74), ['distinct'], { states: ['maybe'] }),
          75: review(uid(75), ['distinct'], { totalCandidateCount: '1' }),
          76: review(uid(76), ['distinct'], { totalCandidateCount: 0, shownCandidateCount: 0, states: [] }),
        }
        const reviews: unknown[] = []
        for (const [id, entry] of Object.entries(cases)) {
          await addLegacy(q, { id: uid(Number(id)), company: COMPANY_A, year: 2026, month: 2 })
          reviews.push(entry)
        }
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts.notReviewed).toBe(7)
      expect(sumOutcomes(e)).toBe(7)
      expect(e.diagnostics.structuralAmbiguityCount).toBe(7)
    })

    it('entrada de revisão duplicada, estados que divergem das decisões e decisão sem revisão: notReviewed', async () => {
      const e = await synthetic(async (q) => {
        // 80: duplicada
        await addLegacy(q, { id: uid(80), company: COMPANY_A, year: 2026, month: 2 })
        // 81: states diz linked, mas a decisão persistida é distinct
        await addLegacy(q, { id: uid(81), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(181), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(81), sale: uid(181), state: 'distinct' })
        // 82: decisão persistida, mas ausente de legacyReviews
        await addLegacy(q, { id: uid(82), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(182), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(82), sale: uid(182), state: 'linked' })
        // 83: states não decidido mas decisão persistida a mais do que candidatos exibidos
        await addLegacy(q, { id: uid(83), company: COMPANY_A, year: 2026, month: 2 })
        for (const i of [0, 1]) {
          await addSale(q, { id: uid(183 + i * 10), company: COMPANY_A, year: 2026, month: 2 })
          await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(83), sale: uid(183 + i * 10), state: 'distinct' })
        }
        await addOpening(q, {
          id: OPENING_A,
          company: COMPANY_A,
          reviews: [
            review(uid(80), ['distinct']),
            review(uid(80), ['distinct']),
            review(uid(81), ['linked']),
            review(uid(83), ['distinct']),
          ],
        })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ notReviewed: 4, linked: 0, distinct: 0, unreconciled: 0, verifiedNoCandidate: 0 })
      // Entrada duplicada não multiplica o registro: a soma das categorias continua igual ao total.
      expect(e.legacyRecordCount).toBe(4)
      expect(sumOutcomes(e)).toBe(4)
    })

    it('registro importado depois da confirmação não foi revisado, mesmo com cobertura completa', async () => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(90), company: COMPANY_A, year: 2026, month: 2, importedAt: BEFORE })
        await addLegacy(q, { id: uid(91), company: COMPANY_A, year: 2026, month: 2, importedAt: AFTER })
        await addLegacy(q, { id: uid(92), company: COMPANY_A, year: 2026, month: 2, importedAt: CONFIRMED_AT })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [] })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ verifiedNoCandidate: 1, notReviewed: 2 })
      expect(e.diagnostics.recordsAfterConfirmationCount).toBe(2)
    })
  })

  describe('fonte da revisão malformada nunca prova ausência nem promove', () => {
    const malformedSources: Array<[string, { reviews?: unknown; omitReviews?: boolean }]> = [
      ['legacyReviews ausente', { omitReviews: true }],
      ['legacyReviews nulo', { reviews: null }],
      ['legacyReviews objeto', { reviews: { legacyRecordId: uid(300) } }],
      ['legacyReviews texto', { reviews: 'nenhuma' }],
      ['legacyReviews número', { reviews: 0 }],
      ['entrada não-objeto', { reviews: ['x'] }],
      ['entrada nula', { reviews: [null] }],
      ['entrada sem legacyRecordId', { reviews: [{ coverage: 'complete' }] }],
      ['legacyRecordId inválido', { reviews: [{ legacyRecordId: 'nao-e-uuid' }] }],
      ['legacyRecordId numérico', { reviews: [{ legacyRecordId: 7 }] }],
    ]

    it.each(malformedSources)('%s: nenhum registro vira verifiedNoCandidate; tudo notReviewed', async (_label, source) => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(300), company: COMPANY_A, year: 2026, month: 2 })
        await addLegacy(q, { id: uid(301), company: COMPANY_A, year: 2026, month: 2 })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: source.reviews, omitReviews: source.omitReviews })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.coverage).toEqual({ legacy: 'complete', operational: 'complete' })
      expect(e.linkCounts).toMatchObject({ verifiedNoCandidate: 0, linked: 0, distinct: 0, notReviewed: 2 })
      expect(sumOutcomes(e)).toBe(e.legacyRecordCount)
      expect(e.diagnostics.reviewSourceWellFormed).toBe(false)
      expect(e.diagnostics.structuralAmbiguityCount).toBe(2)
    })

    it('fonte malformada não promove linked/distinct mesmo com decisões e entradas coerentes ao lado', async () => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(310), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(311), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(310), sale: uid(311), state: 'linked' })
        await addLegacy(q, { id: uid(312), company: COMPANY_A, year: 2026, month: 2 })
        // Entrada coerente para 310 e 312 convive com uma entrada malformada: a fonte inteira é recusada.
        await addOpening(q, {
          id: OPENING_A,
          company: COMPANY_A,
          reviews: [review(uid(310), ['linked']), review(uid(312), ['distinct']), 'lixo'],
        })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ linked: 0, distinct: 0, unreconciled: 0, verifiedNoCandidate: 0, notReviewed: 2 })
      expect(e.diagnostics.reviewSourceWellFormed).toBe(false)
    })

    it('controle: array genuinamente vazio com cobertura completa continua provando ausência', async () => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(320), company: COMPANY_A, year: 2026, month: 2 })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [] })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ verifiedNoCandidate: 1, notReviewed: 0 })
      expect(e.diagnostics.reviewSourceWellFormed).toBe(true)
      expect(e.diagnostics.structuralAmbiguityCount).toBe(0)
    })

    it('array vazio com cobertura parcial segue sem provar ausência', async () => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(321), company: COMPANY_A, year: 2026, month: 2 })
        await addOpening(q, {
          id: OPENING_A,
          company: COMPANY_A,
          reviews: [],
          coverage: { stock: 'complete', legacy: 'partial_bounded', operational: 'complete' },
        })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ verifiedNoCandidate: 0, notReviewed: 1 })
      expect(e.diagnostics.reviewSourceWellFormed).toBe(true)
    })

    it('legacyRecordId em maiúsculas ainda casa com o registro (sem virar entrada perdida)', async () => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(330), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(331), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(330), sale: uid(331), state: 'distinct' })
        await addOpening(q, {
          id: OPENING_A,
          company: COMPANY_A,
          reviews: [review(uid(330).toUpperCase(), ['distinct'])],
        })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ distinct: 1, notReviewed: 0 })
    })
  })

  describe('vínculo entre competências', () => {
    it('vínculo linked cruzando mês é contado nos dois meses e o registro continua linked no mês legado', async () => {
      const { feb, mar, jan } = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(120), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(220), company: COMPANY_A, year: 2026, month: 3 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(120), sale: uid(220), state: 'linked' })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [review(uid(120), ['linked'])] })
        return {
          feb: await evidence(q, COMPANY_A, OPENING_A, 2026, 2),
          mar: await evidence(q, COMPANY_A, OPENING_A, 2026, 3),
          jan: await evidence(q, COMPANY_A, OPENING_A, 2026, 1),
        }
      })
      expect(feb.linkCounts).toMatchObject({ linked: 1, linkedCrossMonth: 1 })
      expect(mar.legacyRecordCount).toBe(0)
      expect(mar.linkCounts.linkedCrossMonth).toBe(1)
      expect(jan.linkCounts.linkedCrossMonth).toBe(0)
      expect(feb.linkDigest).toBe(mar.linkDigest)
      expect(jan.linkDigest).toBe(sha256('[]'))
    })

    it('par não linked entre meses não conta como vínculo cruzado; venda ausente conta se linked', async () => {
      const e = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(130), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(230), company: COMPANY_A, year: 2026, month: 3 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(130), sale: uid(230), state: 'distinct' })
        await addLegacy(q, { id: uid(131), company: COMPANY_A, year: 2026, month: 2 })
        // venda inexistente (FKs ficam fora só nesta transação sintética): indeterminado conta como cruzado
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(131), sale: uid(231), state: 'linked' })
        await addOpening(q, {
          id: OPENING_A,
          company: COMPANY_A,
          reviews: [review(uid(130), ['distinct']), review(uid(131), ['linked'])],
        })
        return evidence(q, COMPANY_A, OPENING_A, 2026, 2)
      })
      expect(e.linkCounts).toMatchObject({ distinct: 1, linked: 1, linkedCrossMonth: 1 })
    })
  })

  describe('linkDigest', () => {
    it('é o SHA-256 do texto JSONB dos pares ordenados por pair_key e muda ao trocar o vínculo com as mesmas contagens', async () => {
      const { first, again, swapped } = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(140), company: COMPANY_A, year: 2026, month: 2 })
        await addLegacy(q, { id: uid(141), company: COMPANY_A, year: 2026, month: 2 })
        for (const n of [240, 241, 242]) await addSale(q, { id: uid(n), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(141), sale: uid(241), state: 'distinct' })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(140), sale: uid(240), state: 'linked' })
        await addOpening(q, {
          id: OPENING_A,
          company: COMPANY_A,
          reviews: [review(uid(140), ['linked']), review(uid(141), ['distinct'])],
        })
        const first = await evidence(q, COMPANY_A, OPENING_A, 2026, 2)
        const again = await evidence(q, COMPANY_A, OPENING_A, 2026, 2)
        // Troca de vínculo: o mesmo legado aponta para outra venda; contagens idênticas.
        await q('update public.opening_overlap_decisions set operational_sale_id = $1, pair_key = $2 where legacy_record_id = $3', [
          uid(242),
          `overlap:${uid(140)}::${uid(242)}`,
          uid(140),
        ])
        const swapped = await evidence(q, COMPANY_A, OPENING_A, 2026, 2)
        return { first, again, swapped }
      })
      const expected = sha256(
        jsonbText([
          [`overlap:${uid(140)}::${uid(240)}`, 'link_same_fact', 'linked', false, uid(240)],
          [`overlap:${uid(141)}::${uid(241)}`, 'distinct_occurrences', 'distinct', false, uid(241)],
        ]),
      )
      expect(first.linkDigest).toBe(expected)
      expect(again.linkDigest).toBe(first.linkDigest)
      expect(swapped.linkCounts).toEqual(first.linkCounts)
      expect(swapped.linkDigest).not.toBe(first.linkDigest)
      expect(first.linkDigest).toMatch(/^[0-9a-f]{64}$/)
    })

    it('mudar só o estado ou a divergência de valores muda o digest', async () => {
      const digestFor = (state: PairState) =>
        synthetic(async (q) => {
          await addLegacy(q, { id: uid(150), company: COMPANY_A, year: 2026, month: 2 })
          await addSale(q, { id: uid(250), company: COMPANY_A, year: 2026, month: 2 })
          await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(150), sale: uid(250), state })
          await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [review(uid(150), [state])] })
          return (await evidence(q, COMPANY_A, OPENING_A, 2026, 2)).linkDigest
        })
      // `linked` e `pending_value_decision` usam a mesma decisão `link_same_fact`; só estado e divergência mudam.
      const linked = await digestFor('linked')
      const pending = await digestFor('pending_value_decision')
      expect(linked).not.toBe(pending)
    })
  })

  describe('isolamento por empresa', () => {
    it('legado, vendas e decisões de outra empresa nunca entram, nem com ids e meses iguais', async () => {
      const { a, aAlone } = await synthetic(async (q) => {
        await addLegacy(q, { id: uid(160), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(260), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(160), sale: uid(260), state: 'distinct' })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [review(uid(160), ['distinct'])] })
        const aAlone = await evidence(q, COMPANY_A, OPENING_A, 2026, 2)

        await addLegacy(q, { id: uid(161), company: COMPANY_B, year: 2026, month: 2 })
        await addSale(q, { id: uid(261), company: COMPANY_B, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_B, opening: OPENING_B, legacy: uid(161), sale: uid(261), state: 'linked' })
        await addOpening(q, { id: OPENING_B, company: COMPANY_B, reviews: [review(uid(161), ['linked'])] })
        const a = await evidence(q, COMPANY_A, OPENING_A, 2026, 2)
        return { a, aAlone }
      })
      expect(a).toEqual(aAlone)
      expect(a.linkCounts).toMatchObject({ distinct: 1, linked: 0 })
    })
  })

  describe('somente leitura', () => {
    it('não altera nenhuma tabela de origem ao ser chamada', async () => {
      const tables = ['public.opening_overlap_decisions', 'public.legacy_sales_records', 'public.sales', 'public.company_openings']
      const counts = async (q: Query) => {
        const out: number[] = []
        for (const t of tables) out.push(Number((await q(`select count(*) as n from ${t}`)).rows[0]!.n))
        return out
      }
      await synthetic(async (q) => {
        await addLegacy(q, { id: uid(170), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(270), company: COMPANY_A, year: 2026, month: 2 })
        await addDecision(q, { company: COMPANY_A, opening: OPENING_A, legacy: uid(170), sale: uid(270), state: 'linked' })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [review(uid(170), ['linked'])] })
        const before = await counts(q)
        await evidence(q, COMPANY_A, OPENING_A, 2026, 2)
        expect(await counts(q)).toEqual(before)
      })
    })

    it('a transação sintética termina em rollback: nada persiste', async () => {
      const count = async (): Promise<number[]> => {
        const res = await pg.query(
          `select (select count(*) from public.company_openings) as o, (select count(*) from public.legacy_sales_records) as l,
                  (select count(*) from public.sales) as s, (select count(*) from public.opening_overlap_decisions) as d`,
        )
        return Object.values(res.rows[0]!).map(Number)
      }
      const before = await count()
      await synthetic(async (q) => {
        await addLegacy(q, { id: uid(180), company: COMPANY_A, year: 2026, month: 2 })
        await addSale(q, { id: uid(280), company: COMPANY_A, year: 2026, month: 2 })
        await addOpening(q, { id: OPENING_A, company: COMPANY_A, reviews: [] })
        expect((await q('select count(*) as n from public.company_openings where id = $1', [OPENING_A])).rows[0]!.n).toBe('1')
      })
      expect(await count()).toEqual(before)
    })
  })
})
