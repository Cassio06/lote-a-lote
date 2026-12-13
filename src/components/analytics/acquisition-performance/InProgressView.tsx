/**
 * Lotes ainda não encerrados (`report.inProgressAcquisitionIds`). Cada cartão separa o que já foi
 * realizado, o capital e as pendências, e a projeção, que nunca se soma ao realizado.
 */
import type { Bi03LotPerformance, Bi03PerformanceReport } from '../../../analytics'
import { SECONDARY_BUTTON } from '../../finance/financeStyles'
import { describeMoney } from '../analyticsModel'
import { EmptyNote, StateBadge, Stat } from '../analyticsUi'
import {
  describeAmount,
  describeKnownAmount,
  gapLabel,
  lifecycleTag,
  lotsById,
  pendingLabel,
  plural,
  realizedIncompleteReason,
} from './performanceModel'
import { Block, Figure } from './performanceUi'
import type { OpenLot } from './RankingsView'

function InProgressLot({ lot, onOpenLot }: { readonly lot: Bi03LotPerformance; readonly onOpenLot: OpenLot }) {
  const { recovery, realized, projection, financial } = lot
  const realizedReason = realizedIncompleteReason(lot)
  return (
    <li data-in-progress={lot.acquisitionId} className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-bold break-words text-[var(--hm-text)]">{lot.title}</h2>
          <p className="text-xs text-[var(--hm-text-secondary)]">
            {plural(lot.physical.unitsInStock, 'unidade em estoque', 'unidades em estoque')} ·{' '}
            {plural(lot.physical.unitsExited, 'saída', 'saídas')}
          </p>
        </div>
        <StateBadge tag={lifecycleTag(lot.lifecycle)} />
      </div>

      <Block title="Realizado" description="Lucro por competência e caixa em datas efetivas. Não inclui projeção.">
        {realizedReason ? <p className="hm-badge-attention rounded-lg p-2 text-xs">{gapLabel(realizedReason)}</p> : null}
        <dl className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2">
          <Stat label="Lucro realizado">
            <Figure display={describeMoney(realized.accumulatedRealizedProfit)} />
          </Stat>
          <Stat label="Recuperação líquida (caixa)">
            <Figure display={describeKnownAmount(recovery.netRecoveryCents, recovery.cashIncompleteReason)} />
          </Stat>
        </dl>
      </Block>

      <Block title="Capital e pendências">
        <dl className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-3">
          <Stat label="Valor contratado">
            <Figure display={describeAmount(recovery.contractedComparableCents)} />
          </Stat>
          <Stat label="Principal pago">
            <Figure display={describeKnownAmount(recovery.principalPaidCents, recovery.principalIncompleteReason)} />
          </Stat>
          <Stat label="Saldo de principal">
            <Figure display={describeAmount(recovery.principalRemainingCents)} />
          </Stat>
        </dl>
        {financial.pending.length > 0 ? (
          <ul aria-label={`Pendências de ${lot.title}`} className="flex min-w-0 flex-col gap-1 text-xs text-[var(--hm-text-secondary)]">
            {financial.pending.map((pending) => (
              <li key={`${pending.kind}-${pending.refs.join()}`} className="break-words">
                {pendingLabel(pending.kind)}
              </li>
            ))}
          </ul>
        ) : null}
      </Block>

      <Block title="Projeção · não é lucro realizado" variant="projected" description="Premissas sobre o que ainda está em estoque.">
        {projection.remainingUnitCount === 0 ? (
          <p className="text-xs text-[var(--hm-text-secondary)]">Sem unidades remanescentes: não há o que projetar.</p>
        ) : (
          <dl className="grid grid-cols-1 gap-2 min-[560px]:grid-cols-3">
            <Stat label="Custo das unidades em estoque">
              <Figure display={describeAmount(projection.capitalInStockCents)} />
            </Stat>
            <Stat label="Valor estimado de saída">
              <Figure display={describeAmount(projection.estimatedExitValueCents)} />
            </Stat>
            <Stat label="Resultado projetado">
              <Figure display={describeAmount(projection.projectedResultCents)} />
            </Stat>
          </dl>
        )}
      </Block>

      <button
        type="button"
        onClick={(event) => onOpenLot(lot.acquisitionId, event)}
        data-open-lot={lot.acquisitionId}
        className={`${SECONDARY_BUTTON} self-start`}
        aria-label={`Ver ficha de ${lot.title}`}
      >
        Ver ficha
      </button>
    </li>
  )
}

export function InProgressView({ report, onOpenLot }: { readonly report: Bi03PerformanceReport; readonly onOpenLot: OpenLot }) {
  const lots = lotsById(report)
  const open = report.inProgressAcquisitionIds.flatMap((id) => {
    const lot = lots.get(id)
    return lot ? [lot] : []
  })
  if (open.length === 0) return <EmptyNote>Nenhuma aquisição em andamento no recorte.</EmptyNote>
  return (
    <ul aria-label="Aquisições em andamento" className="flex min-w-0 flex-col gap-3">
      {open.map((lot) => (
        <InProgressLot key={lot.acquisitionId} lot={lot} onOpenLot={onOpenLot} />
      ))}
    </ul>
  )
}
