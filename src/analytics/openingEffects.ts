export interface OpeningEffects {
  readonly loss: bigint
  readonly gain: bigint
}

export function parseOpeningEffects(value: unknown): OpeningEffects | undefined {
  if (value == null) return undefined
  if (typeof value === 'object' && 'loss' in value && 'gain' in value &&
      typeof value.loss === 'string' && /^\d+$/.test(value.loss) &&
      typeof value.gain === 'string' && /^\d+$/.test(value.gain)) {
    return { loss: BigInt(value.loss), gain: BigInt(value.gain) }
  }
  throw new RangeError('Valores inválidos de baixa sem caixa.')
}

export function openingNet(value?: OpeningEffects) {
  return value ? value.gain - value.loss : 0n
}

export function openingLines(value?: OpeningEffects) {
  const lines = []
  if (value?.loss) lines.push({ key: 'opening_loss', label: 'Perda de saldo de abertura', amount: -value.loss })
  if (value?.gain) lines.push({ key: 'opening_gain', label: 'Ganho por perdão de dívida', amount: value.gain })
  return lines
}
