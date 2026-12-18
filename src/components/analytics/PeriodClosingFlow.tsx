import { openingLines, parseOpeningEffects } from '../../analytics/openingEffects'
import { readClosingDraft, removeClosingDraft, saveClosingDraft } from '../../analytics/closingDraftStorage'
/**
 * Fluxo de conferência e fechamento mensal em duas etapas (BI-01 / CA-37 · D-19):
 *
 * Etapa 1 (`reviewPeriodClosing`): lê do servidor a evidência viva do mês de referência, fuso/data de
 * negócio, bloqueios (`current_or_future_month_not_closable`, `already_closed_with_current_evidence`),
 * lucro realizado, despesas gerais, projeção após despesas e fingerprints SHA-256 auditáveis.
 *
 * Etapa 2 (`confirmPeriodClosing`): exige revisão vigente e atestações obrigatórias/opcionais,
 * gera `idempotencyKey` uma única vez, delega ao controlador com marcador opaco verificado antes do
 * envio e, sob conflito (`closing_evidence_stale`), descarta a revisão antiga e exige leitura da
 * evidência nova antes de liberar qualquer nova confirmação.
 */
import { useEffect, useId, useRef, useState } from 'react'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  type AnalyticsService,
  type PeriodClosingReview,
  type PeriodClosingService,
} from '../../analytics'
import { formatBrlCents, formatIsoDatePtBr, formatTimestampPtBr } from '../../domain/acquisitions'
import { FIELD, FIELD_LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from '../finance/financeStyles'
import { RefreshIcon } from '../Icons'
import {
  CLOSING_BLOCKING_REASON_LABELS,
  describeInvalidationReason,
  monthLabel,
  monthLabelLong,
  shortFingerprint,
  type MonthRow,
} from './analyticsModel'
import { Notice, Stat } from './analyticsUi'
import { SMALL_TEXT } from './analyticsStyles'
import { MonthClosingChecklist, type OpenClosingChecklistTarget } from './MonthClosingChecklist'
import {
  generatePeriodClosingIdempotencyKey,
  type PendingPeriodClosingController,
  type PendingPeriodClosingSnapshot,
} from './pendingPeriodClosingController'

export interface PeriodClosingFlowProps {
  readonly companyId: string
  readonly row: MonthRow
  readonly service: AnalyticsService &
    Pick<PeriodClosingService, 'reviewPeriodClosing' | 'confirmPeriodClosing'>
  readonly controller: PendingPeriodClosingController
  readonly pendingSnapshot: PendingPeriodClosingSnapshot
  readonly onSessionExpired: () => void
  readonly onClose: () => void
  readonly onOpenChecklistTarget?: OpenClosingChecklistTarget
}

interface ReviewLoadResult {
  readonly requestKey: string
  readonly review: PeriodClosingReview | null
  readonly error: string | null
}

interface AttestationDraft {
  readonly requestKey: string
  readonly zeroActivityVerified: boolean
  readonly generalExpensesCoverageAttested: boolean
  readonly checklistAcknowledged: boolean
  readonly validationError: string | null
}

const MAX_NOTE_LENGTH = 1000
const MAX_JUSTIFICATION_LENGTH = 300

export function PeriodClosingFlow({
  companyId,
  row,
  service,
  controller,
  pendingSnapshot,
  onSessionExpired,
  onClose,
  onOpenChecklistTarget,
}: PeriodClosingFlowProps) {
  const ids = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [seenResolutionId, setSeenResolutionId] = useState<number | null>(
    () => pendingSnapshot.resolution?.id ?? null,
  )
  const [conflictNotice, setConflictNotice] = useState<string | null>(null)
  const [successResolutionId, setSuccessResolutionId] = useState<number | null>(null)
  const closedForResolutionRef = useRef<number | null>(null)

  const [reviewNonce, setReviewNonce] = useState(0)
  const [load, setLoad] = useState<ReviewLoadResult | null>(null)
  const draftKey = `${companyId}:${row.source}:${row.key}`
  const [note, setNote] = useState(() => readClosingDraft(draftKey).note)
  const [attestationDraft, setAttestationDraft] = useState<AttestationDraft>({
    requestKey: '',
    zeroActivityVerified: false,
    generalExpensesCoverageAttested: false,
    checklistAcknowledged: false,
    validationError: null,
  })

  // Detecta nova resolução do controlador (sucesso ou conflito/abandono) sem disparar re-fetch ao fechar o banner.
  if (pendingSnapshot.resolution && pendingSnapshot.resolution.id !== seenResolutionId) {
    const nextResolution = pendingSnapshot.resolution
    setSeenResolutionId(nextResolution.id)
    if (nextResolution.competenceKey === row.key && nextResolution.source === row.source) {
      if (nextResolution.tone === 'success' && nextResolution.receipt) {
        setSuccessResolutionId(nextResolution.id)
      } else if (nextResolution.requiresFreshReview) {
        setConflictNotice(nextResolution.message)
        setReviewNonce((previous) => previous + 1)
      }
    }
  }

  const requestKey = `${companyId}|${row.source}|${row.key}|${reviewNonce}`

  useEffect(() => {
    headingRef.current?.focus()
    saveClosingDraft(draftKey, { open: true })
  }, [draftKey])

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const res = await service.reviewPeriodClosing(companyId, {
          source: row.source,
          competenceYear: row.competenceYear,
          competenceMonth: row.competenceMonth,
        })
        if (!active) return
        if (!res.ok) {
          if (res.code === 'session_expired') {
            onSessionExpired()
            return
          }
          setLoad({ requestKey, review: null, error: res.message })
          return
        }
        setLoad({ requestKey, review: res.data, error: null })
      } catch {
        if (!active) return
        setLoad({
          requestKey,
          review: null,
          error: 'Não foi possível consultar a evidência de fechamento no servidor.',
        })
      }
    })()
    return () => {
      active = false
    }
  }, [
    companyId,
    onSessionExpired,
    requestKey,
    row.competenceMonth,
    row.competenceYear,
    row.source,
    service,
  ])

  useEffect(() => {
    if (
      successResolutionId !== null &&
      closedForResolutionRef.current !== successResolutionId
    ) {
      closedForResolutionRef.current = successResolutionId
      onClose()
      removeClosingDraft(draftKey)
    }
  }, [draftKey, onClose, successResolutionId])

  const loading = load === null || load.requestKey !== requestKey
  const review = loading ? null : load.review
  const loadError = loading ? null : load.error
  const needsJustification = review?.checklist?.items.some(item => item.status === 'attention') ?? false
  const noteLimit = needsJustification ? MAX_JUSTIFICATION_LENGTH : MAX_NOTE_LENGTH

  // Sempre que a evidência é relida (inclusive após conflito), as atestações voltam desmarcadas.
  const zeroActivityVerified =
    attestationDraft.requestKey === requestKey ? attestationDraft.zeroActivityVerified : false
  const generalExpensesCoverageAttested =
    attestationDraft.requestKey === requestKey
      ? attestationDraft.generalExpensesCoverageAttested
      : false
  const validationError =
    attestationDraft.requestKey === requestKey ? attestationDraft.validationError : null
  const checklistAcknowledged =
    attestationDraft.requestKey === requestKey && attestationDraft.checklistAcknowledged

  function patchAttestation(patch: Partial<Omit<AttestationDraft, 'requestKey'>>) {
    setAttestationDraft((previous) => {
      const base =
        previous.requestKey === requestKey
          ? previous
          : {
              requestKey,
              zeroActivityVerified: false,
              generalExpensesCoverageAttested: false,
              checklistAcknowledged: false,
              validationError: null,
            }
      return { ...base, ...patch }
    })
  }

  const hasPendingMarker = pendingSnapshot.marker !== null
  const pendingBusy = pendingSnapshot.activity !== 'idle'

  // Sem a lista conferida não há fechamento por esta tela.
  const checklist = review?.checklist
  const canConfirm = Boolean(review?.canClose && checklist && !checklist.blocked)

  function handleConfirm() {
    if (loading || !review || !checklist || !canConfirm || hasPendingMarker || pendingBusy) {
      return
    }
    if (review.requiresZeroActivityAttestation && !zeroActivityVerified) {
      patchAttestation({
        validationError:
          'Confirme expressamente que não houve vendas nem atividade neste mês de referência antes de fechar.',
      })
      return
    }
    const trimmedNote = note.trim()
    if (needsJustification && (!checklistAcknowledged || !trimmedNote)) {
      return
    }
    if (trimmedNote.length > noteLimit) {
      patchAttestation({
        validationError: `Use até ${noteLimit} caracteres.`,
      })
      return
    }
    patchAttestation({ validationError: null })
    const idempotencyKey = generatePeriodClosingIdempotencyKey()
    void controller.submit({
      input: {
        companyId,
        idempotencyKey,
        source: review.source,
        competenceYear: review.competenceYear,
        competenceMonth: review.competenceMonth,
        expectedEvidenceFingerprint: review.evidence.evidenceFingerprint,
        zeroActivityVerified: review.requiresZeroActivityAttestation ? zeroActivityVerified : false,
        generalExpensesCoverageAttested: review.canAttestGeneralExpensesCoverage
          ? generalExpensesCoverageAttested
          : false,
        note: trimmedNote.length > 0 ? trimmedNote : null,
        checklistFingerprint: checklist.fingerprint,
        checklistAcknowledged,
      },
      competenceKey: review.competenceKey,
      competenceLabel: monthLabelLong(review.competenceKey),
      sourceLabel: ANALYTICS_DATA_SOURCE_LABELS[review.source],
    })
  }

  const confirmDisabled =
    loading ||
    !review ||
    !canConfirm ||
    hasPendingMarker ||
    pendingBusy ||
    (needsJustification && (!checklistAcknowledged || !note.trim())) ||
    (review.requiresZeroActivityAttestation && !zeroActivityVerified)

  return (
    <section
      aria-labelledby={`${ids}-title`}
      aria-busy={loading || pendingBusy}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !pendingBusy) {
          onClose()
        }
      }}
      className="flex min-w-0 flex-col gap-4 rounded-2xl border border-[var(--hm-action-soft-border)] bg-[var(--hm-surface-subtle)] p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3
            id={`${ids}-title`}
            ref={headingRef}
            tabIndex={-1}
            className="text-xl leading-tight font-semibold text-[var(--hm-text)]"
          >
            Conferência de fechamento · {row.longLabel}
          </h3>
          {review?.checklist ? null : <p className={SMALL_TEXT}>
            Fonte: {ANALYTICS_DATA_SOURCE_LABELS[row.source]} · Etapa 1: confira a evidência viva do
            servidor. Etapa 2: confirme o fechamento imutável.
          </p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={pendingBusy}
          className={`${SECONDARY_BUTTON} min-h-12`}
        >
          Fechar conferência
        </button>
      </div>

      {conflictNotice ? (
        <Notice tone="attention" role="alert">
          {conflictNotice}
        </Notice>
      ) : null}

      {hasPendingMarker ? (
        <Notice tone="attention" role="status">
          Existe uma tentativa de fechamento pendente de confirmação nesta empresa. Resolva ou
          abandone a tentativa pendente acima antes de confirmar outro fechamento.
        </Notice>
      ) : null}

      {loading ? (
        <p role="status" className="text-sm font-semibold text-[var(--hm-text-secondary)]">
          Conferindo evidências do mês de referência no servidor…
        </p>
      ) : null}

      {loadError || (review && !review.checklist) ? (
        <div role="alert" className="hm-surface flex flex-col items-start gap-3 rounded-xl p-4">
          <p className="text-sm font-semibold text-[var(--hm-text)]">
            Não foi possível conferir o mês agora
          </p>
          {loadError && <p className="text-sm break-words text-[var(--hm-text-secondary)]">{loadError}</p>}
          <p className={SMALL_TEXT}>
            Sem leitura válida da evidência vigente, a confirmação permanece bloqueada.
          </p>
          <button
            type="button"
            onClick={() => setReviewNonce((previous) => previous + 1)}
            className={`${SECONDARY_BUTTON} min-h-12`}
          >
            <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Ler evidência atualizada</span>
          </button>
        </div>
      ) : null}

      {!loading && review ? (
        <div className="flex min-w-0 flex-col gap-4">
          {review.checklist && (
            <MonthClosingChecklist items={review.checklist.items} month={review.competenceKey}
              onOpenTarget={onOpenChecklistTarget} />
          )}
          <details open={review.checklist ? undefined : true} className="min-w-0">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">
              Detalhes do fechamento
            </summary>
            <div className="flex min-w-0 flex-col gap-4">
              <div className="hm-surface flex flex-col gap-1.5 rounded-xl p-3.5">
                <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                  Referência temporal no servidor
                </p>
                <p className="text-sm break-words text-[var(--hm-text)] tabular-nums">
                  Data de negócio: <strong>{formatIsoDatePtBr(review.businessDate)}</strong> (fuso{' '}
                  <span className="font-mono text-xs">{review.timezone}</span>) · mês em curso:{' '}
                  <strong>{monthLabel(review.currentCompetenceKey)}</strong>
                </p>
                <p className={SMALL_TEXT}>
                  {review.isPastMonth
                    ? 'O mês já terminou no fuso horário da empresa.'
                    : 'O fechamento só fica disponível depois que o mês termina no fuso horário da empresa.'}
                </p>
              </div>

              {review.latestClosing ? (
                <div className="hm-surface flex flex-col gap-1 rounded-xl p-3.5">
                  <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                    Último fechamento registrado (#{review.latestClosing.closingSequence ?? 1} ·{' '}
                    {review.closingHistoryCount} registro(s) no histórico)
                  </p>
                  <p className="text-sm break-words text-[var(--hm-text)]">
                    {review.latestClosing.validationStatus === 'invalidated_by_retroactive_change'
                      ? 'Invalidado por alteração retroativa.'
                      : 'Válido.'}{' '}
                    {review.latestClosing.lastClosedAt
                      ? `Registrado em ${formatTimestampPtBr(review.latestClosing.lastClosedAt)}.`
                      : ''}
                  </p>
                  {review.latestClosing.invalidationReasons &&
                  review.latestClosing.invalidationReasons.length > 0 ? (
                    <ul className="list-disc pl-5 text-xs text-[var(--hm-text-secondary)]">
                      {review.latestClosing.invalidationReasons.map((reason) => (
                        <li key={reason}>{describeInvalidationReason(reason, review.source)}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-3">
                <Stat
                  label="Fatos de atividade"
                  note={
                    review.emptyActivitySetVerified
                      ? 'Conjunto vazio verificado: exige confirmação expressa de zero.'
                      : 'Vendas, ajustes, recuperações ou descartes no mês de referência.'
                  }
                >
                  {review.evidence.activityFactCount}
                </Stat>

                <Stat
                  label="Fatos com custo incompleto"
                  note={
                    review.hasIncompleteCost
                      ? 'Com custo incompleto, o mês fecha mas permanece fora do recorde fechado.'
                      : 'Cobertura de custo completa para este mês de referência.'
                  }
                >
                  <span
                    className={
                      review.evidence.incompleteCostFactCount > 0 ? 'text-[var(--hm-attention)]' : ''
                    }
                  >
                    {review.evidence.incompleteCostFactCount}
                  </span>
                </Stat>

                <Stat
                  label="Resultado das peças vendidas"
                  note={
                    review.evidence.realizedProfitCents !== null
                      ? 'Antes de despesas gerais (base do recorde fechado).'
                      : review.hasIncompleteCost
                        ? `Resultado parcial conhecido: ${formatBrlCents(review.evidence.knownManagerialResultCents)}.`
                        : review.emptyActivitySetVerified
                          ? 'Sem vendas registradas; zero só vale após atestação expressa.'
                          : 'Indisponível para este mês de referência.'
                  }
                >
                  {review.evidence.realizedProfitCents !== null ? (
                    <span
                      className={
                        review.evidence.realizedProfitCents < 0n ? 'hm-bi-loss-text' : undefined
                      }
                    >
                      {formatBrlCents(review.evidence.realizedProfitCents)}
                    </span>
                  ) : (
                    <span className="font-normal text-[var(--hm-text-secondary)] italic">
                      Indisponível
                    </span>
                  )}
                </Stat>

                <Stat
                  label={
                    review.source === 'legacy'
                      ? 'Despesas históricas no mês'
                      : 'Despesas gerais no mês'
                  }
                  note={`${review.evidence.generalExpensesCount} lançamento(s) confirmado(s) no mês de referência.`}
                >
                  {formatBrlCents(review.evidence.generalExpensesTotalCents)}
                </Stat>

                {openingLines(parseOpeningEffects(review.evidence.snapshotSummary.openingEffects)).map(line => (
                  <Stat key={line.key} label={line.label}>{formatBrlCents(line.amount)}</Stat>
                ))}
                {review.source === 'operational' ? (
                  <Stat
                    label="Projeção após despesas gerais"
                    note={
                      review.wouldComputeResultAfterGeneralExpensesIfAttested
                        ? 'Calculado no cartão separado somente se você atestar a cobertura das despesas gerais.'
                        : 'Indisponível enquanto houver custo incompleto no mês de referência.'
                    }
                  >
                    {review.wouldComputeResultAfterGeneralExpensesIfAttested &&
                    review.evidence.projectedResultAfterGeneralExpensesCents !== null ? (
                      <span
                        className={
                          review.evidence.projectedResultAfterGeneralExpensesCents < 0n
                            ? 'hm-bi-loss-text'
                            : undefined
                        }
                      >
                        {formatBrlCents(review.evidence.projectedResultAfterGeneralExpensesCents)}
                      </span>
                    ) : (
                      <span className="font-normal text-[var(--hm-text-secondary)] italic">
                        Indisponível
                      </span>
                    )}
                  </Stat>
                ) : null}

                <Stat
                  label="Elegibilidade ao recorde"
                  note="O recorde sempre compara apenas resultado das peças vendidas antes de despesas gerais."
                >
                  {review.wouldBeRecordEligibleAfterClose ? 'Elegível após fechar' : 'Fora do recorde'}
                </Stat>
              </dl>

              {review.source === 'legacy' ? (
                <Notice tone="action" role="note">
                  O fechamento registra o mês de referência e a cobertura histórica. O Painel deduz as despesas gerais no resultado consolidado.
                </Notice>
              ) : null}

              <div className="hm-surface flex flex-col gap-1.5 rounded-xl p-3.5">
                <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">
                  Resumo auditável de fingerprints (SHA-256)
                </p>
                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                  <div className="min-w-0">
                    <dt className="text-[var(--hm-text-secondary)]">Evidência combinada</dt>
                    <dd
                      className="font-mono font-semibold break-all text-[var(--hm-text)]"
                      title={review.evidence.evidenceFingerprint}
                    >
                      {shortFingerprint(review.evidence.evidenceFingerprint)}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[var(--hm-text-secondary)]">Atividade</dt>
                    <dd
                      className="font-mono break-all text-[var(--hm-text)]"
                      title={review.evidence.activityFingerprint}
                    >
                      {shortFingerprint(review.evidence.activityFingerprint)}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[var(--hm-text-secondary)]">Despesas</dt>
                    <dd
                      className="font-mono break-all text-[var(--hm-text)]"
                      title={review.evidence.generalExpensesFingerprint}
                    >
                      {shortFingerprint(review.evidence.generalExpensesFingerprint)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          </details>

          {review.blockingReasons.length > 0 && (
            <div className="flex flex-col gap-2">
              {review.blockingReasons.map((reason) => (
                <Notice key={reason} tone="attention" role="alert">
                  {CLOSING_BLOCKING_REASON_LABELS[reason]}
                </Notice>
              ))}
            </div>
          )}

          {canConfirm ? (
            <div className="hm-surface flex min-w-0 flex-col gap-3 rounded-xl p-4">
              <p className="text-sm font-bold text-[var(--hm-text)]">
                Etapa 2 · Atestações e confirmação
              </p>

              {review.requiresZeroActivityAttestation ? (
                <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-[var(--hm-attention-border)] bg-[var(--hm-attention-soft)] p-3 text-sm text-[var(--hm-text)]">
                  <input
                    type="checkbox"
                    checked={zeroActivityVerified}
                    disabled={pendingBusy || hasPendingMarker}
                    onChange={(event) =>
                      patchAttestation({
                        zeroActivityVerified: event.target.checked,
                        validationError: null,
                      })
                    }
                    className="mt-0.5 h-5 w-5 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block font-semibold">
                      Confirmo expressamente que não houve vendas nem atividade neste mês de referência
                      (zero verificado)
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--hm-text-secondary)]">
                      Obrigatório para fechar um mês vazio sem tratar dados faltantes como zero por
                      omissão.
                    </span>
                  </span>
                </label>
              ) : null}

              {review.canAttestGeneralExpensesCoverage ? (
                <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-[var(--hm-border)] bg-[var(--hm-surface-subtle)] p-3 text-sm text-[var(--hm-text)]">
                  <input
                    type="checkbox"
                    checked={generalExpensesCoverageAttested}
                    disabled={pendingBusy || hasPendingMarker}
                    onChange={(event) =>
                      patchAttestation({
                        generalExpensesCoverageAttested: event.target.checked,
                      })
                    }
                    className="mt-0.5 h-5 w-5 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block font-semibold">
                      Atesto a cobertura das despesas gerais confirmadas deste mês de referência
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--hm-text-secondary)]">
                      Opcional. Habilita o cartão separado “Resultado após despesas gerais” sem
                      alterar o resultado das peças vendidas nem o recorde fechado.
                    </span>
                  </span>
                </label>
              ) : null}

              {needsJustification && (
                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold">
                  <input type="checkbox" className="h-5 w-5 shrink-0"
                    checked={checklistAcknowledged} disabled={pendingBusy || hasPendingMarker}
                    onChange={event => patchAttestation({ checklistAcknowledged: event.target.checked })} />
                  Conferi e quero fechar assim
                </label>
              )}
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={`${ids}-note`} className={FIELD_LABEL}>
                  {needsJustification ? 'Justificativa do fechamento (obrigatória)' : 'Observação do fechamento (opcional)'}
                </label>
                <textarea
                  id={`${ids}-note`}
                  rows={2}
                  required={needsJustification}
                  maxLength={noteLimit}
                  value={note}
                  disabled={pendingBusy || hasPendingMarker}
                  onChange={(event) => {
                    setNote(event.target.value)
                    saveClosingDraft(draftKey, { note: event.target.value })
                    patchAttestation({ validationError: null })
                  }}
                  placeholder={needsJustification ? 'Conte por que decidiu fechar assim' : undefined}
                  className={FIELD}
                />
                <span className={SMALL_TEXT}>
                  {note.trim().length}/{noteLimit} caracteres.
                </span>
              </div>

              {validationError ? (
                <p role="alert" className="hm-badge-attention rounded-xl p-3 text-sm">
                  {validationError}
                </p>
              ) : null}

              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <button
                  type="button"
                  onClick={handleConfirm}
                  disabled={confirmDisabled}
                  className={`${PRIMARY_BUTTON} min-h-12 w-full sm:w-auto`}
                >
                  {pendingBusy ? 'Confirmando fechamento…' : 'Confirmar fechamento'}
                </button>
                <button
                  type="button"
                  onClick={() => setReviewNonce((previous) => previous + 1)}
                  disabled={pendingBusy}
                  className={`${SECONDARY_BUTTON} min-h-12 w-full sm:w-auto`}
                >
                  <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Atualizar evidência</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={pendingBusy}
                  className={`${SECONDARY_BUTTON} min-h-12 w-full sm:w-auto`}
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : review.checklist ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <button
                type="button"
                disabled
                className={`${PRIMARY_BUTTON} min-h-12 w-full sm:w-auto`}
              >
                Confirmar fechamento
              </button>
              <button
                type="button"
                onClick={() => setReviewNonce((previous) => previous + 1)}
                disabled={pendingBusy}
                className={`${SECONDARY_BUTTON} min-h-12 w-full sm:w-auto`}
              >
                <RefreshIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Atualizar evidência</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
