/**
 * Origem por aquisição e lacunas de atribuição (CA-50). Cada aquisição soma o resultado das suas
 * unidades no mês de referência da venda; o caixa atribuído fica separado. Kits mistos não são rateados:
 * o que não é verificável fica no nível da empresa e aparece como lacuna.
 */
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import type { AcquisitionOriginRollup, OperationalSliceAttributionGaps } from '../../analytics'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { describeMoney, describePercent, describeWindow, monthLabel } from './analyticsModel'
import { Card, EmptyNote, MetricText, Notice, ShortList } from './analyticsUi'
import { ROW_CLASS, SMALL_TEXT } from './analyticsStyles'

const COST_COVERAGE_LABELS: Record<AcquisitionOriginRollup['costCoverage'], string> = {
  complete: 'Custo completo',
  partial: 'Custo parcial',
  unknown: 'Custo desconhecido',
}

export interface OriginPanelProps {
  readonly rollups: readonly AcquisitionOriginRollup[]
  readonly gaps: OperationalSliceAttributionGaps
  readonly activeAcquisitionId: string | null
  readonly onFilterAcquisition?: (acquisitionId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
}

export function OriginPanel({ rollups, gaps, activeAcquisitionId, onFilterAcquisition, onOpenAcquisition }: OriginPanelProps) {
  return (
    <>
      <Card
        descriptionAsHint
        id="titulo-bi-origem"
        title="Resultado por aquisição de origem"
        description="Cada unidade vendida entra uma vez, no mês da venda. O acumulado da aquisição soma os meses; o caixa atribuído fica à parte."
      >
        {rollups.length === 0 ? (
          <EmptyNote>Nenhuma aquisição de origem nesta janela e neste filtro.</EmptyNote>
        ) : (
          <ShortList
            items={rollups}
            label="Aquisições de origem"
            page={4}
            render={(rollup) => <RollupRow key={rollup.originAcquisitionId ?? 'sem-origem'} rollup={rollup} active={rollup.originAcquisitionId === activeAcquisitionId} onFilter={onFilterAcquisition} onOpen={onOpenAcquisition} />}
          />
        )}
      </Card>

      <Card
        descriptionAsHint
        id="titulo-bi-lacunas"
        title="Valores sem origem identificada"
        description="O que não pode ser ligado com segurança a uma aquisição, como recebimento de kit com peças de lotes diferentes."
      >
        <GapList gaps={gaps} />
      </Card>
    </>
  )
}

function RollupRow({
  rollup,
  active,
  onFilter,
  onOpen,
}: {
  readonly rollup: AcquisitionOriginRollup
  readonly active: boolean
  readonly onFilter?: (id: string) => void
  readonly onOpen?: (id: string) => void
}) {
  const id = rollup.originAcquisitionId
  const title = rollup.originAcquisitionTitle ?? 'Sem aquisição de origem'
  const cash = rollup.attributedCash
  return (
    <li className={ROW_CLASS} data-acquisition-id={id ?? ''}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-sm font-bold break-words text-[var(--hm-text)]">{title}</p>
        <span className="hm-badge-neutral rounded-full px-2 py-0.5 text-xs font-semibold">{COST_COVERAGE_LABELS[rollup.costCoverage]}</span>
      </div>
      {rollup.originAcquisitionCompetenceDate ? (
        <p className={SMALL_TEXT}>Compra em {formatIsoDatePtBr(rollup.originAcquisitionCompetenceDate)}</p>
      ) : (
        <p className={SMALL_TEXT}>Unidades vendidas sem aquisição de origem identificada.</p>
      )}
      <p className="text-sm tabular-nums">
        <span className="text-[var(--hm-text-secondary)]">Lucro acumulado: </span>
        <strong>
          <MetricText display={describeMoney(rollup.accumulatedRealizedProfit)} showNote />
        </strong>
      </p>
      <p className={`${SMALL_TEXT} tabular-nums`}>
        {rollup.soldUnitCount} unidade(s) vendida(s) · receita líquida {formatBrlCents(rollup.totalNetRevenueCents)} · margem{' '}
        <MetricText display={describePercent(rollup.marginPercent)} /> · retorno sobre custo <MetricText display={describePercent(rollup.roiPercent)} />
      </p>
      {rollup.unknownCostUnitCount > 0 ? (
        <p className={SMALL_TEXT}>{rollup.unknownCostUnitCount} unidade(s) sem custo apurado entram só na receita.</p>
      ) : null}

      {rollup.byCompetenceMonth.length > 0 ? (
        <ul aria-label={`Resultado por mês de ${title}`} className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
          {rollup.byCompetenceMonth.map((month) => (
            <li key={month.competenceKey}>
              <span className="text-[var(--hm-text-secondary)]">{monthLabel(month.competenceKey)}: </span>
              <MetricText display={describeMoney(month.realizedProfit)} />
            </li>
          ))}
        </ul>
      ) : null}

      {cash.status === 'available' ? (
        <p className={`${SMALL_TEXT} tabular-nums`}>
          Caixa atribuído ({cash.cashWindow.kind === 'query_period' ? describeWindow(cash.cashWindow.startMonth, cash.cashWindow.endMonth) : 'todo o histórico carregado'}): entradas{' '}
          {formatBrlCents(cash.inflowsCents)}, saídas {formatBrlCents(cash.outflowsCents)}, saldo {formatBrlCents(cash.netCashCents)}. Recuperação de capital
          segue as regras da tela Desempenho das aquisições.
        </p>
      ) : (
        <p className={SMALL_TEXT}>Caixa atribuído omitido nesta consulta.</p>
      )}
      {rollup.unattributedMixedSaleChargeRecoveryIds.length > 0 ? (
        <p className={SMALL_TEXT}>
          {formatBrlCents(rollup.unattributedMixedSaleChargeRecoveriesCents)} em recuperações de encargo de venda mista ficaram no nível da empresa.
        </p>
      ) : null}

      {id ? (
        <div className="flex flex-wrap gap-2">
          {onFilter ? (
            <button
              type="button"
              onClick={() => onFilter(id)}
              disabled={active}
              aria-label={active ? `Filtrando por ${title}` : `Filtrar a tela por ${title}`}
              className={SECONDARY_BUTTON}
            >
              {active ? 'Filtro ativo' : 'Filtrar por esta aquisição'}
            </button>
          ) : null}
          {onOpen ? (
            <button type="button" onClick={() => onOpen(id)} aria-label={`Abrir aquisição ${title}`} className={SECONDARY_BUTTON}>
              Abrir aquisição
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

function GapList({ gaps }: { readonly gaps: OperationalSliceAttributionGaps }) {
  if (!gaps.hasGaps) {
    return <EmptyNote>Nenhum valor sem origem identificada no período.</EmptyNote>
  }
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {gaps.note ? <Notice tone="attention" role="note">{gaps.note}</Notice> : null}
      <ul aria-label="Valores sem origem identificada" className="flex flex-col gap-2">
        {gaps.unattributedCashEntryCount > 0 ? (
          <li className={ROW_CLASS}>
            <p className="text-sm font-bold text-[var(--hm-text)]">Movimentos de caixa sem atribuição</p>
            <p className={`${SMALL_TEXT} tabular-nums`}>
              {gaps.unattributedCashEntryCount} movimento(s): entradas {formatBrlCents(gaps.unattributedCashInflowsCents)}, saídas{' '}
              {formatBrlCents(gaps.unattributedCashOutflowsCents)}.
            </p>
          </li>
        ) : null}
        {gaps.unattributedChargeRecoveryCount > 0 ? (
          <li className={ROW_CLASS}>
            <p className="text-sm font-bold text-[var(--hm-text)]">Recuperações de encargo sem atribuição</p>
            <p className={`${SMALL_TEXT} tabular-nums`}>
              {gaps.unattributedChargeRecoveryCount} recuperação(ões), {formatBrlCents(gaps.unattributedChargeRecoveriesCents)} de um total de{' '}
              {formatBrlCents(gaps.companyTotalChargeRecoveriesCents)} na empresa.
            </p>
          </li>
        ) : null}
        {gaps.unattributedAdjustmentCount > 0 ? (
          <li className={ROW_CLASS}>
            <p className="text-sm font-bold text-[var(--hm-text)]">Ajustes pós-venda sem detalhe por linha</p>
            <p className={SMALL_TEXT}>{gaps.unattributedAdjustmentCount} ajuste(s) permanecem no nível da empresa.</p>
          </li>
        ) : null}
      </ul>
    </div>
  )
}
