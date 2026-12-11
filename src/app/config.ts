export interface AppConfig {
  readonly appName: string
}

const DEFAULT_APP_NAME = 'Hardware Manager'

function sanitizePublicValue(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : fallback
}

export function getAppConfig(env: Partial<ImportMetaEnv> = import.meta.env): AppConfig {
  return {
    appName: sanitizePublicValue(env.VITE_APP_NAME, DEFAULT_APP_NAME),
  }
}
