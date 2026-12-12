/**
 * Capital parado (RF-09): capital a custo e valor estimado de venda sempre separados, cada um com a
 * própria cobertura. Quando a cobertura é parcial, mostra o subtotal conhecido e diz que ele não é
 * o total. Idade indisponível, custo zero declarado e valor desconhecido aparecem como coisas
 * diferentes. A tela só lê: preço e custo são editados no estoque.
 */
import { useState, type ReactNode } from 'react'
import type {
  AgingBandReportRow,
  CategoryAgingReportRow,
  MonetaryCoverageAggregate,
  StockAgingReport,
  StockCapitalBucketSummary,
} from '../../alerts'
import { OPERATIONAL_STATUS_LABELS, formatIsoDatePtBr } from '../../domain/acquisitions'
import type { ItemOperationalStatus } from '../../domain/contracts'
import { SECONDARY_BUTTON } from '../finance/financeStyles'
import { BandBadge, Card, EmptyNote, Notice } from './alertsUi'
import {
  AGE_REASON_LABELS,
  BAND_META,
  describeCoverage,
  describeThresholds,
  formatEvaluatedAt,
  plural,
  type MoneyKind,
} from './alertsModel'

export function MoneyFigure({
  label,
  aggregate,
  kind,
  compact = false,
}: {
  readonly label: string
  readonly aggregate: MonetaryCoverageAggregate
  readonly kind: MoneyKind
  readonly compact?: boolean
}) {
  const display = describeCoverage(aggregate, kind)
  return (
    <div
      data-money={kind}
      data-coverage={display.state}
      className="hm-surface-subtle flex min-w-0 flex-col gap-1.5 rounded-xl p-3.5"
    >
      <p className="text-xs font-semibold text-[var(--hm-text-secondary)]">{label}</p>
      <p
        className={`${compact ? 'text-base' : 'text-xl'} font-bold break-words text-[var(--hm-text)] tabular-nums ${
          display.state === 'unavailable' ? 'italic' : ''
        }`}
      >
        {display.state === 'partial' ? <span className="sr-only">Subtotal conhecido, não é o total: </span> : null}
        {display.state === 'unavailable' ? <span className="sr-only">Sem valor conhecido: </span> : null}
        {display.headline}
      </p>
      <p className="flex flex-wrap items-center gap-1.5">
        <span className={`${display.badgeClass} rounded-full px-2 py-0.5 text-xs font-semibold`}>{display.badge}</span>
        {display.state === 'partial' ? (
          <span className="text-xs font-semibold text-[var(--hm-text-secondary)]">{display.headlineLabel}</span>
        ) : null}
      </p>
      {compact ? null : <p className="text-xs text-[var(--hm-text-secondary)]">{display.detail}</p>}
      {display.zeroNote ? (
        <p className="text-xs text-[var(--hm-text-secondary)]" data-note="zero">
          {display.zeroNote}
        </p>
      ) : null}
      {display.gapNote ? (
        <p className="hm-alt-gap w-fit rounded-md px-1.5 py-0.5 text-xs font-semibold" data-note="gap">
          {display.gapNote}
        </p>
      ) : null}
    </div>
  )
}

function statusChips(bucket: StockCapitalBucketSummary): ReactNode {
  const entries = (Object.entries(bucket.countsByStatus) as [ItemOperationalStatus, number][]).filter(
    ([, count]) => count > 0,
  )
  if (entries.length === 0) return null
  return (
    <ul aria-label="Unidades por situação" className="flex flex-wrap gap-1.5">
      {entries.map(([status, count]) => (
        <li key={status} className="hm-alt-neutral rounded-full px-2 py-0.5 text-xs font-semibold">
          {OPERATIONAL_STATUS_LABELS[status]}: {count}
        </li>
      ))}
    </ul>
  )
}

export function BucketCard({
  id,
  title,
  hint,
  bucket,
  heading,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly hint?: string
  readonly bucket: StockCapitalBucketSummary
  readonly heading?: ReactNode
  readonly children?: ReactNode
}) {
  return (
    <article aria-labelledby={id} className="hm-surface flex min-w-0 flex-col gap-3 rounded-2xl p-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={id} className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--hm-text)]">
            {heading}
            {title}
          </h3>
          {hint ? <p className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{hint}</p> : null}
        </div>
        <p className="text-sm font-bold text-[var(--hm-text)] tabular-nums">
          {plural(bucket.itemCount, 'unidade', 'unidades')}
        </p>
      </header>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MoneyFigure label="Capital a custo" aggregate={bucket.costCapital} kind="cost" />
        <MoneyFigure label="Valor estimado de venda" aggregate={bucket.estimatedSaleValue} kind="sale" />
      </div>
      {statusChips(bucket)}
      {children}
    </article>
  )
}

function CategoryRow({
  row,
  onViewAlerts,
  onOpenInventory,
}: {
  readonly row: CategoryAgingReportRow
  readonly onViewAlerts?: (category: string) => void
  readonly onOpenInventory?: (category: string) => void
}) {
  const id = `alt-cat-${row.policy.categoryNormalized.replace(/[^a-z0-9]+/gi, '-')}`
  return (
    <li>
      <BucketCard
        id={id}
        title={row.category}
        hint={`${describeThresholds(row.policy.thresholds)} · ${
          row.policy.policySource === 'category' ? 'política própria' : 'limites padrão'
        }`}
        bucket={row}
      >
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Saudável {row.countsByBand.healthy} · Atenção {row.countsByBand.attention} · Parado {row.countsByBand.stalled} ·
          Crítico {row.countsByBand.critical}
          {row.ageUnavailableCount > 0 ? ` · ${row.ageUnavailableCount} sem idade confiável` : ''}
          {row.suspendedActionableCount > 0 ? ` · ${row.suspendedActionableCount} com aviso suspenso` : ''}
        </p>
        {onViewAlerts || onOpenInventory ? (
          <div className="flex flex-wrap gap-2">
            {onViewAlerts ? (
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onViewAlerts(row.category)}>
                Ver avisos de {row.category}
              </button>
            ) : null}
            {onOpenInventory ? (
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenInventory(row.category)}>
                Abrir {row.category} no estoque
              </button>
            ) : null}
          </div>
        ) : null}
      </BucketCard>
    </li>
  )
}

function BandRow({ row }: { readonly row: AgingBandReportRow }) {
  return (
    <li>
      <BucketCard
        id={`alt-band-${row.band}`}
        title={row.label}
        hint={BAND_META[row.band].rangeHint}
        bucket={row}
        heading={<BandBadge band={row.band} />}
      />
    </li>
  )
}

export function CapitalPanel({
  report,
  scopeLabel,
  isCategoryScope,
  onViewCategoryAlerts,
  onOpenInventoryCategory,
}: {
  readonly report: StockAgingReport
  readonly scopeLabel: string
  readonly isCategoryScope: boolean
  readonly onViewCategoryAlerts?: (category: string) => void
  readonly onOpenInventoryCategory?: (category: string) => void
}) {
  const [showAllCategories, setShowAllCategories] = useState(false)
  const categories = showAllCategories ? report.byCategory : report.byCategory.slice(0, 6)
  const unavailable = report.unavailableAge
  const reasonEntries = (Object.entries(unavailable.countsByReason) as [keyof typeof AGE_REASON_LABELS, number][]).filter(
    ([, count]) => count > 0,
  )

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card
        id="alt-capital-resumo"
        title="Capital parado"
        description={
          <>
            <span data-testid="capital-scope">Escopo: {scopeLabel}</span>
            {' · '}
            Dia de negócio {formatIsoDatePtBr(report.businessDate)} · Apurado em{' '}
            {formatEvaluatedAt(report.evaluatedAt, report.timezone)}
          </>
        }
      >
        <p className="text-xs text-[var(--hm-text-secondary)]">
          Capital a custo e valor estimado de venda (preço anunciado) são somas separadas, cada uma com a própria cobertura.
          Valores somente de leitura: custo e preço são editados no estoque.
        </p>
        {isCategoryScope ? (
          <Notice tone="action" role="note">
            Estes valores valem só para a categoria filtrada. As contagens das abas de avisos continuam sendo da empresa inteira.
          </Notice>
        ) : null}
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <BucketCard
            id="alt-cap-stalled"
            title="Parado ou crítico"
            hint="Unidades com 31 dias ou mais, conforme a política de cada categoria."
            bucket={report.stalledOrCritical}
          />
          <BucketCard
            id="alt-cap-critical"
            title="Crítico"
            hint="Unidades na faixa crítica."
            bucket={report.criticalOnly}
            heading={<BandBadge band="critical" />}
          />
          <BucketCard
            id="alt-cap-attention"
            title="Atenção ou mais"
            hint="Inclui atenção, parado e crítico."
            bucket={report.attentionOrOlder}
          />
          <BucketCard
            id="alt-cap-physical"
            title="Estoque físico total"
            hint="Disponíveis, reservadas, em manutenção e demais unidades fisicamente na loja."
            bucket={report.allPhysical}
          />
        </div>
      </Card>

      <Card
        id="alt-capital-fora"
        title="Fora da fila de avisos"
        description="Estas unidades continuam no estoque físico, mas não geram aviso acionável agora."
      >
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <BucketCard
            id="alt-cap-suspended"
            title="Suspensas por reserva ou manutenção"
            hint="Suspensão derivada do estado atual. Voltam à fila quando a unidade ficar disponível."
            bucket={report.suspendedByStatus}
          />
          <BucketCard
            id="alt-cap-unavailable"
            title="Idade indisponível"
            hint="Sem data de entrada confiável: não entram em nenhuma faixa e não geram aviso."
            bucket={unavailable}
          >
            {reasonEntries.length === 0 ? (
              <p className="text-xs text-[var(--hm-text-secondary)]">Nenhuma unidade com idade indisponível.</p>
            ) : (
              <ul aria-label="Motivos da idade indisponível" className="flex flex-col gap-1">
                {reasonEntries.map(([reason, count]) => (
                  <li key={reason} className="hm-alt-gap w-fit rounded-md px-2 py-0.5 text-xs font-semibold">
                    {plural(count, 'unidade', 'unidades')}: {AGE_REASON_LABELS[reason]}
                  </li>
                ))}
              </ul>
            )}
          </BucketCard>
        </div>
      </Card>

      <Card id="alt-capital-faixas" title="Por faixa" description="Faixas de idade do ciclo vigente de cada unidade física.">
        <ul aria-label="Capital por faixa" className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {report.byBand.map((row) => (
            <BandRow key={row.band} row={row} />
          ))}
        </ul>
      </Card>

      <Card id="alt-capital-categorias" title="Por categoria" description="Cada categoria usa a própria política de limites.">
        {report.byCategory.length === 0 ? (
          <EmptyNote>Nenhuma categoria com unidades físicas neste escopo.</EmptyNote>
        ) : (
          <>
            <ul aria-label="Capital por categoria" className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {categories.map((row) => (
                <CategoryRow key={row.category} row={row} onViewAlerts={onViewCategoryAlerts} onOpenInventory={onOpenInventoryCategory} />
              ))}
            </ul>
            {report.byCategory.length > 6 ? (
              <button
                type="button"
                aria-expanded={showAllCategories}
                className={`${SECONDARY_BUTTON} self-start`}
                onClick={() => setShowAllCategories((previous) => !previous)}
              >
                {showAllCategories ? 'Mostrar menos' : `Mostrar todas (${report.byCategory.length})`}
              </button>
            ) : null}
          </>
        )}
      </Card>
    </div>
  )
}
