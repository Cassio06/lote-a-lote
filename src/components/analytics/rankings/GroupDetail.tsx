/**
 * Detalhe do cálculo de um grupo: volume, giro, rentabilidade em duas bases (coorte de vendas e
 * competência), caixa separado e sell-through, cada bloco com a elegibilidade, as exclusões e as
 * referências de origem que o contrato entrega. Nenhum valor é recalculado aqui.
 */
import type { ReactNode } from 'react'
import { formatBrlCents } from '../../../domain/acquisitions'
import {
  ANALYTICS_DATA_SOURCE_LABELS,
  type Bi02Evidence,
  type Bi02GroupAnalytics,
} from '../../../analytics'
import { SMALL_TEXT, shortId } from '../analyticsStyles'
import { MetricText, Stat, StateBadge } from '../analyticsUi'
import {
  PROFITABILITY_EXCLUSION_LABELS,
  SELL_THROUGH_EXCLUSION_LABELS,
  SELL_THROUGH_NUMERATOR_LABELS,
  TURNOVER_EXCLUSION_LABELS,
  VOLUME_EXCLUSION_LABELS,
  classificationTag,
  coverageTag,
  describeBi02AverageProfit,
  describeBi02Days,
  describeBi02Money,
  describeBi02Percent,
  describeSampleInfo,
  formatCount,
} from './rankingsModel'

function Section({
  id,
  title,
  description,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly description?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0">
        <h4 id={id} className="text-sm font-bold text-[var(--hm-text)]">
          {title}
        </h4>
        {description ? <p className={`${SMALL_TEXT} mt-0.5`}>{description}</p> : null}
      </div>
      {children}
    </section>
  )
}

function StatGrid({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <dl aria-label={label} className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:grid-cols-3">
      {children}
    </dl>
  )
}

/** Elegibilidade, exclusões com motivo e registros de origem de um bloco de métrica. */
function EvidenceBlock<R extends string>({
  evidence,
  labels,
  noun,
}: {
  readonly evidence: Bi02Evidence<R>
  readonly labels: Readonly<Record<R, string>>
  readonly noun: string
}) {
  const { eligibility, provenance } = evidence
  return (
    <div className="hm-surface-subtle flex min-w-0 flex-col gap-2 rounded-xl p-3 text-xs text-[var(--hm-text-secondary)]">
      <p>
        <strong className="text-[var(--hm-text)]">Elegibilidade ({noun}):</strong> {formatCount(eligibility.considered)}{' '}
        considerado(s), {formatCount(eligibility.eligible)} elegível(is), {formatCount(eligibility.excluded)} excluído(s).{' '}
        Fonte: {provenance.sources.map((source) => ANALYTICS_DATA_SOURCE_LABELS[source]).join(' e ') || 'nenhuma'}.
      </p>
      {eligibility.exclusions.length > 0 ? (
        <ul aria-label={`Exclusões (${noun})`} className="flex flex-col gap-1">
          {eligibility.exclusions.map((exclusion) => (
            <li key={exclusion.reason} data-exclusion={exclusion.reason} className="min-w-0 break-words">
              <strong className="text-[var(--hm-text)]">{formatCount(exclusion.count)}</strong> · {labels[exclusion.reason]}
              {exclusion.refs.length > 0 ? (
                <span title={exclusion.refs.join(', ')}> ({exclusion.refs.map(shortId).join(', ')})</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>Nenhuma exclusão neste bloco.</p>
      )}
      {provenance.recordRefs.length > 0 ? (
        <details>
          <summary className="min-h-6 cursor-pointer font-semibold text-[var(--hm-text)]">
            Registros de origem ({provenance.recordRefs.length})
          </summary>
          <p className="mt-1 break-words" title={provenance.recordRefs.join(', ')}>
            {provenance.recordRefs.join(', ')}
          </p>
        </details>
      ) : null}
    </div>
  )
}

export interface GroupDetailProps {
  readonly group: Bi02GroupAnalytics
  readonly headingRef?: React.Ref<HTMLHeadingElement>
  readonly windowLabel: string
}

export function GroupDetail({ group, headingRef, windowLabel }: GroupDetailProps) {
  const { volume, turnover, profitability, sellThrough } = group
  const tag = classificationTag(group.classification)
  const prior = profitability.priorSaleAdjustments
  const cashIsMissing = profitability.cashReceivedCents.status === 'unavailable'

  return (
    <div className="flex min-w-0 flex-col gap-5" data-group-detail={group.groupKey}>
      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-bold break-words text-[var(--hm-text)] focus:outline-offset-4"
          >
            Cálculo de {group.groupLabel}
          </h3>
          {tag ? <StateBadge tag={tag} /> : null}
          <StateBadge tag={coverageTag(group.coverage)} />
        </div>
        <p className={SMALL_TEXT}>
          {windowLabel}. Fonte: {group.sources.map((source) => ANALYTICS_DATA_SOURCE_LABELS[source]).join(' e ') || 'sem registros'}.
        </p>
        {group.originalDescriptions.length > 0 ? (
          <div>
            <p className={`${SMALL_TEXT} font-semibold`}>Descrições originais preservadas</p>
            <ul aria-label="Descrições originais" className="mt-1 flex flex-col gap-0.5 text-xs text-[var(--hm-text)]">
              {group.originalDescriptions.map((description) => (
                <li key={`${description.source}:${description.text}`} className="break-words">
                  {description.text}{' '}
                  <span className="text-[var(--hm-text-secondary)]">
                    · {ANALYTICS_DATA_SOURCE_LABELS[description.source]} · {formatCount(description.count)} registro(s)
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </header>

      <Section
        id={`vol-${group.groupKey}`}
        title="Volume de vendas"
        description="Uma unidade física por ciclo efetivamente vendido. Reserva, proposta, troca sem revenda, cancelamento e descarte não contam."
      >
        <StatGrid label="Volume">
          <Stat label="Vendidas (brutas)">{formatCount(volume.grossUnits)} un.</Stat>
          <Stat label="Devolvidas (física, até o fim da janela)">{formatCount(volume.returnedUnits)} un.</Stat>
          <Stat label="Líquidas">{formatCount(volume.netUnits)} un.</Stat>
          <Stat label="Revendas (ciclo 2 ou mais, líquidas)">{formatCount(volume.resaleNetUnits)} un.</Stat>
          <Stat label="Negociações distintas" note="Quantidade de unidades não é número de negociações.">
            {formatCount(volume.distinctSales)}
          </Stat>
          <Stat label="Por fonte" note="Legado conta a quantidade do registro mensal.">
            {formatCount(volume.bySource.operationalUnits)} operacional · {formatCount(volume.bySource.legacyUnits)} legado
          </Stat>
        </StatGrid>
        {volume.returnsOfPriorWindowSales > 0 ? (
          <p className={SMALL_TEXT} data-testid="prior-returns-note">
            {formatCount(volume.returnsOfPriorWindowSales)} venda(s) anterior(es) à janela foram devolvidas dentro dela. Elas não
            alteram o volume, o giro nem as médias desta janela, mas o impacto financeiro entra no lucro por competência
            abaixo.
          </p>
        ) : null}
        <EvidenceBlock evidence={volume.evidence} labels={VOLUME_EXCLUSION_LABELS} noun="unidades" />
      </Section>

      <Section
        id={`giro-${group.groupKey}`}
        title="Giro"
        description="Dias corridos entre a entrada conhecida do ciclo e a venda efetiva. A idade do estoque atual é outro indicador e não entra aqui."
      >
        <StatGrid label="Giro">
          <Stat label="Média de dias">
            <MetricText display={describeBi02Days(turnover.meanDays)} showNote />
          </Stat>
          <Stat label="Mediana de dias">
            <MetricText display={describeBi02Days(turnover.medianDays)} showNote />
          </Stat>
          <Stat label="Amostra (mesma para média e mediana)" note={describeSampleInfo(turnover.meanDays.sample)}>
            {formatCount(turnover.observedDays.length)} observaç{turnover.observedDays.length === 1 ? 'ão' : 'ões'}
          </Stat>
        </StatGrid>
        {turnover.observedDays.length > 0 ? (
          <p className={SMALL_TEXT} data-testid="observed-days">
            Dias observados: {turnover.observedDays.join(', ')}.
          </p>
        ) : null}
        <EvidenceBlock evidence={turnover.evidence} labels={TURNOVER_EXCLUSION_LABELS} noun="observações" />
      </Section>

      <Section
        id={`rent-${group.groupKey}`}
        title="Rentabilidade · coorte de vendas"
        description="Vendas efetivas dentro da janela, líquidas dos ajustes efetivos dentro dela. Alimenta lucro médio, margem e ROI, ponderados pelos agregados."
      >
        <StatGrid label="Coorte de vendas">
          <Stat label="Unidades líquidas na base">{formatCount(profitability.netUnits)} un.</Stat>
          <Stat label="Receita líquida reconhecida (competência)">
            <MetricText display={describeBi02Money(profitability.recognizedRevenueCents)} showNote />
          </Stat>
          <Stat label="Custo conhecido na base">{formatBrlCents(profitability.knownCostCents)}</Stat>
          <Stat label="Lucro da coorte de vendas">
            <MetricText display={describeBi02Money(profitability.salesCohortProfitCents)} showNote />
          </Stat>
          <Stat label="Lucro médio por unidade" note={describeSampleInfo(profitability.averageProfitPerUnit.sample)}>
            <MetricText display={describeBi02AverageProfit(profitability.averageProfitPerUnit)} showNote />
          </Stat>
          <Stat label="Margem ponderada" note={describeSampleInfo(profitability.marginPercent.sample)}>
            <MetricText display={describeBi02Percent(profitability.marginPercent)} showNote />
          </Stat>
          <Stat label="ROI ponderado" note={describeSampleInfo(profitability.roiPercent.sample)}>
            <MetricText display={describeBi02Percent(profitability.roiPercent)} showNote />
          </Stat>
          <Stat label="Estado do custo (unidades)">
            <span className="block text-sm font-semibold">
              {formatCount(profitability.costBasisCounts.knownPositive)} conhecido ·{' '}
              {formatCount(profitability.costBasisCounts.confirmedZero)} zero confirmado ·{' '}
              {formatCount(profitability.costBasisCounts.unknown)} pendente
            </span>
          </Stat>
          <Stat label="Prejuízo válido" note="Resultado negativo permanece visível; nunca vira zero.">
            <span className={profitability.negativeProfit.unitCount > 0 ? 'hm-bi-loss-text' : undefined}>
              {formatCount(profitability.negativeProfit.unitCount)} un. · {formatBrlCents(profitability.negativeProfit.sumCents)}
            </span>
          </Stat>
        </StatGrid>
        <EvidenceBlock evidence={profitability.evidence} labels={PROFITABILITY_EXCLUSION_LABELS} noun="unidades" />
      </Section>

      <Section
        id={`comp-${group.groupKey}`}
        title="Lucro por competência"
        description={`Coorte de vendas mais os ajustes de vendas anteriores reconhecidos na data efetiva dentro de ${windowLabel}.`}
      >
        <StatGrid label="Lucro por competência">
          <Stat label="Lucro da coorte de vendas" note="Inclui o resíduo de unidades devolvidas.">
            <MetricText display={describeBi02Money(profitability.salesCohortProfitCents)} showNote />
          </Stat>
          <Stat label="Resíduo de unidades devolvidas" note="Ex.: taxa retida em devolução parcial; já está no lucro da coorte.">
            <MetricText display={describeBi02Money(profitability.returnedResidualProfitCents)} showNote />
          </Stat>
          <Stat
            label="Ajustes de vendas anteriores à janela"
            note={`${formatCount(prior.lineCount)} linha(s) efetiva(s) na janela. Receita ajustada: ${formatBrlCents(prior.revenueAdjustmentCents)}.`}
          >
            <MetricText display={describeBi02Money(prior.profitImpactCents)} showNote />
          </Stat>
          <Stat label="Lucro total por competência" note="Coorte de vendas mais ajustes de vendas anteriores.">
            <MetricText display={describeBi02Money(profitability.totalProfitCents)} showNote />
          </Stat>
        </StatGrid>
        {prior.refs.length > 0 ? (
          <p className={SMALL_TEXT} data-testid="prior-adjustment-refs" title={prior.refs.join(', ')}>
            Ajustes atribuídos a este grupo: {prior.refs.map(shortId).join(', ')}.
          </p>
        ) : null}
        <p className={SMALL_TEXT}>
          Lucro total pode diferir de lucro médio × unidades líquidas: ele inclui o resíduo das devolvidas e os ajustes de
          vendas anteriores, que não fazem parte da base das médias, da margem e do ROI.
        </p>
      </Section>

      <Section
        id={`caixa-${group.groupKey}`}
        title="Caixa líquido atribuído"
        description="Recebimentos e estornos pelas datas efetivas de caixa, separados do resultado por competência."
      >
        <StatGrid label="Caixa">
          <Stat
            label="Caixa líquido das unidades da coorte"
            note={cashIsMissing ? undefined : 'O valor inclui somente o caixa que pôde ser atribuído às unidades.'}
          >
            <MetricText display={describeBi02Money(profitability.cashReceivedCents)} showNote />
          </Stat>
        </StatGrid>
      </Section>

      <Section
        id={`sell-${group.groupKey}`}
        title="Sell-through"
        description="Vendas efetivas da própria coorte sobre as unidades aptas no início mais as entradas aptas no recorte. Reserva isolada nunca entra no numerador."
      >
        <StatGrid label="Sell-through">
          <Stat label="Taxa" note={describeSampleInfo(sellThrough.ratePercent.sample)}>
            <MetricText display={describeBi02Percent(sellThrough.ratePercent)} showNote />
          </Stat>
          <Stat label="Vendidas da coorte (numerador)">{formatCount(sellThrough.soldFromCohort)} un.</Stat>
          <Stat label="Coorte (denominador)" note={`${formatCount(sellThrough.aptAtStart)} aptas no início + ${formatCount(sellThrough.enteredDuringWindow)} entradas aptas`}>
            {formatCount(sellThrough.cohortSize)} un.
          </Stat>
          <Stat label="Devolvidas da coorte">{formatCount(sellThrough.returnedFromCohort)} un.</Stat>
          <Stat label="Saídas por troca ou descarte" note="Não são vendas.">
            {formatCount(sellThrough.nonSaleExits)} un.
          </Stat>
        </StatGrid>
        <EvidenceBlock evidence={sellThrough.evidence} labels={SELL_THROUGH_EXCLUSION_LABELS} noun="eventos" />
        {sellThrough.numeratorExclusions.length > 0 ? (
          <ul aria-label="Vendas fora do numerador" className="hm-surface-subtle flex flex-col gap-1 rounded-xl p-3 text-xs text-[var(--hm-text-secondary)]">
            {sellThrough.numeratorExclusions.map((exclusion) => (
              <li key={exclusion.reason} data-exclusion={exclusion.reason} className="break-words">
                <strong className="text-[var(--hm-text)]">{formatCount(exclusion.count)}</strong> ·{' '}
                {SELL_THROUGH_NUMERATOR_LABELS[exclusion.reason]}
                <span title={exclusion.refs.join(', ')}> ({exclusion.refs.map(shortId).join(', ')})</span>
              </li>
            ))}
          </ul>
        ) : null}
      </Section>
    </div>
  )
}
