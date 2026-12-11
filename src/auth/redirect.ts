export const RECOVERY_PATH = '/redefinir-senha'

const ALLOWED_REDIRECT_PATHS = new Set<string>(['/', RECOVERY_PATH])

export function isAllowedRedirectUrl(candidateUrl: string, currentOrigin: string): boolean {
  try {
    const parsedCandidate = new URL(candidateUrl)
    const parsedOrigin = new URL(currentOrigin)

    if (parsedCandidate.origin !== parsedOrigin.origin) {
      return false
    }

    if (parsedCandidate.protocol !== 'http:' && parsedCandidate.protocol !== 'https:') {
      return false
    }

    return ALLOWED_REDIRECT_PATHS.has(parsedCandidate.pathname)
  } catch {
    return false
  }
}

export function buildAllowedRecoveryRedirectUrl(origin: string): string {
  const target = new URL(RECOVERY_PATH, origin).toString()
  if (!isAllowedRedirectUrl(target, origin)) {
    throw new Error('Destino de redirecionamento de recuperação não permitido.')
  }
  return target
}

export type RecoveryUrlPayload =
  | { readonly kind: 'none' }
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'token_hash'; readonly tokenHash: string }
  | {
      readonly kind: 'hash_tokens'
      readonly accessToken: string
      readonly refreshToken: string
    }
  | {
      readonly kind: 'error'
      readonly errorCode: string | null
      readonly message: string
    }
  | { readonly kind: 'missing_token' }

function mapRecoveryErrorMessage(errorCode: string | null, rawDescription: string | null): string {
  const normalizedCode = errorCode?.toLowerCase() ?? ''
  const normalizedDesc = rawDescription?.toLowerCase() ?? ''

  if (
    normalizedCode.includes('expired') ||
    normalizedDesc.includes('expired') ||
    normalizedCode === 'otp_expired'
  ) {
    return 'Este link de recuperação expirou. Solicite um novo link para redefinir sua senha.'
  }

  return 'Este link de recuperação é inválido ou já foi utilizado. Solicite um novo link para continuar.'
}

export interface LocationLike {
  readonly pathname: string
  readonly search: string
  readonly hash: string
}

export function parseRecoveryUrl(locationLike: LocationLike): RecoveryUrlPayload {
  const searchParams = new URLSearchParams(locationLike.search)
  const hashValue = locationLike.hash.startsWith('#') ? locationLike.hash.slice(1) : locationLike.hash
  const hashParams = new URLSearchParams(hashValue)

  const error = searchParams.get('error') ?? hashParams.get('error')
  const errorCode = searchParams.get('error_code') ?? hashParams.get('error_code')
  const errorDescription =
    searchParams.get('error_description') ?? hashParams.get('error_description')

  if (error || errorCode) {
    return {
      kind: 'error',
      errorCode,
      message: mapRecoveryErrorMessage(errorCode, errorDescription),
    }
  }

  const code = searchParams.get('code')?.trim()
  if (code) {
    return { kind: 'code', code }
  }

  const tokenHash = searchParams.get('token_hash')?.trim()
  const type = searchParams.get('type')?.trim()
  if (tokenHash && type === 'recovery') {
    return { kind: 'token_hash', tokenHash }
  }

  const accessToken = hashParams.get('access_token')?.trim()
  const refreshToken = hashParams.get('refresh_token')?.trim()
  const hashType = hashParams.get('type')?.trim()
  if (accessToken && refreshToken && hashType === 'recovery') {
    return {
      kind: 'hash_tokens',
      accessToken,
      refreshToken,
    }
  }

  if (locationLike.pathname === RECOVERY_PATH) {
    return { kind: 'missing_token' }
  }

  return { kind: 'none' }
}

export function sanitizeBrowserUrl(pathname: '/' | typeof RECOVERY_PATH): void {
  const globalWindow = (
    globalThis as {
      window?: {
        history?: {
          replaceState?: (data: unknown, unused: string, url?: string | null) => void
        }
      }
    }
  ).window
  globalWindow?.history?.replaceState?.(null, '', pathname)
}
