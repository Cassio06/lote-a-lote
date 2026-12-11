import { createClient } from '@supabase/supabase-js'

function requireEnv(name) {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente: ${name}`)
  }
  return value
}

export async function provisionOwner({
  supabaseUrl,
  serviceRoleKey,
  email,
  password,
  companyName,
  timezone = 'America/Sao_Paulo',
}) {
  if (!email || !email.includes('@')) {
    throw new Error('Informe um e-mail válido para provisionamento.')
  }
  if (!password || password.length < 8) {
    throw new Error('A senha provisória precisa ter pelo menos 8 caracteres.')
  }
  if (!companyName || companyName.trim().length === 0) {
    throw new Error('Informe o nome da empresa para provisionamento.')
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })

  const { data: userData, error: userError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  })

  if (userError || !userData.user) {
    throw new Error(`Falha ao provisionar usuário: ${userError?.message ?? 'resposta vazia'}`)
  }

  const { data: company, error: companyError } = await adminClient
    .from('companies')
    .insert({
      name: companyName.trim(),
      timezone: timezone.trim(),
    })
    .select('id, name, timezone')
    .single()

  if (companyError || !company) {
    await adminClient.auth.admin.deleteUser(userData.user.id)
    throw new Error(`Falha ao criar empresa: ${companyError?.message ?? 'resposta vazia'}`)
  }

  const { data: membership, error: membershipError } = await adminClient
    .from('company_memberships')
    .insert({
      company_id: company.id,
      user_id: userData.user.id,
      role: 'owner',
      status: 'active',
    })
    .select('id, company_id, user_id, role, status')
    .single()

  if (membershipError || !membership) {
    await adminClient.from('companies').delete().eq('id', company.id)
    await adminClient.auth.admin.deleteUser(userData.user.id)
    throw new Error(`Falha ao criar associação: ${membershipError?.message ?? 'resposta vazia'}`)
  }

  return {
    userId: userData.user.id,
    email: userData.user.email ?? email,
    company,
    membership,
  }
}

const isCliEntrypoint =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))

if (isCliEntrypoint) {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const email = requireEnv('PROVISION_EMAIL')
  const password = requireEnv('PROVISION_PASSWORD')
  const companyName = requireEnv('PROVISION_COMPANY_NAME')
  const timezone = process.env.PROVISION_TIMEZONE?.trim() || 'America/Sao_Paulo'

  provisionOwner({
    supabaseUrl,
    serviceRoleKey,
    email,
    password,
    companyName,
    timezone,
  })
    .then((result) => {
      // Nunca imprime chaves, tokens ou senhas no log.
      console.log(
        JSON.stringify({
          status: 'provisioned',
          userId: result.userId,
          companyId: result.company.id,
          companyName: result.company.name,
          role: result.membership.role,
          membershipStatus: result.membership.status,
        }),
      )
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : 'Erro inesperado no provisionamento.')
      process.exitCode = 1
    })
}
