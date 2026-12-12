#!/usr/bin/env node
/**
 * MVP-02 / CA-19 (parte Auth): login novo no Auth real do destino, com identidades sintéticas restauradas.
 *
 * Complementa `verify-mvp02-restore-rehearsal.mjs` (que prova só o Postgres) e reutiliza os helpers e a
 * guarda dele. Aqui os DOIS lados são projetos Supabase locais descartáveis, com id e portas exclusivos
 * desta execução:
 *   - origem : `hm-mvp02-auth-o-<run>`, com as migrations do repo, usuários A e B e dados sintéticos;
 *   - destino: `hm-mvp02-auth-d-<run>`, com Auth e PostgREST próprios e SEM migrations do app.
 *
 * Restaura no destino: o dump `public`+`internal` e, de `auth`, só as linhas de `auth.users` e
 * `auth.identities` dos usuários referenciados por `company_memberships` (mesmos UUIDs e identidades),
 * em colunas permitidas. Ficam de fora senha/hash, sessões, refresh tokens, MFA, tokens de uso único e
 * `last_sign_in_at`. O login do destino usa uma senha nova, definida pelo próprio Auth do destino.
 *
 * Não lê DATABASE_URL, SUPABASE_URL nem chaves do ambiente. Credenciais e dump existem só em memória e no
 * diretório temporário desta execução, apagado no fim; nada vai ao log ou ao Git.
 *
 * Uso: node scripts/verify-mvp02-restore-auth-rehearsal.mjs      (exige Docker; sem argumentos)
 * Saída: linhas `OK <código>` / `FAIL <código>`; código de saída 0 só se tudo passar.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { provisionOwner } from './provision-owner.mjs'
import {
  WELL_KNOWN_PORTS,
  connectWhenReady,
  docker,
  freePorts,
  inspectContainer,
  parseEnv,
  pipeDump,
  pipeRestore,
  run,
  scrub,
  seedCompany,
  stable,
  writeSourceProject,
} from './verify-mvp02-restore-rehearsal.mjs'

process.noDeprecation = true
const EXCLUDED_SERVICES = 'realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'
const LOOPBACK = ['127.0.0.1', 'localhost', '::1']

/** Colunas de `auth.users` que identificam a conta. Nada que seja segredo, sessão ou estado de uso. */
const USER_COLUMNS = ['id', 'instance_id', 'aud', 'role', 'email', 'email_confirmed_at', 'raw_app_meta_data', 'raw_user_meta_data', 'is_super_admin', 'created_at', 'updated_at', 'is_sso_user', 'is_anonymous']
/** Colunas de token do GoTrue: o destino as recebe como texto vazio (o GoTrue falha ao ler NULL), nunca com o valor da origem. */
const EMPTY_TOKEN_COLUMNS = ['confirmation_token', 'recovery_token', 'email_change_token_new', 'email_change', 'email_change_token_current', 'phone_change', 'phone_change_token', 'reauthentication_token']
const IDENTITY_COLUMNS = ['id', 'provider_id', 'user_id', 'identity_data', 'provider', 'created_at', 'updated_at']
const JSON_COLUMNS = new Set(['raw_app_meta_data', 'raw_user_meta_data', 'identity_data'])

const results = []
function check(code, ok, detail = '') {
  results.push({ code, ok })
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${code}${detail ? ` — ${detail}` : ''}`)
  return ok
}

// ---------------------------------------------------------------------------
// Recusa de origem ou destino que não sejam os projetos efêmeros desta execução
// ---------------------------------------------------------------------------

/**
 * Lança `Error` com código `NAO_EFEMERO_*` quando o projeto Supabase não é, comprovadamente, desta execução:
 * Postgres e API em loopback, portas alocadas agora e fora da lista de portas conhecidas, contêineres do
 * banco e do Kong com o rótulo do projeto e publicando exatamente essas portas.
 */
export function assertEphemeralSupabase(role, target, own, inspect = inspectContainer) {
  const refuse = (code, why) => {
    throw Object.assign(new Error(`${role}: ${why}`), { code })
  }
  const expected = own[role]
  if (!expected) refuse('NAO_EFEMERO_PAPEL', 'papel desconhecido')
  if (!new RegExp(`^hm-mvp02-auth-[od]-${own.runId}$`).test(expected.projectId)) refuse('NAO_EFEMERO_PROJETO', 'id de projeto não é desta execução')
  if (own.origem.projectId === own.destino.projectId) refuse('NAO_EFEMERO_PROJETO_REPETIDO', 'origem e destino precisam ser projetos distintos')
  if (!LOOPBACK.includes(target.dbHost)) refuse('NAO_EFEMERO_HOST', 'só loopback é aceito')
  let api
  try {
    api = new URL(target.apiUrl)
  } catch {
    refuse('NAO_EFEMERO_API', 'URL da API inválida')
  }
  if (api.protocol !== 'http:' || !LOOPBACK.includes(api.hostname) || api.pathname !== '/' || api.username || api.password) refuse('NAO_EFEMERO_API', 'a API precisa ser http em loopback, sem caminho nem credencial')
  const apiPort = Number(api.port)
  if (WELL_KNOWN_PORTS.has(target.dbPort) || WELL_KNOWN_PORTS.has(apiPort)) refuse('NAO_EFEMERO_PORTA_PADRAO', 'porta de instância conhecida')
  if (target.dbPort !== expected.dbPort) refuse('NAO_EFEMERO_PORTA_DESCONHECIDA', 'porta do banco não alocada por esta execução')
  if (apiPort !== expected.apiPort) refuse('NAO_EFEMERO_PORTA_API_DESCONHECIDA', 'porta da API não alocada por esta execução')
  if (target.container !== `supabase_db_${expected.projectId}`) refuse('NAO_EFEMERO_CONTEINER', 'contêiner do banco não é o desta execução')
  for (const [name, port] of [[target.container, target.dbPort], [`supabase_kong_${expected.projectId}`, apiPort]]) {
    const info = inspect(name)
    if (!info) refuse('NAO_EFEMERO_INEXISTENTE', 'contêiner não encontrado')
    if (info.labels['com.supabase.cli.project'] !== expected.projectId) refuse('NAO_EFEMERO_SEM_ROTULO', 'contêiner sem o rótulo desta execução')
    if (!info.published.some((binding) => binding.port === port)) refuse('NAO_EFEMERO_PORTA_NAO_PUBLICADA', 'porta não publicada pelo contêiner')
  }
}

function refusalSelfTest(own) {
  const published = (...ports) => ({ labels: { 'com.supabase.cli.project': own.origem.projectId }, published: ports.map((port) => ({ host: '127.0.0.1', port })) })
  const healthy = (name) => (name.startsWith('supabase_kong_') ? published(own.origem.apiPort) : published(own.origem.dbPort))
  const none = () => null
  const good = { dbHost: '127.0.0.1', dbPort: own.origem.dbPort, apiUrl: `http://127.0.0.1:${own.origem.apiPort}`, container: `supabase_db_${own.origem.projectId}` }
  const cases = [
    ['NAO_EFEMERO_HOST', { ...good, dbHost: 'db.exemplo.invalid' }, none],
    ['NAO_EFEMERO_API', { ...good, apiUrl: 'https://api.exemplo.invalid' }, none],
    ['NAO_EFEMERO_API', { ...good, apiUrl: `http://127.0.0.1:${own.origem.apiPort}/rest/v1` }, none],
    ['NAO_EFEMERO_PORTA_PADRAO', { ...good, dbPort: 54322 }, none],
    ['NAO_EFEMERO_PORTA_PADRAO', { ...good, apiUrl: 'http://127.0.0.1:54321' }, none],
    ['NAO_EFEMERO_PORTA_DESCONHECIDA', { ...good, dbPort: own.origem.dbPort + 1 }, none],
    ['NAO_EFEMERO_PORTA_API_DESCONHECIDA', { ...good, apiUrl: `http://127.0.0.1:${own.origem.apiPort + 1}` }, none],
    ['NAO_EFEMERO_CONTEINER', { ...good, container: 'supabase_db_hardware-manager' }, none],
    ['NAO_EFEMERO_INEXISTENTE', good, none],
    ['NAO_EFEMERO_SEM_ROTULO', good, () => ({ labels: {}, published: [] })],
    ['NAO_EFEMERO_PORTA_NAO_PUBLICADA', good, () => published()],
  ]
  let allRefused = true
  const attempt = (role, target, inspect, expectedCode, ownOverride = own) => {
    try {
      assertEphemeralSupabase(role, target, ownOverride, inspect)
      allRefused = false
    } catch (error) {
      if (error.code !== expectedCode) allRefused = false
    }
  }
  for (const [code, target, inspect] of cases) attempt('origem', target, inspect, code)
  attempt('origem', { ...good, container: `supabase_db_hm-mvp02-auth-o-${'0'.repeat(8)}` }, none, 'NAO_EFEMERO_CONTEINER')
  attempt('destino', { ...good, dbPort: own.destino.dbPort, apiUrl: `http://127.0.0.1:${own.destino.apiPort}`, container: `supabase_db_${own.origem.projectId}` }, none, 'NAO_EFEMERO_CONTEINER')
  attempt('origem', good, healthy, 'NAO_EFEMERO_PROJETO_REPETIDO', { ...own, destino: { ...own.destino, projectId: own.origem.projectId } })
  let validAccepted = true
  try {
    assertEphemeralSupabase('origem', good, own, healthy)
  } catch {
    validAccepted = false
  }
  check('RECUSA-NAO-EFEMERO-AUTH', allRefused && validAccepted, `${cases.length + 3} alvos inválidos recusados com código próprio; alvo válido aceito`)
}

// ---------------------------------------------------------------------------
// Projeto Supabase descartável (origem ou destino)
// ---------------------------------------------------------------------------

async function startProject(workdir, projectId, ports, { withMigrations }) {
  await writeSourceProject(workdir, projectId, ports)
  if (!withMigrations) {
    // O destino recebe só o que o restauro traz: nada do app existe nele antes.
    await rm(join(workdir, 'supabase', 'migrations'), { recursive: true, force: true })
    await mkdir(join(workdir, 'supabase', 'migrations'), { recursive: true })
  }
  const start = run('npx', ['supabase', 'start', '--workdir', workdir, '--exclude', EXCLUDED_SERVICES])
  if (start.status !== 0) throw new Error(`supabase start (${projectId}) falhou:\n${scrub(start.stdout + start.stderr).slice(-1500)}`)
  const env = parseEnv(run('npx', ['supabase', 'status', '--workdir', workdir, '-o', 'env']).stdout)
  const keys = { apiUrl: env.API_URL, databaseUrl: env.DB_URL, publishableKey: env.PUBLISHABLE_KEY || env.ANON_KEY, serviceRoleKey: env.SERVICE_ROLE_KEY }
  if (!keys.apiUrl || !keys.databaseUrl || !keys.publishableKey || !keys.serviceRoleKey) throw new Error(`Status incompleto de ${projectId}.`)
  return keys
}

function stopProject(workdir, projectId) {
  run('npx', ['supabase', 'stop', '--workdir', workdir, '--project-id', projectId, '--no-backup'])
  const leftovers = docker(['ps', '-aq', '--filter', `label=com.supabase.cli.project=${projectId}`]).stdout.split(/\s+/).filter(Boolean)
  if (leftovers.length) docker(['rm', '-f', '-v', ...leftovers])
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }

// ---------------------------------------------------------------------------
// Restauração mínima de identidade (auth.users e auth.identities)
// ---------------------------------------------------------------------------

async function columnsOf(client, table) {
  const res = await client.query("select column_name from information_schema.columns where table_schema = 'auth' and table_name = $1", [table])
  return new Set(res.rows.map((row) => row.column_name))
}

async function restoreIdentities(sourcePg, destPg) {
  const [userSource, userDest, identitySource, identityDest] = await Promise.all([columnsOf(sourcePg, 'users'), columnsOf(destPg, 'users'), columnsOf(sourcePg, 'identities'), columnsOf(destPg, 'identities')])
  const userColumns = USER_COLUMNS.filter((name) => userSource.has(name) && userDest.has(name))
  const tokenColumns = EMPTY_TOKEN_COLUMNS.filter((name) => userDest.has(name))
  const identityColumns = IDENTITY_COLUMNS.filter((name) => identitySource.has(name) && identityDest.has(name))
  const users = (await sourcePg.query(`select ${userColumns.join(', ')} from auth.users where id in (select user_id from public.company_memberships) order by id`)).rows
  const identities = (await sourcePg.query(`select ${identityColumns.join(', ')} from auth.identities where user_id in (select user_id from public.company_memberships) order by id`)).rows
  const value = (column, row) => (JSON_COLUMNS.has(column) && row[column] !== null ? JSON.stringify(row[column]) : row[column])
  for (const user of users) {
    const columns = [...userColumns, ...tokenColumns]
    const params = [...userColumns.map((column) => value(column, user)), ...tokenColumns.map(() => '')]
    await destPg.query(`insert into auth.users (${columns.join(', ')}) values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, params)
  }
  for (const identity of identities) {
    await destPg.query(`insert into auth.identities (${identityColumns.join(', ')}) values (${identityColumns.map((_, i) => `$${i + 1}`).join(', ')})`, identityColumns.map((column) => value(column, identity)))
  }
  return { users: users.length, identities: identities.length, userColumns, identityColumns }
}

/** Contas e identidades sem nenhum segredo, na mesma forma nos dois lados. */
async function identityDigest(client) {
  const users = (
    await client.query(
      `select id::text, instance_id::text, aud, role, email, (email_confirmed_at is not null) as confirmado, raw_app_meta_data, raw_user_meta_data
         from auth.users where id in (select user_id from public.company_memberships) order by id`,
    )
  ).rows
  const identities = (
    await client.query(
      `select id::text, user_id::text, provider, provider_id, identity_data from auth.identities
        where user_id in (select user_id from public.company_memberships) order by id`,
    )
  ).rows
  return { users, identities }
}

async function tableDigest(client, table) {
  const res = await client.query(`select count(*)::text as n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h from public.${table} t`)
  return `${res.rows[0].n}:${res.rows[0].h}`
}

// ---------------------------------------------------------------------------
// Leituras pelo Auth e pelo PostgREST do destino
// ---------------------------------------------------------------------------

async function waitForRest(client, attempts = 30) {
  let last = ''
  for (let i = 0; i < attempts; i += 1) {
    const res = await client.from('companies').select('id')
    if (!res.error) return res.data
    last = res.error.message
    await new Promise((done) => setTimeout(done, 1500))
  }
  throw new Error(`PostgREST do destino não respondeu: ${scrub(last)}`)
}

const flows = (overview) => [overview?.cash_filtered?.total_inflows_cents, overview?.cash_filtered?.total_outflows_cents, overview?.cash_filtered?.net_registered_movements_cents].map(String).join('/')

async function readSide(client, ownCompany, otherCompany) {
  const companies = await client.from('companies').select('id')
  const memberships = await client.from('company_memberships').select('company_id, user_id, role, status')
  const foreignCompany = await client.from('companies').select('id').eq('id', otherCompany)
  const cash = await client.from('cash_entries').select('company_id, amount_cents, entry_direction')
  const own = await client.rpc('query_company_financial_overview', { p_company_id: ownCompany })
  const foreign = await client.rpc('query_company_financial_overview', { p_company_id: otherCompany })
  return {
    companies: (companies.data ?? []).map((row) => row.id),
    memberships: (memberships.data ?? []).map((row) => `${row.company_id}|${row.user_id}|${row.role}|${row.status}`).sort(),
    foreignCompanyRows: foreignRows(foreignCompany),
    cashCompanies: [...new Set((cash.data ?? []).map((row) => row.company_id))],
    cashRows: (cash.data ?? []).map((row) => `${row.entry_direction}:${row.amount_cents}`).sort(),
    ownOverview: own.error ? `erro:${own.error.code ?? ''}` : flows(Array.isArray(own.data) ? own.data[0] : own.data),
    foreignOverview: foreign.error ? 'RECUSADO' : 'LEU',
  }
}

const foreignRows = (res) => (res.error ? `erro:${res.error.code ?? ''}` : res.data.length)

// ---------------------------------------------------------------------------

async function main() {
  if (process.argv.length !== 2) throw new Error('Uso: node scripts/verify-mvp02-restore-auth-rehearsal.mjs')
  if (docker(['info', '--format', '{{.ServerVersion}}']).status !== 0) {
    console.error('Docker indisponível: o ensaio exige Docker local. Nada foi criado.')
    process.exitCode = 2
    return
  }

  const runId = randomBytes(4).toString('hex')
  const own = {
    runId,
    origem: { projectId: `hm-mvp02-auth-o-${runId}` },
    destino: { projectId: `hm-mvp02-auth-d-${runId}` },
  }
  const before = new Set(docker(['ps', '-aq', '--no-trunc']).stdout.split(/\s+/).filter(Boolean))
  const sourcePorts = await freePorts(8)
  const destPorts = await freePorts(8)
  // Ordem das portas em supabase/config.jsonc: api, db, shadow, pooler, studio, smtp, inspector, analytics.
  const portsOf = ([api, db, shadow, pooler, studio, smtp, analytics, inspector]) => ({ api, db, list: [api, db, shadow, pooler, studio, smtp, inspector, analytics] })
  const sp = portsOf(sourcePorts)
  const dp = portsOf(destPorts)
  if (new Set([...sp.list, ...dp.list]).size !== 16) throw new Error('Portas repetidas entre origem e destino.')
  own.origem.apiPort = sp.api
  own.origem.dbPort = sp.db
  own.destino.apiPort = dp.api
  own.destino.dbPort = dp.db
  const workdirs = { origem: await mkdtemp(join(tmpdir(), `${own.origem.projectId}-`)), destino: await mkdtemp(join(tmpdir(), `${own.destino.projectId}-`)) }
  const created = { origem: false, destino: false }
  let sourcePg
  let destPg

  try {
    check('INICIO', true, `origem ${own.origem.projectId} e destino ${own.destino.projectId}; nenhuma instância existente é lida ou alterada`)
    refusalSelfTest(own)

    created.origem = true
    const source = await startProject(workdirs.origem, own.origem.projectId, sp.list, { withMigrations: true })
    created.destino = true
    const dest = await startProject(workdirs.destino, own.destino.projectId, dp.list, { withMigrations: false })

    const targetOf = (role, keys) => {
      const db = new URL(keys.databaseUrl)
      return { dbHost: db.hostname, dbPort: Number(db.port), apiUrl: keys.apiUrl, container: `supabase_db_${own[role].projectId}` }
    }
    assertEphemeralSupabase('origem', targetOf('origem', source), own)
    check('ORIGEM-EFEMERA-AUTH', true, 'projeto Supabase recém-criado, banco e API em portas próprias')
    assertEphemeralSupabase('destino', targetOf('destino', dest), own)
    sourcePg = await connectWhenReady({ connectionString: source.databaseUrl })
    destPg = await connectWhenReady({ connectionString: dest.databaseUrl })
    const destState = (await destPg.query("select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','internal'))::int as relacoes, (select count(*) from auth.users)::int as usuarios, (select count(*) from auth.identities)::int as identidades")).rows[0]
    if (!check('DESTINO-EFEMERO-AUTH', destState.relacoes === 0 && destState.usuarios === 0 && destState.identidades === 0, 'Auth e PostgREST próprios, sem relações do app, sem usuários nem identidades')) {
      throw new Error('Restauração cancelada antes de escrever no destino: ele não está vazio.')
    }

    // --- Semeadura na origem: A e B ----------------------------------------
    const today = (await sourcePg.query("select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d")).rows[0].d
    const sourcePassword = `Origem!${randomBytes(9).toString('hex')}`
    const people = {}
    for (const key of ['a', 'b']) {
      const owner = await provisionOwner({ supabaseUrl: source.apiUrl, serviceRoleKey: source.serviceRoleKey, email: `mvp02-auth-${key}-${runId}@exemplo.invalid`, password: sourcePassword, companyName: `Ensaio Auth ${key.toUpperCase()} ${runId}`, timezone: 'America/Sao_Paulo' })
      const client = createClient(source.apiUrl, source.publishableKey, clientOptions)
      const signIn = await client.auth.signInWithPassword({ email: owner.email, password: sourcePassword })
      if (signIn.error) throw new Error(`Login sintético de ${key} na origem falhou.`)
      people[key] = { client, userId: owner.userId, companyId: owner.company.id, email: owner.email, sourceRefresh: signIn.data.session.refresh_token, sourceSessionId: null }
    }
    await seedCompany({ ...people.a, sourcePg, runId, key: 'a', today, allocated: 100_000, listed: 150_000, expenseCents: 30_000, partial: { total: 20_000, paid: 5_000 } })
    await seedCompany({ ...people.b, sourcePg, runId, key: 'b', today, allocated: 60_000, listed: 90_000, expenseCents: 12_345 })
    const sourceSessions = (await sourcePg.query('select id::text from auth.sessions order by id')).rows.map((row) => row.id)
    check('SEMEADURA', sourceSessions.length === 2, 'duas empresas com dados sintéticos pelas RPCs reais; duas sessões na origem')

    // --- Backup e restauração ----------------------------------------------
    const dump = join(workdirs.origem, 'app.dump')
    await pipeDump(`supabase_db_${own.origem.projectId}`, ['pg_dump', '-U', 'postgres', '-d', 'postgres', '-Fc', '-n', 'public', '-n', 'internal'], dump)
    check('BACKUP', true, 'pg_dump -Fc dos schemas public e internal')

    assertEphemeralSupabase('destino', targetOf('destino', dest), own)
    const restored = await restoreIdentities(sourcePg, destPg)
    check('IDENTIDADES-RESTAURADAS', restored.users === 2 && restored.identities === 2, `${restored.users} usuários e ${restored.identities} identidades; colunas de users: ${restored.userColumns.length} permitidas, sem senha, sessão ou token`)
    await destPg.query('drop schema public')
    await pipeRestore(`supabase_db_${own.destino.projectId}`, ['pg_restore', '-U', 'supabase_admin', '-d', 'postgres', '--exit-on-error', '--single-transaction'], dump)
    await destPg.query("notify pgrst, 'reload schema'")
    check('RESTAURACAO', true, 'pg_restore em transação única, sem erros')

    // --- Mesmas identidades e memberships -----------------------------------
    const sameIdentity = stable(await identityDigest(sourcePg)) === stable(await identityDigest(destPg))
    check('IDENTIDADE-IGUAL', sameIdentity, 'mesmos UUIDs, e-mails, metadados e identidades (id, provider, provider_id, dados) nos dois Auth')
    const [companiesSource, companiesDest, membersSource, membersDest] = [await tableDigest(sourcePg, 'companies'), await tableDigest(destPg, 'companies'), await tableDigest(sourcePg, 'company_memberships'), await tableDigest(destPg, 'company_memberships')]
    check('MEMBERSHIPS-IGUAIS', companiesSource === companiesDest && membersSource === membersDest && !membersDest.startsWith('0:'), `empresas ${companiesDest.split(':')[0]} e memberships ${membersDest.split(':')[0]}, com o mesmo digest de linhas`)

    // --- Nenhum segredo portado ----------------------------------------------
    const ids = [people.a.userId, people.b.userId]
    const carried = (
      await destPg.query(
        `select (select count(*) from auth.users where id = any($1::uuid[]) and coalesce(encrypted_password, '') <> '')::int as senhas,
                (select count(*) from auth.sessions where user_id = any($1::uuid[]))::int as sessoes,
                (select count(*) from auth.refresh_tokens where user_id = any($2::text[]))::int as refresh,
                (select count(*) from auth.mfa_factors where user_id = any($1::uuid[]))::int as mfa,
                (select count(*) from auth.one_time_tokens where user_id = any($1::uuid[]))::int as tokens`,
        [ids, ids],
      )
    ).rows[0]
    const destAnon = () => createClient(dest.apiUrl, dest.publishableKey, clientOptions)
    const reusedSourcePassword = await destAnon().auth.signInWithPassword({ email: people.a.email, password: sourcePassword })
    const reusedRefresh = await destAnon().auth.refreshSession({ refresh_token: people.a.sourceRefresh })
    check(
      'SEM-SEGREDOS-PORTADOS',
      Object.values(carried).every((n) => n === 0) && Boolean(reusedSourcePassword.error) && Boolean(reusedRefresh.error),
      `destino antes do login: senhas ${carried.senhas}, sessões ${carried.sessoes}, refresh ${carried.refresh}, MFA ${carried.mfa}, tokens ${carried.tokens}; senha da origem e refresh token da origem recusados pelo Auth do destino`,
    )

    // --- Login novo no Auth do destino ---------------------------------------
    const destPassword = `Destino!${randomBytes(9).toString('hex')}`
    const admin = createClient(dest.apiUrl, dest.serviceRoleKey, clientOptions)
    for (const key of ['a', 'b']) {
      const updated = await admin.auth.admin.updateUserById(people[key].userId, { password: destPassword })
      if (updated.error) throw new Error(`Senha nova do destino para ${key} não foi definida: ${scrub(updated.error.message)}`)
    }
    const wrongPassword = await destAnon().auth.signInWithPassword({ email: people.a.email, password: `${destPassword}x` })
    check('SENHA-ERRADA-RECUSADA', Boolean(wrongPassword.error), 'controle negativo: senha incorreta não entra no Auth do destino')

    const destSession = {}
    for (const key of ['a', 'b']) {
      const client = destAnon()
      const signIn = await client.auth.signInWithPassword({ email: people[key].email, password: destPassword })
      const user = signIn.data?.user
      const fetched = signIn.error ? null : await client.auth.getUser()
      const identities = (fetched?.data?.user?.identities ?? []).map((identity) => `${identity.provider}:${identity.identity_id}`)
      const expectedIdentities = (await sourcePg.query('select provider, id::text as id from auth.identities where user_id = $1', [people[key].userId])).rows.map((row) => `${row.provider}:${row.id}`)
      const mismatches = [
        user?.id === people[key].userId ? null : 'uuid',
        user?.email === people[key].email ? null : 'email',
        fetched?.data?.user?.id === people[key].userId ? null : 'getUser',
        stable(identities) === stable(expectedIdentities) ? null : `identidades ${identities.length}/${expectedIdentities.length}`,
      ].filter(Boolean)
      const ok = !signIn.error && mismatches.length === 0
      check(`LOGIN-NOVO-DESTINO-${key.toUpperCase()}`, ok, ok ? `login com senha nova no Auth do destino; mesmo UUID, e-mail e identidade; token validado pelo Auth (getUser)` : `falhou: ${scrub(signIn.error?.message ?? `divergem ${mismatches.join(', ')}`)}`)
      if (!ok) throw new Error('Login no destino falhou; ensaio interrompido.')
      destSession[key] = { client }
    }
    const destSessions = (await destPg.query('select id::text from auth.sessions order by id')).rows.map((row) => row.id)
    check('SESSOES-NOVAS', destSessions.length === 2 && destSessions.every((id) => !sourceSessions.includes(id)), 'as 2 sessões do destino nasceram no login novo e não coincidem com as da origem')

    // --- Isolamento A/B por Auth + PostgREST, e saldo -------------------------
    await waitForRest(destSession.a.client)
    const sourceView = { a: await readSide(people.a.client, people.a.companyId, people.b.companyId), b: await readSide(people.b.client, people.b.companyId, people.a.companyId) }
    const destView = { a: await readSide(destSession.a.client, people.a.companyId, people.b.companyId), b: await readSide(destSession.b.client, people.b.companyId, people.a.companyId) }
    const leaks = []
    for (const [key, other] of [['a', 'b'], ['b', 'a']]) {
      const view = destView[key]
      if (stable(view.companies) !== stable([people[key].companyId])) leaks.push(`${key}:empresas`)
      if (view.foreignCompanyRows !== 0) leaks.push(`${key}:empresa-${other}`)
      if (stable(view.memberships) !== stable([`${people[key].companyId}|${people[key].userId}|owner|active`])) leaks.push(`${key}:memberships`)
      if (stable(view.cashCompanies) !== stable([people[key].companyId])) leaks.push(`${key}:caixa`)
      if (view.foreignOverview !== 'RECUSADO') leaks.push(`${key}:resumo-de-${other}`)
      if (stable(view) !== stable(sourceView[key])) leaks.push(`${key}:diferente-da-origem`)
    }
    const anonymous = await readSide(destAnon(), people.a.companyId, people.b.companyId)
    if (anonymous.companies.length !== 0 || anonymous.cashRows.length !== 0 || anonymous.foreignOverview !== 'RECUSADO') leaks.push('anonimo')
    check('ISOLAMENTO-AB-AUTH-POSTGREST', leaks.length === 0, leaks.length ? `vazamentos: ${leaks.join(', ')}` : 'A e B autenticados no destino veem só a própria empresa, o próprio membership e o próprio caixa; a outra empresa e o resumo dela são recusados; o acesso anônimo não vê nada; tudo igual à origem')
    check('SALDO-A-DESTINO', destView.a.ownOverview === '150000/35000/115000' && destView.a.ownOverview === sourceView.a.ownOverview, `entradas/saídas/líquido via login no destino: ${destView.a.ownOverview}; origem: ${sourceView.a.ownOverview}`)
    check('SALDO-B-DESTINO', destView.b.ownOverview === '90000/12345/77655' && destView.b.ownOverview === sourceView.b.ownOverview, `entradas/saídas/líquido via login no destino: ${destView.b.ownOverview}; origem: ${sourceView.b.ownOverview}`)
  } catch (error) {
    check('EXECUCAO', false, scrub(error?.message ?? String(error)).slice(0, 1200))
  } finally {
    await sourcePg?.end().catch(() => {})
    await destPg?.end().catch(() => {})
    // Encerra só o que esta execução criou, pelo id de cada projeto.
    for (const role of ['destino', 'origem']) {
      if (created[role]) stopProject(workdirs[role], own[role].projectId)
    }
    for (const role of ['origem', 'destino']) await rm(workdirs[role], { recursive: true, force: true })
    const after = new Set(docker(['ps', '-aq', '--no-trunc']).stdout.split(/\s+/).filter(Boolean))
    const mine = docker(['ps', '-a', '--format', '{{.Names}}']).stdout.split(/\s+/).filter((name) => name.includes(runId))
    const volumes = docker(['volume', 'ls', '-q']).stdout.split(/\s+/).filter((name) => name.includes(runId))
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
