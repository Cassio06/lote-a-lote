import { useId, useMemo } from 'react'
import { isOverlapPairCostUnknown } from '../../migration'
import type {
  OpeningFieldValidationError,
  OpeningOverlapDecisionKind,
  OpeningOverlapPairEvaluation,
  OpeningOverlapSummary,
  OpeningStraddlingMonth,
} from '../../migration'
import { FIELD, FIELD_LABEL } from '../finance/financeStyles'
import {
  COVERAGE_LABELS,
  COVERAGE_TONES,
  CUTOFF_POSITION_LABELS,
  LEGACY_OVERLAP_STATUS_LABELS,
  OVERLAP_PAIR_STATE_LABELS,
  domId,
  formatCount,
  shortId,
} from './openingLabels'
import {
  straddlingKey,
  type OpeningDraft,
  type OverlapDecisionDraft,
  type StraddlingDecisionDraft,
} from './openingModel'
import { Fieldset, OpeningMessages, RadioOption } from './openingUi'
import { Badge, CheckField } from './reviewUi'

const DECISION_OPTIONS: readonly { readonly value: OpeningOverlapDecisionKind; readonly label: string }[] = [
  { value: 'link_same_fact', label: 'É o mesmo fato (vincular 1:1)' },
  { value: 'distinct_occurrences', label: 'São ocorrências distintas' },
  { value: 'keep_unreconciled', label: 'Manter sem conciliação' },
]

interface OpeningOverlapPanelProps {
  readonly draft: OpeningDraft
  readonly summary: OpeningOverlapSummary | null
  readonly errors: readonly OpeningFieldValidationError[]
  readonly stale: boolean
  readonly hasReview: boolean
  readonly onDecision: (pairKey: string, decision: OverlapDecisionDraft | null) => void
  readonly onAck: (legacyRecordId: string, pairKeys: readonly string[] | null) => void
}

/**
 * Sobreposição entre venda legada e venda operacional (CA-43). O contrato só sugere pares;
 * a decisão é do usuário, por par, depois de conferir todos os pares exibidos da mesma linha.
 * Busca parcial ou não feita nunca autoriza "ocorrências distintas".
 */
export function OpeningOverlapPanel({ draft, summary, errors, stale, hasReview, onDecision, onAck }: OpeningOverlapPanelProps) {
  const uid = useId()
  const groups = useMemo(() => {
    const map = new Map<string, OpeningOverlapPairEvaluation[]>()
    for (const item of summary?.candidatePairs ?? []) {
      map.set(item.pair.legacyRecordId, [...(map.get(item.pair.legacyRecordId) ?? []), item])
    }
    return map
  }, [summary])

  if (!hasReview || !summary) {
    return (
      <p role="status" className="hm-surface-subtle rounded-xl p-3 text-xs text-[var(--hm-text-secondary)]">
        Os pares candidatos aparecem depois da conferência. Sem conferir, ausência de par não prova nada.
      </p>
    )
  }

  const without = summary.legacyWithoutCandidates
  const incompleteReviews = summary.legacyReviews.filter(
    (review) => review.status === 'candidates_truncated' || review.coverage !== 'complete',
  ).length
  const incomplete = incompleteReviews + without.notReviewedCount
  const nothingToCompare = summary.legacyReviews.length === 0 && without.verifiedCount === 0 && without.notReviewedCount === 0

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {nothingToCompare ? (
        <p role="status" className="text-xs text-[var(--hm-text-secondary)]">
          Nenhuma venda legada confirmada para comparar.
        </p>
      ) : (
        <p role="status" className="text-xs leading-relaxed text-[var(--hm-text-secondary)]">
          Vendas legadas sem candidatos: <strong>{without.verifiedCount}</strong> verificada(s) com busca completa ·{' '}
          <strong>{without.notReviewedCount}</strong> sem busca verificável. Ausência de par só vale com busca completa.
        </p>
      )}
      {summary.legacyReviews.length > 0 ? (
        <ul aria-label="Cobertura da busca por linha legada" className="flex min-w-0 flex-col gap-1.5">
          {summary.legacyReviews.map((review) => (
            <li key={review.legacyRecordId} className="hm-surface-subtle flex min-w-0 flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[11px]">
              <span className="font-semibold text-[var(--hm-text)]">
                Venda legada <span className="font-mono">{shortId(review.legacyRecordId)}</span>
              </span>
              <Badge tone={COVERAGE_TONES[review.coverage]}>{COVERAGE_LABELS[review.coverage]}</Badge>
              <Badge tone="neutral">{CUTOFF_POSITION_LABELS[review.position]}</Badge>
              <span className="min-w-0 text-[var(--hm-text-secondary)]">
                {LEGACY_OVERLAP_STATUS_LABELS[review.status]} · {formatCount(review.totalCandidateCount, review.countKind)}{' '}
                candidato(s)
                {review.totalCandidateCount > review.shownCandidateCount || review.countKind === 'lower_bound'
                  ? `, ${review.shownCandidateCount} exibido(s)`
                  : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {incomplete > 0 ? (
        <p role="status" className="hm-badge-attention rounded-xl p-3 text-xs leading-relaxed">
          {incomplete} venda(s) legada(s) têm busca parcial ou não feita. Elas ficam fora da prévia de abertura e não aceitam “ocorrências
          distintas”: mantenha sem conciliação ou vincule conferindo os pares exibidos.
        </p>
      ) : null}

      {[...groups.entries()].map(([legacyId, pairs]) => {
        const review = summary.legacyReviews.find((item) => item.legacyRecordId === legacyId)
        const coverage = review?.coverage ?? 'not_reviewed'
        const complete = coverage === 'complete'
        const allKeys = pairs.map((item) => item.pair.pairKey)
        const ack = draft.overlapAcks[legacyId] ?? []
        const acknowledged = allKeys.length === ack.length && allKeys.every((key) => ack.includes(key))
        const base = domId(`${uid}-g`, legacyId)
        return (
          <Fieldset key={legacyId} legend={`Venda legada ${shortId(legacyId)} · ${pairs.length} par(es) candidato(s)`}>
            <CheckField
              id={`${base}-ack`}
              checked={acknowledged}
              onChange={(checked) => onAck(legacyId, checked ? allKeys : null)}
              hint="A decisão vale só depois de conferir todos os pares exibidos desta linha. Mudar os candidatos desfaz a decisão."
            >
              Conferi os {pairs.length} par(es) desta linha
            </CheckField>
            <ul className="flex min-w-0 flex-col gap-3">
              {pairs.map(({ pair, state }) => {
                const decision = draft.overlapDecisions[pair.pairKey]
                const pairBase = domId(`${base}-p`, pair.pairKey)
                const costUnknown = isOverlapPairCostUnknown(pair)
                const pairErrors = errors.filter((error) => error.subjectKind === 'overlap' && error.subjectId === pair.pairKey)
                return (
                  <li key={pair.pairKey} className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--hm-border)] p-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-[var(--hm-text)]">
                        Venda operacional <span className="font-mono">{shortId(pair.operationalSaleId)}</span>
                      </span>
                      <Badge tone={pair.valuesDiverge ? 'attention' : 'neutral'}>
                        {costUnknown ? 'Custo não informado' : pair.valuesDiverge ? 'Valores diferentes' : 'Valores iguais'}
                      </Badge>
                      {!stale && decision ? <Badge tone="action">{OVERLAP_PAIR_STATE_LABELS[state]}</Badge> : null}
                    </div>
                    <table className="w-full min-w-0 table-fixed text-left text-[11px]">
                      <caption className="sr-only">Comparação entre a venda legada e a operacional</caption>
                      <thead>
                        <tr className="text-[var(--hm-text-muted)]">
                          <th scope="col" className="w-1/3 py-1 pr-2 font-semibold">Campo</th>
                          <th scope="col" className="w-1/3 py-1 pr-2 font-semibold">Legada</th>
                          <th scope="col" className="w-1/3 py-1 font-semibold">Operacional</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pair.fieldComparisons.map((row) => (
                          <tr key={row.field} className={row.comparison === 'different' ? 'font-semibold text-[var(--hm-attention)]' : 'text-[var(--hm-text-secondary)]'}>
                            <th scope="row" className="break-words py-1 pr-2 font-semibold">
                              {row.label}
                              {row.comparison === 'different' ? ' (difere)' : ''}
                            </th>
                            <td className="break-words py-1 pr-2">{row.existingDisplay}</td>
                            <td className="break-words py-1">{row.incomingDisplay}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <fieldset className="flex min-w-0 flex-col gap-0.5" disabled={!acknowledged}>
                      <legend className="text-xs font-semibold text-[var(--hm-text)]">Decisão sobre este par</legend>
                      {DECISION_OPTIONS.map((option) => {
                        const blocked = option.value === 'distinct_occurrences' && !complete
                        return (
                          <RadioOption
                            key={option.value}
                            name={`${pairBase}-decision`}
                            id={`${pairBase}-${option.value}`}
                            value={option.value}
                            disabled={blocked || !acknowledged}
                            checked={decision?.decision === option.value}
                            onChange={() => onDecision(pair.pairKey, { decision: option.value, note: decision?.note ?? '' })}
                          >
                            {option.label}
                            {blocked ? ' (indisponível: busca incompleta)' : ''}
                          </RadioOption>
                        )
                      })}
                    </fieldset>
                    {!acknowledged ? (
                      <p className="text-[11px] text-[var(--hm-text-muted)]">Confira os pares da linha para decidir.</p>
                    ) : null}
                    {costUnknown && decision?.decision !== 'link_same_fact' ? (
                      <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
                        Custo não informado em um dos lados: vincular este par bloqueia o mês no consolidado.
                      </p>
                    ) : null}
                    {pair.valuesDiverge && decision?.decision === 'link_same_fact' ? (
                      <p className="text-[11px] leading-snug text-[var(--hm-attention)]">
                        {costUnknown
                          ? 'Vinculado com custo não informado em um dos lados: o mês fica bloqueado no consolidado até o custo ser conhecido nos dois.'
                          : 'Vinculado com valores diferentes: o mês fica bloqueado no consolidado.'}
                      </p>
                    ) : null}
                    <div className="flex min-w-0 flex-col gap-1">
                      <label htmlFor={`${pairBase}-note`} className={FIELD_LABEL}>
                        Observação (opcional)
                      </label>
                      <input
                        id={`${pairBase}-note`}
                        value={decision?.note ?? ''}
                        autoComplete="off"
                        disabled={!decision}
                        onChange={(event) =>
                          decision ? onDecision(pair.pairKey, { ...decision, note: event.target.value }) : undefined
                        }
                        className={FIELD}
                      />
                    </div>
                    <OpeningMessages errors={pairErrors} stale={stale} />
                  </li>
                )
              })}
            </ul>
          </Fieldset>
        )
      })}
    </div>
  )
}

interface OpeningStraddlingPanelProps {
  readonly draft: OpeningDraft
  readonly months: readonly OpeningStraddlingMonth[] | null
  readonly errors: readonly OpeningFieldValidationError[]
  readonly stale: boolean
  readonly hasReview: boolean
  readonly onDecision: (monthKey: string, decision: StraddlingDecisionDraft | null) => void
}

/**
 * Mês legado atravessado pelo corte (CA-29). A decisão só registra a atestação do usuário:
 * não divide valores, não deduz de que lado do corte cada venda ficou e preserva a conferência original.
 */
export function OpeningStraddlingPanel({ draft, months, errors, stale, hasReview, onDecision }: OpeningStraddlingPanelProps) {
  const uid = useId()
  if (!hasReview || !months) {
    return (
      <p role="status" className="hm-surface-subtle rounded-xl p-3 text-xs text-[var(--hm-text-secondary)]">
        Os meses atravessados pelo corte aparecem depois da conferência.
      </p>
    )
  }
  if (months.length === 0) {
    return (
      <p role="status" className="text-xs text-[var(--hm-text-secondary)]">
        Nenhum mês legado é atravessado pela data de referência.
      </p>
    )
  }
  return (
    <ul aria-label="Meses atravessados pelo corte" className="flex min-w-0 flex-col gap-3">
      {months.map((month) => {
        const key = straddlingKey(month.competenceYear, month.competenceMonth)
        const decision = draft.straddlingDecisions[key]
        const base = domId(`${uid}-m`, key)
        const monthErrors = errors.filter((error) => error.subjectKind === 'straddling_month' && error.subjectId === key)
        const note = decision?.note ?? ''
        return (
          <li key={key}>
            <Fieldset legend={`Mês ${String(month.competenceMonth).padStart(2, '0')}/${month.competenceYear} · ${month.legacyRecordCount} registro(s)`}>
              <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
                Registros sem dia pertencem ao histórico. O Painel soma a operação posterior ao corte se não houver conflitos.
              </p>
              {month.legacyRecordIdsTruncated ? (
                <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
                  São {month.legacyRecordCount} registros no mês (contagem exata). A lista mostra só {month.legacyRecordIds.length}.
                </p>
              ) : null}
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge tone={month.status === 'explicitly_reconciled' ? 'gain' : 'attention'}>
                  {month.status === 'explicitly_reconciled' ? 'Conciliação registrada' : 'Pendente'}
                </Badge>
                <Badge tone="neutral">Mês de transição</Badge>
              </div>
              <RadioOption
                name={`${base}-kind`}
                id={`${base}-pending`}
                value="keep_pending"
                checked={(decision?.kind ?? 'keep_pending') === 'keep_pending'}
                onChange={() => onDecision(key, { kind: 'keep_pending', userConfirmed: false, note })}
              >
                Manter pendente
              </RadioOption>
              <RadioOption
                name={`${base}-kind`}
                id={`${base}-explicit`}
                value="explicit_reconciliation"
                checked={decision?.kind === 'explicit_reconciliation'}
                onChange={() => onDecision(key, { kind: 'explicit_reconciliation', userConfirmed: false, note })}
              >
                Registrar conciliação explícita
              </RadioOption>
              {decision?.kind === 'explicit_reconciliation' ? (
                <div className="flex min-w-0 flex-col gap-2 pl-7">
                  <div className="flex min-w-0 flex-col gap-1">
                    <label htmlFor={`${base}-note`} className={FIELD_LABEL}>
                      Justificativa da conciliação
                    </label>
                    <textarea
                      id={`${base}-note`}
                      rows={2}
                      value={decision.note}
                      onChange={(event) => onDecision(key, { ...decision, note: event.target.value })}
                      className={`${FIELD} min-h-20`}
                    />
                  </div>
                  <CheckField
                    id={`${base}-confirm`}
                    checked={decision.userConfirmed}
                    onChange={(checked) => onDecision(key, { ...decision, userConfirmed: checked })}
                  >
                    Atesto que conferi este mês
                  </CheckField>
                  {decision.note.trim() === '' || !decision.userConfirmed ? (
                    <p className="text-[11px] text-[var(--hm-attention)]">Informe a justificativa e marque a atestação.</p>
                  ) : null}
                </div>
              ) : null}
              <OpeningMessages errors={monthErrors} stale={stale} />
            </Fieldset>
          </li>
        )
      })}
    </ul>
  )
}
