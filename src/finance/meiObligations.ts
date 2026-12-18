import { formatBrlCents } from '../domain/acquisitions'

export const reminderFrequencies = { monthly: 'Mensal', quarterly: 'Trimestral', yearly: 'Anual' } as const
export type ReminderFrequency = keyof typeof reminderFrequencies
export type ConfirmationKind = 'monthly_report' | 'dasn' | 'reminder'

export interface MeiItem {
  readonly kind: ConfirmationKind | 'das_open' | 'das_missing'
  readonly title: string
  readonly period: string
  readonly dueOn: string
  readonly referenceId: string | null
}

export interface MeiMonthlyReport {
  readonly period: string
  readonly withInvoiceCents: string
  readonly withoutInvoiceCents: string
  readonly totalCents: string
}

export interface MeiObligations {
  readonly companyId: string
  readonly businessDate: string
  readonly startsOn: string | null
  readonly items: readonly MeiItem[]
  readonly monthReport: MeiMonthlyReport | null
  readonly annualReport: { year: number; commerceCents: string; hadEmployee: boolean } | null
  readonly reminders: readonly {
    id: string; title: string; frequency: ReminderFrequency; day: number; startsMonth: string; note: string | null; ended: boolean
  }[]
  readonly confirmations: readonly {
    id: string; kind: ConfirmationKind; period: string; title: string | null; note: string | null; recordedAt: string
  }[]
}

export type MeiChange =
  | { operation: 'create_reminder'; title: string; frequency: ReminderFrequency; day: number; period: string; note: string }
  | { operation: 'end_reminder'; referenceId: string }
  | { operation: 'confirm'; kind: ConfirmationKind; period: string; referenceId: string | null; note: string }
  | { operation: 'reverse'; referenceId: string; note: string }
  | { operation: 'set_employee'; period: string; hadEmployee: boolean }

export interface MeiInput {
  companyId: string
  idempotencyKey: string
  change: MeiChange
}

export const confirmationTitles = {
  monthly_report: 'Relatório Mensal de Receitas Brutas',
  dasn: 'DASN-SIMEI',
  reminder: 'Lembrete',
} as const

export function periodLabel(period: string) {
  return period.length === 4 ? period : period.slice(5) + '/' + period.slice(0, 4)
}

export function homeMeiItems(items: readonly MeiItem[], today: string) {
  const priority = (item: MeiItem) => item.kind === 'reminder' ? 2 : item.dueOn < today ? 0 : 1
  return [...items].sort((a, b) => priority(a) - priority(b) || a.dueOn.localeCompare(b.dueOn)).slice(0, 3)
}

export function monthlyReportRows(report: MeiMonthlyReport) {
  return [
    ['Comércio (revenda)', report.withoutInvoiceCents, report.withInvoiceCents, report.totalCents],
    ['Indústria', '0', '0', '0'],
    ['Serviços', '0', '0', '0'],
    ['Total', report.withoutInvoiceCents, report.withInvoiceCents, report.totalCents],
  ]
}

export function meiMonthlyCsv(report: MeiMonthlyReport) {
  const rows = monthlyReportRows(report).map(([name, ...values]) =>
    [periodLabel(report.period), name, ...values.map(value => formatBrlCents(BigInt(value)))].join(';'))
  return '\uFEFFCompetência;Atividade;Sem documento fiscal;Com documento fiscal;Total\r\n' + rows.join('\r\n') + '\r\n'
}
