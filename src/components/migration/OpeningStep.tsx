import { useId, useMemo, useState, type ReactNode } from 'react'
import type { OpeningUnitEvaluation } from '../../migration'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from '../Icons'
import { MigrationTable, Notice, Stat } from './migrationUi'
import { CashCutoffReview } from './OpeningCashCutoff'
import { describeCashCutoff } from './openingCashCutoffText'
import { MonthlyHistoryReview } from './OpeningMonthlyHistory'
import { describeMonthlyHistoryWindow } from './openingMonthlyHistoryText'
import { OpeningBalancesPanel } from './OpeningBalancesPanel'
import { OpeningReceiptBody } from './OpeningConfirmationReport'
import { OpenDecisions, OpeningEffectSummaryView, PendingItemsList } from './OpeningEffectSummary'
import { OpeningOverlapPanel, OpeningStraddlingPanel } from './OpeningOverlapPanel'
import { OpeningUnitRow } from './OpeningUnitRow'
import { OpeningMessages, Fieldset } from './openingUi'
import { referenceDateError, unitTextErrors, type OpeningStockSource } from './openingModel'
import type { PendingOpeningSnapshot } from './pendingOpeningController'
import type { OpeningSession } from './useOpeningSession'
import { Badge, CheckField } from './reviewUi'

const PAGE_SIZE = 10

type UnitFilter = 'all' | 'issues' | 'suggestions' | 'included' | 'excluded'

interface OpeningStepProps {
  readonly session: OpeningSession
  readonly sources: readonly OpeningStockSource[]
  readonly pendingSnapshot?: PendingOpeningSnapshot
  readonly onBackToPreview: () => void
  readonly onBackToFiles?: () => void
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function Card({ title, id, children, hint }: { readonly title: string; readonly id: string; readonly children: ReactNode; readonly hint?: string }) {
  return (
    <section aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
      <h3 id={id} className="text-base font-bold text-[var(--hm-text)]">
        {title}
      </h3>
      {hint ? <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">{hint}</p> : null}
      {children}
    </section>
  )
}

export function OpeningStep({ session, sources, pendingSnapshot, onBackToPreview, onBackToFiles }: OpeningStepProps) {
  const uid = useId()
  const { draft, review, validity, state } = session
  const [filter, setFilter] = useState<UnitFilter>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const stale = validity !== 'current'
  const reviewing = session.phase === 'reviewing'
  const submitting = session.confirming || pendingSnapshot?.activity === 'submitting'
  const pendingMarker = Boolean(pendingSnapshot?.marker)
  const result = review?.result ?? null

  const evaluations = useMemo(() => {
    const map = new Map<string, OpeningUnitEvaluation>()
    for (const unit of result?.units ?? []) {
      map.set(unit.unitKey, unit)
    }
    return map
  }, [result])

  const needle = normalize(search)
  const filtered = useMemo(
    () =>
      draft.units.filter((unit) => {
        const evaluation = evaluations.get(unit.unitKey)
        switch (filter) {
          case 'issues':
            if (Object.keys(unitTextErrors(unit)).length === 0 && !(evaluation?.errors.some((e) => e.severity === 'error') ?? false)) {
              return false
            }
            break
          case 'suggestions':
            if (!evaluation || (evaluation.suggestions.length === 0 && evaluation.suggestionCoverage === 'complete')) {
              return false
            }
            break
          case 'included':
            if (!unit.selected) {
              return false
            }
            break
          case 'excluded':
            if (unit.selected) {
              return false
            }
            break
          default:
        }
        if (needle === '') {
          return true
        }
        return normalize(`${unit.title} ${unit.original.rawProductName ?? ''} ${unit.prepared.rowNumber}`).includes(needle)
      }),
    [draft.units, evaluations, filter, needle],
  )
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  const opened = state.status === 'ready' ? state.snapshot : null
  const openingStateNotice = (
    <>
      {state.status === 'loading' ? (
        <p role="status" aria-live="polite" className="hm-surface-subtle rounded-xl p-3 text-xs text-[var(--hm-text-secondary)]">
          Consultando a abertura vigente da empresa...
        </p>
      ) : null}
      {state.status === 'error' ? (
        <div role="alert" className="hm-badge-attention flex min-w-0 flex-col gap-2 rounded-xl p-3 text-xs leading-relaxed">
          <p>
            <strong>Não foi possível consultar a abertura vigente.</strong> {state.message} Nada foi alterado.
          </p>
          <div>
            <button type="button" onClick={session.retryState} className={SECONDARY_BUTTON}>
              Tentar de novo
            </button>
          </div>
        </div>
      ) : null}
      {opened && opened.opening ? (
        <section aria-label="Abertura vigente" className="hm-badge-action flex min-w-0 flex-col gap-3 rounded-xl p-4 text-xs leading-relaxed">
          <p className="font-semibold">
            Esta empresa já tem abertura confirmada com data de referência {opened.opening.cutoff.referenceDate}.
          </p>
          <p>Ela só pode ser consultada. Corrigir ou refazer depende de decisão em aberto.</p>
          {opened.persisted ? (
            <div className="hm-surface rounded-xl p-3 text-[var(--hm-text)] sm:p-4">
              <OpeningReceiptBody
                receipt={opened.persisted.receipt}
                persisted={opened.persisted}
                pendingItems={opened.pendingItems}
                showReplay={false}
              />
            </div>
          ) : opened.effectSummary ? (
            <OpeningEffectSummaryView
              summary={opened.effectSummary}
              preview={opened.consolidated}
              pending={opened.pendingItems}
              batchErrors={[]}
              stale={false}
            />
          ) : (
            <PendingItemsList items={opened.pendingItems} />
          )}
        </section>
      ) : null}
    </>
  )

  if (sources.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {openingStateNotice}
        <div role="status" className="hm-surface-subtle flex flex-col gap-2 rounded-2xl p-5 text-sm text-[var(--hm-text-secondary)]">
          <p>Nenhuma aba de estoque inicial na prévia. Volte e inclua uma aba de estoque para preparar a abertura.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onBackToPreview} className={SECONDARY_BUTTON}>
              Voltar à prévia
            </button>
            {onBackToFiles ? (
              <button type="button" onClick={onBackToFiles} className={SECONDARY_BUTTON}>
                Selecionar arquivos
              </button>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  const dateError = referenceDateError(draft.referenceDate)

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5">
        <p className="text-sm leading-relaxed text-[var(--hm-text-secondary)]">
          {session.writeEnabled
            ? 'Prepare a fotografia de abertura: data de referência, unidades físicas, saldos independentes e vínculos com o histórico. Nada é gravado até a conferência sem bloqueios e a sua confirmação explícita.'
            : 'Prepare a fotografia de abertura: data de referência, unidades físicas, saldos e vínculos com o histórico. Esta prévia só confere: nada é gravado e a confirmação da abertura ainda não está disponível.'}
        </p>
        <dl aria-label="Resumo da preparação da abertura" className="grid min-w-0 grid-cols-2 gap-2.5 lg:grid-cols-4">
          <Stat label="Unidades na seleção" value={draft.units.length} />
          <Stat label="Incluídas na abertura" value={draft.units.filter((unit) => unit.selected).length} />
          <Stat label="Candidatas fora da seleção da prévia" value={draft.unselectedCandidateUnitsCount} />
          <Stat
            label="Impedimentos locais"
            value={session.localBlockers.length}
            tone={session.localBlockers.length > 0 ? 'attention' : 'default'}
          />
        </dl>
      </div>

      {openingStateNotice}

      <Card
        id={`${uid}-cutoff`}
        title="Data de referência e fonte"
        hint="A data é informada por você, nunca tirada do nome do arquivo. A fotografia vale para o fim desse dia (proposta provisória)."
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${uid}-ref`} className={FIELD_LABEL}>
              Data de referência
            </label>
            <input
              id={`${uid}-ref`}
              type="date"
              value={draft.referenceDate}
              aria-invalid={dateError && draft.referenceDate !== '' ? true : undefined}
              aria-describedby={`${uid}-ref-hint`}
              onChange={(event) => session.setCutoff({ referenceDate: event.target.value })}
              className={FIELD}
            />
            <p id={`${uid}-ref-hint`} className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
              {dateError ?? 'A data futura é recusada pela conferência.'}
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${uid}-kind`} className={FIELD_LABEL}>
              Tipo da fonte
            </label>
            <select
              id={`${uid}-kind`}
              value={draft.sourceKind}
              onChange={(event) => session.setCutoff({ sourceKind: event.target.value as typeof draft.sourceKind })}
              className={FIELD}
            >
              <option value="spreadsheet_conference">Planilha conferida</option>
              <option value="csv_template">Modelo CSV</option>
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <label htmlFor={`${uid}-source`} className={FIELD_LABEL}>
              Descrição da fonte conferida
            </label>
            <input
              id={`${uid}-source`}
              value={draft.sourceDescription}
              autoComplete="off"
              onChange={(event) => session.setCutoff({ sourceDescription: event.target.value })}
              className={FIELD}
            />
          </div>
        </div>
        <OpeningMessages
          errors={(result?.fieldErrors ?? []).filter((e) => e.subjectKind === 'batch')}
          stale={stale}
        />
      </Card>

      <Card
        id={`${uid}-units`}
        title="Unidades físicas"
        hint="Cada linha de quantidade N vira N unidades, sem série nem data inventadas. Custo e data desconhecidos ficam como pendência visível."
      >
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${uid}-search`} className={FIELD_LABEL}>
              Buscar por produto ou número da linha
            </label>
            <div className="relative min-w-0">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--hm-text-muted)]" aria-hidden="true" />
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
                setFilter(event.target.value as UnitFilter)
                setPage(0)
              }}
              className={FIELD}
            >
              <option value="all">Todas ({draft.units.length})</option>
              <option value="issues">Com pendências</option>
              <option value="suggestions">Com unidades parecidas ou busca parcial</option>
              <option value="included">Incluídas</option>
              <option value="excluded">Fora da abertura</option>
            </select>
          </div>
        </div>

        <p role="status" aria-live="polite" className="text-xs text-[var(--hm-text-secondary)]">
          {filtered.length === 0
            ? 'Nenhuma unidade corresponde à busca ou ao filtro.'
            : `Mostrando ${safePage * PAGE_SIZE + 1} a ${safePage * PAGE_SIZE + visible.length} de ${filtered.length} unidade(s).`}
        </p>

        {visible.length > 0 ? (
          <MigrationTable label="Unidades em preparação" detail="Conferência">
            {visible.map((unit) => (
              <OpeningUnitRow
                key={unit.unitKey}
                unit={unit}
                evaluation={evaluations.get(unit.unitKey) ?? null}
                stale={stale}
                onPatch={session.patchUnit}
              />
            ))}
          </MigrationTable>
        ) : null}

        {pageCount > 1 ? (
          <nav aria-label="Paginação das unidades" className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} className={SECONDARY_BUTTON}>
              <ChevronLeftIcon className="h-4 w-4" aria-hidden="true" />
              Anterior
            </button>
            <span className="text-xs tabular-nums text-[var(--hm-text-secondary)]">
              Página {safePage + 1} de {pageCount}
            </span>
            <button type="button" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)} className={SECONDARY_BUTTON}>
              Próxima
              <ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          </nav>
        ) : null}
      </Card>

      <Card
        id={`${uid}-balances`}
        title="Saldos de abertura"
        hint="Caixa, a receber e a pagar são independentes e obrigatórios. A abertura não presume recebível recebido nem dívida liquidada."
      >
        <OpeningBalancesPanel
          balances={draft.balances}
          summaries={result?.effectSummary.balances ?? []}
          errors={result?.fieldErrors ?? []}
          stale={stale}
          onPatch={session.patchBalance}
        />
      </Card>

      <Card
        id={`${uid}-overlap`}
        title="Sobreposição entre histórico e operação"
        hint="O mesmo fato aparece uma vez no consolidado. As duas fontes continuam consultáveis."
      >
        <OpeningOverlapPanel
          draft={draft}
          summary={result?.effectSummary.overlap ?? null}
          errors={result?.fieldErrors ?? []}
          stale={stale}
          hasReview={result !== null}
          onDecision={session.setOverlapDecision}
          onAck={session.setOverlapAck}
        />
      </Card>

      <Card
        id={`${uid}-straddling`}
        title="Mês atravessado pelo corte"
        hint="A atestação registra a conferência da abertura. O Painel verifica o mês de transição com os dados atuais."
      >
        <OpeningStraddlingPanel
          draft={draft}
          months={result?.effectSummary.straddlingMonths ?? null}
          errors={result?.fieldErrors ?? []}
          stale={stale}
          hasReview={result !== null}
          onDecision={session.setStraddlingDecision}
        />
      </Card>

      <section
        aria-labelledby={`${uid}-preflight`}
        aria-busy={reviewing}
        className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4 sm:p-5"
      >
        <h3 id={`${uid}-preflight`} className="text-base font-bold text-[var(--hm-text)]">
          Conferir a abertura
        </h3>
        <p className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          A conferência só lê dados e mostra efeitos, erros e pendências. Qualquer mudança depois dela a torna antiga.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            onClick={() => void session.runReview()}
            disabled={reviewing || session.blockedReason !== null}
            className={PRIMARY_BUTTON}
          >
            {reviewing ? 'Conferindo a abertura...' : review ? 'Conferir de novo' : 'Conferir a abertura'}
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
        {session.localBlockers.length > 1 ? (
          <ul aria-label="Impedimentos locais" className="flex list-disc flex-col gap-0.5 pl-5 text-[11px] text-[var(--hm-attention)]">
            {session.localBlockers.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}

        <p role="status" aria-live="polite" className="text-xs text-[var(--hm-text-secondary)]">
          {reviewing ? 'Conferindo a abertura no servidor. Nada é gravado nesta etapa.' : null}
          {!reviewing && validity === 'checking' ? 'Verificando se a conferência ainda vale...' : null}
        </p>

        {session.notice ? (
          <div role={session.notice.tone === 'error' ? 'alert' : 'status'}>
            <Notice severity={session.notice.tone === 'info' ? 'info' : session.notice.tone === 'error' ? 'error' : 'warning'}>
              {session.notice.message}
            </Notice>
          </div>
        ) : null}

        {session.cleared.length > 0 ? (
          <ul aria-label="Decisões desfeitas" className="flex flex-col gap-1 text-[11px] text-[var(--hm-attention)]">
            {session.cleared.map((item) => (
              <li key={item.subjectId}>
                {item.label}:{' '}
                {item.reason === 'candidates_changed'
                  ? 'os candidatos mudaram, então a decisão foi desfeita.'
                  : 'o item deixou de existir, então a decisão foi retirada.'}
              </li>
            ))}
          </ul>
        ) : null}

        {session.failure && session.failure.batchErrors.length > 0 ? (
          <OpeningMessages errors={session.failure.batchErrors} stale={false} />
        ) : null}

        {validity === 'stale' ? (
          <div role="status" className="hm-badge-attention rounded-xl p-3 text-xs leading-relaxed">
            <strong>A conferência não vale mais.</strong> O conteúdo mudou depois dela. Refaça a conferência. O resultado abaixo é
            só referência.
          </div>
        ) : null}

        {result ? (
          <div className="flex min-w-0 flex-col gap-3">
            <h4 className="text-sm font-bold text-[var(--hm-text)]">
              {validity === 'current' ? 'Resultado da conferência' : 'Resultado da conferência anterior'}
            </h4>
            <OpeningEffectSummaryView
              summary={result.effectSummary}
              preview={result.consolidatedPreview}
              digest={result.historyDigest}
              pending={result.pendingItems}
              batchErrors={result.batchErrors}
              stale={stale}
            />
            <CashCutoffReview context={result.cashCutoffContext} stale={stale} />
            <MonthlyHistoryReview proof={result.monthlyHistoryProof} stale={stale} />
          </div>
        ) : null}

        {session.canConfirmNow && result ? (
          <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--hm-border-strong)] p-3 sm:p-4">
            <p className="text-sm leading-relaxed text-[var(--hm-text)]">
              Esta confirmação grava{' '}
              <strong>
                {result.effectSummary.stock.unitsToCreate} unidade(s) nova(s),{' '}
                {result.effectSummary.linkedStock.linkedUnits} vínculo(s),{' '}
                {result.effectSummary.stock.unitsKeptInReview} unidade(s) mantida(s) em revisão e 3 saldos independentes
              </strong>{' '}
              na data de referência <strong>{draft.referenceDate}</strong>. Não cria lançamentos de caixa, obrigações
              financeiras, vendas, reservas, aquisições fictícias nem altera itens existentes.
              {result.cashCutoffContext ? (
                <>
                  {' '}
                  Ao confirmar, você reconhece que o app já tinha <strong>{describeCashCutoff(result.cashCutoffContext)}</strong>{' '}
                  até o fim de {result.cashCutoffContext.referenceDate}, separados do saldo de caixa declarado.
                </>
              ) : null}
              {result.monthlyHistoryProof?.status === 'available' ? (
                <>
                  {' '}
                  A base mensal até o corte (<strong>{describeMonthlyHistoryWindow(result.monthlyHistoryProof)}</strong>) fica
                  candidata a ser guardada como prova da abertura, sem totais financeiros.
                </>
              ) : null}
            </p>
            <CheckField
              id={`${uid}-opening-ack`}
              checked={session.acknowledged}
              onChange={session.setAcknowledged}
              hint={`${
                result.cashCutoffContext
                  ? 'A ciência vale só para esta conferência e inclui o resumo do caixa até o corte. Alterar qualquer campo, ou um lançamento de caixa até o corte mudar, desfaz a ciência e pede nova conferência.'
                  : 'A ciência vale só para esta conferência. Alterar qualquer campo a desfaz.'
              }${
                result.monthlyHistoryProof?.status === 'available'
                  ? ' Ela também cobre a base mensal até o corte; se essa base mudar, a conferência perde a validade.'
                  : ''
              }`}
            >
              Entendo o efeito e quero confirmar esta abertura
            </CheckField>
            <div>
              <button
                type="button"
                onClick={() => void session.confirm()}
                disabled={!session.acknowledged || submitting || pendingMarker}
                className={PRIMARY_BUTTON}
              >
                {submitting ? 'Confirmando a abertura...' : 'Confirmar abertura'}
              </button>
            </div>
          </div>
        ) : session.writeEnabled && validity === 'current' && result && !result.canConfirm && !session.alreadyOpened ? (
          <p role="status" className="text-xs font-semibold text-[var(--hm-attention)]">
            A abertura ainda tem bloqueios ou pendências obrigatórias. Corrija os itens acima e refaça a conferência antes de
            confirmar.
          </p>
        ) : null}

        <Fieldset legend="Estado e dependências">
          <ul aria-label="Estado da abertura" className="flex min-w-0 flex-col gap-1.5 text-xs text-[var(--hm-text-secondary)]">
            <li className="flex min-w-0 flex-wrap items-center gap-2">
              <span>Conferência:</span>
              {validity === 'none' ? <Badge tone="neutral">Ainda não feita</Badge> : null}
              {validity === 'checking' ? <Badge tone="neutral">Verificando</Badge> : null}
              {validity === 'current' ? (
                <Badge tone={result?.canConfirm ? 'gain' : 'attention'}>
                  {result?.canConfirm ? 'Vigente, sem bloqueios' : 'Vigente, com bloqueios'}
                </Badge>
              ) : null}
              {validity === 'stale' ? <Badge tone="attention">Antiga</Badge> : null}
            </li>
            <li className="flex min-w-0 flex-wrap items-center gap-2">
              <span>Confirmação da abertura:</span>
              {!session.writeEnabled ? (
                <>
                  <Badge tone="neutral">Indisponível nesta prévia</Badge>
                  <span className="min-w-0 text-[11px] text-[var(--hm-text-muted)]">Depende do serviço de gravação.</span>
                </>
              ) : session.alreadyOpened ? (
                <Badge tone="gain">Confirmada</Badge>
              ) : pendingMarker ? (
                <Badge tone="attention">Pendente de reconciliação</Badge>
              ) : session.canConfirmNow ? (
                <Badge tone="gain">Pronta para confirmação explícita</Badge>
              ) : (
                <Badge tone="neutral">Aguardando conferência vigente sem bloqueios</Badge>
              )}
            </li>
          </ul>
        </Fieldset>
        <OpenDecisions />
      </section>
    </div>
  )
}
