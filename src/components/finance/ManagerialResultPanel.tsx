/**
 * Resultado gerencial por competência (NEG-04 / D-14), separado do caixa.
 *
 * Mostra, com dados reais de `FinanceService.queryManagerialResult`, vendas originais, ajustes
 * compensatórios (contra-receita), recuperações documentadas de encargo e perdas de descarte. Nada
 * aqui é dinheiro que entrou ou saiu: reembolsos e recuperações em dinheiro aparecem no caixa, com
 * data efetiva própria. Custo ou lucro ausente continua "não apurado"; nunca vira R$ 0,00.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { formatBrlCents, formatIsoDatePtBr } from '../../domain/acquisitions'
import { DISPOSAL_REASON_LABELS } from '../../domain/inventory'
import { MANAGERIAL_LOSS_COVERAGE_LABELS } from '../../domain/finance'
import {
  SALE_ADJUSTMENT_COST_COMPLETENESS_LABELS,
  SALE_ADJUSTMENT_KIND_LABELS,
  SALE_CHARGE_KIND_LABELS,
} from '../../domain/sales'
import type { CompanyManagerialResultReport, FinanceService } from '../../finance/types'
import { ReadError } from '../exchanges/exchangeUi'
import { AlertTriangleIcon } from '../Icons'
import { SECONDARY_BUTTON, TABLE, TBODY, TD, THEAD, TH, TR } from './financeStyles'

export interface ManagerialResultPanelProps {
  readonly companyId: string
  readonly service: FinanceService
  /** Mesmo período do caixa; vazio significa sem limite. */
  readonly dateFrom: string
  readonly dateTo: string
  /** Muda quando uma gravação pode ter alterado os números. */
  readonly revision: number
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onSessionExpired: () => void
}

interface Load {
  readonly requestKey: string
  readonly report: CompanyManagerialResultReport | null
  readonly error: string | null
}

const PAGE = 8

function competence(year: number, month: number): string {
  return `${String(month).padStart(2, '0')}/${year}`
}

function describePeriod(dateFrom: string, dateTo: string): string {
  if (dateFrom && dateTo) return `${formatIsoDatePtBr(dateFrom)} a ${formatIsoDatePtBr(dateTo)}`
  if (dateFrom) return `a partir de ${formatIsoDatePtBr(dateFrom)}`
  if (dateTo) return `até ${formatIsoDatePtBr(dateTo)}`
  return 'todo o histórico'
}

function Stat({ label, value, note }: { readonly label: string; readonly value: string; readonly note?: string }) {
  return (
    <div className="hm-surface-subtle min-w-0 rounded-xl p-4">
      <dt className="text-sm text-[var(--hm-text-secondary)]">{label}</dt>
      <dd className="mt-1 text-xl font-semibold break-words tabular-nums text-[var(--hm-text)]">{value}</dd>
      {note ? <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{note}</dd> : null}
    </div>
  )
}

function Group({
  id,
  title,
  note,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly note: string
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2.5">
      <div>
        <h3 id={id} className="text-sm font-bold text-[var(--hm-text)]">
          {title}
        </h3>
        <p className="text-xs text-[var(--hm-text-secondary)]">{note}</p>
      </div>
      {children}
    </section>
  )
}

/** Lista que mostra os primeiros itens e deixa os demais a um clique, sem esconder que existem. */
function ShortList<T>({
  items,
  label,
  empty,
  render,
}: {
  readonly items: readonly T[]
  readonly label: string
  readonly empty: string
  readonly render: (item: T) => ReactNode
}) {
  const [all, setAll] = useState(false)
  if (items.length === 0) {
    return <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">{empty}</p>
  }
  const shown = all ? items : items.slice(0, PAGE)
  return (
    <>
      <ul aria-label={label} className="flex flex-col gap-2">
        {shown.map(render)}
      </ul>
      {items.length > PAGE ? (
        <button type="button" onClick={() => setAll((previous) => !previous)} className={`${SECONDARY_BUTTON} self-start`}>
          {all ? 'Mostrar menos' : `Mostrar todos (${items.length})`}
        </button>
      ) : null}
    </>
  )
}

const ROW = 'hm-surface-subtle flex min-w-0 flex-col gap-1.5 rounded-xl p-3.5'
const NUM = 'text-sm tabular-nums text-[var(--hm-text)] sm:text-right sm:[&_span:first-child]:sr-only'
const SMALL = 'text-xs break-words text-[var(--hm-text-secondary)]'

export function ManagerialResultPanel({
  companyId,
  service,
  dateFrom,
  dateTo,
  revision,
  onOpenSale,
  onOpenInventoryItem,
  onSessionExpired,
}: ManagerialResultPanelProps) {
  const [reloadToken, setReloadToken] = useState(0)
  const [load, setLoad] = useState<Load | null>(null)
  const requestKey = `${companyId}|${dateFrom}|${dateTo}|${revision}|${reloadToken}`
  const query = service.queryManagerialResult

  useEffect(() => {
    if (!query) return
    let active = true
    void (async () => {
      const res = await query.call(service, companyId, {
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
      })
      if (!active) return
      if (!res.ok && res.code === 'session_expired') {
        onSessionExpired()
        return
      }
      setLoad((previous) => ({
        requestKey,
        report: res.ok ? res.data : (previous?.report ?? null),
        error: res.ok ? null : res.message,
      }))
    })()
    return () => {
      active = false
    }
  }, [companyId, dateFrom, dateTo, onSessionExpired, query, requestKey, service])

  const retry = useCallback(() => setReloadToken((previous) => previous + 1), [])

  // Ambientes sem a consulta gerencial não mostram o bloco (nada é inventado).
  if (!query) return null

  const report = load?.report ?? null
  const loading = load === null || load.requestKey !== requestKey
  const error = loading ? null : load.error

  return (
    <section aria-labelledby="titulo-resultado-gerencial" aria-busy={loading} className="hm-surface flex min-w-0 flex-col gap-6 rounded-2xl p-4 sm:p-6">
      <div>
        <h2 id="titulo-resultado-gerencial" className="text-xl leading-tight font-semibold text-[var(--hm-text)]">
          Resultado gerencial por competência
        </h2>
        <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">
          Visão por mês de competência, separada do caixa: aqui não há dinheiro entrando ou saindo. Reembolsos e recuperações em dinheiro
          aparecem em “Caixa — movimentos registrados”, na data em que ocorreram. Período: {describePeriod(dateFrom, dateTo)}.
        </p>
      </div>

      {!report && loading ? (
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          Carregando o resultado gerencial…
        </p>
      ) : null}

      {error ? (
        <ReadError
          title={report ? 'Não foi possível atualizar. Os números abaixo são da última consulta.' : 'Não foi possível carregar o resultado gerencial'}
          message={error}
          onRetry={retry}
        />
      ) : null}

      {report ? <ReportBody report={report} onOpenSale={onOpenSale} onOpenInventoryItem={onOpenInventoryItem} /> : null}
    </section>
  )
}

function ReportBody({
  report,
  onOpenSale,
  onOpenInventoryItem,
}: {
  readonly report: CompanyManagerialResultReport
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
}) {
  const { summary } = report
  const empty =
    report.byMonth.length === 0 && report.adjustments.length === 0 && report.chargeRecoveries.length === 0 && report.disposals.length === 0
  return (
    <>
      {summary.hasIncompleteCostCoverage ? (
        <p role="status" className="hm-badge-attention flex items-start gap-2 rounded-xl p-3 text-sm">
          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong>Cobertura parcial.</strong> Há unidades com custo desconhecido neste período; o resultado abaixo soma só o que é conhecido.
          </span>
        </p>
      ) : null}

      <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-3 lg:gap-6">
        <Stat label="Receita líquida das vendas" value={formatBrlCents(summary.salesNetRevenueCents)} note="Vendas originais, sem reescrita" />
        <Stat
          label="Lucro conhecido das vendas"
          value={formatBrlCents(summary.salesKnownProfitCents)}
          note={
            summary.salesIncompleteCostCount > 0
              ? `${summary.salesIncompleteCostCount} venda(s) com custo incompleto, fora desta soma`
              : 'Todas com custo conhecido'
          }
        />
        <Stat
          label="Ajustes de receita (contra-receita)"
          value={formatBrlCents(summary.adjustmentsRevenueImpactCents)}
          note={`Custo reintegrado ${formatBrlCents(summary.adjustmentsReintegratedCostCents)}`}
        />
        <Stat
          label="Impacto conhecido dos ajustes no lucro"
          value={formatBrlCents(summary.adjustmentsKnownProfitImpactCents)}
          note={
            summary.adjustmentsIncompleteCostCount > 0
              ? `${summary.adjustmentsIncompleteCostCount} ajuste(s) sem impacto apurado`
              : 'Todos apurados'
          }
        />
        <Stat label="Recuperações de encargo" value={formatBrlCents(summary.chargeRecoveriesTotalCents)} note="Entram no resultado na competência do crédito" />
        <Stat
          label="Perda gerencial de descartes"
          value={summary.disposalKnownCostCount > 0 || summary.disposalCount === 0 ? formatBrlCents(summary.disposalKnownLossCents) : 'Não apurada'}
          note={`${MANAGERIAL_LOSS_COVERAGE_LABELS[summary.disposalLossCoverage]} · ${summary.disposalCount} descarte(s), sem caixa`}
        />
      </dl>
      <dl className="grid grid-cols-1">
        <Stat
          label="Resultado gerencial conhecido"
          value={formatBrlCents(summary.netKnownManagerialResultCents)}
          note={summary.hasIncompleteCostCoverage ? 'Parcial: não inclui o que tem custo desconhecido' : 'Cobertura completa de custo'}
        />
      </dl>

      {empty ? (
        <p className="hm-surface-subtle rounded-xl p-3.5 text-sm text-[var(--hm-text-secondary)]">Nenhum fato gerencial neste período.</p>
      ) : null}

      {report.byMonth.length > 0 ? (
        <Group id="titulo-gerencial-meses" title="Por mês de competência" note="Cada fato pertence ao mês da sua data efetiva, não ao da venda original.">
          <div className="min-w-0 overflow-x-auto">
            <table className={TABLE}>
              <caption className="sr-only">Resultado por mês</caption>
              <thead className={THEAD}>
                <tr>
                  <th scope="col" className={TH}>Competência</th>
                  <th scope="col" className={`${TH} sm:text-right`}>Receita</th>
                  <th scope="col" className={`${TH} sm:text-right`}>Ajustes</th>
                  <th scope="col" className={`${TH} sm:text-right`}>Recuperações</th>
                  <th scope="col" className={`${TH} sm:text-right`}>Perda de descartes</th>
                  <th scope="col" className={`${TH} sm:text-right`}>Resultado conhecido</th>
                </tr>
              </thead>
              <tbody className={TBODY}>
                {report.byMonth.map((slice) => (
                  <tr key={`${slice.competenceYear}-${slice.competenceMonth}`} className={TR}>
                    <th scope="row" className={`${TD} text-sm font-semibold text-[var(--hm-text)]`}>
                      {competence(slice.competenceYear, slice.competenceMonth)}
                      {slice.hasIncompleteCostCoverage ? (
                        <span className="hm-badge-attention ml-2 rounded-full px-2 py-0.5 text-xs">cobertura parcial</span>
                      ) : null}
                    </th>
                    <td className={`${TD} ${NUM}`}><span className={SMALL}>Receita </span>{formatBrlCents(slice.salesNetRevenueCents)}</td>
                    <td className={`${TD} ${NUM}`}><span className={SMALL}>Ajustes </span>{formatBrlCents(slice.adjustmentsRevenueImpactCents)}</td>
                    <td className={`${TD} ${NUM}`}><span className={SMALL}>Recuperações </span>{formatBrlCents(slice.chargeRecoveriesTotalCents)}</td>
                    <td className={`${TD} ${NUM}`}>
                      <span className={SMALL}>Perda de descartes </span>{formatBrlCents(slice.disposalKnownLossCents)}
                      {slice.disposalUnknownCostCount > 0 ? (
                        <span className={`${SMALL} block`}>{`+ ${slice.disposalUnknownCostCount} sem custo apurado`}</span>
                      ) : null}
                    </td>
                    <td className={`${TD} ${NUM} font-semibold`}>
                      <span className={`${SMALL} font-normal`}>Resultado conhecido </span>{formatBrlCents(slice.netKnownManagerialResultCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Group>
      ) : null}

      {report.adjustments.length > 0 ? (
        <Group id="titulo-gerencial-ajustes" title="Ajustes pós-venda" note="Contra-receita e cancelamento de saldo. Não são reembolso: não mexem no caixa.">
          <ShortList
            items={report.adjustments}
            label="Ajustes pós-venda"
            empty=""
            render={(entry) => (
              <li key={entry.adjustmentId} className={ROW}>
                <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                  {SALE_ADJUSTMENT_KIND_LABELS[entry.adjustmentKind]} · {formatIsoDatePtBr(entry.effectiveDate)}
                </p>
                <p className={`${SMALL} tabular-nums`}>
                  Competência {competence(entry.competenceYear, entry.competenceMonth)} · contra-receita {formatBrlCents(entry.revenueAdjustmentCents)} · saldo
                  cancelado {formatBrlCents(entry.cancelledReceivableCents)}
                </p>
                <p className={`${SMALL} tabular-nums`}>
                  Custo reintegrado {formatBrlCents(entry.reintegratedCostCents, 'Desconhecido')} · impacto no lucro{' '}
                  {formatBrlCents(entry.profitImpactCents, 'Indisponível')} · {SALE_ADJUSTMENT_COST_COMPLETENESS_LABELS[entry.costCompleteness]}
                </p>
                <p className={SMALL}>{entry.reason}</p>
                {onOpenSale ? (
                  <button
                    type="button"
                    onClick={() => onOpenSale(entry.saleId)}
                    aria-label={`Ver venda do ajuste de ${formatIsoDatePtBr(entry.effectiveDate)}`}
                    className={`${SECONDARY_BUTTON} self-start`}
                  >
                    Ver venda
                  </button>
                ) : null}
              </li>
            )}
          />
        </Group>
      ) : null}

      {report.chargeRecoveries.length > 0 ? (
        <Group id="titulo-gerencial-recuperacoes" title="Recuperações de encargo" note="O resultado reconhece o crédito; a entrada em dinheiro aparece no caixa.">
          <ShortList
            items={report.chargeRecoveries}
            label="Recuperações de encargo"
            empty=""
            render={(entry) => (
              <li key={entry.recoveryId} className={ROW}>
                <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                  {SALE_CHARGE_KIND_LABELS[entry.chargeKind]} · {formatBrlCents(entry.amountCents)} · {formatIsoDatePtBr(entry.effectiveDate)}
                </p>
                <p className={SMALL}>
                  Competência {competence(entry.competenceYear, entry.competenceMonth)}
                  {entry.creditReference ? ` · crédito ${entry.creditReference}` : ''}
                </p>
                <p className={SMALL}>{entry.reason}</p>
                {onOpenSale ? (
                  <button
                    type="button"
                    onClick={() => onOpenSale(entry.saleId)}
                    aria-label={`Ver venda da recuperação de ${formatIsoDatePtBr(entry.effectiveDate)}`}
                    className={`${SECONDARY_BUTTON} self-start`}
                  >
                    Ver venda
                  </button>
                ) : null}
              </li>
            )}
          />
        </Group>
      ) : null}

      {report.disposals.length > 0 ? (
        <Group id="titulo-gerencial-descartes" title="Descartes" note="Perda gerencial do ciclo, sem movimento de caixa. Custo desconhecido fica sem valor, não zero.">
          <ShortList
            items={report.disposals}
            label="Descartes"
            empty=""
            render={(entry) => (
              <li key={entry.eventId} className={ROW}>
                <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                  {entry.sku} · {entry.title} · ciclo {entry.cycleNumber}
                </p>
                <p className={`${SMALL} tabular-nums`}>
                  {formatIsoDatePtBr(entry.disposalDate)} · competência {competence(entry.competenceYear, entry.competenceMonth)} · perda{' '}
                  {formatBrlCents(entry.managerialLossCents, 'Sem valor apurado')}
                </p>
                <p className={SMALL}>
                  {(DISPOSAL_REASON_LABELS as Record<string, string>)[entry.reason] ?? entry.reason} · sem movimento de caixa
                </p>
                {onOpenInventoryItem ? (
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(entry.itemId)}
                    aria-label={`Ver unidade descartada ${entry.sku}`}
                    className={`${SECONDARY_BUTTON} self-start`}
                  >
                    Ver unidade
                  </button>
                ) : null}
              </li>
            )}
          />
        </Group>
      ) : null}
    </>
  )
}
