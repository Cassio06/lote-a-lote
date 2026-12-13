import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, request } from 'node:http'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { createClient } from '@supabase/supabase-js'
import { provisionOwner } from '../provision-owner.mjs'
import { connectWhenReady, docker, freePorts, inspectContainer, parseEnv, run, seedCompany, stable, WELL_KNOWN_PORTS, writeSourceProject } from '../verify-mvp02-restore-rehearsal.mjs'
import { fingerprint, withTemporaryDirectory } from './runtime.mjs'
import { expiredKeys, newKey } from './storage.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const VITE = resolve(HERE, '../../node_modules/vite/bin/vite.js')
const EXCLUDED = 'realtime,storage-api,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'
const SYNTHETIC_HOST = 'https://hm-mvp02-proof.supabase.co'
const DAY = 86_400_000
const ID = randomUUID().slice(0, 12)
const exec = promisify(execFile)

async function invoke(file, args, env, status = 0) {
  const result = await exec(process.execPath, [file, ...args], { env }).catch((error) => error)
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  assert.equal(result.code ?? 0, status, `${file} terminou com status inesperado. ${output.trim().slice(0, 500)}`)
  return output
}

async function startSupabase(workdir, project, migrations) {
  await writeSourceProject(workdir, project.projectId, project.ports)
  const path = join(workdir, 'supabase', 'config.jsonc')
  let config = (await readFile(path, 'utf8')).replace('// "auto_expose_new_tables": true,', '"auto_expose_new_tables": false,')
  if (!migrations) {
    config = config.replace(/("migrations":\s*\{[^]*?"enabled":\s*)true/, '$1false')
  }
  await writeFile(path, config)
  const started = run('npx', ['supabase', 'start', '--workdir', workdir, '--exclude', EXCLUDED])
  assert.equal(started.status, 0, `Supabase descartável ${project.projectId} falhou ao iniciar.`)
  const env = parseEnv(run('npx', ['supabase', 'status', '--workdir', workdir, '-o', 'env']).stdout)
  assert.ok(env.API_URL && env.DB_URL && env.SERVICE_ROLE_KEY && (env.PUBLISHABLE_KEY || env.ANON_KEY), 'Status incompleto do Supabase descartável.')
  for (const [service, address, port] of [['db', env.DB_URL, project.dbPort], ['kong', env.API_URL, project.apiPort]]) {
    const url = new URL(address)
    const own = inspectContainer(`supabase_${service}_${project.projectId}`)
    assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === port && !WELL_KNOWN_PORTS.has(port), 'Destino local inesperado.')
    assert.ok(own?.labels['com.supabase.cli.project'] === project.projectId && own.published.some((binding) => binding.port === port), 'Contêiner fora do ensaio.')
  }
  return env
}

function stopSupabase(workdir, { projectId }) {
  run('npx', ['supabase', 'stop', '--workdir', workdir, '--project-id', projectId, '--no-backup'])
  const ids = docker(['ps', '-aq', '--filter', `label=com.supabase.cli.project=${projectId}`]).stdout.trim().split(/\s+/).filter(Boolean)
  if (ids.length) docker(['rm', '-f', '-v', ...ids])
}

function assertSupabaseClean({ projectId }) {
  for (const args of [['ps', '-aq'], ['volume', 'ls', '-q'], ['network', 'ls', '-q']]) {
    const result = docker([...args, '--filter', `name=${projectId}`])
    assert.equal(result.status, 0)
    assert.equal(result.stdout.trim(), '', 'Restou um recurso Docker deste ensaio.')
  }
}

async function waitForServer(url, child) {
  for (let i = 0; i < 120; i += 1) {
    if (child?.exitCode !== null) break
    try {
      return await fetch(url, { signal: AbortSignal.timeout(1000) })
    } catch {
      await new Promise((done) => setTimeout(done, 250))
    }
  }
  throw new Error('O servidor local do ensaio não ficou disponível.')
}

function startLocal(program, args, dir, children) {
  const child = spawn(program, args, { cwd: dir, stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
  child.on('error', () => {})
  children.push(child)
  return child
}

async function stopLocal(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  const closed = new Promise((done) => child.once('close', done))
  if (process.platform === 'win32') run('taskkill', ['/pid', String(child.pid), '/t', '/f'])
  else child.kill('SIGTERM')
  await closed
}

async function brokenUpload(port, upstream, servers) {
  const requests = []
  const server = createServer((incoming, response) => {
    requests.push(incoming.method)
    if (incoming.method === 'PUT') {
      incoming.resume()
      response.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>')
      return
    }
    const remote = request(new URL(incoming.url, upstream), { method: incoming.method, headers: incoming.headers }, (reply) => {
      response.writeHead(reply.statusCode, reply.headers)
      reply.pipe(response)
    })
    remote.on('error', () => response.writeHead(502).end())
    incoming.pipe(remote)
  })
  await new Promise((done) => server.listen(port, '127.0.0.1', done))
  servers.push(server)
  return requests
}

async function digest(client) {
  await client.query("set timezone = 'UTC'")
  const { rows } = await client.query(`select schemaname, tablename from pg_tables
    where schemaname in ('public','internal') order by 1, 2`)
  const result = {}
  const ident = (s) => `"${s.replaceAll('"', '""')}"`
  for (const { schemaname, tablename } of rows) {
    const name = `${ident(schemaname)}.${ident(tablename)}`
    result[name] = (await client.query(`select count(*)::text, md5(coalesce(string_agg(row_to_json(t)::text, ' ' order by row_to_json(t)::text), ''))
      from ${name} t`)).rows[0]
  }
  for (const [key, query] of Object.entries({
    users: "select to_jsonb(u) - array['encrypted_password', 'last_sign_in_at', 'confirmation_sent_at', 'invited_at', 'recovery_sent_at', 'email_change_sent_at', 'email_change_confirm_status', 'phone', 'phone_confirmed_at', 'phone_change_sent_at', 'banned_until', 'reauthentication_sent_at', 'deleted_at', 'is_disabled', 'password_hash', 'password_updated_at'] as value from auth.users u",
    identities: 'select to_jsonb(i) - \'last_sign_in_at\' as value from auth.identities i',
    migrations: 'select to_jsonb(m) as value from supabase_migrations.schema_migrations m',
  })) {
    result[key] = (await client.query(`select count(*)::text, md5(string_agg(t.value::text, ' ' order by t.value::text)) from (${query}) t`)).rows[0]
  }
  return result
}

async function verifyBrowser(dir, ports, source, owner, password, children) {
  const [port, inspector] = ports
  const dist = join(dir, 'dist')
  await invoke(VITE, ['build', '--outDir', dist], {
    ...process.env, VITE_SUPABASE_URL: SYNTHETIC_HOST, VITE_SUPABASE_PUBLISHABLE_KEY: source.PUBLISHABLE_KEY || source.ANON_KEY,
  })
  const wrangler = startLocal(process.execPath, [resolve(process.env.MVP02_WRANGLER_BIN), 'pages', 'dev', dist,
    '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector), '--persist-to', dir], dir, children)
  const url = `http://127.0.0.1:${port}`
  await waitForServer(url, wrangler)
  for (const path of ['/', '/redefinir-senha', '/rota-da-spa']) {
    const response = await fetch(`${url}${path}`)
    assert.equal(response.status, 200, `Pages não serviu a SPA em ${path}.`)
    assert.match(response.headers.get('content-security-policy') ?? '', /connect-src[^;]+https:\/\/\*\.supabase\.co[^;]+wss:\/\/\*\.supabase\.co/)
    assert.match(await response.text(), /<div id="root">/)
  }
  const { chromium } = await import(pathToFileURL(resolve(process.env.MVP02_PLAYWRIGHT_MODULE)).href)
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const violations = []
    page.on('console', (entry) => {
      if (/Content Security Policy|violates.*directive/i.test(entry.text())) violations.push(entry.type())
    })
    page.on('pageerror', () => violations.push('exceção na página'))
    await page.addInitScript(() => {
      globalThis.policyViolations = []
      globalThis.document.addEventListener('securitypolicyviolation', (event) => globalThis.policyViolations.push(event.effectiveDirective))
    })
    // Chromium aplica a CSP ao host HTTPS de produção. As chamadas permitidas são encaminhadas ao Supabase descartável.
    await page.route(`${SYNTHETIC_HOST}/**`, async (route) => {
      const original = new URL(route.request().url())
      const response = await fetch(new URL(original.pathname + original.search, source.API_URL), {
        method: route.request().method(), headers: route.request().headers(), body: route.request().postDataBuffer() ?? undefined,
      })
      await route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: {
        'access-control-allow-origin': url, 'content-type': response.headers.get('content-type') ?? 'application/json',
      } })
    })
    await page.goto(url)
    await page.getByLabel('E-mail', { exact: true }).fill(owner.email)
    await page.getByLabel('Senha', { exact: true }).fill(password)
    const login = page.waitForResponse((response) => response.url().includes('/auth/v1/token') && response.ok())
    await page.getByRole('button', { name: 'Entrar', exact: true }).click()
    await login
    await page.getByText(owner.company.name, { exact: true }).first().waitFor()
    const inventory = page.waitForResponse((response) => response.url().endsWith('/rpc/query_company_inventory') && response.ok())
    await page.getByRole('button', { name: 'Estoque', exact: true }).first().click()
    assert.match(await (await inventory).text(), /Placa sintética a/)
    await page.getByText('Placa sintética a', { exact: true }).first().waitFor()
    assert.deepEqual(await page.evaluate(() => globalThis.policyViolations), [])
    assert.deepEqual(violations, [])
  } finally {
    await browser.close()
  }
}

async function main(dir) {
  const ports = await freePorts(20)
  const makeProject = (role, list) => ({ projectId: `hm-mvp02-backup-${role}-${ID}`, apiPort: list[0], dbPort: list[1], ports: list })
  const own = { origem: makeProject('src', ports.slice(0, 8)), destino: makeProject('dst', ports.slice(8, 16)) }
  const dirs = Object.fromEntries(Object.keys(own).map((role) => [role, join(dir, role)]))
  const children = [], servers = [], databases = [], projects = []
  const temp = join(dir, 'backup-tmp')
  await mkdir(temp)
  try {
    const s3Url = `http://127.0.0.1:${ports[16]}`
    const moto = startLocal('moto_server', ['-H', '127.0.0.1', '-p', String(ports[16])], dir, children)
    await waitForServer(s3Url, moto)
    const requests = await brokenUpload(ports[17], s3Url, servers)
    const projectsEnv = {}
    for (const role of ['origem', 'destino']) {
      projects.push(role)
      const env = await startSupabase(dirs[role], own[role], role === 'origem')
      projectsEnv[role] = env
      databases.push(await connectWhenReady({ connectionString: env.DB_URL }))
    }
    const { origem: source, destino: target } = projectsEnv
    const [sourcePg, destPg] = databases
    await sourcePg.query(`grant select, insert, delete on public.companies to service_role;
      grant select, insert on public.company_memberships to service_role;`)
    const password = `Sintetica!${ID}`
    const owner = await provisionOwner({ supabaseUrl: source.API_URL, serviceRoleKey: source.SERVICE_ROLE_KEY,
      email: `${ID}@exemplo.invalid`, password, companyName: 'Empresa sintética MVP-02', timezone: 'America/Sao_Paulo' })
    const app = createClient(source.API_URL, source.PUBLISHABLE_KEY || source.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
    assert.equal((await app.auth.signInWithPassword({ email: owner.email, password })).error, null)
    const { rows: [{ today }] } = await sourcePg.query("select (now() at time zone 'America/Sao_Paulo')::date::text as today")
    await seedCompany({ client: app, sourcePg, companyId: owner.company.id, runId: ID, key: 'a', today, allocated: 100_000,
      listed: 150_000, expenseCents: 30_000, partial: { total: 20_000, paid: 5000 } })
    const identity = join(dir, 'age-key.txt')
    const wrongIdentity = join(dir, 'age-wrong-key.txt')
    for (const path of [identity, wrongIdentity]) assert.equal(run('age-keygen', ['-pq=false', '-o', path]).status, 0)
    const recipient = run('age-keygen', ['-y', identity]).stdout.trim()
    const bucket = `backup-sintetico-${ID}`
    const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp,
      BACKUP_DB_URL: source.DB_URL, BACKUP_DB_CA_PEM: '', BACKUP_AGE_RECIPIENT: recipient, BACKUP_S3_ENDPOINT: s3Url,
      BACKUP_S3_BUCKET: bucket, BACKUP_S3_KEY_ID: 'local-fixture', BACKUP_S3_SECRET_KEY: 'local-fixture',
      RESTORE_DB_URL: target.DB_URL, RESTORE_AGE_IDENTITY_FILE: identity }
    const aws = (...args) => {
      const result = run('aws', [...args, '--endpoint-url', s3Url], { env: { ...env, AWS_ACCESS_KEY_ID: env.BACKUP_S3_KEY_ID,
        AWS_SECRET_ACCESS_KEY: env.BACKUP_S3_SECRET_KEY, AWS_DEFAULT_REGION: 'us-east-1', AWS_PAGER: '' } })
      assert.equal(result.status, 0, `S3 local falhou em ${args[1]}.`)
      return result.stdout
    }
    aws('s3api', 'create-bucket', '--bucket', bucket)
    const put = (key, body) => aws('s3api', 'put-object', '--bucket', bucket, '--key', key, '--body', body)
    const keys = () => (JSON.parse(aws('s3api', 'list-objects-v2', '--bucket', bucket, '--output', 'json')).Contents ?? []).map((entry) => entry.Key)
    const now = new Date()
    const old = newKey(new Date(+now - 31 * DAY)), recent = newKey(new Date(+now - 29 * DAY))
    const boundary = newKey(new Date(+now - 30 * DAY)), other = old.replace('hardware-manager/', 'outro/')
    assert.deepEqual(expiredKeys([old, boundary, recent, other], recent, now), [old])
    assert.deepEqual(expiredKeys([old], old, now), [])
    const fixture = join(dir, 'old-object.txt')
    await writeFile(fixture, 'synthetic fixture')
    for (const key of [old, recent, other]) put(key, fixture)
    const backup = (change = {}, status = 0) => invoke(join(HERE, 'backup.mjs'), [], { ...env, ...change }, status)
    const restore = (key, change = {}, status = 0) => invoke(join(HERE, 'restore.mjs'), [key], { ...env, ...change }, status)
    const brokenEndpoint = `http://127.0.0.1:${ports[17]}`
    const unconfigured = Object.fromEntries(Object.keys(env).filter((name) => name.startsWith('BACKUP_')).map((name) => [name, ' \t']))
    assert.match(await backup(unconfigured), /::warning::Backup ignorado/)
    assert.deepEqual(requests, [])
    assert.equal((await backup({ BACKUP_AGE_RECIPIENT: '', BACKUP_S3_BUCKET: '', BACKUP_S3_ENDPOINT: brokenEndpoint }, 1)).trim(),
      'Configuração parcial do backup. Preencha BACKUP_AGE_RECIPIENT, BACKUP_S3_BUCKET.')
    assert.equal((await backup({ BACKUP_DB_URL: 'postgresql://synthetic:synthetic@backup.invalid/db', BACKUP_S3_ENDPOINT: brokenEndpoint }, 1)).trim(),
      'Configuração parcial do backup. Preencha BACKUP_DB_CA_PEM.')
    assert.deepEqual(requests, [])
    assert.match(await backup({ BACKUP_S3_ENDPOINT: brokenEndpoint }, 1), /Falha ao executar aws/)
    assert.ok(requests.length > 0 && requests.every((verb) => verb === 'PUT'))
    assert.ok(keys().includes(old))
    console.log('OK configuração ausente e parcial sem requisições S3, CA remota exigida e falha no PUT sem retenção')

    assert.match(await backup(), /enviada e verificada por download/)
    const listed = keys()
    const fresh = listed.filter((key) => ![old, recent, other].includes(key))
    assert.equal(fresh.length, 1)
    const [valid] = fresh
    assert.deepEqual(listed.sort(), [recent, other, valid].sort())
    const encrypted = join(dir, 'verified.tar.age')
    aws('s3api', 'get-object', '--bucket', bucket, '--key', valid, encrypted)
    const good = await fingerprint(encrypted)
    assert.ok(good.bytes > 0)
    const corrupt = Buffer.from(await readFile(encrypted))
    corrupt[corrupt.length - 1] ^= 1
    const corruptFile = join(dir, 'corrupt.tar.age')
    await writeFile(corruptFile, corrupt)
    const bad = newKey(new Date())
    put(bad, corruptFile)
    assert.match(await restore(valid, { RESTORE_AGE_IDENTITY_FILE: wrongIdentity }, 1), /não pôde ser decifrada/)
    assert.match(await restore(bad, {}, 1), /não pôde ser decifrada/)
    assert.equal((await destPg.query('select count(*)::int as n from auth.users')).rows[0].n, 0)
    console.log('OK retenção com datas simuladas, chave errada e arquivo corrompido')

    assert.match(await restore(valid), /Restauração concluída/)
    const origin = await digest(sourcePg), restored = await digest(destPg)
    const differences = Object.keys(origin).filter((key) => stable(origin[key]) !== stable(restored[key]))
    assert.deepEqual(differences, [], 'Digests ou contagens diferentes após restaurar.')
    assert.deepEqual(Object.keys(restored), Object.keys(origin))
    assert.ok(Object.keys(restored).length > 20)
    const auth = (await destPg.query(`select
      (select count(*)::int from auth.users where coalesce(encrypted_password, '') <> '') as passwords,
      (select count(*)::int from auth.sessions) as sessions,
      (select count(*)::int from auth.refresh_tokens) as tokens`)).rows[0]
    assert.deepEqual(auth, { passwords: 0, sessions: 0, tokens: 0 })
    assert.match(await restore(valid, {}, 1), /destino contém dados/)
    assert.deepEqual(await digest(destPg), restored)
    console.log(`OK restauração, destino ocupado recusado, ${Object.keys(restored).length} contagens e digests iguais`)

    const restoredPassword = `Restaurada!${ID}`
    const admin = createClient(target.API_URL, target.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
    assert.equal((await admin.auth.admin.updateUserById(owner.userId, { password: restoredPassword })).error, null)

    await sourcePg.query(`create schema capacity_fixture;
      create unlogged table capacity_fixture.padding (bytes bytea);
      alter table capacity_fixture.padding alter column bytes set storage external;
      insert into capacity_fixture.padding select decode(repeat('00', 180000), 'hex') from generate_series(1, 2000);`)
    const before = new Set(keys())
    const alert = await backup({}, 1)
    assert.match(alert, /enviada e verificada[\s\S]+passou de 70%/)
    assert.equal(keys().filter((key) => !before.has(key)).length, 1)
    assert.deepEqual(await readdir(temp), [], 'Restaram temporários de backup ou restauração.')
    console.log('OK alerta de 70% falhou após cópia verificada e diretório temporário limpo')

    await verifyBrowser(dir, ports.slice(18), target, owner, restoredPassword, children)
    console.log('OK Pages, build de produção, login e consulta sem violações CSP')
  } finally {
    await Promise.allSettled(databases.map((client) => client.end()))
    for (const server of servers) await new Promise((done) => server.close(done))
    await Promise.all(children.map(stopLocal))
    for (const role of projects.reverse()) stopSupabase(dirs[role], own[role])
    for (const role of projects) assertSupabaseClean(own[role])
    console.log('OK limpeza dos recursos do ensaio')
  }
}

if (!process.env.MVP02_WRANGLER_BIN || !process.env.MVP02_PLAYWRIGHT_MODULE) {
  console.error('Defina MVP02_WRANGLER_BIN e MVP02_PLAYWRIGHT_MODULE para o ensaio local.')
  process.exitCode = 1
} else {
  await withTemporaryDirectory(main)
}
