import { useId, useState } from 'react'
import { formatBrlCents } from '../../domain/acquisitions'
import {
  clearSheetSelection,
  formatCompetencePeriod,
  summarizeSheetSelection,
  toggleRowSelection,
  type PreparedSalesRow,
  type PreparedSheetPreview,
  type PreparedStockRow,
  type SheetLocalSelectionState,
} from '../../migration'
import { FIELD, FIELD_LABEL, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from '../Icons'
import { shortHash } from './migrationLabels'
import {
  countSelectedMissingAmounts,
  filterCandidateRows,
  getCandidateRows,
  pageCountFor,
  selectAllReadyKeepingConfirmed,
  type RowStatusFilter,
} from './migrationModel'
import { IssueList, Notice, Stat } from './migrationUi'
import { SalesRowItem, StockRowItem } from './PreparedRows'
import { SheetCoverage } from './SheetCoverage'

const PAGE_SIZE = 25

export type SelectionSetter = (sheetKey: string, next: SheetLocalSelectionState) => void

interface SheetPreviewPanelProps {
  readonly preview: PreparedSheetPreview
  readonly selection: SheetLocalSelectionState
  readonly onChangeSelection: SelectionSetter
}

export function SheetPreviewPanel({ preview, selection, onChangeSelection }: SheetPreviewPanelProps) {
  const uid = useId()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<RowStatusFilter>('all')
  const [page, setPage] = useState(0)

  const rows = getCandidateRows(preview)
  const selectedIds = new Set(selection.selectedRowIds)
  const summary = summarizeSheetSelection(preview, selection)
  const missing = countSelectedMissingAmounts(preview, selectedIds)
  const filtered = filterCandidateRows(rows, selectedIds, { search, status })
  const pageCount = pageCountFor(filtered.length, PAGE_SIZE)
  const safePage = Math.min(page, pageCount - 1)
  const start = safePage * PAGE_SIZE
  const visible = filtered.slice(start, start + PAGE_SIZE)
  const isStock = preview.targetMode === 'initial_stock'

  const warnings = Array.from(new Set(preview.sheetWarnings))
  const extraIssues = preview.sheetIssues.filter((issue) => !warnings.includes(issue.message))

  function toggle(rowId: string) {
    onChangeSelection(preview.sheetKey, toggleRowSelection(preview, selection, rowId))
  }

  return (
    <section
      aria-label={`Prévia da aba ${preview.sheetName} do arquivo ${preview.fileName}`}
      className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5"
    >
      <div className="flex min-w-0 flex-col gap-2 border-b border-[var(--hm-border)] pb-3">
        <h3 className="break-words text-base font-bold text-[var(--hm-text)] sm:text-lg">
          {preview.fileName} · aba “{preview.sheetName}”
        </h3>
        <p className="text-xs text-[var(--hm-text-secondary)]">
          {preview.isPatrimonyNotice
            ? 'Histórico patrimonial opcional (MIG-04): fora de vendas e estoque.'
            : isStock
              ? 'Estoque inicial: revisão antes de qualquer efetivação, sem criar unidades.'
              : 'Vendas históricas: período mensal conhecido, sem data de venda nem caixa.'}
        </p>
        <dl className="grid min-w-0 grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
            <dt className="text-[11px] text-[var(--hm-text-muted)]">Arquivo e identidade</dt>
            <dd className="mt-0.5 break-words font-mono text-[11px] font-semibold text-[var(--hm-text)]">
              {preview.fileId} · SHA-256 {shortHash(preview.contentSha256)}
            </dd>
          </div>
          <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
            <dt className="text-[11px] text-[var(--hm-text-muted)]">Competência</dt>
            <dd className="mt-0.5 break-words font-semibold text-[var(--hm-text)]">
              {isStock ? 'Não se aplica ao estoque' : formatCompetencePeriod(preview.suggestedCompetence)}
            </dd>
          </div>
          <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
            <dt className="text-[11px] text-[var(--hm-text-muted)]">Cabeçalho</dt>
            <dd className="mt-0.5 font-semibold text-[var(--hm-text)]">
              {preview.headerRowNumber === null ? 'Sem cabeçalho' : `Linha ${preview.headerRowNumber}`}
            </dd>
          </div>
          <div className="hm-surface-subtle min-w-0 rounded-lg p-2.5">
            <dt className="text-[11px] text-[var(--hm-text-muted)]">Mapeamento</dt>
            <dd className="mt-0.5 font-semibold text-[var(--hm-text)]">{preview.mappingVersion}</dd>
          </div>
        </dl>
      </div>

      {warnings.length > 0 ? (
        <div className="flex flex-col gap-2">
          {warnings.map((warning) => (
            <Notice key={warning} severity="warning">
              {warning}
            </Notice>
          ))}
        </div>
      ) : null}

      {preview.isPatrimonyNotice ? (
        <Notice severity="info">
          Esta aba não gera registros de venda nem de estoque. A importação patrimonial segue como opção futura.
        </Notice>
      ) : preview.isEmptySheet || rows.length === 0 ? (
        <div role="status" className="hm-surface-subtle flex flex-col gap-1 rounded-xl p-4 text-sm text-[var(--hm-text-secondary)]">
          <p className="font-semibold text-[var(--hm-text)]">
            {preview.isEmptySheet ? 'Aba vazia ou modelo sem registros preenchidos' : 'Nenhum registro reconhecido'}
          </p>
          <p className="text-xs leading-relaxed">
            {preview.isEmptySheet
              ? 'O arquivo é válido, mas não há linhas preenchidas abaixo do cabeçalho. Isso é diferente de um arquivo inválido.'
              : 'Nenhuma linha virou registro com o mapeamento atual. Revise o cabeçalho e as colunas no mapeamento ou confira as linhas excluídas abaixo.'}
          </p>
        </div>
      ) : (
        <>
          <div
            role="group"
            aria-label="Resumo da seleção da aba"
            className="hm-surface-subtle flex min-w-0 flex-col gap-3 rounded-xl p-3"
          >
            <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-5">
              <Stat label="Linhas candidatas" value={rows.length} />
              <Stat label="Incluídas na revisão" value={summary.selectedRowsCount} />
              <Stat label="Prontas incluídas" value={summary.selectedReadyRowsCount} tone="gain" />
              <Stat label="Pendentes incluídas" value={summary.selectedPendingRowsCount} tone="attention" />
              <Stat label="Pendentes fora" value={summary.unselectedPendingRowsCount} tone="attention" />
            </dl>
            <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat label="Unidades nas linhas incluídas" value={summary.selectedQuantity} />
              <Stat
                label={isStock ? 'Custo calculável incluído' : 'Custo total calculável'}
                value={formatBrlCents(summary.selectedCostCents, 'Acima do limite exibível')}
              />
              <Stat
                label={isStock ? 'Valor anunciado calculável' : 'Receita total calculável'}
                value={formatBrlCents(summary.selectedRevenueCents, 'Acima do limite exibível')}
              />
              <Stat
                label="Linhas sem valor calculável"
                value={`${missing.selectedWithoutCalculatedCost} no custo · ${missing.selectedWithoutCalculatedRevenue} na receita`}
                tone={
                  missing.selectedWithoutCalculatedCost + missing.selectedWithoutCalculatedRevenue > 0
                    ? 'attention'
                    : 'default'
                }
              />
            </dl>
            <p className="text-[11px] text-[var(--hm-text-muted)]">
              Os somatórios ignoram linhas sem valor: ausência não vira zero. A seleção é só uma revisão local em
              memória e não altera vendas, estoque, caixa nem indicadores.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  onChangeSelection(preview.sheetKey, selectAllReadyKeepingConfirmed(preview, selection))
                }
                className={SECONDARY_BUTTON}
              >
                Incluir todas as prontas
              </button>
              <button
                type="button"
                onClick={() => onChangeSelection(preview.sheetKey, clearSheetSelection(preview))}
                className={SECONDARY_BUTTON}
              >
                Limpar seleção da aba
              </button>
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${uid}-search`} className={FIELD_LABEL}>
                Buscar por produto ou número da linha
              </label>
              <div className="relative min-w-0">
                <SearchIcon
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--hm-text-muted)]"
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
              <label htmlFor={`${uid}-status`} className={FIELD_LABEL}>
                Mostrar
              </label>
              <select
                id={`${uid}-status`}
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value as RowStatusFilter)
                  setPage(0)
                }}
                className={FIELD}
              >
                <option value="all">Todas ({rows.length})</option>
                <option value="pending">Com pendências ({preview.pendingRowsCount})</option>
                <option value="ready">Prontas ({rows.length - preview.pendingRowsCount})</option>
                <option value="selected">Incluídas na revisão ({summary.selectedRowsCount})</option>
                <option value="unselected">Fora da revisão ({rows.length - summary.selectedRowsCount})</option>
              </select>
            </div>
          </div>

          <p role="status" aria-live="polite" className="text-xs text-[var(--hm-text-secondary)]">
            {filtered.length === 0
              ? 'Nenhuma linha corresponde à busca ou ao filtro.'
              : `Mostrando ${start + 1} a ${start + visible.length} de ${filtered.length} linha(s).`}
          </p>

          {visible.length > 0 ? (
            <ul aria-label="Linhas da prévia" className="flex min-w-0 flex-col gap-2.5">
              {isStock
                ? (visible as readonly PreparedStockRow[]).map((row) => (
                    <StockRowItem
                      key={row.id}
                      row={row}
                      checked={selectedIds.has(row.id)}
                      onToggle={() => toggle(row.id)}
                    />
                  ))
                : (visible as readonly PreparedSalesRow[]).map((row) => (
                    <SalesRowItem
                      key={row.id}
                      row={row}
                      checked={selectedIds.has(row.id)}
                      onToggle={() => toggle(row.id)}
                    />
                  ))}
            </ul>
          ) : null}

          {pageCount > 1 ? (
            <nav aria-label="Paginação das linhas" className="flex flex-wrap items-center justify-between gap-2">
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
        </>
      )}

      {extraIssues.length > 0 ? <IssueList issues={extraIssues} label="Avisos da aba" /> : null}

      <SheetCoverage preview={preview} />

      <p className="text-[11px] leading-relaxed text-[var(--hm-text-muted)]">
        Pendente para MIG-02: corrigir valores célula a célula, resolver conflitos e efetivar. O contrato desta etapa
        não oferece alteração por célula.
      </p>
    </section>
  )
}
