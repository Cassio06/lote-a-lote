import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'
import type { SupabasePublicConfig } from '../app/config'
import { isAllowedRedirectUrl, type RecoveryUrlPayload } from './redirect'
import type {
  ActionResult,
  AuthChangeEvent,
  AuthService,
  AuthSessionUser,
  CompanyAccessResult,
} from './types'

interface MembershipRow {
  readonly company_id: string
  readonly role: 'owner'
  readonly status: 'active' | 'revoked'
}

interface CompanyRow {
  readonly id: string
  readonly name: string
  readonly timezone: string
}

function toSessionUser(user: User | null | undefined): AuthSessionUser | null {
  if (!user || !user.id) {
    return null
  }
  return {
    id: user.id,
    email: user.email ?? '',
  }
}

function isExpiredSessionError(code: string | undefined, message: string | undefined): boolean {
  const normalizedCode = code?.toLowerCase() ?? ''
  const normalizedMsg = message?.toLowerCase() ?? ''
  return (
    normalizedCode === 'pgrst301' ||
    normalizedCode === 'pgrst302' ||
    normalizedCode === 'pgrst303' ||
    normalizedMsg.includes('jwt expired') ||
    normalizedMsg.includes('invalid jwt')
  )
}

export function createSupabaseAuthService(config: SupabasePublicConfig): AuthService {
  const client: SupabaseClient = createClient(config.url, config.publishableKey, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  })

  const inFlightRecovery = new Map<string, Promise<ActionResult>>()

  function runDeduplicatedRecovery(key: string, task: () => Promise<ActionResult>): Promise<ActionResult> {
    const existing = inFlightRecovery.get(key)
    if (existing) {
      return existing
    }
    const promise = task()
    inFlightRecovery.set(key, promise)
    return promise
  }

  return {
    async getSessionUser(): Promise<AuthSessionUser | null> {
      const { data, error } = await client.auth.getSession()
      if (error || !data.session) {
        return null
      }

      const { data: userData, error: userError } = await client.auth.getUser()
      if (userError || !userData.user) {
        await client.auth.signOut({ scope: 'local' })
        return null
      }

      return toSessionUser(userData.user)
    },

    async getAuthorizedCompany(userId: string): Promise<CompanyAccessResult> {
      const { data: memberships, error: membershipError } = await client
        .from('company_memberships')
        .select('company_id, role, status')
        .eq('user_id', userId)
        .eq('status', 'active')
        .limit(1)
        .returns<MembershipRow[]>()

      if (membershipError) {
        if (isExpiredSessionError(membershipError.code, membershipError.message)) {
          return { status: 'session_expired' }
        }
        return {
          status: 'error',
          message: 'Não foi possível verificar o vínculo da sua conta neste momento.',
        }
      }

      const membership = memberships?.[0]
      if (!membership) {
        return { status: 'no_company' }
      }

      const { data: companies, error: companyError } = await client
        .from('companies')
        .select('id, name, timezone')
        .eq('id', membership.company_id)
        .limit(1)
        .returns<CompanyRow[]>()

      if (companyError) {
        if (isExpiredSessionError(companyError.code, companyError.message)) {
          return { status: 'session_expired' }
        }
        return {
          status: 'error',
          message: 'Não foi possível carregar os dados da empresa autorizada.',
        }
      }

      const company = companies?.[0]
      if (!company) {
        return { status: 'no_company' }
      }

      return {
        status: 'authorized',
        company: {
          companyId: company.id,
          companyName: company.name,
          role: membership.role,
          timezone: company.timezone,
        },
      }
    },

    async signInWithPassword(email: string, password: string): Promise<ActionResult> {
      const { error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      })

      if (error) {
        return {
          ok: false,
          message: 'E-mail ou senha inválidos. Verifique os dados e tente novamente.',
        }
      }

      return { ok: true }
    },

    async requestPasswordReset(email: string, redirectTo: string): Promise<ActionResult> {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      if (!origin || !isAllowedRedirectUrl(redirectTo, origin)) {
        return {
          ok: false,
          message: 'Destino de redirecionamento inválido para recuperação de senha.',
        }
      }

      const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo,
      })

      if (error && error.status && error.status >= 500) {
        return {
          ok: false,
          message: 'Serviço temporariamente indisponível. Tente novamente em instantes.',
        }
      }

      // Resposta neutra independente da existência da conta.
      return { ok: true }
    },

    async completeRecovery(
      payload: Exclude<RecoveryUrlPayload, { kind: 'none' }>,
    ): Promise<ActionResult> {
      if (payload.kind === 'error') {
        return { ok: false, message: payload.message }
      }

      if (payload.kind === 'missing_token') {
        return {
          ok: false,
          message:
            'Link de recuperação ausente ou incompleto. Solicite um novo link para redefinir sua senha.',
        }
      }

      if (payload.kind === 'code') {
        return runDeduplicatedRecovery(`code:${payload.code}`, async () => {
          const { error } = await client.auth.exchangeCodeForSession(payload.code)
          if (error) {
            return {
              ok: false,
              message:
                'Este link de recuperação é inválido, expirou ou foi aberto em outro navegador. Solicite um novo link.',
            }
          }
          return { ok: true }
        })
      }

      if (payload.kind === 'token_hash') {
        return runDeduplicatedRecovery(`token:${payload.tokenHash}`, async () => {
          const { error } = await client.auth.verifyOtp({
            type: 'recovery',
            token_hash: payload.tokenHash,
          })
          if (error) {
            return {
              ok: false,
              message:
                'Este link de recuperação é inválido ou expirou. Solicite um novo link para continuar.',
            }
          }
          return { ok: true }
        })
      }

      const { error } = await client.auth.setSession({
        access_token: payload.accessToken,
        refresh_token: payload.refreshToken,
      })

      if (error) {
        return {
          ok: false,
          message:
            'Este link de recuperação é inválido ou expirou. Solicite um novo link para continuar.',
        }
      }

      return { ok: true }
    },

    async updatePassword(newPassword: string): Promise<ActionResult> {
      const { error } = await client.auth.updateUser({
        password: newPassword,
      })

      if (error) {
        return {
          ok: false,
          message:
            'Não foi possível atualizar a senha. Verifique se a sessão de recuperação ainda está ativa e se a senha atende aos requisitos.',
        }
      }

      return { ok: true }
    },

    async signOutLocal(): Promise<void> {
      await client.auth.signOut({ scope: 'local' })
    },

    subscribe(listener: (event: AuthChangeEvent, user: AuthSessionUser | null) => void): () => void {
      const { data } = client.auth.onAuthStateChange((event, session) => {
        if (
          event === 'SIGNED_IN' ||
          event === 'SIGNED_OUT' ||
          event === 'TOKEN_REFRESHED' ||
          event === 'PASSWORD_RECOVERY' ||
          event === 'USER_UPDATED'
        ) {
          listener(event, toSessionUser(session?.user))
        }
      })

      return () => {
        data.subscription.unsubscribe()
      }
    },

    rejectPublicSignUp(): never {
      throw new Error('Cadastro público desabilitado neste sistema.')
    },
  }
}
