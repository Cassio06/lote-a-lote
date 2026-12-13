import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { EMPTY_TOKEN_COLUMNS, IDENTITY_COLUMNS, USER_COLUMNS } from './auth-columns.mjs'
import { assertPostgresVersion, BackupError, command, withDatabase } from './runtime.mjs'

const HISTORY = 'supabase_migrations.schema_migrations'
const HISTORY_COLUMNS = ['version', 'name', 'statements']
const NOT_EMPTY = 'O destino contém dados, migrations aplicadas ou objetos do aplicativo. Use um projeto novo.'
const sqlIdent = (name) => `"${name.replaceAll('"', '""')}"`
const sqlText = (value) => {
  let tag
  do { tag = `$hm_${randomUUID().replaceAll('-', '')}$` } while (value.includes(tag))
  return `${tag}${value}${tag}`
}

const AUTH = [
  { table: 'users', columns: USER_COLUMNS, foreignKey: 'id' },
  { table: 'identities', columns: IDENTITY_COLUMNS, foreignKey: 'user_id' },
]

const DESTINATION_GUARD = `
  if exists (select from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'internal'))
     or exists (select from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'internal'))
     or exists (select from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname in ('public', 'internal'))
     or exists (select from pg_namespace where nspname = 'internal')
     or exists (select from auth.users) or exists (select from auth.identities) then
    raise exception using errcode = 'HM002';
  end if;
  if to_regclass('${HISTORY}') is not null then
    if exists (select from ${HISTORY}) then raise exception using errcode = 'HM002'; end if;
  end if;
  if to_regclass('storage.buckets') is not null then
    if exists (select from storage.buckets) or exists (select from storage.objects) then
      raise exception using errcode = 'HM002';
    end if;
  end if;`

async function columnsOf(client, schema, table) {
  const { rows } = await client.query(`select column_name from information_schema.columns
     where table_schema = $1 and table_name = $2`, [schema, table])
  return new Set(rows.map((row) => row.column_name))
}

async function exportAuth(client) {
  const sections = []
  const counts = {}
  for (const { table, columns, foreignKey } of AUTH) {
    const present = await columnsOf(client, 'auth', table)
    const selected = columns.filter((column) => present.has(column))
    if (!selected.includes('id') || !selected.includes(foreignKey)) throw new BackupError('Esquema do Auth incompatível.')
    const { rows: [result] } = await client.query(`
      select coalesce(json_agg(t order by t.id)::text, '[]') as payload, count(*)::text as count
      from (select ${selected.join(', ')} from auth.${table}
              where ${foreignKey} in (select user_id from public.company_memberships)) t`)
    sections.push(`${JSON.stringify(table)}:{"columns":${JSON.stringify(selected)},"rows":${result.payload}}`)
    counts[`auth.${table}`] = result.count
  }
  return { payload: `{${sections.join(',')}}`, counts }
}

export async function dumpSnapshot(settings, files, signal) {
  return withDatabase(settings, signal, async (client) => {
    await client.query('begin isolation level repeatable read read only')
    const { rows: [database] } = await client.query(`
      select current_setting('server_version_num')::int / 10000 as major,
             pg_database_size(current_database())::text as bytes, pg_export_snapshot() as snapshot`)
    await assertPostgresVersion('pg_dump', database.major, signal)
    const { rows: [history] } = await client.query(`
      select json_agg(t order by version)::text as payload, max(version) as version, count(*)::text as count
      from (select ${HISTORY_COLUMNS.join(', ')} from ${HISTORY}) t`)
    if (!history.version) throw new BackupError('Histórico de migrations vazio. Confira se elas foram aplicadas pela CLI do Supabase.')
    const auth = await exportAuth(client)
    const { rows: tables } = await client.query(`
      select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public','internal') and c.relkind in ('r','p') order by 1, 2`)
    const counts = { ...auth.counts, [HISTORY]: history.count }
    for (const { schema, name } of tables) {
      const { rows: [{ count }] } = await client.query(`select count(*)::text as count from ${sqlIdent(schema)}.${sqlIdent(name)}`)
      counts[`${schema}.${name}`] = count
    }
    await command('pg_dump', ['-Fc', '-n', 'public', '-n', 'internal', `--snapshot=${database.snapshot}`,
      '--lock-wait-timeout=60s', '--no-password', '-f', files.dump], { env: settings.env, signal })
    await client.query('commit')
    await writeFile(files.auth, auth.payload)
    await writeFile(files.history, history.payload)
    return { postgresMajor: database.major, databaseBytes: Number(database.bytes), migrationVersion: history.version, counts }
  })
}

async function restorePreparation(client, files, manifest) {
  try {
    await client.query(`do $guard$ begin ${DESTINATION_GUARD} end $guard$`)
  } catch (error) {
    if (error.code === 'HM002') throw new BackupError(NOT_EMPTY)
    throw error
  }
  const { rows: [{ major }] } = await client.query("select current_setting('server_version_num')::int / 10000 as major")
  if (major !== manifest.postgresMajor) throw new BackupError('O destino deve usar a versão principal do Postgres indicada na cópia.')
  const auth = await readFile(files.auth, 'utf8')
  const parsed = JSON.parse(auth)
  const inserts = []
  for (const { table, columns } of AUTH) {
    const present = await columnsOf(client, 'auth', table)
    const included = columns.filter((column) => parsed[table]?.columns?.includes(column))
    if (!included.includes('id') || included.some((column) => !present.has(column))) {
      throw new BackupError('As colunas do Auth no destino são incompatíveis com a cópia.')
    }
    const tokens = table === 'users' ? EMPTY_TOKEN_COLUMNS.filter((column) => present.has(column)) : []
    inserts.push(`insert into auth.${table} (${[...included, ...tokens].join(', ')})
      select ${[...included, ...tokens.map(() => "''")].join(', ')}
      from jsonb_populate_recordset(null::auth.${table}, ${sqlText(auth)}::jsonb->'${table}'->'rows');`)
  }
  return `
    set lock_timeout = '15s';
    select pg_advisory_xact_lock(162099465, 2);
    lock table auth.users, auth.identities in share row exclusive mode;
    do $guard$ begin ${DESTINATION_GUARD} end $guard$;
    ${inserts.join('\n')}
    alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
    alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
    alter default privileges in schema public revoke all on functions from anon, authenticated, service_role;
  `
}

function restoreChecks(manifest) {
  const checks = Object.entries(manifest.counts).map(([table, count]) => {
    const parts = table.split('.')
    if (parts.length !== 2 || !/^\d+$/.test(count) || !['public', 'internal', 'auth', 'supabase_migrations'].includes(parts[0])) {
      throw new BackupError('Contagens inválidas no manifesto da cópia.')
    }
    return `if (select count(*) from ${parts.map(sqlIdent).join('.')}) <> ${count} then raise exception 'Contagem divergente'; end if;`
  })
  return `do $checks$ begin
    ${checks.join('\n')}
    if (select max(version) from ${HISTORY}) is distinct from ${sqlText(manifest.migrationVersion)} then
      raise exception 'Versão das migrations divergente';
    end if;
    end $checks$;`
}

export async function restoreSnapshot(settings, files, manifest, signal) {
  const before = await withDatabase(settings, signal, (client) => restorePreparation(client, files, manifest))
  await assertPostgresVersion('pg_restore', manifest.postgresMajor, signal)
  await assertPostgresVersion('psql', manifest.postgresMajor, signal)
  const toc = await command('pg_restore', ['--list', files.dump], { capture: true, signal })
  // Keep the managed public schema and Supabase's defaults for objects created by its platform role.
  // Keep ACLs of the app objects themselves and default privileges of the app owner.
  await writeFile(files.toc, toc.split(/\r?\n/).filter((line) =>
    !/^\d+; \d+ \d+ (SCHEMA - public|COMMENT - SCHEMA public) /.test(line) &&
    !/^\d+; \d+ \d+ DEFAULT ACL public .* supabase_admin\s*$/.test(line)).join('\n'))
  await command('pg_restore', ['--no-owner', '--exit-on-error', '--use-list', files.toc, '--file', files.sql, files.dump], { signal })
  const history = await readFile(files.history, 'utf8')
  await writeFile(files.before, before)
  await writeFile(files.after, `
    create schema if not exists supabase_migrations;
    create table if not exists ${HISTORY} (version text primary key, statements text[], name text);
    insert into ${HISTORY} (${HISTORY_COLUMNS.join(', ')})
      select ${HISTORY_COLUMNS.join(', ')}
      from jsonb_populate_recordset(null::${HISTORY}, ${sqlText(history)}::jsonb);
    ${restoreChecks(manifest)}
    notify pgrst, 'reload schema';
  `)
  await command('psql', ['-X', '--no-password', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate',
    '-f', files.before, '-f', files.sql, '-f', files.after], { env: settings.env, signal, sqlDiagnostic: true })
}
