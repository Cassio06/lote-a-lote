import { backupFiles, openBackup } from './archive.mjs'
import { restoreSnapshot } from './postgres.mjs'
import { BackupError, cli, databaseSettings, required, withTemporaryDirectory } from './runtime.mjs'
import { assertBackupKey, storage, STORAGE_VARIABLES } from './storage.mjs'

await cli(async (signal) => {
  const env = process.env
  const missing = required(env, ['RESTORE_DB_URL', 'RESTORE_AGE_IDENTITY_FILE', ...STORAGE_VARIABLES])
  if (missing.length) throw new BackupError(`Configure ${missing.join(', ')} para restaurar.`)
  const key = process.argv[2] ?? ''
  assertBackupKey(key)
  const s3 = storage(env, signal)
  await withTemporaryDirectory(async (dir) => {
    const destination = await databaseSettings(env.RESTORE_DB_URL, env.RESTORE_DB_CA_PEM, dir)
    const files = backupFiles(dir)
    await s3.download(key, files.encrypted)
    const manifest = await openBackup(files, env.RESTORE_AGE_IDENTITY_FILE, signal)
    await restoreSnapshot(destination, files, manifest, signal)
  })
  console.info('Restauração concluída. Auth, migrations e contagens conferidos.')
})
