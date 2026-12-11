export interface SupabasePublicConfig {
  readonly url: string
  readonly publishableKey: string
}

export interface AppConfig {
  readonly appName: string
  readonly supabase: SupabasePublicConfig | null
  readonly configurationIssue: string | null
}

const DEFAULT_APP_NAME = 'Hardware Manager'
const PLACEHOLDER_MARKERS = ['exemplo_local_substituir', 'your-project', 'seu-projeto']

function sanitizePublicValue(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : fallback
}

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function looksLikePrivilegedKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) {
    return true
  }

  const parts = key.split('.')
  if (parts.length === 3 && parts[1]) {
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/')
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=')
      const decoded = globalThis.atob(padded)
      const payload = JSON.parse(decoded) as { role?: unknown }
      if (payload.role === 'service_role') {
        return true
      }
    } catch {
      return false
    }
  }

  return false
}

export function resolveSupabasePublicConfig(
  env: Partial<ImportMetaEnv> = import.meta.env,
): { readonly config: SupabasePublicConfig | null; readonly issue: string | null } {
  const rawUrl = env.VITE_SUPABASE_URL?.trim() ?? ''
  const rawKey = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ''

  if (!rawUrl || !rawKey) {
    return {
      config: null,
      issue: 'Serviço de autenticação não configurado neste ambiente.',
    }
  }

  if (!isValidHttpUrl(rawUrl)) {
    return {
      config: null,
      issue: 'Endereço do serviço de autenticação inválido.',
    }
  }

  if (PLACEHOLDER_MARKERS.some((marker) => rawKey.includes(marker))) {
    return {
      config: null,
      issue: 'Chave pública de exemplo detectada. Configure uma instância ativa para liberar o acesso.',
    }
  }

  if (looksLikePrivilegedKey(rawKey)) {
    return {
      config: null,
      issue: 'Configuração bloqueada: apenas chaves públicas são aceitas no navegador.',
    }
  }

  return {
    config: {
      url: rawUrl.replace(/\/+$/, ''),
      publishableKey: rawKey,
    },
    issue: null,
  }
}

export function getAppConfig(env: Partial<ImportMetaEnv> = import.meta.env): AppConfig {
  const { config, issue } = resolveSupabasePublicConfig(env)
  return {
    appName: sanitizePublicValue(env.VITE_APP_NAME, DEFAULT_APP_NAME),
    supabase: config,
    configurationIssue: issue,
  }
}
