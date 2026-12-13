import { describe, expect, it } from 'vitest'
import { resolveSupabasePublicConfig } from '../app/config'
import {
  buildAllowedRecoveryRedirectUrl,
  isAllowedRedirectUrl,
  parseRecoveryUrl,
  RECOVERY_PATH,
} from './redirect'

function buildFakeJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = btoa(JSON.stringify(payload))
  return `${header}.${body}.assinatura_ficticia`
}

describe('configuração pública do Supabase', () => {
  it('mantém acesso fechado quando URL ou chave pública estão ausentes', () => {
    expect(resolveSupabasePublicConfig({})).toEqual({
      config: null,
      issue: 'Serviço de autenticação não configurado neste ambiente.',
    })
  })

  it('rejeita URL inválida e chave de exemplo', () => {
    expect(
      resolveSupabasePublicConfig({
        VITE_SUPABASE_URL: 'ftp://invalido',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste_valido',
      }).config,
    ).toBeNull()

    expect(
      resolveSupabasePublicConfig({
        VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_exemplo_local_substituir',
      }).config,
    ).toBeNull()
  })

  it('bloqueia chaves administrativas (sb_secret_ ou JWT service_role) no cliente', () => {
    const secretPrefixResult = resolveSupabasePublicConfig({
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_ficticio_123',
    })
    expect(secretPrefixResult.config).toBeNull()
    expect(secretPrefixResult.issue).toMatch(/apenas chaves públicas/i)

    const serviceRoleJwt = buildFakeJwt({ role: 'service_role' })
    const jwtResult = resolveSupabasePublicConfig({
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
      VITE_SUPABASE_PUBLISHABLE_KEY: serviceRoleJwt,
    })
    expect(jwtResult.config).toBeNull()
    expect(jwtResult.issue).toMatch(/apenas chaves públicas/i)
  })

  it('aceita URL http/https válida com chave pública ou JWT anon', () => {
    const anonJwt = buildFakeJwt({ role: 'anon' })
    expect(
      resolveSupabasePublicConfig({
        VITE_SUPABASE_URL: 'http://127.0.0.1:54321/',
        VITE_SUPABASE_PUBLISHABLE_KEY: anonJwt,
      }),
    ).toEqual({
      config: {
        url: 'http://127.0.0.1:54321',
        publishableKey: anonJwt,
      },
      issue: null,
    })
  })
})

describe('validação de redirecionamento e links de recuperação', () => {
  it('permite apenas destinos na mesma origem e caminhos autorizados', () => {
    const origin = 'http://127.0.0.1:5173'
    expect(buildAllowedRecoveryRedirectUrl(origin)).toBe('http://127.0.0.1:5173/redefinir-senha')
    expect(isAllowedRedirectUrl('http://127.0.0.1:5173/redefinir-senha', origin)).toBe(true)
    expect(isAllowedRedirectUrl('https://evil.example/redefinir-senha', origin)).toBe(false)
    expect(isAllowedRedirectUrl('http://127.0.0.1:5173/outro-caminho', origin)).toBe(false)
    expect(isAllowedRedirectUrl('javascript:alert(1)', origin)).toBe(false)
  })

  it('identifica código PKCE, token_hash, tokens em hash, erro expirado e link incompleto', () => {
    expect(
      parseRecoveryUrl({ pathname: RECOVERY_PATH, search: '?code=abc-123', hash: '' }),
    ).toEqual({ kind: 'code', code: 'abc-123' })

    expect(
      parseRecoveryUrl({
        pathname: RECOVERY_PATH,
        search: '?token_hash=hash-xyz&type=recovery',
        hash: '',
      }),
    ).toEqual({ kind: 'token_hash', tokenHash: 'hash-xyz' })

    expect(
      parseRecoveryUrl({
        pathname: RECOVERY_PATH,
        search: '',
        hash: '#access_token=a1&refresh_token=r1&type=recovery',
      }),
    ).toEqual({ kind: 'hash_tokens', accessToken: 'a1', refreshToken: 'r1' })

    const expired = parseRecoveryUrl({
      pathname: RECOVERY_PATH,
      search: '',
      hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    })
    expect(expired.kind).toBe('error')
    if (expired.kind === 'error') {
      expect(expired.message).toMatch(/expirou/i)
    }

    expect(parseRecoveryUrl({ pathname: RECOVERY_PATH, search: '', hash: '' })).toEqual({
      kind: 'missing_token',
    })

    expect(parseRecoveryUrl({ pathname: '/', search: '', hash: '' })).toEqual({
      kind: 'none',
    })
  })
})
