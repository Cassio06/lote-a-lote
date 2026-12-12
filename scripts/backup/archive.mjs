import { open, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BackupError, command, fingerprint, sameFingerprint } from './runtime.mjs'

const MEMBERS = { dump: 'app.dump', auth: 'auth.json', history: 'migrations.json', manifest: 'manifest.json' }
const PAYLOAD = ['dump', 'auth', 'history']

export function backupFiles(dir) {
  return Object.fromEntries(Object.entries({
    ...MEMBERS, tar: 'backup.tar', encrypted: 'backup.tar.age', uploaded: 'download.tar.age',
    toc: 'app.toc', sql: 'app.sql', before: 'before.sql', after: 'after.sql',
  }).map(([key, name]) => [key, join(dir, name)]))
}

export async function sealBackup(dir, files, snapshot, now, recipient, signal) {
  const payloads = await Promise.all(PAYLOAD.map(async (key) => [MEMBERS[key], await fingerprint(files[key])]))
  await writeFile(files.manifest, JSON.stringify({ format: 1, createdAt: now.toISOString(), ...snapshot, files: Object.fromEntries(payloads) }))
  await command('tar', ['-cf', files.tar, '-C', dir, ...Object.values(MEMBERS)], { signal })
  await command('age', ['--encrypt', '--recipient', recipient, '--output', files.encrypted, files.tar], { signal })
}

export async function openBackup(files, identityFile, signal) {
  try {
    await command('age', ['--decrypt', '--identity', identityFile, '--output', files.tar, files.encrypted], { signal })
  } catch {
    throw new BackupError('A cópia não pôde ser decifrada ou autenticada. Confira a chave e a integridade do arquivo.')
  }
  // Extract selected members to files we own, without trusting paths stored in the archive.
  for (const [key, name] of Object.entries(MEMBERS)) {
    const output = await open(files[key], 'wx', 0o600)
    try {
      await command('tar', ['-xOf', files.tar, name], { signal, output: output.fd })
    } finally {
      await output.close()
    }
  }
  const manifest = JSON.parse(await readFile(files.manifest, 'utf8'))
  if (manifest?.format !== 1 || !Number.isInteger(manifest.postgresMajor) ||
      !/^\d{14}$/.test(manifest.migrationVersion) || !manifest.counts || !manifest.files) {
    throw new BackupError('Formato ou versão do manifesto inválidos.')
  }
  for (const key of PAYLOAD) {
    if (!sameFingerprint(manifest.files[MEMBERS[key]], await fingerprint(files[key]))) {
      throw new BackupError('O conteúdo restaurado diverge do tamanho ou SHA-256 no manifesto.')
    }
  }
  return manifest
}
