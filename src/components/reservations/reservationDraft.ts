import { formatBrlCents, formatIsoDatePtBr, parseBrlInputToCents } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import type { PaymentMethod } from '../../domain/finance'
import type {
  CreateReservationInitialPaymentInput,
  CreateReservationInstallmentInput,
} from '../../reservations/types'
import { isIsoDate } from './reservationFormat'

export interface InstallmentDraft {
  readonly key: number
  readonly amount: string
  readonly dueDate: string
  readonly label: string
}

export interface TermsDraft {
  readonly price: string
  readonly expiresOn: string
  readonly customerName: string
  readonly customerContact: string
  readonly notes: string
  readonly installments: readonly InstallmentDraft[]
  readonly hasSignal: boolean
  readonly signalAmount: string
  /** `null` acompanha a data da empresa. */
  readonly signalDate: string | null
  readonly signalMethod: PaymentMethod | ''
  /** Chave da previsão escolhida explicitamente, ou vazio. */
  readonly signalInstallment: string
}

export const EMPTY_TERMS: TermsDraft = {
  price: '',
  expiresOn: '',
  customerName: '',
  customerContact: '',
  notes: '',
  installments: [],
  hasSignal: false,
  signalAmount: '',
  signalDate: null,
  signalMethod: 'pix',
  signalInstallment: '',
}

export interface ReviewedTerms {
  readonly agreedAmountCents: MoneyCents
  readonly expiresOn: string
  readonly customerName: string | null
  readonly customerContact: string | null
  readonly notes: string | null
  readonly installments: readonly CreateReservationInstallmentInput[]
  readonly initialPayment: CreateReservationInitialPaymentInput | null
}

export type TermsValidation =
  | { readonly ok: true; readonly terms: ReviewedTerms }
  | { readonly ok: false; readonly fieldId: string; readonly message: string }

export function positiveCents(raw: string): MoneyCents | null {
  const parsed = parseBrlInputToCents(raw)
  return parsed.ok && parsed.value !== null && parsed.value > 0 ? parsed.value : null
}

/** Confere somente o preenchimento e os limites do contrato; o servidor decide o restante. */
export function validateTerms(draft: TermsDraft, businessDate: string): TermsValidation {
  const fail = (fieldId: string, message: string): TermsValidation => ({
    ok: false,
    fieldId,
    message,
  })

  const agreed = positiveCents(draft.price)
  if (agreed === null) {
    return fail('reservation-price', 'Informe um valor combinado positivo (ex.: 1.500,00).')
  }
  if (!isIsoDate(draft.expiresOn)) {
    return fail('reservation-expires', 'Informe até que dia a reserva vale.')
  }
  if (draft.expiresOn < businessDate) {
    return fail(
      'reservation-expires',
      `A validade não pode ser anterior a ${formatIsoDatePtBr(businessDate)}, data atual da empresa.`,
    )
  }

  const installments: CreateReservationInstallmentInput[] = []
  for (const [index, installment] of draft.installments.entries()) {
    const number = index + 1
    const amount = positiveCents(installment.amount)
    if (amount === null) {
      return fail(`installment-amount-${installment.key}`, `Informe o valor da previsão ${number}.`)
    }
    if (!isIsoDate(installment.dueDate)) {
      return fail(`installment-date-${installment.key}`, `Informe o vencimento da previsão ${number}.`)
    }
    installments.push({
      dueDate: installment.dueDate,
      expectedAmountCents: amount,
      label: installment.label.trim() || null,
    })
  }

  let initialPayment: CreateReservationInitialPaymentInput | null = null
  if (draft.hasSignal) {
    const amount = positiveCents(draft.signalAmount)
    if (amount === null) {
      return fail('signal-amount', 'Informe o valor do sinal recebido (ex.: 500,00).')
    }
    if (amount > agreed) {
      return fail(
        'signal-amount',
        `O sinal não pode superar o valor combinado (${formatBrlCents(agreed)}).`,
      )
    }
    const date = draft.signalDate ?? businessDate
    if (!isIsoDate(date) || date > businessDate) {
      return fail(
        'signal-date',
        `Informe a data em que o sinal entrou, até ${formatIsoDatePtBr(businessDate)}.`,
      )
    }
    const linkedIndex = draft.installments.findIndex(
      (installment) => String(installment.key) === draft.signalInstallment,
    )
    const linked = linkedIndex >= 0 ? installments[linkedIndex] : undefined
    if (linked && amount > linked.expectedAmountCents) {
      return fail(
        'signal-amount',
        `O sinal supera a previsão ${linkedIndex + 1} (${formatBrlCents(linked.expectedAmountCents)}). Ajuste o valor ou o vínculo.`,
      )
    }
    initialPayment = {
      amountCents: amount,
      effectiveDate: date,
      paymentMethod: draft.signalMethod || null,
      installmentSequence: linked ? linkedIndex + 1 : null,
    }
  }

  return {
    ok: true,
    terms: {
      agreedAmountCents: agreed,
      expiresOn: draft.expiresOn,
      customerName: draft.customerName.trim() || null,
      customerContact: draft.customerContact.trim() || null,
      notes: draft.notes.trim() || null,
      installments,
      initialPayment,
    },
  }
}
