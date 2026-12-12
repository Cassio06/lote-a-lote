import { backupFiles, sealBackup } from './archive.mjs'
import { dumpSnapshot } from './postgres.mjs'
import { BackupError, cli, databaseSettings, fingerprint, loopback, required, sameFingerprint, withTemporaryDirectory } from './runtime.mjs'
import { newKey, storage, STORAGE_VARIABLES } from './storage.mjs'

const DATABASE_WARNING_BYTES = 350_000_000
const CA_VARIABLE = 'BACKUP_DB_CA_PEM'
const BACKUP_VARIABLES = ['BACKUP_DB_URL', CA_VARIABLE, 'BACKUP_AGE_RECIPIENT', ...STORAGE_VARIABLES]

await cli(async (signal) => {
  const env = process.env
  const missing = required(env, BACKUP_VARIABLES)
  if (missing.length === BACKUP_VARIABLES.length) {
    console.warn('::warning::Backup ignorado. Configure as variáveis BACKUP_* para habilitar a cópia.')
    return
  }
  const host = URL.parse(env.BACKUP_DB_URL ?? '')?.hostname
  const missingRequired = missing.filter((name) => name !== CA_VARIABLE || (host && !loopback(host)))
  if (missingRequired.length) throw new BackupError(`Configuração parcial do backup. Preencha ${missingRequired.join(', ')}.`)
  // Accept only a public age recipient (X25519), never identity material or plugin commands.
  if (!/^age1[0-9a-z]{58}$/.test(env.BACKUP_AGE_RECIPIENT)) throw new BackupError('Informe a chave pública age em BACKUP_AGE_RECIPIENT.')
  const s3 = storage(env, signal)
  const now = new Date()
  const key = newKey(now)
  const snapshot = await withTemporaryDirectory(async (dir) => {
    const db = await databaseSettings(env.BACKUP_DB_URL, env.BACKUP_DB_CA_PEM, dir)
    const files = backupFiles(dir)
    const state = await dumpSnapshot(db, files, signal)
    await sealBackup(dir, files, state, now, env.BACKUP_AGE_RECIPIENT, signal)
    await s3.upload(key, files.encrypted)
    await s3.download(key, files.uploaded)
    if (!sameFingerprint(await fingerprint(files.encrypted), await fingerprint(files.uploaded))) {
      throw new BackupError('A cópia enviada diverge do SHA-256 ou tamanho local. A retenção foi ignorada.')
    }
    return state
  })
  console.info('Cópia criptografada enviada e verificada por download.')
  const capacityWarning = snapshot.databaseBytes > DATABASE_WARNING_BYTES
  if (capacityWarning) console.warn('::warning::O banco passou de 70% dos 500 MB do plano Free. A cópia foi concluída.')
  await s3.retain(key, now)
  console.info('Retenção de 30 dias concluída.')
  if (capacityWarning) throw new BackupError('Alerta de capacidade do Supabase Free.')
})
