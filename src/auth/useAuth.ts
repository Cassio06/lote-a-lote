import { useCallback, useEffect, useRef, useState } from 'react'
import {
  buildAllowedRecoveryRedirectUrl,
  parseRecoveryUrl,
  RECOVERY_PATH,
  sanitizeBrowserUrl,
} from './redirect'
import type { ActionResult, AuthScreenState, AuthService, AuthSessionUser } from './types'

export interface UseAuthResult {
  readonly state: AuthScreenState
  readonly signIn: (email: string, password: string) => Promise<ActionResult>
  readonly requestPasswordReset: (email: string) => Promise<ActionResult>
  readonly updatePassword: (newPassword: string) => Promise<ActionResult>
  readonly signOut: () => Promise<void>
  readonly retryAccessCheck: () => Promise<void>
  readonly returnToLogin: () => void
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

  const explicitSignOutRef = useRef(false)
  const hadSessionRef = useRef(false)
  const inRecoveryRef = useRef(false)

  const evaluateCompanyAccess = useCallback(
    async (user: AuthSessionUser) => {
      if (!authService) {
        return
      }

      setState({ status: 'loading' })
      const access = await authService.getAuthorizedCompany(user.id)

      if (access.status === 'authorized') {
        hadSessionRef.current = true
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
        setState({
          status: 'unauthenticated',
          notice: 'Sua sessão expirou. Entre novamente para continuar.',
        })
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

      const recoveryPayload =
        typeof window !== 'undefined' ? parseRecoveryUrl(window.location) : { kind: 'none' as const }

      if (recoveryPayload.kind !== 'none') {
        inRecoveryRef.current = true
        const result = await authService.completeRecovery(recoveryPayload)
        if (cancelled) {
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
      if (cancelled) {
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
        inRecoveryRef.current = true
        setState({ status: 'recovery_form' })
        return
      }

      if (event === 'SIGNED_OUT') {
        const wasExplicit = explicitSignOutRef.current
        const previouslyAuthenticated = hadSessionRef.current
        explicitSignOutRef.current = false
        hadSessionRef.current = false
        inRecoveryRef.current = false
        setState({
          status: 'unauthenticated',
          notice:
            !wasExplicit && previouslyAuthenticated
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
      unsubscribe()
    }
  }, [authService, evaluateCompanyAccess])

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

  const signOut = useCallback(async () => {
    if (!authService) {
      return
    }

    explicitSignOutRef.current = true
    hadSessionRef.current = false
    inRecoveryRef.current = false
    await authService.signOutLocal()
    sanitizeBrowserUrl('/')
    setState({ status: 'unauthenticated', notice: null })
    explicitSignOutRef.current = false
  }, [authService])

  const retryAccessCheck = useCallback(async () => {
    if (!authService) {
      return
    }

    const user = await authService.getSessionUser()
    if (!user) {
      hadSessionRef.current = false
      setState({
        status: 'unauthenticated',
        notice: 'Sua sessão expirou. Entre novamente para continuar.',
      })
      return
    }

    await evaluateCompanyAccess(user)
  }, [authService, evaluateCompanyAccess])

  const returnToLogin = useCallback(() => {
    inRecoveryRef.current = false
    sanitizeBrowserUrl('/')
    setState({ status: 'unauthenticated', notice: null })
  }, [])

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
