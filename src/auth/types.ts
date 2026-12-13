import type { RecoveryUrlPayload } from './redirect'

export interface AuthSessionUser {
  readonly id: string
  readonly email: string
}

export interface AuthorizedCompany {
  readonly companyId: string
  readonly companyName: string
  readonly role: 'owner'
  readonly timezone: string
}

export type AuthChangeEvent =
  | 'SIGNED_IN'
  | 'SIGNED_OUT'
  | 'TOKEN_REFRESHED'
  | 'PASSWORD_RECOVERY'
  | 'USER_UPDATED'

export type CompanyAccessResult =
  | { readonly status: 'authorized'; readonly company: AuthorizedCompany }
  | { readonly status: 'no_company' }
  | { readonly status: 'session_expired' }
  | { readonly status: 'error'; readonly message: string }

export type ActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

export interface AuthService {
  getSessionUser(): Promise<AuthSessionUser | null>
  getAuthorizedCompany(userId: string): Promise<CompanyAccessResult>
  signInWithPassword(email: string, password: string): Promise<ActionResult>
  requestPasswordReset(email: string, redirectTo: string): Promise<ActionResult>
  completeRecovery(payload: Exclude<RecoveryUrlPayload, { kind: 'none' }>): Promise<ActionResult>
  updatePassword(newPassword: string): Promise<ActionResult>
  signOutLocal(): Promise<void>
  subscribe(listener: (event: AuthChangeEvent, user: AuthSessionUser | null) => void): () => void
  rejectPublicSignUp(): never
}

export type AuthScreenState =
  | { readonly status: 'unconfigured'; readonly reason: string }
  | { readonly status: 'loading' }
  | { readonly status: 'unauthenticated'; readonly notice: string | null }
  | { readonly status: 'recovery_invalid'; readonly message: string }
  | { readonly status: 'recovery_form' }
  | {
      readonly status: 'unauthorized_no_company'
      readonly user: AuthSessionUser
    }
  | {
      readonly status: 'access_error'
      readonly user: AuthSessionUser
      readonly message: string
    }
  | {
      readonly status: 'authenticated'
      readonly user: AuthSessionUser
      readonly company: AuthorizedCompany
    }
