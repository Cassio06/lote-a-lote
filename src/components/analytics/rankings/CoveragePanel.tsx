/**
 * Qualidade da cobertura e contabilidade do recorte: evidência de cobertura do período, ajustes
 * efetivos sem atribuição (com o rótulo ajustado a filtros mais estreitos), contagem de registros
 * por escopo e efeito da amostra mínima. Tudo é leitura do contrato; nada é recalculado.
 */
import { formatBrlCents } from '../../../domain/acquisitions'
import type { Bi02CoverageIntervalBasis, Bi02GroupAnalytics, Bi02RankingsReport } from '../../../analytics'
import { SMALL_TEXT, shortId } from '../analyticsStyles'
import { Card, MetricText, Notice, StateBadge, Stat } from '../analyticsUi'
import { coverageTag, describeBi02Money, describeCoverage, formatCount, unattributedGapMessage } from './rankingsModel'

export interface CoveragePanelProps {
  readonly report: Bi02RankingsReport
  readonly groups: ReadonlyMap<string, Bi02GroupAnalytics>
}

const COVERAGE_BASIS_LABELS: Record<Bi02CoverageIntervalBasis, string> = {
  closing_valid: 'Fechamento verificado',
  closing_invalidated_by_retroactive_change: 'Fechamento invalidado por alteração retroativa',
  no_closing: 'Fechamento pendente',
  legacy_month_only_without_daily_granularity: 'Histórico com granularidade mensal em intervalo parcial',
  result_truncated: 'Limite de leitura atingido',
  changed_during_read: 'Fechamento alterado durante a leitura',
}

export function CoveragePanel({ report, groups }: CoveragePanelProps) {
  const { profitCoverage, unattributedAdjustments, scopeAccounting, sampleFilterEffect } = report
  const partial = profitCoverage.status === 'partial_unattributed_adjustments'
  const accounting = profitCoverage.adjustments
  const unattributedImpact = describeBi02Money(profitCoverage.unattributedProfitImpactCents)
  const belowLabels = sampleFilterEffect.belowMinimumGroupKeys.map((key) => groups.get(key)?.groupLabel ?? key)

  return (
    <Card
      descriptionAsHint
      id="titulo-bi02-cobertura"
      title="Cobertura e contabilidade do recorte"
      description="O que os números sustentam, o que ficou sem atribuição e o que a amostra mínima escondeu."
    >
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge tag={coverageTag(report.coverage)} />
        </div>
        <p className={SMALL_TEXT} data-testid="coverage-description">
          {describeCoverage(report.coverage)}
        </p>
        {report.coverage.note ? <p className={SMALL_TEXT}>{report.coverage.note}</p> : null}
        {report.coverage.intervals?.length ? (
          <details className={SMALL_TEXT}>
            <summary className="cursor-pointer py-2 font-semibold">Cobertura por mês de referência</summary>
            <ul className="list-disc space-y-1 pl-5">
              {report.coverage.intervals.map((interval) => (
                <li key={interval.source + interval.competenceKey}>
                  {report.scope.source === 'reconciled' && (interval.source === 'legacy' ? 'Histórico · ' : 'Operação · ')}
                  {interval.competenceKey.split('-').reverse().join('/')} · {COVERAGE_BASIS_LABELS[interval.basis]}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      {partial ? (
        <div className="flex min-w-0 flex-col gap-2" data-testid="unattributed-gap">
          <Notice tone="attention" role="note">
            <strong>Valor sem origem identificada.</strong> {unattributedGapMessage(report)}
          </Notice>
        </div>
      ) : (
        <p className="hm-badge-neutral rounded-xl p-3 text-sm" data-testid="fully-attributed">
          {report.scope.source === 'legacy'
            ? 'Histórico legado: não há ajustes posteriores à venda neste recorte.'
            : 'Os ajustes carregados neste recorte foram atribuídos à venda de origem.'}
        </p>
      )}

      <dl aria-label="Ajustes efetivos" className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:grid-cols-3">
        <Stat
          label="Impacto sem atribuição (empresa)"
          note="Fora de todos os grupos. Nunca somado a um grupo nem contado duas vezes."
        >
          <MetricText display={unattributedImpact} showNote />
        </Stat>
        <Stat
          label="Ajustes sem atribuição"
          note={
            unattributedAdjustments.unknownImpactCount > 0
              ? `${formatCount(unattributedAdjustments.unknownImpactCount)} com impacto desconhecido; valor conhecido: ${formatBrlCents(unattributedAdjustments.knownProfitImpactCents)}.`
              : `Valor conhecido: ${formatBrlCents(unattributedAdjustments.knownProfitImpactCents)}.`
          }
        >
          {formatCount(unattributedAdjustments.count)}
        </Stat>
        <Stat label="Ajustes recebidos">{formatCount(accounting.adjustmentsReceived)}</Stat>
        <Stat label="Efetivos na janela">{formatCount(accounting.effectiveInWindow)}</Stat>
        <Stat label="Efetivos fora da janela" note="Não entram no lucro desta janela.">
          {formatCount(accounting.effectiveOutsideWindow)}
        </Stat>
        <Stat label="Linhas em vendas da janela">{formatCount(accounting.linesOnWindowSales)}</Stat>
        <Stat label="Linhas em vendas anteriores à janela" note="Atribuídas ao grupo da venda original.">
          {formatCount(accounting.linesOnPriorSales)}
        </Stat>
        <Stat label="Itens sem venda comprovada">{formatCount(accounting.unattributedItems)}</Stat>
        <Stat
          label="Linhas ignoradas"
          note={`${formatCount(accounting.linesIgnoredFilteredOut)} por filtro, ${formatCount(accounting.linesIgnoredOnExcludedSales)} em vendas excluídas, ${formatCount(accounting.duplicateLinesIgnored)} duplicadas.`}
        >
          {formatCount(
            accounting.linesIgnoredFilteredOut + accounting.linesIgnoredOnExcludedSales + accounting.duplicateLinesIgnored,
          )}
        </Stat>
      </dl>
      {unattributedAdjustments.refs.length > 0 ? (
        <p className={SMALL_TEXT} data-testid="unattributed-refs" title={unattributedAdjustments.refs.join(', ')}>
          Ajustes sem atribuição: {unattributedAdjustments.refs.map(shortId).join(', ')}.
        </p>
      ) : null}

      <section aria-labelledby="titulo-bi02-escopo" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi02-escopo" className="text-sm font-bold text-[var(--hm-text)]">
          Registros considerados
        </h3>
        <dl aria-label="Escopo do recorte" className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:grid-cols-3">
          <Stat label="Vendas operacionais consideradas">{formatCount(scopeAccounting.saleFactsConsidered)}</Stat>
          <Stat label="Dentro do recorte">{formatCount(scopeAccounting.inScope)}</Stat>
          <Stat label="Fora da janela">{formatCount(scopeAccounting.outsideWindow)}</Stat>
          <Stat label="Fora pelos filtros">{formatCount(scopeAccounting.filteredOut)}</Stat>
          <Stat label="Registros legados considerados">{formatCount(scopeAccounting.legacyRecordsConsidered)}</Stat>
        </dl>
      </section>

      <section aria-labelledby="titulo-bi02-amostra" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi02-amostra" className="text-sm font-bold text-[var(--hm-text)]">
          Efeito da amostra mínima
        </h3>
        <p className={SMALL_TEXT} data-testid="sample-effect">
          Mínimo de {formatCount(sampleFilterEffect.minimum)} unidade(s) elegível(is) para médias e percentuais.{' '}
          {formatCount(sampleFilterEffect.groupsMeetingMinimum)} de {formatCount(sampleFilterEffect.groupsEvaluated)} grupo(s)
          atingem o mínimo; {formatCount(sampleFilterEffect.groupsBelowMinimum)} ficam abaixo
          {belowLabels.length > 0 ? ` (${belowLabels.join(', ')})` : ''}. O filtro não retira unidades do volume nem do lucro
          total.
        </p>
      </section>
    </Card>
  )
}
