import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from './contracts'
import {
  computeInstallmentRemainingCents,
  computeRefundableCents,
  computeReservationBalanceCents,
  deriveReservationDisplayState,
} from './reservations'

const cents = (value: number) => parseMoneyCents(value)

describe('NEG-01 · Domínio de reservas, sinais, devoluções e validade', () => {
  it('deriva expired_pending somente para reserva aberta vencida', () => {
    expect(deriveReservationDisplayState('open', false)).toBe('open')
    expect(deriveReservationDisplayState('open', true)).toBe('expired_pending')
    expect(deriveReservationDisplayState('cancelled', true)).toBe('cancelled')
    expect(deriveReservationDisplayState('expired', true)).toBe('expired')
  })

  it('calcula saldo líquido e saldo restante sobre o valor combinado em centavos (CA-05)', () => {
    // Reserva de R$ 1.500,00 com sinal de R$ 500,00 -> saldo R$ 1.000,00
    expect(computeReservationBalanceCents(cents(150000), cents(50000), cents(0))).toEqual({
      netReceivedCents: cents(50000),
      remainingAgreedCents: cents(100000),
    })

    // Devoluções parciais R$ 200,00 + R$ 300,00 -> líquido R$ 0,00
    expect(computeReservationBalanceCents(cents(150000), cents(50000), cents(50000))).toEqual({
      netReceivedCents: cents(0),
      remainingAgreedCents: cents(150000),
    })
  })

  it('rejeita devolução maior que recebido ou líquido acima do combinado', () => {
    expect(() => computeReservationBalanceCents(cents(150000), cents(50000), cents(50001))).toThrow(
      RangeError,
    )
    expect(() => computeReservationBalanceCents(cents(100000), cents(100001), cents(0))).toThrow(
      RangeError,
    )
  })

  it('calcula valor devolvível por recebimento e saldo previsto por parcela', () => {
    expect(computeRefundableCents(cents(50000), cents(20000))).toBe(cents(30000))
    expect(() => computeRefundableCents(cents(50000), cents(50001))).toThrow(RangeError)

    expect(computeInstallmentRemainingCents(cents(40000), cents(15000))).toBe(cents(25000))
    expect(() => computeInstallmentRemainingCents(cents(40000), cents(40001))).toThrow(RangeError)
  })
})
