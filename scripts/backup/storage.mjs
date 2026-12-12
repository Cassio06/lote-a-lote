import { randomUUID } from 'node:crypto'
import { devNull } from 'node:os'
import { BackupError, command, loopback } from './runtime.mjs'

export const STORAGE_VARIABLES = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_KEY_ID', 'BACKUP_S3_SECRET_KEY']
const PREFIX = 'hardware-manager/backup-diario/'
const KEY_PATTERN = /^hardware-manager\/backup-diario\/(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tar\.age$/
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000
const keyDate = (date) => date.toISOString().replaceAll(':', '-')

export const newKey = (date) => `${PREFIX}${keyDate(date)}-${randomUUID()}.tar.age`

function dateOf(key) {
  const stamp = KEY_PATTERN.exec(key)?.[1]
  if (!stamp) return NaN
  const time = new Date(stamp.replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'))
  return Number.isFinite(+time) && keyDate(time) === stamp ? +time : NaN
}

export function assertBackupKey(key) {
  if (!Number.isFinite(dateOf(key))) throw new BackupError('Informe o nome completo de uma cópia do prefixo de backup diário.')
}

export function expiredKeys(keys, verifiedKey, now) {
  assertBackupKey(verifiedKey)
  const cutoff = +now - THIRTY_DAYS
  return keys.filter((key) => key !== verifiedKey && dateOf(key) < cutoff)
}

export function storage(env, signal) {
  const bucket = env.BACKUP_S3_BUCKET
  let endpoint
  try {
    endpoint = new URL(env.BACKUP_S3_ENDPOINT)
    if (!(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && loopback(endpoint.hostname))) ||
        endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/' ||
        !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error()
  } catch {
    throw new BackupError('Confira o endpoint HTTPS da API S3 e o nome do bucket privado.')
  }
  const aws = (args, capture = false) => command('aws', [...args, '--endpoint-url', endpoint.origin], {
    signal, capture,
    env: {
      AWS_ACCESS_KEY_ID: env.BACKUP_S3_KEY_ID, AWS_SECRET_ACCESS_KEY: env.BACKUP_S3_SECRET_KEY,
      AWS_DEFAULT_REGION: 'auto', AWS_EC2_METADATA_DISABLED: 'true', AWS_PAGER: '',
      AWS_CONFIG_FILE: devNull, AWS_SHARED_CREDENTIALS_FILE: devNull,
      AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
    },
  })
  const uri = (key) => `s3://${bucket}/${key}`
  return {
    upload: (key, path) => aws(['s3', 'cp', path, uri(key), '--only-show-errors', '--no-progress']),
    download: (key, path) => aws(['s3', 'cp', uri(key), path, '--only-show-errors', '--no-progress']),
    async retain(verifiedKey, now) {
      const result = await aws(['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', PREFIX, '--output', 'json'], true)
      const listed = JSON.parse(result).Contents ?? []
      for (const key of expiredKeys(listed.map((entry) => entry.Key), verifiedKey, now)) {
        await aws(['s3api', 'delete-object', '--bucket', bucket, '--key', key])
      }
    },
  }
}
