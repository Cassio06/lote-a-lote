import { useCallback, useEffect, useRef, useState } from 'react'
import { endSessionActivity, IDLE_NOTICE, startSessionActivity, wasIdleLogout } from './useIdleLogout'
import {
  buildAllowedRecoveryRedirectUrl,
  parseRecoveryUrl,
  RECOVERY_PATH,
  sanitizeBrowserUrl,
  type RecoveryUrlPayload,
} from './redirect'
import type { ActionResult, AuthScreenState, AuthService, AuthSessionUser } from './types'

export interface UseAuthResult {
  readonly state: AuthScreenState
  readonly signIn: (email: string, password: string) => Promise<ActionResult>
  readonly requestPasswordReset: (email: string) => Promise<ActionResult>
  readonly updatePassword: (newPassword: string) => Promise<ActionResult>
  /** `notice` explica a saída quando ela não foi um pedido da pessoa (ex.: sessão expirada). */
  readonly signOut: (options?: { readonly notice?: string }) => Promise<void>
  readonly retryAccessCheck: () => Promise<void>
  readonly returnToLogin: () => void
}

const recoveryAttemptCache = new WeakMap<AuthService, Map<string, Promise<ActionResult>>>()

function getRecoveryCacheKey(payload: Exclude<RecoveryUrlPayload, { kind: 'none' }>): string {
  switch (payload.kind) {
    case 'code':
      return `code:${payload.code}`
    case 'token_hash':
      return `token_hash:${payload.tokenHash}`
    case 'hash_tokens':
      return `hash_tokens:${payload.accessToken}`
    case 'error':
      return `error:${payload.errorCode ?? 'unknown'}:${payload.message}`
    case 'missing_token':
      return 'missing_token'
  }
}

function executeRecoveryOnce(
  authService: AuthService,
  payload: Exclude<RecoveryUrlPayload, { kind: 'none' }>,
): Promise<ActionResult> {
  let serviceCache = recoveryAttemptCache.get(authService)
  if (!serviceCache) {
    serviceCache = new Map<string, Promise<ActionResult>>()
    recoveryAttemptCache.set(authService, serviceCache)
  }

  const key = getRecoveryCacheKey(payload)
  const existing = serviceCache.get(key)
  if (existing) {
    return existing
  }

  const promise = authService.completeRecovery(payload)
  serviceCache.set(key, promise)
  return promise
}

export function useAuth(
  authService: AuthService | null,
  configurationIssue: string | null,
): UseAuthResult {
  const [state, setState] = useState<AuthScreenState>(() => {
    if (!authService) {
      return {
        status: 'unconfigured',
        reason: configurationIssue ?? 'Serviço de autenticação não configurado neste ambiente.',
      }
    }
    return { status: 'loading' }
  })

  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])
  const explicitSignOutRef = useRef(false)
  const hadSessionRef = useRef(false)
  const inRecoveryRef = useRef(false)
  const accessGenerationRef = useRef(0)

  const invalidatePendingChecks = useCallback(() => {
    accessGenerationRef.current += 1
  }, [])

  const evaluateCompanyAccess = useCallback(
    async (user: AuthSessionUser) => {
      if (!authService) {
        return
      }

      // Revalidação silenciosa: o Supabase emite SIGNED_IN ao voltar para a aba
      // e TOKEN_REFRESHED periodicamente. Com o mesmo usuário já autenticado,
      // a tela fica montada para não perder o trabalho em andamento.
      const current = stateRef.current
      const silent = current.status === 'authenticated' && current.user.id === user.id
      const generation = ++accessGenerationRef.current
      if (!silent) {
        setState({ status: 'loading' })
      }
      const access = await authService.getAuthorizedCompany(user.id)

      if (generation !== accessGenerationRef.current) {
        return
      }

      if (access.status === 'authorized') {
        hadSessionRef.current = true
        const latest = stateRef.current
        if (
          silent &&
          latest.status === 'authenticated' &&
          latest.user.id === user.id &&
          latest.company.companyId === access.company.companyId &&
          latest.company.companyName === access.company.companyName
        ) {
          return
        }
        setState({
          status: 'authenticated',
          user,
          company: access.company,
        })
        return
      }

      if (access.status === 'no_company') {
        hadSessionRef.current = true
        setState({
          status: 'unauthorized_no_company',
          user,
        })
        return
      }

      if (access.status === 'session_expired') {
        hadSessionRef.current = false
        explicitSignOutRef.current = true
        await authService.signOutLocal()
        explicitSignOutRef.current = false
        if (generation !== accessGenerationRef.current) {
          return
        }
        setState({
          status: 'unauthenticated',
          notice: 'Sua sessão expirou. Entre novamente para continuar.',
        })
        return
      }

      if (silent) {
        // Falha transitória ao revalidar não derruba a sessão em uso; o banco
        // continua aplicando o acesso por empresa em cada operação.
        return
      }

      setState({
        status: 'access_error',
        user,
        message: access.message,
      })
    },
    [authService],
  )

  useEffect(() => {
    if (!authService) {
      return
    }

    let cancelled = false

    async function bootstrap() {
      if (!authService) {
        return
      }

      const bootstrapGeneration = ++accessGenerationRef.current
      const recoveryPayload =
        typeof window !== 'undefined' ? parseRecoveryUrl(window.location) : { kind: 'none' as const }

      if (recoveryPayload.kind !== 'none') {
        inRecoveryRef.current = true
        const result = await executeRecoveryOnce(authService, recoveryPayload)
        if (cancelled || bootstrapGeneration !== accessGenerationRef.current) {
          return
        }

        sanitizeBrowserUrl(RECOVERY_PATH)
        if (result.ok) {
          setState({ status: 'recovery_form' })
        } else {
          inRecoveryRef.current = false
          setState({ status: 'recovery_invalid', message: result.message })
        }
        return
      }

      const user = await authService.getSessionUser()
      if (cancelled || bootstrapGeneration !== accessGenerationRef.current) {
        return
      }

      if (!user) {
        hadSessionRef.current = false
        setState({ status: 'unauthenticated', notice: null })
        return
      }

      await evaluateCompanyAccess(user)
    }

    void bootstrap()

    const unsubscribe = authService.subscribe((event, user) => {
      if (cancelled) {
        return
      }

      if (event === 'PASSWORD_RECOVERY') {
        invalidatePendingChecks()
        inRecoveryRef.current = true
        sanitizeBrowserUrl(RECOVERY_PATH)
        setState({ status: 'recovery_form' })
        return
      }

      if (event === 'SIGNED_OUT') {
        invalidatePendingChecks()
        const wasExplicit = explicitSignOutRef.current
        const previouslyAuthenticated = hadSessionRef.current
        const current = stateRef.current
        const idleLogout = current.status === 'authenticated' && wasIdleLogout(current.user.id)
        if (current.status === 'authenticated') endSessionActivity(current.user.id)
        explicitSignOutRef.current = false
        hadSessionRef.current = false
        inRecoveryRef.current = false
        setState({
          status: 'unauthenticated',
          notice:
            idleLogout ? IDLE_NOTICE : !wasExplicit && previouslyAuthenticated
              ? 'Sua sessão expirou. Entre novamente para continuar.'
              : null,
        })
        return
      }

      if (inRecoveryRef.current) {
        return
      }

      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && user) {
        void evaluateCompanyAccess(user)
      }
    })

    return () => {
      cancelled = true
      invalidatePendingChecks()
      unsubscribe()
    }
  }, [authService, evaluateCompanyAccess, invalidatePendingChecks])

  const signIn = useCallback(
    async (email: string, password: string): Promise<ActionResult> => {
      if (!authService) {
        return {
          ok: false,
          message: 'Serviço de autenticação indisponível neste ambiente.',
        }
      }

      const result = await authService.signInWithPassword(email, password)
      if (!result.ok) {
        return result
      }

      const user = await authService.getSessionUser()
      if (!user) {
        return {
          ok: false,
          message: 'Não foi possível confirmar a sessão. Tente novamente.',
        }
      }

      startSessionActivity(user.id)
      await evaluateCompanyAccess(user)
      return { ok: true }
    },
    [authService, evaluateCompanyAccess],
  )

  const requestPasswordReset = useCallback(
    async (email: string): Promise<ActionResult> => {
      if (!authService) {
        return {
          ok: false,
          message: 'Serviço de autenticação indisponível neste ambiente.',
        }
      }

      const redirectTo = buildAllowedRecoveryRedirectUrl(window.location.origin)
      return authService.requestPasswordReset(email, redirectTo)
    },
    [authService],
  )

  const updatePassword = useCallback(
    async (newPassword: string): Promise<ActionResult> => {
      if (!authService) {
        return {
          ok: false,
          message: 'Serviço de autenticação indisponível neste ambiente.',
        }
      }

      const result = await authService.updatePassword(newPassword)
      if (!result.ok) {
        return result
      }

      inRecoveryRef.current = false
      sanitizeBrowserUrl('/')

      const user = await authService.getSessionUser()
      if (user) {
        await evaluateCompanyAccess(user)
      } else {
        setState({
          status: 'unauthenticated',
          notice: 'Senha atualizada com sucesso. Entre com a nova senha.',
        })
      }

      return { ok: true }
    },
    [authService, evaluateCompanyAccess],
  )

  const signOut = useCallback(async (options?: { readonly notice?: string }) => {
    if (!authService) {
      return
    }

    invalidatePendingChecks()
    explicitSignOutRef.current = true
    hadSessionRef.current = false
    inRecoveryRef.current = false
    await authService.signOutLocal()
    sanitizeBrowserUrl('/')
    setState({ status: 'unauthenticated', notice: options?.notice ?? null })
    explicitSignOutRef.current = false
  }, [authService, invalidatePendingChecks])

  const retryAccessCheck = useCallback(async () => {
    if (!authService) {
      return
    }

    const user = await authService.getSessionUser()
    if (!user) {
      invalidatePendingChecks()
      hadSessionRef.current = false
      setState({
        status: 'unauthenticated',
        notice: 'Sua sessão expirou. Entre novamente para continuar.',
      })
      return
    }

    await evaluateCompanyAccess(user)
  }, [authService, evaluateCompanyAccess, invalidatePendingChecks])

  const returnToLogin = useCallback(() => {
    invalidatePendingChecks()
    inRecoveryRef.current = false
    sanitizeBrowserUrl('/')
    setState({ status: 'unauthenticated', notice: null })
  }, [invalidatePendingChecks])

  return {
    state,
    signIn,
    requestPasswordReset,
    updatePassword,
    signOut,
    retryAccessCheck,
    returnToLogin,
  }
}
