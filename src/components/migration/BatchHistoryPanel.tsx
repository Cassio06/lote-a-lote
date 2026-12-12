import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { formatTimestampPtBr } from '../../domain/acquisitions'
import {
  type MigrationBatchListItem,
  type MigrationBatchListResult,
  type MigrationConfirmationService,
} from '../../migration'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { AlertTriangleIcon, ArrowLeftIcon, CheckCircleIcon, RefreshIcon } from '../Icons'
import { BatchReceiptBody } from './ConfirmationReport'
import {
  batchCounts,
  batchStatusLabel,
  describeBatchPeriod,
  describeHistoryPage,
  HISTORY_PAGE_SIZE,
  pluralizeFiles,
} from './historyModel'
import { shortHash } from './migrationLabels'
import { Stat } from './migrationUi'
import { useBatchDetail, useBatchList, type HistoryFailure } from './useBatchHistory'

const NO_LABELS: Readonly<Record<string, string>> = {}

interface BatchHistoryPanelProps {
  readonly service: MigrationConfirmationService
  readonly companyId: string
  /** Muda quando uma confirmação é gravada nesta sessão, para a lista refletir o lote novo. */
  readonly refreshKey: number
  readonly onSessionExpired?: () => void
  /** Estado vazio: leva a pessoa de volta à preparação do primeiro lote. */
  readonly onStartPreparation?: () => void
}

/**
 * Consulta de lotes já confirmados (RF-10 §3.10.3 passo 9, CA-33). Somente leitura: não oferece
 * desfazer, vincular nem exportar, porque essas políticas aguardam D-11/D-18 e decisão de produto.
 */
export function BatchHistoryPanel({
  service,
  companyId,
  refreshKey,
  onSessionExpired,
  onStartPreparation,
}: BatchHistoryPanelProps) {
  const { query, offset, goToOffset, retry } = useBatchList({ service, companyId, refreshKey, onSessionExpired })
  const [openBatchId, setOpenBatchId] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>())
  const restoreFocusId = useRef<string | null>(null)
  const focusHeadingAfterLoad = useRef(false)

  // Ao voltar do detalhe, o foco retorna ao botão que o abriu (ou ao título, se o lote saiu da página).
  useEffect(() => {
    if (openBatchId === null && restoreFocusId.current !== null) {
      const target = buttonRefs.current.get(restoreFocusId.current) ?? headingRef.current
      restoreFocusId.current = null
      target?.focus()
    }
  }, [openBatchId])

  // Depois de trocar de página, o foco vai ao título: o botão clicado pode ter acabado de ficar inativo.
  useEffect(() => {
    if (query.status === 'ready' && focusHeadingAfterLoad.current) {
      focusHeadingAfterLoad.current = false
      headingRef.current?.focus()
    }
  }, [query.status])

  const shown: MigrationBatchListResult | null =
    query.status === 'ready' ? query.data : query.status === 'loading' ? query.previous : null
  const loading = query.status === 'loading'

  function changePage(next: number) {
    focusHeadingAfterLoad.current = true
    goToOffset(next)
  }

  function openDetail(batchId: string) {
    restoreFocusId.current = batchId
    setOpenBatchId(batchId)
  }

  const limit = shown?.limit && shown.limit > 0 ? shown.limit : HISTORY_PAGE_SIZE
  const info = shown ? describeHistoryPage(shown.totalCount, limit, shown.offset, shown.items.length) : null

  return (
    <section aria-labelledby="titulo-historico-lotes" className="flex min-w-0 flex-col gap-4">
      {/* Oculta sem desmontar: ao voltar do detalhe, a página e o foco continuam onde estavam. */}
      <div hidden={openBatchId !== null}>
        <div className="flex min-w-0 flex-col gap-4">
          <div className="min-w-0">
            <h2
              id="titulo-historico-lotes"
              ref={headingRef}
              tabIndex={-1}
              className="text-base font-bold text-[var(--hm-text)] outline-offset-4 sm:text-lg"
            >
              Histórico de lotes importados
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--hm-text-secondary)]">
              Consulte os lotes que esta empresa já confirmou, com origem, resultado e valores gravados. A consulta não
              altera nenhum registro.
            </p>
          </div>

          <p role="status" aria-live="polite" className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
            {loading
              ? 'Carregando o histórico de lotes…'
              : info && shown
                ? shown.totalCount === 0
                  ? ''
                  : `Mostrando ${info.firstItem} a ${info.lastItem} de ${shown.totalCount} ${shown.totalCount === 1 ? 'lote' : 'lotes'} · página ${info.page} de ${info.pageCount}`
                : ''}
          </p>

          {query.status === 'error' ? (
            <FailureAlert
              failure={query.failure}
              onRetry={retry}
              onFirstPage={offset > 0 ? () => changePage(0) : undefined}
            />
          ) : null}

          {query.status === 'loading' && !shown ? <LoadingList /> : null}

          {query.status !== 'error' && shown && shown.totalCount === 0 && !loading ? (
            <div className="hm-surface-subtle flex min-w-0 flex-col items-start gap-3 rounded-xl p-4 text-sm">
              <p className="font-semibold text-[var(--hm-text)]">Nenhum lote confirmado ainda nesta empresa.</p>
              <p className="leading-relaxed text-[var(--hm-text-secondary)]">
                Quando você confirmar uma importação, o lote aparece aqui com origem, período e valores, e continua
                disponível depois de recarregar a página.
              </p>
              {onStartPreparation ? (
                <button type="button" onClick={onStartPreparation} className={PRIMARY_BUTTON}>
                  Preparar o primeiro lote
                </button>
              ) : null}
            </div>
          ) : null}

          {shown && shown.items.length > 0 && query.status !== 'error' ? (
            <ul
              aria-label="Lotes confirmados"
              aria-busy={loading}
              className={`flex min-w-0 flex-col gap-3 ${loading ? 'opacity-60' : ''}`}
            >
              {shown.items.map((item) => (
                <BatchListCard
                  key={item.batchId}
                  item={item}
                  disabled={loading}
                  buttonRef={(node) => {
                    if (node) {
                      buttonRefs.current.set(item.batchId, node)
                    } else {
                      buttonRefs.current.delete(item.batchId)
                    }
                  }}
                  onOpen={() => openDetail(item.batchId)}
                />
              ))}
            </ul>
          ) : null}

          {info && shown && query.status !== 'error' && info.pageCount > 1 ? (
            <nav
              aria-label="Paginação do histórico de lotes"
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <button
                type="button"
                disabled={loading || !info.hasPrevious}
                onClick={() => changePage(Math.max(0, shown.offset - limit))}
                className={SECONDARY_BUTTON}
              >
                Anterior
              </button>
              <span className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
                Página {info.page} de {info.pageCount}
              </span>
              <button
                type="button"
                disabled={loading || !info.hasNext}
                onClick={() => changePage(shown.offset + limit)}
                className={SECONDARY_BUTTON}
              >
                Próxima
              </button>
            </nav>
          ) : null}
        </div>
      </div>

      {openBatchId !== null ? (
        <BatchDetailView
          key={openBatchId}
          service={service}
          companyId={companyId}
          batchId={openBatchId}
          onSessionExpired={onSessionExpired}
          onClose={() => setOpenBatchId(null)}
        />
      ) : null}
    </section>
  )
}

function LoadingList() {
  return (
    <ul aria-hidden="true" className="flex min-w-0 flex-col gap-3">
      {[0, 1, 2].map((index) => (
        <li key={index} className="hm-surface-subtle h-24 animate-pulse rounded-xl" />
      ))}
    </ul>
  )
}

function FailureAlert({
  failure,
  onRetry,
  onFirstPage,
  onBack,
}: {
  readonly failure: HistoryFailure
  readonly onRetry: () => void
  readonly onFirstPage?: () => void
  readonly onBack?: () => void
}) {
  const expired = failure.code === 'session_expired'
  return (
    <div
      role="alert"
      className="hm-badge-attention flex min-w-0 flex-col gap-3 rounded-xl p-3.5 text-sm leading-relaxed"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1 break-words">{failure.message}</p>
      </div>
      {expired ? null : (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button type="button" onClick={onRetry} className={SECONDARY_BUTTON}>
            <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            Tentar de novo
          </button>
          {onFirstPage ? (
            <button type="button" onClick={onFirstPage} className={SECONDARY_BUTTON}>
              Voltar à primeira página
            </button>
          ) : null}
          {onBack ? (
            <button type="button" onClick={onBack} className={SECONDARY_BUTTON}>
              Voltar ao histórico
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}

function BatchListCard({
  item,
  disabled,
  buttonRef,
  onOpen,
}: {
  readonly item: MigrationBatchListItem
  readonly disabled: boolean
  readonly buttonRef: (node: HTMLButtonElement | null) => void
  readonly onOpen: () => void
}) {
  const confirmedAt = formatTimestampPtBr(item.confirmedAt)
  const titleId = `lote-${item.batchId}-titulo`
  return (
    <li
      aria-labelledby={titleId}
      className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl border border-[var(--hm-border)] p-4"
    >
      <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 id={titleId} className="text-sm font-bold text-[var(--hm-text)]">
            Lote confirmado em {confirmedAt}
          </h3>
          <p className="break-words text-[11px] text-[var(--hm-text-muted)]">
            por <span className="font-mono">{item.confirmedByUserId}</span> · {pluralizeFiles(item.fileCount)} de origem
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="hm-badge-gain inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold">
            <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {batchStatusLabel()}
          </span>
          <span className="hm-surface-subtle rounded-full px-2 py-0.5 text-[11px] font-semibold text-[var(--hm-text-secondary)]">
            {item.reversalState.undoAvailable ? 'Desfazer disponível' : 'Desfazer indisponível'}
          </span>
        </div>
      </div>

      <dl aria-label="Contagens do lote" className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
        {batchCounts(item).map((count) => (
          <Stat key={count.label} label={count.label} value={count.value} />
        ))}
      </dl>

      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="break-all font-mono text-[11px] text-[var(--hm-text-muted)]">
          lote {shortHash(item.batchId)} · chave {item.idempotencyKey.slice(0, 8)} · revisão{' '}
          {shortHash(item.reviewVersion)}
        </p>
        <button
          type="button"
          ref={buttonRef}
          disabled={disabled}
          aria-label={`Ver detalhes do lote confirmado em ${confirmedAt}`}
          onClick={onOpen}
          className={SECONDARY_BUTTON}
        >
          Ver detalhes
        </button>
      </div>
    </li>
  )
}

function BatchDetailView({
  service,
  companyId,
  batchId,
  onSessionExpired,
  onClose,
}: {
  readonly service: MigrationConfirmationService
  readonly companyId: string
  readonly batchId: string
  readonly onSessionExpired?: () => void
  readonly onClose: () => void
}) {
  const { query, retry } = useBatchDetail({ service, companyId, batchId, onSessionExpired })
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation()
      onClose()
    }
  }

  const receipt = query.status === 'ready' ? query.data : null

  return (
    <section
      aria-labelledby="titulo-detalhe-lote"
      aria-busy={query.status === 'loading'}
      onKeyDown={handleKeyDown}
      className="hm-surface flex min-w-0 flex-col gap-4 rounded-2xl border border-[var(--hm-border)] p-4 sm:p-5"
    >
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2
            id="titulo-detalhe-lote"
            ref={headingRef}
            tabIndex={-1}
            className="text-base font-bold text-[var(--hm-text)] outline-offset-4 sm:text-lg"
          >
            Detalhe do lote {shortHash(batchId)}
          </h2>
          <p className="text-xs text-[var(--hm-text-secondary)]">
            Recibo gravado pelo servidor no momento da confirmação. Somente leitura.
          </p>
        </div>
        <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
          <ArrowLeftIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          Voltar ao histórico
        </button>
      </div>

      {query.status === 'loading' ? (
        <div role="status" className="flex flex-col gap-2">
          <p className="text-sm text-[var(--hm-text-secondary)]">Carregando o detalhe do lote…</p>
          <div aria-hidden="true" className="hm-surface-subtle h-24 animate-pulse rounded-xl" />
        </div>
      ) : null}

      {query.status === 'error' ? <FailureAlert failure={query.failure} onRetry={retry} onBack={onClose} /> : null}

      {receipt ? (
        <>
          <dl aria-label="Resumo do lote" className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
            <Stat label="Status" value={batchStatusLabel()} tone="gain" />
            <Stat label="Período das competências" value={describeBatchPeriod(receipt.summary)} />
            <Stat label="Arquivos de origem" value={receipt.auditFiles.length} />
          </dl>
          <BatchReceiptBody receipt={receipt} labels={NO_LABELS} showReplay={false} />
          <div>
            <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
              Voltar ao histórico
            </button>
          </div>
        </>
      ) : null}
    </section>
  )
}
