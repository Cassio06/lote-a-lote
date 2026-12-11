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
    expect(computeReservationBalanceCents(cents(150000), 50000n, 0n)).toEqual({
      netReceivedCents: cents(50000),
      remainingAgreedCents: cents(100000),
    })

    // Devoluções parciais R$ 200,00 + R$ 300,00 -> líquido R$ 0,00
    expect(computeReservationBalanceCents(cents(150000), 50000n, 50000n)).toEqual({
      netReceivedCents: cents(0),
      remainingAgreedCents: cents(150000),
    })
  })

  it('preserva precisão quando o bruto acumulado excede Number.MAX_SAFE_INTEGER mas o líquido permanece seguro', () => {
    const maxSafe = 9007199254740991n
    const grossReceived = maxSafe + 2n // 9007199254740993n (ímpar acima de 2^53 - 1)
    const grossRefunded = maxSafe // 9007199254740991n
    expect(computeReservationBalanceCents(cents(1000), grossReceived, grossRefunded)).toEqual({
      netReceivedCents: cents(2),
      remainingAgreedCents: cents(998),
    })
  })

  it('rejeita devolução maior que recebido ou líquido acima do combinado', () => {
    expect(() => computeReservationBalanceCents(cents(150000), 50000n, 50001n)).toThrow(RangeError)
    expect(() => computeReservationBalanceCents(cents(100000), 100001n, 0n)).toThrow(RangeError)
    expect(() => computeReservationBalanceCents(cents(100000), -1n, 0n)).toThrow(RangeError)
  })

  it('calcula valor devolvível por recebimento e saldo previsto por parcela', () => {
    expect(computeRefundableCents(cents(50000), cents(20000))).toBe(cents(30000))
    expect(() => computeRefundableCents(cents(50000), cents(50001))).toThrow(RangeError)

    expect(computeInstallmentRemainingCents(cents(40000), cents(15000))).toBe(cents(25000))
    expect(() => computeInstallmentRemainingCents(cents(40000), cents(40001))).toThrow(RangeError)
  })
})
