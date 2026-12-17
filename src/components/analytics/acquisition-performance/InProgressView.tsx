/**
 * Lotes ainda não encerrados (`report.inProgressAcquisitionIds`). Cada linha separa o que já foi
 * realizado, o capital e as pendências, e a projeção, que nunca se soma ao realizado.
 */
import type { Bi03PerformanceReport } from '../../../analytics'
import { DataTable } from '../../ui/DataTable'
import { describeMoney } from '../analyticsModel'
import { StateBadge, Stat } from '../analyticsUi'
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

export function InProgressView({ report, onOpenLot }: { readonly report: Bi03PerformanceReport; readonly onOpenLot: OpenLot }) {
  const lots = lotsById(report)
  const open = report.inProgressAcquisitionIds.flatMap((id) => {
    const lot = lots.get(id)
    return lot ? [lot] : []
  })
  return (
    <DataTable
      label="Aquisições em andamento"
      rows={open}
      rowKey={(lot) => lot.acquisitionId}
      empty="Nenhuma aquisição em andamento no recorte."
      openRow={(lot) => ({ label: `Ver ficha de ${lot.title}`, onClick: () => onOpenLot(lot.acquisitionId) })}
      columns={[
        { label: 'Aquisição', cell: (lot) => (
            <div data-open-lot={lot.acquisitionId} data-in-progress={lot.acquisitionId} className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-bold break-words text-[var(--hm-text)]">{lot.title}</h2>
                  <p className="text-xs text-[var(--hm-text-secondary)]">
                    {plural(lot.physical.unitsInStock, 'unidade em estoque', 'unidades em estoque')} ·{' '}
                    {plural(lot.physical.unitsExited, 'saída', 'saídas')}
                  </p>
                </div>
                <StateBadge tag={lifecycleTag(lot.lifecycle)} />
              </div>
        ) },
        { label: 'Realizado', cell: (lot) => {
          const { recovery, realized } = lot
          const realizedReason = realizedIncompleteReason(lot)
          return (
            <Block title="Realizado" description="Resultado das peças vendidas e caixa em datas efetivas. Não inclui projeção.">
                {realizedReason ? <p className="hm-badge-attention rounded-lg p-2 text-xs">{gapLabel(realizedReason)}</p> : null}
                <dl className="grid grid-cols-1 gap-2">
                  <Stat label="Resultado das peças vendidas">
                    <Figure display={describeMoney(realized.accumulatedRealizedProfit)} />
                  </Stat>
                  <Stat label="Recuperação líquida (caixa)">
                    <Figure display={describeKnownAmount(recovery.netRecoveryCents, recovery.cashIncompleteReason)} />
                  </Stat>
                </dl>
            </Block>
          )
        } },
        { label: 'Capital e pendências', cell: ({ recovery, financial, title }) => (
            <Block title="Capital e pendências">
                <dl className="grid grid-cols-1 gap-2">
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
                  <ul aria-label={`Pendências de ${title}`} className="flex min-w-0 flex-col gap-1 text-xs text-[var(--hm-text-secondary)]">
                    {financial.pending.map((pending) => (
                      <li key={`${pending.kind}-${pending.refs.join()}`} className="break-words">
                        {pendingLabel(pending.kind)}
                      </li>
                    ))}
                  </ul>
                ) : null}
            </Block>
        ) },
        { label: 'Projeção', cell: ({ projection }) => (
            <Block title="Projeção · não é lucro realizado" variant="projected" description="Premissas sobre o que ainda está em estoque.">
                {projection.remainingUnitCount === 0 ? (
                  <p className="text-xs text-[var(--hm-text-secondary)]">Sem unidades remanescentes: não há o que projetar.</p>
                ) : (
                  <dl className="grid grid-cols-1 gap-2">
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
        ) },
      ]}
    />
  )
}
