import { spawn } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

export class BackupError extends Error {}

export const required = (env, names) => names.filter((name) => !env[name]?.trim())
export const loopback = (hostname) => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)

// Keep child diagnostics private: Postgres and AWS errors can contain URLs, credentials or rows.
export function command(program, args, { env = {}, signal, output, capture = false, sqlDiagnostic = false } = {}) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/i.test(key)))
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      env: { ...system, ...env }, signal, windowsHide: true,
      stdio: ['ignore', output ?? (capture ? 'pipe' : 'ignore'), sqlDiagnostic ? 'pipe' : 'ignore'],
    })
    const chunks = []
    child.stdout?.on('data', (chunk) => chunks.push(chunk))
    let stderr = ''
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-4096) })
    child.on('error', () => {})
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'))
      else {
        // With psql VERBOSITY=sqlstate, emit only the code and the statement's file/line.
        const diagnostic = /(?:[\\/](before|app|after)\.sql:(\d+): )?(?:ERROR|FATAL):\s+([0-9A-Z]{5})\b/.exec(stderr)
        const details = diagnostic ? ` (${diagnostic[3]}${diagnostic[1] ? `, ${diagnostic[1]}.sql:${diagnostic[2]}` : ''})` : ''
        reject(new BackupError(`Falha ao executar ${program}${details}.`))
      }
    })
  })
}

export async function withTemporaryDirectory(work) {
  const dir = await mkdtemp(join(tmpdir(), 'hm-backup-'))
  try {
    return await work(dir)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

export async function fingerprint(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { bytes: (await stat(path)).size, sha256: hash.digest('hex') }
}

export const sameFingerprint = (a, b) => a?.bytes === b.bytes && a?.sha256 === b.sha256

export async function databaseSettings(value, ca, dir) {
  try {
    const url = new URL(value)
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username ||
        !url.password || !/^\/[^/]+$/.test(url.pathname) || url.hash) throw new Error()
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const local = loopback(url.hostname)
    const port = Number(url.port || 5432)
    if (port < 1 || port > 65535 || (!local && port === 6543)) throw new Error()
    const user = decodeURIComponent(url.username)
    const password = decodeURIComponent(url.password)
    const database = decodeURIComponent(url.pathname.slice(1))
    if ([user, password, database].some((part) => part.includes('\0'))) throw new Error()
    const certificateFile = local ? null : join(dir, 'supabase-ca.pem')
    if (certificateFile) {
      try {
        new X509Certificate(ca)
        await writeFile(certificateFile, ca, { mode: 0o600 })
      } catch {
        throw new BackupError('Informe o certificado CA do Supabase em formato PEM para a conexão remota.')
      }
    }
    return {
      client: { host, port, user, password, database, ssl: local ? false : { ca }, connectionTimeoutMillis: 15_000 },
      env: {
        PGHOST: host, PGPORT: String(port), PGUSER: user, PGPASSWORD: password, PGDATABASE: database,
        PGSSLMODE: local ? 'disable' : 'verify-full', PGCONNECT_TIMEOUT: '15',
        ...(certificateFile && { PGSSLROOTCERT: certificateFile }),
      },
    }
  } catch (error) {
    if (error instanceof BackupError) throw error
    throw new BackupError('Informe uma URL Postgres válida. Para o pooler, use o modo Session.')
  }
}

export async function withDatabase(settings, signal, work) {
  const client = new pg.Client(settings.client)
  client.on('error', () => {})
  const cancel = () => { void client.end().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    await client.connect()
    await client.query("set statement_timeout = '10min'; set timezone = 'UTC'")
    return await work(client)
  } catch (error) {
    if (error instanceof BackupError) throw error
    throw new BackupError('Falha na consulta ao Postgres. Confira conexão, permissões e versão do destino ou da origem.')
  } finally {
    signal.removeEventListener('abort', cancel)
    await client.end()
  }
}

export async function assertPostgresVersion(program, serverMajor, signal) {
  const result = await command(program, ['--version'], { signal, capture: true })
  const major = Number(/\(PostgreSQL\) (\d+)/.exec(result)?.[1])
  if (major !== serverMajor) throw new BackupError('Use os clientes Postgres da mesma versão principal do servidor.')
}

export async function cli(work) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    await work(controller.signal)
  } catch (error) {
    console.error(error instanceof BackupError ? error.message : 'Falha na operação de backup ou restauração.')
    process.exitCode = 1
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}
