import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { beforeAll, describe, expect, it } from 'vitest'
import { parseRecoveryUrl } from '../../src/auth/redirect'
import { provisionOwner } from '../../scripts/provision-owner.mjs'

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`Variável de ambiente obrigatória ausente para o teste de integração: ${name}`)
  }
  return value
}

function createMemoryStorage() {
  const store = new Map<string, string>()
  return {
    getItem(key: string): string | null {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      store.set(key, value)
    },
    removeItem(key: string): void {
      store.delete(key)
    },
  }
}

function createPublicClient(url: string, key: string, flowType: 'pkce' | 'implicit' = 'pkce'): SupabaseClient {
  return createClient(url, key, {
    auth: {
      flowType,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: createMemoryStorage(),
    },
  })
}

interface MailpitListResponse {
  messages?: Array<{
    ID: string
    To?: Array<{ Address?: string }>
    Subject?: string
  }>
}

interface MailpitMessageResponse {
  HTML?: string
  Text?: string
}

async function waitForRecoveryLinkInMailpit(mailpitUrl: string, recipientEmail: string): Promise<string> {
  const base = mailpitUrl.replace(/\/+$/, '')
  const deadline = Date.now() + 15000

  while (Date.now() < deadline) {
    const listResp = await fetch(`${base}/api/v1/messages`)
    if (listResp.ok) {
      const listData = (await listResp.json()) as MailpitListResponse
      const match = (listData.messages ?? []).find((msg) =>
        (msg.To ?? []).some((to) => to.Address?.toLowerCase() === recipientEmail.toLowerCase()),
      )

      if (match) {
        const detailResp = await fetch(`${base}/api/v1/message/${match.ID}`)
        if (detailResp.ok) {
          const detail = (await detailResp.json()) as MailpitMessageResponse
          const content = `${detail.HTML ?? ''}\n${detail.Text ?? ''}`
          const decoded = content.replace(/&amp;/g, '&')
          const urlMatch = decoded.match(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/)
          if (urlMatch?.[0]) {
            return urlMatch[0]
          }
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 400))
  }

  throw new Error(`Link de recuperação não capturado no servidor local de e-mail para ${recipientEmail}.`)
}

describe('FND-02 · Integração real em Supabase efêmero (Auth, RLS, Grants e Recuperação)', () => {
  const supabaseUrl = requireEnv('SUPABASE_URL')
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || requireEnv('SUPABASE_ANON_KEY')
  const serviceRoleKey = requireEnv('SUPABASE_SERVICE_ROLE_KEY')
  const mailpitUrl = process.env.LOCAL_SMTP_URL?.trim() || 'http://127.0.0.1:54324'
  const redirectUrl = 'http://127.0.0.1:5173/redefinir-senha'

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const ownerAEmail = `owner-a-${runSuffix}@exemplo.invalid`
  const ownerBEmail = `owner-b-${runSuffix}@exemplo.invalid`
  const unlinkedEmail = `sem-vinculo-${runSuffix}@exemplo.invalid`
  const initialPassword = `SenhaInicial!${runSuffix}`
  const updatedPassword = `NovaSenhaSegura!${runSuffix}`

  let adminClient: SupabaseClient
  let companyAId = ''
  let companyBId = ''
  let ownerAUserId = ''
  let ownerBUserId = ''

  beforeAll(async () => {
    adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    const provisionedA = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerAEmail,
      password: initialPassword,
      companyName: `Empresa Alfa Teste ${runSuffix}`,
    })
    companyAId = provisionedA.company.id
    ownerAUserId = provisionedA.userId

    const provisionedB = await provisionOwner({
      supabaseUrl,
      serviceRoleKey,
      email: ownerBEmail,
      password: initialPassword,
      companyName: `Empresa Beta Teste ${runSuffix}`,
    })
    companyBId = provisionedB.company.id
    ownerBUserId = provisionedB.userId

    const { error: unlinkedError } = await adminClient.auth.admin.createUser({
      email: unlinkedEmail,
      password: initialPassword,
      email_confirm: true,
    })
    if (unlinkedError) {
      throw new Error(`Falha ao criar conta de teste sem vínculo: ${unlinkedError.message}`)
    }
  })

  it('recusa cadastro público no serviço Auth (enable_signup = false)', async () => {
    const anonClient = createPublicClient(supabaseUrl, publishableKey)
    const { data, error } = await anonClient.auth.signUp({
      email: `cadastro-publico-${runSuffix}@exemplo.invalid`,
      password: initialPassword,
    })

    expect(error).not.toBeNull()
    expect(data.session).toBeNull()
    expect(error?.message.toLowerCase()).toMatch(/signups not allowed|disabled|not allowed/)
  })

  it('bloqueia visitante (anon) em todas as operações de companies e company_memberships', async () => {
    const anonClient = createPublicClient(supabaseUrl, publishableKey)

    const selectCompanies = await anonClient.from('companies').select('*')
    expect(selectCompanies.error).not.toBeNull()
    expect(selectCompanies.data).toBeNull()

    const selectMemberships = await anonClient.from('company_memberships').select('*')
    expect(selectMemberships.error).not.toBeNull()
    expect(selectMemberships.data).toBeNull()

    const insertCompany = await anonClient.from('companies').insert({ name: 'Invasora' })
    expect(insertCompany.error).not.toBeNull()
  })

  it('isola completamente Empresa A, Empresa B e conta sem vínculo via RLS e grants mínimos', async () => {
    // 1. Conta autenticada sem vínculo lê 0 linhas e não pode escrever
    const unlinkedClient = createPublicClient(supabaseUrl, publishableKey)
    const unlinkedLogin = await unlinkedClient.auth.signInWithPassword({
      email: unlinkedEmail,
      password: initialPassword,
    })
    expect(unlinkedLogin.error).toBeNull()

    const unlinkedCompanies = await unlinkedClient.from('companies').select('id, name')
    expect(unlinkedCompanies.error).toBeNull()
    expect(unlinkedCompanies.data).toEqual([])

    const unlinkedMemberships = await unlinkedClient.from('company_memberships').select('id, company_id')
    expect(unlinkedMemberships.error).toBeNull()
    expect(unlinkedMemberships.data).toEqual([])

    const unlinkedInsert = await unlinkedClient.from('company_memberships').insert({
      company_id: companyAId,
      user_id: unlinkedLogin.data.user!.id,
      role: 'owner',
      status: 'active',
    })
    expect(unlinkedInsert.error).not.toBeNull()
    await unlinkedClient.auth.signOut({ scope: 'local' })

    // 2. Proprietário A: login inválido falha; login válido vê apenas Empresa A e seu vínculo
    const clientA = createPublicClient(supabaseUrl, publishableKey)
    const badLogin = await clientA.auth.signInWithPassword({
      email: ownerAEmail,
      password: 'SenhaIncorreta999!',
    })
    expect(badLogin.error).not.toBeNull()

    const loginA = await clientA.auth.signInWithPassword({
      email: ownerAEmail,
      password: initialPassword,
    })
    expect(loginA.error).toBeNull()

    const companiesA = await clientA.from('companies').select('id, name')
    expect(companiesA.error).toBeNull()
    expect(companiesA.data?.map((row) => row.id)).toEqual([companyAId])

    const crossReadCompanyB = await clientA.from('companies').select('id, name').eq('id', companyBId)
    expect(crossReadCompanyB.error).toBeNull()
    expect(crossReadCompanyB.data).toEqual([])

    const membershipsA = await clientA
      .from('company_memberships')
      .select('company_id, user_id, role, status')
    expect(membershipsA.error).toBeNull()
    expect(membershipsA.data).toEqual([
      {
        company_id: companyAId,
        user_id: ownerAUserId,
        role: 'owner',
        status: 'active',
      },
    ])

    // 3. Proprietário A não pode criar, alterar ou excluir empresas ou vínculos pelo cliente
    const insertByA = await clientA.from('companies').insert({ name: 'Empresa Clandestina' })
    expect(insertByA.error).not.toBeNull()

    const updateCompanyByA = await clientA
      .from('companies')
      .update({ name: 'Renomeada Pelo Cliente' })
      .eq('id', companyAId)
    expect(updateCompanyByA.error).not.toBeNull()

    const insertMembershipByA = await clientA.from('company_memberships').insert({
      company_id: companyBId,
      user_id: ownerAUserId,
      role: 'owner',
      status: 'active',
    })
    expect(insertMembershipByA.error).not.toBeNull()

    const deleteMembershipByA = await clientA
      .from('company_memberships')
      .delete()
      .eq('user_id', ownerAUserId)
    expect(deleteMembershipByA.error).not.toBeNull()

    // 4. Proprietário B vê somente Empresa B e nunca Empresa A
    const clientB = createPublicClient(supabaseUrl, publishableKey)
    const loginB = await clientB.auth.signInWithPassword({
      email: ownerBEmail,
      password: initialPassword,
    })
    expect(loginB.error).toBeNull()

    const companiesB = await clientB.from('companies').select('id, name')
    expect(companiesB.error).toBeNull()
    expect(companiesB.data?.map((row) => row.id)).toEqual([companyBId])

    const crossReadCompanyA = await clientB.from('companies').select('id, name').eq('id', companyAId)
    expect(crossReadCompanyA.error).toBeNull()
    expect(crossReadCompanyA.data).toEqual([])

    const membershipsB = await clientB
      .from('company_memberships')
      .select('company_id, user_id, role, status')
    expect(membershipsB.error).toBeNull()
    expect(membershipsB.data).toEqual([
      {
        company_id: companyBId,
        user_id: ownerBUserId,
        role: 'owner',
        status: 'active',
      },
    ])

    // Encerramento explícito local
    await clientA.auth.signOut({ scope: 'local' })
    const sessionAfterSignOutA = await clientA.auth.getSession()
    expect(sessionAfterSignOutA.data.session).toBeNull()

    await clientB.auth.signOut({ scope: 'local' })
  })

  it('executa recuperação de senha real via Mailpit, rejeita link inválido/expirado e permite login com a nova senha', async () => {
    const recoveryClient = createPublicClient(supabaseUrl, publishableKey, 'pkce')

    // 1. Pedido para e-mail inexistente responde de forma neutra sem erro
    const unknownReset = await recoveryClient.auth.resetPasswordForEmail(
      `nao-existe-${runSuffix}@exemplo.invalid`,
      { redirectTo: redirectUrl },
    )
    expect(unknownReset.error).toBeNull()

    // 2. Pedido real para Proprietário A
    const realReset = await recoveryClient.auth.resetPasswordForEmail(ownerAEmail, {
      redirectTo: redirectUrl,
    })
    expect(realReset.error).toBeNull()

    // 3. Captura o link real no Mailpit local
    const confirmationUrl = await waitForRecoveryLinkInMailpit(mailpitUrl, ownerAEmail)
    expect(confirmationUrl).toContain('type=recovery')

    // 4. Consome o link real no GoTrue (sem seguir redirect para localhost:5173)
    const verifyResponse = await fetch(confirmationUrl, { redirect: 'manual' })
    const redirectLocation = verifyResponse.headers.get('location')
    expect(redirectLocation).toBeTruthy()

    const parsedRedirect = new URL(redirectLocation!)
    expect(`${parsedRedirect.origin}${parsedRedirect.pathname}`).toBe(redirectUrl)

    const payload = parseRecoveryUrl({
      pathname: parsedRedirect.pathname,
      search: parsedRedirect.search,
      hash: parsedRedirect.hash,
    })
    expect(payload.kind).toBe('code')
    if (payload.kind !== 'code') {
      throw new Error(`Payload inesperado no redirecionamento de recuperação: ${payload.kind}`)
    }

    // 5. Outro navegador (sem code_verifier PKCE) não consegue trocar o código
    const otherBrowserClient = createPublicClient(supabaseUrl, publishableKey, 'pkce')
    const crossBrowserExchange = await otherBrowserClient.auth.exchangeCodeForSession(payload.code)
    expect(crossBrowserExchange.error).not.toBeNull()

    // 6. Mesmo cliente PKCE troca o código e atualiza a senha
    const exchangeResult = await recoveryClient.auth.exchangeCodeForSession(payload.code)
    expect(exchangeResult.error).toBeNull()
    expect(exchangeResult.data.session).not.toBeNull()

    const updateResult = await recoveryClient.auth.updateUser({
      password: updatedPassword,
    })
    expect(updateResult.error).toBeNull()

    await recoveryClient.auth.signOut({ scope: 'local' })

    // 7. Código inválido e reutilização do link já consumido são rejeitados
    const invalidLinkClient = createPublicClient(supabaseUrl, publishableKey, 'pkce')
    const invalidCodeResult = await invalidLinkClient.auth.exchangeCodeForSession(
      'codigo-invalido-000',
    )
    expect(invalidCodeResult.error).not.toBeNull()

    const replayResponse = await fetch(confirmationUrl, { redirect: 'manual' })
    const replayLocation = replayResponse.headers.get('location')
    expect(replayLocation).toBeTruthy()
    const parsedReplay = new URL(replayLocation!)
    const replayPayload = parseRecoveryUrl({
      pathname: parsedReplay.pathname,
      search: parsedReplay.search,
      hash: parsedReplay.hash,
    })
    expect(replayPayload.kind).toBe('error')

    // 9. Senha antiga falha e nova senha autentica com acesso à Empresa A
    const loginClient = createPublicClient(supabaseUrl, publishableKey)
    const oldPasswordLogin = await loginClient.auth.signInWithPassword({
      email: ownerAEmail,
      password: initialPassword,
    })
    expect(oldPasswordLogin.error).not.toBeNull()

    const newPasswordLogin = await loginClient.auth.signInWithPassword({
      email: ownerAEmail,
      password: updatedPassword,
    })
    expect(newPasswordLogin.error).toBeNull()

    const companiesAfterReset = await loginClient.from('companies').select('id')
    expect(companiesAfterReset.error).toBeNull()
    expect(companiesAfterReset.data?.map((row) => row.id)).toEqual([companyAId])

    await loginClient.auth.signOut({ scope: 'local' })
  })
})
