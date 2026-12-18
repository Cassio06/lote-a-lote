export const fiscalRegimes = ['mei', 'me_simples'] as const
export type FiscalRegime = (typeof fiscalRegimes)[number]
export const fiscalRegimeLabels = { mei: 'MEI', me_simples: 'ME no Simples Nacional' }
export const fiscalWarnings = ['normal', 'attention', 'near', 'reached'] as const

export interface FiscalRevenue {
  companyId: string
  year: number
  businessDate: string
  regime: FiscalRegime | null
  startsOn: string | null
  configuredLimitCents: string | null
  toleranceBasisPoints: number | null
  revenueCents: string
  limitCents: string | null
  ceilingCents: string | null
  remainingCents: string | null
  usedBasisPoints: string | null
  warning: (typeof fiscalWarnings)[number]
  nearCeiling: boolean
  forecastMonth: string | null
  ceilingForecastMonth: string | null
  months: readonly { month: string; revenueCents: string }[]
}

export type FiscalChange =
  | { kind: 'regime'; regime: FiscalRegime; startsOn: string }
  | { kind: 'limit'; regime: FiscalRegime; year: number; annualLimitCents: number; toleranceBasisPoints: number }

export interface FiscalInput {
  companyId: string
  idempotencyKey: string
  change: FiscalChange
}

const monthFormat = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' })
export const fiscalMonthName = (month: string) => monthFormat.format(new Date(month + '-01T00:00:00Z'))

export function fiscalPercentage(points: string) {
  const value = BigInt(points)
  const absolute = value < 0n ? -value : value
  const decimal = (absolute % 100n).toString().padStart(2, '0').replace(/0+$/, '')
  return (value < 0n ? '−' : '') + (absolute / 100n).toLocaleString('pt-BR') +
    (decimal ? ',' + decimal : '') + '%'
}
