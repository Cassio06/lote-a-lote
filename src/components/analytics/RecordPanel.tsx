/**
 * Recorde histórico de lucro mensal (CA-37). Só meses fechados com cobertura completa (ou zero
 * verificado) concorrem. Empate lista todos os meses; mês parcial maior aparece à parte, e mês sem
 * cobertura aparece como excluído, nunca como zero ou como recorde.
 */
import { formatBrlCents } from '../../domain/acquisitions'
import type { CompetenceMonthKey, MonthlyProfitRecordSummary } from '../../analytics'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import {
  RECORD_EXCLUSION_LABELS,
  describeMoney,
  monthLabel,
  monthLabelLong,
  reasonLabel,
} from './analyticsModel'
import { Card, EmptyNote, MetricText, ShortList } from './analyticsUi'
import { ROW_CLASS, SMALL_TEXT } from './analyticsStyles'

export interface RecordPanelProps {
  readonly summary: MonthlyProfitRecordSummary
  readonly onSelectMonth: (key: CompetenceMonthKey) => void
}

export function RecordPanel({ summary, onSelectMonth }: RecordPanelProps) {
  return (
    <Card
      descriptionAsHint
      id="titulo-bi-recorde"
      title="Recorde de lucro mensal"
      description="Compara apenas meses fechados com cobertura completa, pelo lucro por mês de referência antes de despesas gerais."
    >
      {summary.status === 'unavailable' || summary.recordProfitCents === null ? (
        <EmptyNote>
          <strong>Recorde indisponível.</strong>{' '}
          {summary.unavailableReason
            ? reasonLabel(summary.unavailableReason)
            : 'Nenhum mês da janela tem fechamento e cobertura completos.'}{' '}
          Os meses parciais ou sem cobertura continuam listados abaixo, sem virar zero.
        </EmptyNote>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-2xl font-bold text-[var(--hm-text)] tabular-nums">
            <span className="sr-only">Maior lucro mensal fechado: </span>
            {formatBrlCents(summary.recordProfitCents)}
          </p>
          {summary.isTie ? (
            <p role="note" className="hm-badge-action rounded-xl p-3 text-sm">
              <strong>Empate.</strong> {summary.tiedMonths.length} meses fecharam com o mesmo lucro: nenhum deles é “o” recorde sozinho.
            </p>
          ) : null}
          <ul aria-label={summary.isTie ? 'Meses empatados no recorde' : 'Mês do recorde'} className="flex flex-wrap gap-2">
            {summary.tiedMonths.map((month) => (
              <li key={month.competenceKey}>
                <button
                  type="button"
                  onClick={() => onSelectMonth(month.competenceKey)}
                  aria-label={`Ver evidências de ${monthLabelLong(month.competenceKey)}, mês do recorde`}
                  className={`${SECONDARY_BUTTON} flex-col items-start gap-0 text-left`}
                >
                  <span>{monthLabel(month.competenceKey)}</span>
                  <span className="text-xs font-normal text-[var(--hm-text-secondary)] tabular-nums">
                    {formatBrlCents(month.realizedProfitCents)}
                    {month.coverageStatus === 'zero_activity_confirmed' ? ' · zero confirmado' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className={SMALL_TEXT}>
            {summary.eligibleClosedMonthCount} mês(es) fechado(s) com cobertura completa entraram na comparação.
          </p>
        </div>
      )}

      <section aria-labelledby="titulo-bi-recorde-parciais" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi-recorde-parciais" className="text-sm font-bold text-[var(--hm-text)]">
          Meses parciais, fora do recorde
        </h3>
        {summary.partialHighlights.length === 0 ? (
          <EmptyNote>Nenhum mês parcial ou sem verificação disputa o recorde nesta janela.</EmptyNote>
        ) : (
          <ShortList
            items={summary.partialHighlights}
            label="Meses parciais"
            render={(month) => (
              <li key={month.competenceKey} className={ROW_CLASS}>
                <p className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(month.competenceKey)}</p>
                <p className="text-sm tabular-nums">
                  <MetricText display={describeMoney(month.realizedProfit)} showNote />
                </p>
                <p className={`${SMALL_TEXT} tabular-nums`}>
                  {month.exceedsClosedRecord && month.deltaAgainstClosedRecordCents !== null
                    ? `Já supera o recorde fechado em ${formatBrlCents(month.deltaAgainstClosedRecordCents)}, mas não conta como recorde.`
                    : month.deltaAgainstClosedRecordCents !== null
                      ? `Fica ${formatBrlCents(-month.deltaAgainstClosedRecordCents)} abaixo do recorde fechado, e não conta como recorde.`
                      : 'Sem recorde fechado para comparar.'}
                </p>
              </li>
            )}
          />
        )}
      </section>

      <section aria-labelledby="titulo-bi-recorde-excluidos" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi-recorde-excluidos" className="text-sm font-bold text-[var(--hm-text)]">
          Meses fora da comparação
        </h3>
        {summary.excludedMonths.length === 0 ? (
          <EmptyNote>Todos os meses da janela entraram na comparação.</EmptyNote>
        ) : (
          <ShortList
            items={summary.excludedMonths}
            label="Meses fora da comparação"
            render={(month) => (
              <li key={month.competenceKey} className={ROW_CLASS}>
                <p className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(month.competenceKey)}</p>
                <p className={SMALL_TEXT}>
                  Fora do recorde: {month.exclusionReasons.map((reason) => RECORD_EXCLUSION_LABELS[reason]).join(', ')}.
                </p>
              </li>
            )}
          />
        )}
      </section>
    </Card>
  )
}
