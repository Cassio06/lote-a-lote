/**
 * Escala do gráfico de lucro. Os passos são centavos inteiros; as porcentagens servem apenas
 * para posicionar as barras.
 */
export function profitChartScale(values: readonly (bigint | null)[]) {
  const lower = values.reduce<bigint>((min, value) => value !== null && value < min ? value : min, 0n)
  const upper = values.reduce<bigint>((max, value) => value !== null && value > max ? value : max, 0n)
  const target = (upper - lower + 3n) / 4n || 1n
  const power = 10n ** BigInt(String(target).length - 1)
  const step = ([1n, 2n, 5n, 10n].find((factor) => factor * power >= target) ?? 10n) * power
  const floor = lower < 0n ? -((-lower + step - 1n) / step) * step : 0n
  const ceiling = upper > 0n ? ((upper + step - 1n) / step) * step : 0n
  const span = ceiling - floor || step * 4n
  const position = (value: bigint) => Number((value - floor) * 10000n / span) / 100
  const top = floor + span
  const ticks = Array.from({ length: Number(span / step) + 1 }, (_, index) => top - BigInt(index) * step)
  return { position, ticks, zero: position(0n) }
}
