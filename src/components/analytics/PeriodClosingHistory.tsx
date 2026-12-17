import { openingLines, parseOpeningEffects } from '../../analytics/openingEffects'
/**
 * Histórico auditável recolhível de fechamentos do mês de referência (`listPeriodClosings`).
 *
 * Lista todas as sequências (`valid`, `invalidated_by_retroactive_change`, `superseded`) em modo
 * estritamente somente leitura (append-only: sem edição nem exclusão). Diferencia explicitamente
 * carregamento, erro de leitura e ausência de registros.
 */
import { useEffect, useId, useState } from 'react'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  type PeriodClosingHistoryEntry,
  type PeriodClosingService,
} from '../../analytics'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { RefreshIcon } from '../Icons'
import {
  CLOSING_HISTORY_STATUS_LABELS,
  describeInvalidationReason,
  shortFingerprint,
  type MonthRow,
} from './analyticsModel'
import { EmptyNote, StateBadge } from './analyticsUi'
import { ROW_CLASS, SMALL_TEXT } from './analyticsStyles'

export interface PeriodClosingHistoryProps {
  readonly companyId: string
  readonly row: MonthRow
  readonly listPeriodClosings: PeriodClosingService['listPeriodClosings']
  readonly reloadToken: number
  readonly onSessionExpired: () => void
}

interface HistoryLoadResult {
  readonly requestKey: string
  readonly entries: readonly PeriodClosingHistoryEntry[]
  readonly error: string | null
}

export function PeriodClosingHistory({
  companyId,
  row,
  listPeriodClosings,
  reloadToken,
  onSessionExpired,
}: PeriodClosingHistoryProps) {
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const [manualReloadToken, setManualReloadToken] = useState(0)
  const [load, setLoad] = useState<HistoryLoadResult | null>(null)

  const requestKey = `${companyId}|${row.source}|${row.key}|${reloadToken}|${manualReloadToken}`

  useEffect(() => {
    if (!open) {
      return
    }
    let active = true
    void (async () => {
      try {
        const res = await listPeriodClosings(companyId, {
          source: row.source,
          startMonth: row.key,
          endMonth: row.key,
        })
        if (!active) return
        if (!res.ok) {
          if (res.code === 'session_expired') {
            onSessionExpired()
            return
          }
          setLoad((previous) => ({
            requestKey,
            entries: previous?.entries ?? [],
            error: res.message,
          }))
          return
        }
        const sorted = [...res.data].sort((a, b) => b.closingSequence - a.closingSequence)
        setLoad({ requestKey, entries: sorted, error: null })
      } catch {
        if (!active) return
        setLoad((previous) => ({
          requestKey,
          entries: previous?.entries ?? [],
          error: 'Não foi possível carregar o histórico auditável de fechamentos.',
        }))
      }
    })()
    return () => {
      active = false
    }
  }, [companyId, listPeriodClosings, onSessionExpired, open, requestKey, row.key, row.source])

  const loading = open && (load === null || load.requestKey !== requestKey)
  const error = loading ? null : (load?.error ?? null)
  const loaded = open && !loading && error === null && load !== null
  const entries = load?.entries ?? []

  const knownCount = loaded ? entries.length : (row.closingEvidence?.closingHistoryCount ?? null)

  return (
    <section aria-labelledby={`${panelId}-heading`} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${panelId}-heading`} className="text-sm font-bold text-[var(--hm-text)]">
          Histórico auditável de fechamentos
        </h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((previous) => !previous)}
          className={`${SECONDARY_BUTTON} min-h-12`}
        >
          {open ? 'Ocultar histórico' : 'Ver histórico'}
          {knownCount !== null ? ` (${knownCount})` : ''}
        </button>
      </div>

      {open ? (
        <div id={panelId} className="flex min-w-0 flex-col gap-3">
          {loading ? (
            <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
              Carregando histórico de fechamentos de {row.longLabel}…
            </p>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="hm-surface-subtle flex flex-col items-start gap-2.5 rounded-xl p-3.5"
            >
              <p className="text-sm font-semibold text-[var(--hm-text)]">
                Não foi possível ler o histórico de fechamentos
              </p>
              <p className="text-sm break-words text-[var(--hm-text-secondary)]">{error}</p>
              <button
                type="button"
                onClick={() => setManualReloadToken((previous) => previous + 1)}
                className={`${SECONDARY_BUTTON} min-h-12`}
              >
                <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Tentar novamente</span>
              </button>
            </div>
          ) : null}

          {loaded && entries.length === 0 ? (
            <EmptyNote>
              Nenhum fechamento registrado para {row.longLabel} na fonte{' '}
              {ANALYTICS_DATA_SOURCE_LABELS[row.source]}.
            </EmptyNote>
          ) : null}

          {loaded && entries.length > 0 ? (
            <>
              <ul
                aria-label={`Sequências de fechamento de ${row.longLabel}`}
                className="flex flex-col gap-2.5"
              >
                {entries.map((entry) => {
                  const statusMeta = CLOSING_HISTORY_STATUS_LABELS[entry.validationStatus]
                  return (
                    <li key={entry.closingId} className={ROW_CLASS}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[var(--hm-text)] tabular-nums">
                          Sequência #{entry.closingSequence}
                        </span>
                        <StateBadge
                          tag={{
                            id: `history-${entry.validationStatus}`,
                            label: statusMeta.label,
                            shortLabel: statusMeta.label,
                            tone: statusMeta.tone,
                            icon: statusMeta.icon,
                            description: statusMeta.label,
                          }}
                        />
                        {entry.isLatestForPeriod ? (
                          <span className="hm-badge-action rounded-full px-2 py-0.5 text-xs font-semibold">
                            Mais recente
                          </span>
                        ) : null}
                      </div>

                      <p className={SMALL_TEXT}>
                        Registrado em {formatTimestampPtBr(entry.closedAt)} · data de negócio{' '}
                        {formatIsoDatePtBr(entry.businessDateAtClosing)} ({entry.companyTimezone}) ·
                        fonte {ANALYTICS_DATA_SOURCE_LABELS[entry.source]}
                      </p>

                      <dl className="grid grid-cols-1 gap-2 text-xs min-[420px]:grid-cols-3">
                        <div className="min-w-0">
                          <dt className="text-[var(--hm-text-secondary)]">Resultado das peças vendidas</dt>
                          <dd className="font-semibold text-[var(--hm-text)] tabular-nums">
                            {entry.realizedProfitCents !== null
                              ? formatBrlCents(entry.realizedProfitCents)
                              : 'Indisponível (custo incompleto)'}
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[var(--hm-text-secondary)]">
                            {entry.source === 'legacy' ? 'Despesas históricas' : 'Despesas gerais'}
                          </dt>
                          <dd className="font-semibold text-[var(--hm-text)] tabular-nums">
                            {formatBrlCents(entry.generalExpensesTotalCents)} (
                            {entry.generalExpensesCount})
                          </dd>
                        </div>
                        {openingLines(parseOpeningEffects(entry.snapshotSummary.openingEffects)).map(line => (
                          <div key={line.key} className="min-w-0">
                            <dt className="text-[var(--hm-text-secondary)]">{line.label}</dt>
                            <dd className="font-semibold tabular-nums">{formatBrlCents(line.amount)}</dd>
                          </div>
                        ))}
                        <div className="min-w-0">
                          <dt className="text-[var(--hm-text-secondary)]">
                            Resultado após despesas
                          </dt>
                          <dd className="font-semibold text-[var(--hm-text)] tabular-nums">
                            {entry.source === 'legacy'
                              ? 'Sem dedução no legado'
                              : entry.resultAfterGeneralExpensesCents !== null
                                ? formatBrlCents(entry.resultAfterGeneralExpensesCents)
                                : 'Não apurado'}
                          </dd>
                        </div>
                      </dl>

                      <p className={SMALL_TEXT}>
                        {entry.zeroActivityVerified
                          ? 'Zero de atividade confirmado expressamente'
                          : `${entry.activityFactCount} fato(s) de atividade (${entry.incompleteCostFactCount} sem custo completo)`}
                        {' · '}
                        {entry.source === 'operational'
                          ? entry.generalExpensesCoverageAttested
                            ? 'Despesas gerais atestadas'
                            : 'Despesas gerais sem atestação'
                          : 'Legado sem dedução automática'}
                      </p>

                      {entry.invalidationReasons.length > 0 ? (
                        <p className="text-xs font-semibold text-[var(--hm-attention)]">
                          Motivo da invalidação:{' '}
                          {entry.invalidationReasons
                            .map((reason) => describeInvalidationReason(reason, entry.source))
                            .join('; ')}
                          .
                        </p>
                      ) : null}

                      <p className={SMALL_TEXT}>
                        Fingerprint:{' '}
                        <span className="font-mono" title={entry.evidenceFingerprint}>
                          {shortFingerprint(entry.evidenceFingerprint)}
                        </span>
                        {entry.note ? ` · Observação: ${entry.note}` : ''}
                      </p>
                    </li>
                  )
                })}
              </ul>
              <p className={SMALL_TEXT}>
                Histórico somente inclusão (imutável): fechamentos anteriores não são editados nem
                excluídos.
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
