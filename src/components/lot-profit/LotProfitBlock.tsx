import type { LotProfitEntry } from '../../analytics'
import { formatDate, formatMoney } from '../analytics/acquisition-performance/performanceModel'
import { Block } from '../analytics/acquisition-performance/performanceUi'
import { Stat } from '../analytics/analyticsUi'
import { describeLotProfitGaps } from './lotProfitModel'

/** Bloco "Lucro do lote" (D-28), igual na ficha de Análises e no detalhe da aquisição. */
export function LotProfitBlock({ profit, emptyText = 'Indisponível' }: {
  readonly profit: LotProfitEntry | null | undefined
  /** Texto quando não há entrada: `Indisponível`, `Calculando…` ou o erro de leitura. */
  readonly emptyText?: string
}) {
  const money = (value: bigint | null) => value === null ? 'Indisponível' : formatMoney(value)
  return (
    <Block title="Lucro do lote" description="A meta inclui o valor contratado e o frete de entrada.">
      {profit ? <>
        <dl className="grid min-w-0 gap-3 break-words tabular-nums sm:grid-cols-2 lg:grid-cols-3">
          <Stat label="Meta">{money(profit.goalCents)}</Stat>
          <Stat label="Recuperado">{money(profit.recoveredCents)}</Stat>
          <Stat label="Falta recuperar">{money(profit.remainingCents)}</Stat>
          <Stat label="Lucro do lote">{money(profit.profitCents)}</Stat>
          <Stat label="Data em que se pagou">{profit.paidSince ? formatDate(profit.paidSince) : '—'}</Stat>
          {profit.closedLossCents !== null && (
            <Stat label="Prejuízo no encerramento" note={profit.closedLossDeducted
              ? `Descontado em ${formatDate(profit.closedOn!)}` : 'Não confirmado. O valor não foi descontado.'}>
              {formatMoney(profit.closedLossCents)}
            </Stat>
          )}
        </dl>
        {profit.gaps.length > 0 && <p className="text-sm">Dados parciais. {describeLotProfitGaps(profit.gaps)}</p>}
      </> : <p>{emptyText}</p>}
    </Block>
  )
}
