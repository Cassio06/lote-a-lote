/**
 * Dia de negócio da empresa (`YYYY-MM-DD`), calculado no fuso cadastrado da empresa e nunca no
 * fuso do computador. Repete a convenção do backend (`review_migration_opening`, leitores BI-01 e
 * FIN/NEG): fuso vazio ou identificador inválido cai em `America/Sao_Paulo`.
 */
export const DEFAULT_BUSINESS_TIMEZONE = 'America/Sao_Paulo'

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatterCache.get(timeZone)
  if (cached) return cached
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    formatterCache.set(timeZone, formatter)
    return formatter
  } catch {
    // RangeError: identificador de fuso inválido (equivalente ao SQLSTATE 22023 do backend).
    return null
  }
}

export function resolveBusinessTimezone(timezone: string | null | undefined): string {
  const trimmed = timezone?.trim() ?? ''
  if (trimmed !== '' && formatterFor(trimmed)) return trimmed
  return DEFAULT_BUSINESS_TIMEZONE
}

export function resolveCompanyBusinessDate(
  timezone: string | null | undefined,
  now: Date = new Date(),
): string {
  const formatter = formatterFor(resolveBusinessTimezone(timezone))!
  const parts = formatter.formatToParts(now)
  const pick = (type: 'year' | 'month' | 'day') => parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}
