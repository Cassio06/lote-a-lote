import { openingLines } from '../../analytics/openingEffects'
/**
 * Evidências do mês selecionado: de onde vêm os números. Mostra período, fonte, contagens, validade
 * do fechamento e cobertura, resultado após despesas gerais separado do lucro por competência,
 * fluxo de conferência/fechamento em duas etapas, histórico auditável, caixa do mês e vínculos
 * para vendas, unidades e aquisições de origem.
 */
import { forwardRef, useEffect, useRef, useState } from 'react'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { CASH_ENTRY_ORIGIN_LABELS } from '../../domain/finance'
import type { CashEntryOrigin } from '../../domain/finance'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS,
  UNIT_COST_BASIS_STATE_LABELS,
  type AnalyticsService,
  type PeriodClosingService,
  type UnitOriginDetail,
} from '../../analytics'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import {
  DATE_PRECISION_LABELS,
  RECORD_EXCLUSION_LABELS,
  closingTag,
  describeInvalidationReason,
  describeMoney,
  describePercent,
  describeResultAfterGeneralExpenses,
  type MonthRow,
} from './analyticsModel'
import { readClosingDraft, saveClosingDraft } from '../../analytics/closingDraftStorage'
import { Card, EmptyNote, MetricText, Notice, ShortList, Stat, TagList } from './analyticsUi'
import { ROW_CLASS, SMALL_TEXT, shortId } from './analyticsStyles'
import { PeriodClosingFlow } from './PeriodClosingFlow'
import type { OpenClosingChecklistTarget } from './MonthClosingChecklist'
import { PeriodClosingHistory } from './PeriodClosingHistory'
import {
  IDLE_PENDING_PERIOD_CLOSING_SNAPSHOT,
  type PendingPeriodClosingController,
  type PendingPeriodClosingSnapshot,
} from './pendingPeriodClosingController'

export interface MonthEvidencePanelProps {
  readonly row: MonthRow | null
  /** Unidades vendidas no mês, quando a consulta pediu a origem por unidade. */
  readonly units: readonly UnitOriginDetail[] | null
  readonly companyId?: string
  readonly closingService?:
    | (AnalyticsService & Pick<PeriodClosingService, 'reviewPeriodClosing' | 'confirmPeriodClosing'>)
    | null
  readonly listPeriodClosings?: PeriodClosingService['listPeriodClosings']
  readonly pendingController?: PendingPeriodClosingController | null
  readonly pendingSnapshot?: PendingPeriodClosingSnapshot
  readonly closingHistoryReloadToken?: number
  readonly onSessionExpired?: () => void
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
  readonly onOpenChecklistTarget?: OpenClosingChecklistTarget
  readonly onGenerateAccountantPackage?: (month: MonthRow['key']) => void
}

export const MonthEvidencePanel = forwardRef<HTMLHeadingElement, MonthEvidencePanelProps>(
  function MonthEvidencePanel(
    {
      row,
      units,
      companyId,
      closingService = null,
      listPeriodClosings,
      pendingController = null,
      pendingSnapshot = IDLE_PENDING_PERIOD_CLOSING_SNAPSHOT,
      closingHistoryReloadToken = 0,
      onSessionExpired,
      onOpenSale,
      onOpenInventoryItem,
      onOpenAcquisition,
      onOpenChecklistTarget,
      onGenerateAccountantPackage,
    },
    headingRef,
  ) {
    // `undefined` = ainda não houve clique nesta visita: reabre a conferência que ficou aberta.
    const [closingFlowTargetKey, setClosingFlowTargetKey] = useState<string | null | undefined>(undefined)
    const closingButtonRef = useRef<HTMLButtonElement>(null)
    const restoreFocusRef = useRef(false)

    const currentTargetKey = row && companyId ? `${companyId}:${row.source}:${row.key}` : null
    const closingFlowOpen = currentTargetKey !== null && (closingFlowTargetKey === undefined
      ? readClosingDraft(currentTargetKey).open
      : closingFlowTargetKey === currentTargetKey)

    useEffect(() => {
      if (!closingFlowOpen && restoreFocusRef.current) {
        restoreFocusRef.current = false
        closingButtonRef.current?.focus()
      }
    }, [closingFlowOpen])

    if (!row) {
      return (
        <Card id="titulo-bi-evidencias" title="Evidências do mês">
          <EmptyNote>
            Escolha um mês no gráfico ou na tabela para ver de onde vêm os números dele.
          </EmptyNote>
        </Card>
      )
    }

    const titleId = 'titulo-bi-evidencias'
    const profit = describeMoney(row.profit)
    const hasCostIssue = row.evidence.some((item) => item.attention && item.count > 0)
    const ev = row.closingEvidence
    const isInvalidated = ev?.validationStatus === 'invalidated_by_retroactive_change'
    const canOpenClosingFlow = Boolean(companyId && closingService && pendingController)
    const needsReReview =
      isInvalidated ||
      (row.closingStatus === 'closed' &&
        row.source === 'operational' &&
        ev !== null &&
        !ev.generalExpensesCoverageAttested)
    const closingActionLabel = needsReReview
      ? 'Reconferir fechamento'
      : row.closingStatus === 'closed'
        ? 'Conferir fechamento'
        : 'Conferir e fechar mês'

    const handleCloseFlow = () => {
      restoreFocusRef.current = true
      if (currentTargetKey) saveClosingDraft(currentTargetKey, { open: false })
      setClosingFlowTargetKey(null)
    }

    return (
      <section
        aria-labelledby={titleId}
        data-month-key={row.key}
        data-source={row.source}
        className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <h2
              id={titleId}
              ref={headingRef}
              tabIndex={-1}
              className="text-base font-bold tracking-tight text-[var(--hm-text)]"
            >
              Evidências de {row.longLabel}
            </h2>
            <p className={SMALL_TEXT}>
              Período: <strong>{row.longLabel}</strong> ({row.key}) · Fonte:{' '}
              <strong>{ANALYTICS_DATA_SOURCE_LABELS[row.source]}</strong>
            </p>
            <TagList tags={row.tags} label="Estado do mês" />
            <p className={SMALL_TEXT}>
              {closingTag(row.closingStatus).description}
              {row.closedAt ? ` Conciliado em ${formatIsoDatePtBr(row.closedAt.slice(0, 10))}.` : ''}
            </p>
            {ev && ev.validationStatus === 'valid' ? (
              <>
                <p className={SMALL_TEXT}>Mês fechado. Correções ficam registradas com motivo.</p>
                <p className={SMALL_TEXT}>
                  Validade do fechamento: <strong>Válido</strong>
                  {ev.closingSequence ? ` (sequência #${ev.closingSequence})` : ''}
                  {ev.lastClosedAt ? ` · registrado em ${formatTimestampPtBr(ev.lastClosedAt)}` : ''}
                  {ev.companyTimezone ? ` · fuso ${ev.companyTimezone}` : ''}
                  {row.source === 'operational'
                    ? ev.generalExpensesCoverageAttested
                      ? ' · despesas gerais atestadas'
                      : ' · despesas gerais sem atestação'
                    : ' · legado sem dedução automática'}
                  .
                </p>
                {onGenerateAccountantPackage && (
                  <button type="button" className={`${SECONDARY_BUTTON} min-h-11 self-start whitespace-normal`}
                    onClick={() => onGenerateAccountantPackage(row.key)}>
                    Gerar pacote do contador
                  </button>
                )}
              </>
            ) : null}
            {!row.eligibility.eligible ? (
              <p className={SMALL_TEXT}>
                Fora da comparação de recorde:{' '}
                {row.eligibility.exclusionReasons
                  .map((reason) => RECORD_EXCLUSION_LABELS[reason])
                  .join(', ')}
                .
              </p>
            ) : null}
          </div>

          {canOpenClosingFlow ? (
            <button
              ref={closingButtonRef}
              type="button"
              onClick={() => {
                if (currentTargetKey) saveClosingDraft(currentTargetKey, { open: !closingFlowOpen })
                setClosingFlowTargetKey(closingFlowOpen ? null : currentTargetKey)
              }}
              aria-expanded={closingFlowOpen}
              className={`${needsReReview || row.closingStatus !== 'closed' ? PRIMARY_BUTTON : SECONDARY_BUTTON} min-h-12 w-full sm:w-auto`}
            >
              {closingFlowOpen ? 'Ocultar conferência' : closingActionLabel}
            </button>
          ) : null}
        </div>

        {isInvalidated && ev ? (
          <Notice tone="attention" role="alert">
            <strong>Fechamento invalidado por alteração retroativa.</strong> O fechamento anterior
            {ev.closingSequence ? ` (sequência #${ev.closingSequence})` : ''}
            {ev.lastClosedAt
              ? ` registrado em ${formatIsoDatePtBr(ev.lastClosedAt.slice(0, 10))}`
              : ''}{' '}
            perdeu validade e deixou de contar para o recorde e para o resultado após despesas
            gerais até nova conferência.
            {ev.invalidationReasons.length > 0 ? (
              <>
                {' '}
                Motivo(s):{' '}
                {ev.invalidationReasons
                  .map((reason) => describeInvalidationReason(reason, row.source))
                  .join('; ')}
                .
              </>
            ) : null}
          </Notice>
        ) : null}

        {closingFlowOpen && companyId && closingService && pendingController ? (
          <PeriodClosingFlow
            key={`closing-flow:${currentTargetKey}`}
            companyId={companyId}
            row={row}
            service={closingService}
            controller={pendingController}
            pendingSnapshot={pendingSnapshot}
            onSessionExpired={onSessionExpired ?? (() => undefined)}
            onClose={handleCloseFlow}
            onOpenChecklistTarget={onOpenChecklistTarget}
          />
        ) : null}

        <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-3">
          <Stat label="Faturamento" note="Receita líquida do mês, com ajustes">
            <MetricText display={describeMoney(row.revenue)} showNote />
          </Stat>
          <Stat label="Custo reconhecido">
            <MetricText display={describeMoney(row.cost)} showNote />
          </Stat>
          <Stat label="Resultado das peças vendidas" note="Antes de despesas gerais (base do recorde)">
            <MetricText display={profit} showNote />
          </Stat>
          <Stat label="Margem">
            <MetricText display={describePercent(row.margin)} showNote />
          </Stat>
          <Stat label="Retorno sobre custo">
            <MetricText display={describePercent(row.roi)} showNote />
          </Stat>
          <Stat
            label={
              row.source === 'legacy'
                ? 'Despesas históricas registradas'
                : 'Despesas gerais registradas'
            }
            note={
              row.source === 'legacy'
                ? RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS[
                    row.resultAfterGeneralExpenses.status === 'unavailable'
                      ? row.resultAfterGeneralExpenses.reason
                      : 'legacy_expense_deduction_disabled_pending_mig03_d11_d18'
                  ]
                : 'Não são deduzidas do resultado das peças vendidas. Entram apenas no cartão separado de resultado após despesas gerais quando o fechamento atesta a cobertura.'
            }
          >
            {formatBrlCents(row.generalExpensesReferenceCents)}
            {row.generalExpensesReferenceCount !== null ? (
              <span className="block text-xs font-normal text-[var(--hm-text-secondary)]">
                {row.generalExpensesReferenceCount} lançamento(s)
              </span>
            ) : null}
          </Stat>
          {openingLines(row.openingEffects).map(line => (
            <Stat key={line.key} label={line.label}>{formatBrlCents(line.amount)}</Stat>
          ))}
          {row.source === 'operational' ? (
            <Stat
              label="Resultado após despesas gerais"
              note="Indicador separado do resultado das peças vendidas (política v1)."
            >
              <MetricText
                display={describeResultAfterGeneralExpenses(row.resultAfterGeneralExpenses)}
                showNote
              />
            </Stat>
          ) : null}
        </dl>

        {companyId && listPeriodClosings ? (
          <PeriodClosingHistory
            key={`closing-history:${companyId}:${row.source}:${row.key}`}
            companyId={companyId}
            row={row}
            listPeriodClosings={listPeriodClosings}
            reloadToken={closingHistoryReloadToken}
            onSessionExpired={onSessionExpired ?? (() => undefined)}
          />
        ) : null}

        <section
          aria-labelledby="titulo-bi-evidencias-contagens"
          className="flex min-w-0 flex-col gap-2"
        >
          <h3 id="titulo-bi-evidencias-contagens" className="text-sm font-bold text-[var(--hm-text)]">
            O que compõe o mês
          </h3>
          {row.evidence.every((item) => item.count === 0) ? (
            <EmptyNote>Nenhum fato de venda, ajuste ou descarte neste mês de referência.</EmptyNote>
          ) : (
            <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {row.evidence.map((item) => (
                <div key={item.id} className="hm-surface-subtle min-w-0 rounded-xl p-3">
                  <dt className="text-xs text-[var(--hm-text-secondary)]">{item.label}</dt>
                  <dd
                    className={`mt-0.5 text-lg font-bold tabular-nums ${item.attention ? 'text-[var(--hm-attention)]' : 'text-[var(--hm-text)]'}`}
                  >
                    {item.count}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {hasCostIssue ? (
            <p className={SMALL_TEXT}>
              Custo ainda não apurado em parte dos registros: o resultado das peças vendidas soma só o que é
              conhecido.
            </p>
          ) : null}
          {row.datePrecisions.length > 0 ? (
            <p className={SMALL_TEXT}>
              Precisão das datas no histórico:{' '}
              {row.datePrecisions.map((precision) => DATE_PRECISION_LABELS[precision]).join(', ')}.
              {!row.dailyGranularityAvailable
                ? ' Sem dia, a comparação entre frações do mês não se aplica.'
                : ''}
            </p>
          ) : null}
        </section>

        {row.cash ? (
          <section
            aria-labelledby="titulo-bi-evidencias-caixa"
            className="flex min-w-0 flex-col gap-2"
          >
            <h3 id="titulo-bi-evidencias-caixa" className="text-sm font-bold text-[var(--hm-text)]">
              Caixa efetivo do mês
            </h3>
            <p className={SMALL_TEXT}>
              Dinheiro que entrou e saiu nas datas em que ocorreu, independente do mês da venda.
            </p>
            <dl className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-3">
              <Stat label="Entradas">{formatBrlCents(row.cash.inflowsCents)}</Stat>
              <Stat label="Saídas">{formatBrlCents(row.cash.outflowsCents)}</Stat>
              <Stat label="Saldo do mês">{formatBrlCents(row.cash.netCashFlowCents)}</Stat>
            </dl>
            {row.cash.entryCount === 0 ? (
              <EmptyNote>Sem movimento de caixa neste mês.</EmptyNote>
            ) : (
              <ul aria-label="Caixa por origem" className="flex flex-col gap-1.5">
                {(Object.entries(row.cash.byOrigin) as [CashEntryOrigin, bigint][]).map(
                  ([origin, amount]) => (
                    <li
                      key={origin}
                      className="flex min-w-0 flex-wrap items-baseline justify-between gap-2 text-sm"
                    >
                      <span className="min-w-0 break-words text-[var(--hm-text-secondary)]">
                        {CASH_ENTRY_ORIGIN_LABELS[origin]}
                      </span>
                      <span className="tabular-nums">{formatBrlCents(amount)}</span>
                    </li>
                  ),
                )}
              </ul>
            )}
          </section>
        ) : null}

        <section
          aria-labelledby="titulo-bi-evidencias-origem"
          className="flex min-w-0 flex-col gap-2"
        >
          <h3 id="titulo-bi-evidencias-origem" className="text-sm font-bold text-[var(--hm-text)]">
            Origem dos registros
          </h3>
          {row.origin.kind === 'operational' ? (
            <OperationalOrigin
              row={row}
              origin={row.origin}
              units={units}
              onOpenSale={onOpenSale}
              onOpenInventoryItem={onOpenInventoryItem}
              onOpenAcquisition={onOpenAcquisition}
            />
          ) : (
            <LegacyOrigin origin={row.origin} />
          )}
        </section>
      </section>
    )
  },
)

function OperationalOrigin({
  row,
  origin,
  units,
  onOpenSale,
  onOpenInventoryItem,
  onOpenAcquisition,
}: {
  readonly row: MonthRow
  readonly origin: Extract<MonthRow['origin'], { kind: 'operational' }>
  readonly units: readonly UnitOriginDetail[] | null
  readonly onOpenSale?: (saleId: string) => void
  readonly onOpenInventoryItem?: (itemId: string) => void
  readonly onOpenAcquisition?: (acquisitionId: string) => void
}) {
  const hasAnything =
    origin.saleIds.length +
      origin.adjustmentIds.length +
      origin.chargeRecoveryIds.length +
      origin.disposalEventIds.length +
      origin.generalExpenseObligationIds.length >
    0
  if (!hasAnything) {
    return <EmptyNote>Nenhum registro operacional vinculado a {row.longLabel}.</EmptyNote>
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {units && units.length > 0 ? (
        <ShortList
          items={units}
          label="Unidades vendidas no mês"
          render={(unit) => (
            <li key={unit.saleLineId} className={ROW_CLASS}>
              <p className="text-sm font-bold break-words text-[var(--hm-text)]">
                {unit.sku} · {unit.title} · ciclo {unit.itemCycleNumber}
              </p>
              <p className={`${SMALL_TEXT} tabular-nums`}>
                Entrega {formatIsoDatePtBr(unit.deliveryDate)} · {unit.category} ·{' '}
                {unit.originAcquisitionTitle ?? 'sem aquisição de origem'}
              </p>
              <p className="text-sm tabular-nums">
                <span className="text-[var(--hm-text-secondary)]">Resultado das peças vendidas: </span>
                <MetricText display={describeMoney(unit.profit)} />
                <span className="ml-2 text-xs text-[var(--hm-text-secondary)]">
                  {UNIT_COST_BASIS_STATE_LABELS[unit.costBasisState]}
                </span>
              </p>
              <div className="flex flex-wrap gap-2">
                {onOpenSale ? (
                  <button
                    type="button"
                    onClick={() => onOpenSale(unit.saleId)}
                    aria-label={`Ver venda de ${unit.sku}`}
                    className={SECONDARY_BUTTON}
                  >
                    Ver venda
                  </button>
                ) : null}
                {onOpenInventoryItem ? (
                  <button
                    type="button"
                    onClick={() => onOpenInventoryItem(unit.itemId)}
                    aria-label={`Ver unidade ${unit.sku}`}
                    className={SECONDARY_BUTTON}
                  >
                    Ver unidade
                  </button>
                ) : null}
                {onOpenAcquisition && unit.originAcquisitionId ? (
                  <button
                    type="button"
                    onClick={() => onOpenAcquisition(unit.originAcquisitionId!)}
                    aria-label={`Ver aquisição de origem de ${unit.sku}`}
                    className={SECONDARY_BUTTON}
                  >
                    Ver aquisição
                  </button>
                ) : null}
              </div>
            </li>
          )}
        />
      ) : (
        <IdLinks
          label="Vendas do mês"
          ids={origin.saleIds}
          action={onOpenSale ? { name: 'Ver venda', open: onOpenSale } : undefined}
        />
      )}
      {origin.adjustmentIds.length > 0 ? (
        <IdLinks label="Ajustes pós-venda" ids={origin.adjustmentIds} />
      ) : null}
      {origin.chargeRecoveryIds.length > 0 ? (
        <IdLinks label="Recuperações de encargo" ids={origin.chargeRecoveryIds} />
      ) : null}
      {origin.disposalEventIds.length > 0 ? (
        <IdLinks label="Descartes" ids={origin.disposalEventIds} />
      ) : null}
      {origin.generalExpenseObligationIds.length > 0 ? (
        <IdLinks label="Despesas gerais (referência)" ids={origin.generalExpenseObligationIds} />
      ) : null}
    </div>
  )
}

function IdLinks({
  label,
  ids,
  action,
}: {
  readonly label: string
  readonly ids: readonly string[]
  readonly action?: { readonly name: string; readonly open: (id: string) => void }
}) {
  if (ids.length === 0) return <EmptyNote>{label}: nenhum registro.</EmptyNote>
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">{label}</p>
      <ul aria-label={label} className="flex flex-wrap gap-2">
        {ids.map((id) => (
          <li key={id}>
            {action ? (
              <button
                type="button"
                onClick={() => action.open(id)}
                aria-label={`${action.name} ${id}`}
                className={SECONDARY_BUTTON}
              >
                {action.name} {shortId(id)}
              </button>
            ) : (
              <span
                className="hm-surface-subtle inline-block rounded-lg px-2.5 py-1 text-xs tabular-nums"
                title={id}
              >
                {shortId(id)}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function LegacyOrigin({
  origin,
}: {
  readonly origin: Extract<MonthRow['origin'], { kind: 'legacy' }>
}) {
  if (origin.legacySaleRecordIds.length + origin.legacyExpenseRecordIds.length === 0) {
    return <EmptyNote>Nenhum registro do histórico legado neste mês.</EmptyNote>
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className={SMALL_TEXT}>
        Histórico importado e confirmado. Confira a conciliação com as vendas do aplicativo no Painel.
      </p>
      <IdLinks label="Registros de venda do histórico" ids={origin.legacySaleRecordIds} />
      {origin.legacyExpenseRecordIds.length > 0 ? (
        <IdLinks label="Despesas do histórico" ids={origin.legacyExpenseRecordIds} />
      ) : null}
      <IdLinks label="Lotes de importação" ids={origin.batchIds} />
    </div>
  )
}
