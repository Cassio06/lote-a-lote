import { InfoHint } from '../ui/InfoHint'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { StatStrip } from '../ui/StatStrip'
import { formatBrlCents } from '../../domain/acquisitions'
import type { ReviewedExpenseRowResult, ReviewedSalesRowResult } from '../../migration'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from '../Icons'
import {
  BlockerList,
  CompetenceTable,
  EffectStats,
  NonEffectsList,
  PendingPoliciesNote,
} from './EffectSummary'
import { ExpenseReviewRow } from './ExpenseReviewRow'
import { MigrationTable, Notice, SheetTabs } from './migrationUi'
import { describeImportNote } from './migrationModel'
import type { PendingMigrationSnapshot } from './pendingMigrationController'
import {
  canMarkCostAbsent,
  isCostAbsentSkippedByInformedTotal,
  isCostMarkedAbsent,
  mapRowLabels,
  setSalesCostAbsent,
  type ExpenseDraftRow,
  type ReviewSheetSource,
  type SalesDraftRow,
} from './reviewModel'
import { SalesReviewRow } from './SalesReviewRow'
import { CheckField, FieldMessages } from './reviewUi'
import type { ReviewSession } from './useReviewSession'

const PAGE_SIZE = 10

type ReviewFilter = 'all' | 'issues' | 'conflicts' | 'included' | 'excluded'

type ReviewItem =
  | { readonly kind: 'sales'; readonly row: SalesDraftRow }
  | { readonly kind: 'expense'; readonly row: ExpenseDraftRow }

function itemRowId(item: ReviewItem): string {
  return item.row.submission.rowId
}

interface ReviewStepProps {
  readonly session: ReviewSession
  readonly sources: readonly ReviewSheetSource[]
  readonly excludedStockSheets: number
  readonly snapshot: PendingMigrationSnapshot
  readonly onBackToPreview: () => void
}

export function ReviewStep({ session, sources, excludedStockSheets, snapshot, onBackToPreview }: ReviewStepProps) {
  const uid = useId()
  const { draft, review, validity } = session
  const [requestedKey, setRequestedKey] = useState<string | null>(null)
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [focusRequest, setFocusRequest] = useState<{ readonly rowId: string; readonly tick: number } | null>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)

  const salesResults = useMemo(() => {
    const map = new Map<string, ReviewedSalesRowResult>()
    for (const row of review?.result.salesRows ?? []) {
      map.set(row.rowId, row)
    }
    return map
  }, [review])
  const expenseResults = useMemo(() => {
    const map = new Map<string, ReviewedExpenseRowResult>()
    for (const row of review?.result.expenseRows ?? []) {
      map.set(row.rowId, row)
    }
    return map
  }, [review])

  const selectedKey = sources.some((source) => source.sheetKey === requestedKey)
    ? requestedKey!
    : (sources[0]?.sheetKey ?? '')
  const attention = useMemo(() => new Set(session.attentionRowIds), [session.attentionRowIds])
  const stale = validity !== 'current'

  const sheetItems = useMemo<readonly ReviewItem[]>(
    () => [
      ...draft.sales.filter((row) => row.sheetKey === selectedKey).map((row) => ({ kind: 'sales' as const, row })),
      ...draft.expenses.filter((row) => row.sheetKey === selectedKey).map((row) => ({ kind: 'expense' as const, row })),
    ],
    [draft, selectedKey],
  )

  const needle = search
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()

  function matchesFilter(item: ReviewItem): boolean {
    const id = itemRowId(item)
    const result = item.kind === 'sales' ? salesResults.get(id) : expenseResults.get(id)
    const hasProblem =
      Object.keys(item.row.textErrors).length > 0 ||
      (result?.fieldErrors.some((error) => error.severity === 'error') ?? false)
    switch (filter) {
      case 'issues':
        return hasProblem
      case 'conflicts':
        return Boolean(result?.conflict)
      case 'included':
        return item.row.submission.selected
      case 'excluded':
        return !item.row.submission.selected
      default:
        return true
    }
  }

  const filtered = sheetItems.filter((item) => {
    if (!matchesFilter(item)) {
      return false
    }
    if (needle === '') {
      return true
    }
    const haystack = `${item.row.label} ${item.row.submission.provenance.rowNumber}`
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
    return haystack.includes(needle)
  })
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  // Leva o foco à linha pedida depois que a aba e a página corretas foram renderizadas.
  useEffect(() => {
    if (!focusRequest) {
      return
    }
    const element = document.getElementById(`review-row-${focusRequest.rowId}`)
    if (element) {
      element.scrollIntoView?.({ block: 'center' })
      element.focus()
    }
  }, [focusRequest, safePage, selectedKey])

  function openRow(rowId: string) {
    const row = [...draft.sales, ...draft.expenses].find((item) => item.submission.rowId === rowId)
    if (!row) {
      return
    }
    const items: ReviewItem[] = [
      ...draft.sales.filter((item) => item.sheetKey === row.sheetKey).map((item) => ({ kind: 'sales' as const, row: item })),
      ...draft.expenses
        .filter((item) => item.sheetKey === row.sheetKey)
        .map((item) => ({ kind: 'expense' as const, row: item })),
    ]
    const index = items.findIndex((item) => itemRowId(item) === rowId)
    setRequestedKey(row.sheetKey)
    setFilter('all')
    setSearch('')
    setPage(Math.max(0, Math.floor(index / PAGE_SIZE)))
    setFocusRequest((current) => ({ rowId, tick: (current?.tick ?? 0) + 1 }))
  }

  const labels = useMemo(() => mapRowLabels(draft), [draft])
  const costBulk = useMemo(
    () => ({
      markable: draft.sales.filter(canMarkCostAbsent).map((row) => row.submission.rowId),
      marked: draft.sales.filter(isCostMarkedAbsent).map((row) => row.submission.rowId),
      skipped: draft.sales.filter(isCostAbsentSkippedByInformedTotal).length,
    }),
    [draft.sales],
  )
  function bulkSetCostAbsent(rowIds: readonly string[], absent: boolean) {
    for (const rowId of rowIds) {
      session.updateSales(rowId, (row) => setSalesCostAbsent(row, absent))
    }
  }
  const result = review?.result ?? null
  const pendingMarker = snapshot.marker !== null
  const canConfirmNow = validity === 'current' && result?.canConfirm === true
  const reviewing = session.phase === 'reviewing'
  const allErrors = useMemo(
    () => [...(result?.fieldErrors ?? [])],
    [result],
  )

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
        <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
          Corrija valores e mês de referência, confirme zeros um a um, decida os conflitos e confira as despesas. Cada campo
          mostra o original da planilha. Nada é gravado até a confirmação explícita no fim desta etapa, e ela grava apenas
          histórico legado.
        </p>
        <StatStrip items={[
          { label: 'Vendas incluídas no lote', value: session.counts.sales },
          { label: 'Despesas incluídas no lote', value: session.counts.expenses },
          { label: 'Candidatas fora da seleção da prévia', value: session.input.unselectedCandidateRowsCount ?? 0 },
          { label: 'Campos com valor ilegível', value: session.textErrorCount },
        ]} />
        {excludedStockSheets > 0 ? (
          <Notice severity="info">
            {excludedStockSheets} aba(s) de estoque inicial ficam fora desta confirmação: estoque e saldos de abertura
            são registrados na etapa Estoque e saldos iniciais.
          </Notice>
        ) : null}
      </div>

      {sources.length === 0 ? (
        <div role="status" className="hm-surface-subtle flex flex-col gap-2 rounded-2xl p-5 text-sm text-[var(--hm-text-secondary)]">
          <p>Nenhuma aba de vendas históricas na prévia. Volte e inclua uma aba de vendas para revisar.</p>
          <div>
            <button type="button" onClick={onBackToPreview} className={SECONDARY_BUTTON}>
              Voltar à prévia
            </button>
          </div>
        </div>
      ) : (
        <SheetTabs
          idPrefix="migration-review"
          ariaLabel="Abas da revisão"
          tabs={sources.map((source) => {
            const sales = draft.sales.filter((row) => row.sheetKey === source.sheetKey)
            const expenses = draft.expenses.filter((row) => row.sheetKey === source.sheetKey)
            return {
              key: source.sheetKey,
              label: `${source.preview.fileName} · ${source.preview.sheetName}`,
              detail: `${sales.length} venda(s) · ${expenses.length} despesa(s)`,
            }
          })}
          selectedKey={selectedKey}
          onSelect={(key) => {
            setRequestedKey(key)
            setPage(0)
          }}
        >
          <section
            aria-label="Linhas da revisão"
            className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5"
          >
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${uid}-search`} className={FIELD_LABEL}>
                  Buscar por produto ou número da linha
                </label>
                <div className="relative min-w-0">
                  <SearchIcon
                    className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--hm-text-muted)]"
                    aria-hidden="true"
                  />
                  <input
                    id={`${uid}-search`}
                    type="search"
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value)
                      setPage(0)
                    }}
                    className={`${FIELD} pl-9`}
                  />
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${uid}-filter`} className={FIELD_LABEL}>
                  Mostrar
                </label>
                <select
                  id={`${uid}-filter`}
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value as ReviewFilter)
                    setPage(0)
                  }}
                  className={FIELD}
                >
                  <option value="all">Todas ({sheetItems.length})</option>
                  <option value="issues">Com pendências</option>
                  <option value="conflicts">Com conflito</option>
                  <option value="included">Incluídas no lote</option>
                  <option value="excluded">Fora do lote</option>
                </select>
              </div>
            </div>

            {costBulk.markable.length > 0 || costBulk.marked.length > 0 || costBulk.skipped > 0 ? (
              <div
                role="group"
                aria-label="Vendas sem custo informado"
                className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3"
              >
                <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
                  {costBulk.markable.length + costBulk.skipped} venda(s) incluída(s) no lote estão sem custo. Se você não sabe quanto custou,
                  o custo fica sem informação (nunca R$ 0,00): a receita entra no histórico e o lucro dessas vendas
                  fica indisponível.
                  {costBulk.marked.length > 0 ? ` ${costBulk.marked.length} já estão marcadas como custo desconhecido.` : ''}
                  {costBulk.skipped > 0
                    ? ` ${costBulk.skipped} delas ficam de fora da marcação em lote porque a planilha informa um custo total. Escolher "Não sei quanto custou" ignora esse total, então marque cada uma na própria linha e confirme que está ciente.`
                    : ''}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  {costBulk.markable.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => bulkSetCostAbsent(costBulk.markable, true)}
                      className={SECONDARY_BUTTON}
                    >
                      Não sei quanto custou: marcar as {costBulk.markable.length} vendas sem custo
                    </button>
                  ) : null}
                  {costBulk.marked.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => bulkSetCostAbsent(costBulk.marked, false)}
                      className={SECONDARY_BUTTON}
                    >
                      Desfazer a marca nas {costBulk.marked.length} vendas
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <p role="status" aria-live="polite" className="text-xs text-[var(--hm-text-secondary)]">
              {filtered.length === 0
                ? 'Nenhuma linha corresponde à busca ou ao filtro.'
                : `Mostrando ${safePage * PAGE_SIZE + 1} a ${safePage * PAGE_SIZE + visible.length} de ${filtered.length} item(ns).`}
            </p>

            {visible.length > 0 ? (
              <MigrationTable label="Linhas e despesas em revisão" detail="Conferência">
                {visible.map((item) =>
                  item.kind === 'sales' ? (
                    <SalesReviewRow
                      key={item.row.submission.rowId}
                      row={item.row}
                      result={salesResults.get(item.row.submission.rowId) ?? null}
                      stale={stale}
                      highlighted={attention.has(item.row.submission.rowId)}
                      onUpdate={session.updateSales}
                    />
                  ) : (
                    <ExpenseReviewRow
                      key={item.row.submission.rowId}
                      row={item.row}
                      result={expenseResults.get(item.row.submission.rowId) ?? null}
                      stale={stale}
                      highlighted={attention.has(item.row.submission.rowId)}
                      onUpdate={session.updateExpense}
                    />
                  ),
                )}
              </MigrationTable>
            ) : null}

            {pageCount > 1 ? (
              <nav aria-label="Paginação da revisão" className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage(safePage - 1)}
                  className={SECONDARY_BUTTON}
                >
                  <ChevronLeftIcon className="h-4 w-4" aria-hidden="true" />
                  Anterior
                </button>
                <span className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                  Página {safePage + 1} de {pageCount}
                </span>
                <button
                  type="button"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => setPage(safePage + 1)}
                  className={SECONDARY_BUTTON}
                >
                  Próxima
                  <ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
                </button>
              </nav>
            ) : null}
          </section>
        </SheetTabs>
      )}

      <section
        aria-labelledby={`${uid}-preflight-title`}
        aria-busy={reviewing}
        className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5"
      >
        <h3 id={`${uid}-preflight-title`} className="text-base font-bold text-[var(--hm-text)]">
          Conferir e confirmar o lote
        </h3>
        <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          <InfoHint label="Como a conferência funciona">
            A conferência mostra o resultado previsto, os erros de preenchimento e os possíveis conflitos. Se você editar o lote depois dela, faça uma nova conferência antes de confirmar.
          </InfoHint>
          Confira o que será salvo, corrija as pendências e confirme a importação.
        </p>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            onClick={() => void session.runReview()}
            disabled={reviewing || session.blockedReason !== null}
            className={PRIMARY_BUTTON}
          >
            {reviewing ? 'Conferindo o lote...' : review ? 'Conferir o lote de novo' : 'Conferir o lote'}
          </button>
          {reviewing ? (
            <button type="button" onClick={session.cancelReview} className={SECONDARY_BUTTON}>
              Cancelar conferência
            </button>
          ) : null}
          <button type="button" onClick={onBackToPreview} className={SECONDARY_BUTTON}>
            Voltar à prévia
          </button>
        </div>

        {session.blockedReason ? (
          <p className="text-xs font-semibold text-[var(--hm-attention)]">{session.blockedReason}</p>
        ) : null}

        <p ref={statusRef} role="status" aria-live="polite" className="text-xs text-[var(--hm-text-secondary)]">
          {reviewing ? 'Conferindo o lote no servidor. Nada é gravado nesta etapa.' : null}
          {!reviewing && validity === 'checking' ? 'Verificando se a conferência ainda vale para o lote atual...' : null}
        </p>

        {session.notice ? (
          <div role={session.notice.tone === 'error' ? 'alert' : 'status'}>
            <Notice severity={session.notice.tone === 'info' ? 'info' : session.notice.tone === 'error' ? 'error' : 'warning'}>
              {describeImportNote(session.notice.message)}
            </Notice>
          </div>
        ) : null}

        {session.cleared.length > 0 ? (
          <ul aria-label="Decisões desfeitas" className="flex flex-col gap-1 text-[11px] text-[var(--hm-attention)]">
            {session.cleared.map((item) => (
              <li key={item.rowId}>
                {item.label}:{' '}
                {item.reason === 'candidates_changed'
                  ? 'o conjunto de candidatos mudou, então a decisão foi desfeita.'
                  : 'o conflito deixou de existir, então a decisão foi retirada.'}
              </li>
            ))}
          </ul>
        ) : null}

        {session.failure && session.failure.batchErrors.length > 0 ? (
          <FieldMessages id={`${uid}-failure`} serverErrors={session.failure.batchErrors} stale={false} />
        ) : null}

        {validity === 'stale' ? (
          <div role="status" className="hm-badge-attention rounded-xl p-3 text-xs leading-relaxed">
            <strong>A conferência não vale mais.</strong> O lote mudou depois dela, ou o servidor recusou a confirmação.
            Refaça a conferência para poder confirmar. O resultado abaixo é só referência.
          </div>
        ) : null}

        {result ? (
          <div className="flex min-w-0 flex-col gap-3">
            <h4 className="text-sm font-bold text-[var(--hm-text)]">
              {validity === 'current' ? 'O que esta confirmação faz' : 'Resultado da conferência anterior'}
            </h4>
            {result.resolvedServerBusinessDate ? (
              <p className="text-[11px] text-[var(--hm-text-muted)]">
                Data de negócio da empresa usada na validação: {result.resolvedServerBusinessDate}.
              </p>
            ) : null}
            {result.batchErrors.length > 0 ? (
              <FieldMessages id={`${uid}-batch-errors`} serverErrors={result.batchErrors} stale={stale} />
            ) : null}
            <BlockerList errors={allErrors} labels={labels} onOpenRow={openRow} />
            <EffectStats summary={result.effectSummary} />
            <CompetenceTable items={result.effectSummary.byCompetence} />
            <NonEffectsList />
            <PendingPoliciesNote />
          </div>
        ) : null}

        {canConfirmNow && result ? (
          <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--hm-border-strong)] p-3">
            <p className="text-sm leading-relaxed text-[var(--hm-text)]">
              Esta confirmação grava{' '}
              <strong>
                {result.effectSummary.salesReadyToConfirmCount} venda(s) e {result.effectSummary.expensesReadyToConfirmCount}{' '}
                despesa(s)
              </strong>{' '}
              apenas no histórico legado, por mês de referência (custo {formatBrlCents(result.effectSummary.totalSalesCostAggregateCents)}
              , receita {formatBrlCents(result.effectSummary.totalSalesRevenueAggregateCents)}
              {result.effectSummary.confirmedAbsentCostCount > 0
                ? `; ${result.effectSummary.confirmedAbsentCostCount} venda(s) ficam com custo desconhecido, fora da soma do custo e sem lucro calculado`
                : ''}
              ). Não cria caixa, estoque, venda operacional nem garantia e não altera o lucro operacional.
            </p>
            <CheckField
              id={`${uid}-ack`}
              checked={session.acknowledged}
              onChange={session.setAcknowledged}
              hint="A ciência vale só para esta conferência. Mudar o lote a desfaz."
            >
              Entendo o efeito e quero confirmar este lote
            </CheckField>
            <div>
              <button
                type="button"
                onClick={() => void session.confirm()}
                disabled={!session.acknowledged || session.confirming || pendingMarker}
                className={PRIMARY_BUTTON}
              >
                {session.confirming || snapshot.activity === 'submitting'
                  ? 'Enviando o lote...'
                  : 'Confirmar lote no histórico legado'}
              </button>
            </div>
          </div>
        ) : validity === 'current' && result ? (
          <p role="status" className="text-xs font-semibold text-[var(--hm-attention)]">
            O lote ainda tem pendências. Corrija os itens acima e refaça a conferência.
          </p>
        ) : null}
      </section>
    </div>
  )
}
