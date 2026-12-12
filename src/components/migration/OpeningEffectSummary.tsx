import { formatBrlCents } from '../../domain/acquisitions'
import {
  OPENING_PENDING_DECISIONS,
  type OpeningConsolidatedPreview,
  type OpeningCostCoverage,
  type OpeningEffectSummary as EffectSummaryData,
  type OpeningFieldValidationError,
  type OpeningHistoryDigest,
  type OpeningPendingItem,
} from '../../migration'
import { CheckCircleIcon } from '../Icons'
import {
  BALANCE_NATURE_LABELS,
  COVERAGE_LABELS,
  DECISION_LABELS,
  NON_EFFECT_LABELS,
  PENDING_KIND_LABELS,
  statusLabel,
} from './openingLabels'
import { OpeningMessages } from './openingUi'
import { Stat } from './migrationUi'
import { Badge } from './reviewUi'

const COST_COVERAGE_LABELS: Readonly<Record<OpeningCostCoverage, string>> = {
  complete: 'Todos os custos conhecidos',
  partial: 'Parte dos custos é desconhecida',
  none: 'Nenhum custo conhecido',
}

function Section({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <h5 className="text-xs font-bold text-[var(--hm-text)]">{title}</h5>
      {children}
    </section>
  )
}

/** Estoque NOVO: só unidades a criar entram nestes números. Vínculos têm seção própria. */
function NewStock({ summary }: { readonly summary: EffectSummaryData['stock'] }) {
  return (
    <Section title="Estoque novo (unidades a criar)">
      <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Unidades a criar" value={summary.unitsToCreate} />
        <Stat label="Custo conhecido (soma)" value={formatBrlCents(summary.knownCostAggregateCents)} />
        <Stat
          label="Custo desconhecido"
          value={summary.costUnknownUnits}
          tone={summary.costUnknownUnits > 0 ? 'attention' : 'default'}
        />
        <Stat label="Custo zero confirmado" value={summary.costConfirmedZeroUnits} />
        <Stat label="Entrada com data exata" value={summary.entryDateExactUnits} />
        <Stat label="Só o mês de entrada" value={summary.entryDateMonthOnlyUnits} />
        <Stat
          label="Entrada desconhecida"
          value={summary.entryDateUnknownUnits}
          tone={summary.entryDateUnknownUnits > 0 ? 'attention' : 'default'}
        />
        <Stat label="Entram em idade e giro" value={summary.ageEligibleUnits} />
      </dl>
      <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
        {COST_COVERAGE_LABELS[summary.costCoverage]}. Disponíveis {summary.byStatus.available} · em avaliação{' '}
        {summary.byStatus.pending_inspection} · reservadas {summary.byStatus.reserved}. Mantidas em revisão{' '}
        {summary.unitsKeptInReview} · ignoradas {summary.unitsIgnored} · bloqueadas {summary.unitsBlocked} · já registradas{' '}
        {summary.unitsAlreadyExisting} · candidatas fora da seleção {summary.unselectedCandidateUnits}.
      </p>
    </Section>
  )
}

/** Vínculos: estado ATUAL das unidades já contabilizadas. Nada da planilha é aplicado nem somado. */
function LinkedStock({ summary }: { readonly summary: EffectSummaryData['linkedStock'] }) {
  return (
    <Section title="Unidades vinculadas (já no estoque)">
      <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
        O vínculo só registra a origem da abertura. Custo, situação e data da planilha não são aplicados e estas unidades não
        entram como estoque novo.
      </p>
      <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Unidades vinculadas" value={summary.linkedUnits} />
        <Stat label="Custo atual conhecido (soma)" value={formatBrlCents(summary.currentKnownCostAggregateCents)} />
        <Stat
          label="Custo atual desconhecido"
          value={summary.currentCostUnknownUnits}
          tone={summary.currentCostUnknownUnits > 0 ? 'attention' : 'default'}
        />
        <Stat label="Com data de entrada atual" value={summary.currentEntryDateKnownUnits} />
      </dl>
      <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
        {COST_COVERAGE_LABELS[summary.currentCostCoverage]}.{' '}
        {Object.entries(summary.byCurrentStatus)
          .map(([status, count]) => `${statusLabel(status)} ${count}`)
          .join(' · ')}
      </p>
      {summary.differences.length > 0 ? (
        <ul aria-label="Diferenças entre a planilha e o item vinculado" className="flex min-w-0 flex-col gap-1">
          {summary.differences.map((diff) => (
            <li key={`${diff.unitKey}-${diff.field}`} className="hm-badge-attention rounded-lg px-2 py-1 text-[11px] leading-snug break-words">
              <strong>{FIELD_NAMES[diff.field]}</strong> da unidade <span className="font-mono">{diff.itemId.slice(0, 8)}</span>:
              planilha “{diff.sheetDisplay}” · item atual “{diff.currentDisplay}”.
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  )
}

const FIELD_NAMES = { cost: 'Custo', condition: 'Condição', status: 'Situação', entryDate: 'Data de entrada' } as const

function Balances({ summary }: { readonly summary: EffectSummaryData['balances'] }) {
  return (
    <Section title="Saldos conferidos">
      <ul className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
        {summary.map((balance) => (
          <li key={balance.nature} className="hm-surface-subtle min-w-0 rounded-xl p-3 text-xs">
            <p className="text-[11px] text-[var(--hm-text-muted)]">{BALANCE_NATURE_LABELS[balance.nature]}</p>
            <p className="mt-0.5 break-words text-base font-bold tabular-nums text-[var(--hm-text)]">
              {balance.state === 'declared' || balance.state === 'confirmed_zero'
                ? formatBrlCents(balance.amountCents)
                : balance.state === 'unknown'
                  ? 'Desconhecido'
                  : 'Não informado'}
            </p>
            <p className="text-[11px] text-[var(--hm-text-secondary)]">
              {balance.state === 'declared'
                ? 'Valor informado'
                : balance.state === 'confirmed_zero'
                  ? 'Zero confirmado'
                  : 'Bloqueia a confirmação'}
            </p>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/**
 * Base dos valores operacionais e consolidados: leitura na entrega (valor cobrado e custo), antes de
 * devoluções e descontos pós-venda. Contagem ausente é cobertura não informada, nunca zero.
 */
export function DeliveryBasisNote({
  adjustments,
  compact = false,
}: {
  readonly adjustments: number | null | undefined
  /** Só o estado dos ajustes: a base já foi explicada logo acima. */
  readonly compact?: boolean
}) {
  const known = typeof adjustments === 'number'
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {compact ? null : (
        <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
          Base dos valores operacionais: leitura na entrega, antes de devoluções e descontos pós-venda. Não é valor líquido,
          caixa nem definitivo.
        </p>
      )}
      {known && adjustments > 0 ? (
        <p role="status" className="hm-badge-attention rounded-lg px-2 py-1 text-[11px] leading-snug font-semibold">
          {adjustments} venda(s) operacional(is) com ajuste pós-venda no recorte: os valores abaixo não os descontam.
        </p>
      ) : known ? (
        <p className="text-[11px] leading-snug text-[var(--hm-text-secondary)]">Nenhum ajuste pós-venda no recorte.</p>
      ) : (
        <p role="status" className="hm-badge-attention rounded-lg px-2 py-1 text-[11px] leading-snug font-semibold">
          Cobertura de ajustes pós-venda não informada: não vale como zero.
        </p>
      )}
    </div>
  )
}

export function ConsolidatedPreview({
  preview,
  adjustments,
  compactBasis = false,
}: {
  readonly preview: OpeningConsolidatedPreview
  readonly adjustments?: number | null
  readonly compactBasis?: boolean
}) {
  const hasFacts = preview.consolidatedFactsCount > 0
  const costUnavailable = hasFacts && preview.costCoverage === 'none'
  const costPartial = hasFacts && preview.costCoverage === 'partial'
  return (
    <Section title="Prévia consolidada (cada fato uma vez)">
      <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Fatos consolidados" value={preview.consolidatedFactsCount} />
        <Stat label="Valor cobrado (base entrega)" value={formatBrlCents(preview.consolidatedRevenueAggregateCents)} />
        <Stat
          label="Custo conhecido (base entrega)"
          value={costUnavailable ? 'Custo indisponível' : formatBrlCents(preview.consolidatedKnownCostAggregateCents)}
          tone={costUnavailable || costPartial ? 'attention' : 'default'}
        />
        <Stat label="Busca de sobreposição" value={COVERAGE_LABELS[preview.overlapReviewCoverage]} tone={preview.overlapReviewCoverage === 'complete' ? 'gain' : 'attention'} />
        <Stat label="Vinculados (contados uma vez)" value={preview.linkedCountedOnceCount} />
        <Stat label="Ocorrências distintas" value={preview.distinctOccurrencesCount} />
        <Stat label="Só legado verificado" value={preview.legacyOnlyReconciledCount} />
        <Stat label="Só operacional" value={preview.operationalOnlyCount} />
      </dl>
      {costUnavailable ? (
        <p className="text-[11px] leading-snug text-[var(--hm-attention)]">
          Custo consolidado indisponível: nenhum fato consolidado tem custo disponível; ausência não vira R$ 0,00.
        </p>
      ) : costPartial ? (
        <p className="text-[11px] leading-snug text-[var(--hm-attention)]">
          Custo conhecido parcial no consolidado: soma somente os fatos com custo disponível.
        </p>
      ) : null}
      <DeliveryBasisNote adjustments={adjustments} compact={compactBasis} />
      <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
        Ficam fora e continuam consultáveis na própria fonte: sem conciliação {preview.excludedUnreconciledLegacyCount} · valores
        divergentes {preview.excludedPendingValueLegacyCount} · mês atravessado {preview.excludedStraddlingMonthLegacyCount} ·
        busca não feita ou parcial {preview.excludedNotReviewedLegacyCount}.
      </p>
    </Section>
  )
}

/**
 * Histórico lido pelo servidor, em agregados exatos. A lista completa nunca é trazida: ids de
 * mês atravessado e de posteriores ao corte podem vir recortados, mas a contagem é exata.
 */
export function HistoryDigestView({ digest }: { readonly digest: OpeningHistoryDigest }) {
  const { operational, straddling, afterCutoff } = digest
  const opCostUnavailable = operational.count > 0 && operational.costKnownCount === 0
  const opCostPartial = operational.count > 0 && operational.costKnownCount > 0 && operational.costKnownCount < operational.count
  return (
    <Section title="Histórico lido (agregados exatos)">
      <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Vendas operacionais" value={operational.count} />
        <Stat label="Valor cobrado operacional (base entrega)" value={formatBrlCents(operational.revenueAggregateCents)} />
        <Stat
          label={opCostPartial ? 'Custo operacional conhecido (base entrega)' : 'Custo operacional (base entrega)'}
          value={opCostUnavailable ? 'Custo indisponível' : formatBrlCents(operational.costAggregateCents)}
          tone={opCostUnavailable || opCostPartial ? 'attention' : 'default'}
        />
        <Stat label="Legado verificado, sem par" value={digest.legacyVerifiedNoCandidate.count} />
        <Stat
          label="Legado sem busca verificável"
          value={digest.legacyNotReviewedCount}
          tone={digest.legacyNotReviewedCount > 0 ? 'attention' : 'default'}
        />
        <Stat label="Registros no mês atravessado" value={straddling.recordCount} />
        <Stat label="Registros depois do corte" value={afterCutoff.recordCount} />
      </dl>
      {opCostUnavailable ? (
        <p className="text-[11px] leading-snug text-[var(--hm-attention)]">
          Custo operacional indisponível para as {operational.count} venda(s) no recorte; ausência não vira R$ 0,00.
        </p>
      ) : opCostPartial ? (
        <p className="text-[11px] leading-snug text-[var(--hm-attention)]">
          Custo operacional conhecido parcial: entram {operational.costKnownCount} de {operational.count} venda(s) com custo disponível.
        </p>
      ) : null}
      <DeliveryBasisNote adjustments={digest.operationalSalesWithAdjustmentsCount} />
      {straddling.recordIdsTruncated || afterCutoff.recordIdsTruncated ? (
        <p className="text-[11px] leading-snug text-[var(--hm-text-muted)]">
          As contagens são exatas. As listas de ids aparecem recortadas pelo limite e não substituem o total.
        </p>
      ) : null}
    </Section>
  )
}

export function PendingItemsList({ items }: { readonly items: readonly OpeningPendingItem[] }) {
  if (items.length === 0) {
    return (
      <p className="hm-badge-gain inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold">
        <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Sem pendências
      </p>
    )
  }
  const blocking = items.filter((item) => item.blocksConfirmation).length
  return (
    <Section title={`Pendências (${items.length}, ${blocking} bloqueiam a confirmação)`}>
      <ul aria-label="Pendências da abertura" className="flex min-w-0 flex-col gap-1.5">
        {items.map((item) => (
          <li
            key={item.pendingId}
            className={`flex min-w-0 flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-[11px] leading-snug ${
              item.blocksConfirmation ? 'hm-badge-attention' : 'hm-surface-subtle text-[var(--hm-text-secondary)]'
            }`}
          >
            <span className="break-words">
              <strong>{item.blocksConfirmation ? 'Bloqueia' : 'Visível'} · {PENDING_KIND_LABELS[item.kind]}:</strong>{' '}
              {item.message}
            </span>
            {item.decisionId ? <span>Depende da decisão: {DECISION_LABELS[item.decisionId]}.</span> : null}
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** Dependências abertas: só nomes curtos. Nenhuma é decidida pela interface. */
export function OpenDecisions() {
  return (
    <Section title="Decisões de negócio em aberto">
      <ul aria-label="Decisões em aberto" className="grid min-w-0 grid-cols-1 gap-1 sm:grid-cols-2">
        {OPENING_PENDING_DECISIONS.map((decision) => (
          <li key={decision.id} className="hm-surface-subtle rounded-lg px-2 py-1 text-[11px] text-[var(--hm-text-secondary)]">
            {DECISION_LABELS[decision.id]}
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function OpeningNonEffects({ nonEffects }: { readonly nonEffects: EffectSummaryData['nonEffects'] }) {
  const items = NON_EFFECT_LABELS.filter((item) => (nonEffects as unknown as Record<string, unknown>)[item.key] === false)
  return (
    <ul aria-label="O que a abertura não faz" className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
      {items.map((item) => (
        <li key={item.key} className="hm-badge-gain flex items-start gap-1.5 rounded-lg px-2 py-1 text-[11px]">
          <CheckCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  )
}

export function OpeningEffectSummaryView({
  summary,
  preview,
  digest,
  pending,
  batchErrors,
  stale,
}: {
  readonly summary: EffectSummaryData
  readonly preview: OpeningConsolidatedPreview | null
  readonly digest?: OpeningHistoryDigest | null
  readonly pending: readonly OpeningPendingItem[]
  readonly batchErrors: readonly OpeningFieldValidationError[]
  readonly stale: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {summary.referenceDate ? (
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Fotografia na data de referência <strong>{summary.referenceDate}</strong> <Badge tone="neutral">{stale ? 'Conferência anterior' : 'Conferência vigente'}</Badge>
        </p>
      ) : null}
      <OpeningMessages errors={batchErrors} stale={stale} />
      <NewStock summary={summary.stock} />
      <LinkedStock summary={summary.linkedStock} />
      <Balances summary={summary.balances} />
      {digest ? <HistoryDigestView digest={digest} /> : null}
      {preview ? (
        <ConsolidatedPreview
          preview={preview}
          adjustments={digest?.operationalSalesWithAdjustmentsCount}
          compactBasis={Boolean(digest)}
        />
      ) : null}
      <PendingItemsList items={pending} />
      <OpeningNonEffects nonEffects={summary.nonEffects} />
    </div>
  )
}
