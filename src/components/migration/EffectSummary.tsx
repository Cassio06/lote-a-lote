import { formatBrlCents } from '../../domain/acquisitions'
import type {
  MigrationBatchEffectSummary,
  MigrationCompetenceSummary,
  MigrationFieldValidationError,
} from '../../migration'
import { CheckCircleIcon } from '../Icons'
import { Stat } from './migrationUi'
import { competenceSummaryLabel } from './reviewLabels'

const NON_EFFECTS: readonly { readonly key: keyof MigrationBatchEffectSummary['nonEffects']; readonly label: string }[] = [
  { key: 'createsCashEntries', label: 'Não cria entrada nem saída de caixa' },
  { key: 'createsStockItems', label: 'Não cria itens de estoque' },
  { key: 'createsOperationalSales', label: 'Não cria venda operacional' },
  { key: 'createsWarranties', label: 'Não cria garantia' },
  { key: 'altersOperationalProfit', label: 'Não altera o lucro operacional' },
  { key: 'recordsDayWhenMonthOnly', label: 'Não inventa dia quando só o mês é conhecido' },
]

export function NonEffectsList() {
  return (
    <ul aria-label="O que esta confirmação não faz" className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
      {NON_EFFECTS.map((item) => (
        <li key={item.key} className="hm-badge-gain flex items-start gap-1.5 rounded-lg px-2 py-1 text-[11px]">
          <CheckCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  )
}

export function CompetenceTable({ items }: { readonly items: readonly MigrationCompetenceSummary[] }) {
  if (items.length === 0) {
    return null
  }
  return (
    <ul aria-label="Resumo por competência" className="flex min-w-0 flex-col gap-2">
      {items.map((item) => (
        <li key={item.competenceKey} className="hm-surface-subtle flex min-w-0 flex-col gap-1.5 rounded-xl p-3 text-xs">
          <p className="text-sm font-semibold text-[var(--hm-text)]">{competenceSummaryLabel(item)}</p>
          <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1.5 lg:grid-cols-4">
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Vendas no histórico</dt>
              <dd className="font-semibold tabular-nums">{item.salesConfirmedCount}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">
                {item.salesConfirmedAbsentCostCount > 0 ? 'Custo total (só os informados)' : 'Custo total'}
              </dt>
              <dd className="font-semibold tabular-nums">{formatBrlCents(item.salesTotalCostAggregateCents)}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Receita total</dt>
              <dd className="font-semibold tabular-nums">{formatBrlCents(item.salesTotalRevenueAggregateCents)}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Despesas no histórico</dt>
              <dd className="font-semibold tabular-nums">
                {item.expensesConfirmedCount} · {formatBrlCents(item.expensesTotalAggregateCents)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Em revisão / ignoradas</dt>
              <dd className="font-semibold tabular-nums">
                {item.salesKeptInReviewCount + item.expensesKeptInReviewCount} /{' '}
                {item.salesIgnoredCount + item.expensesIgnoredCount}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Origem já importada</dt>
              <dd className="font-semibold tabular-nums">
                {item.salesAlreadyExistingCount + item.expensesAlreadyExistingCount}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Zeros confirmados (custo / preço)</dt>
              <dd className="font-semibold tabular-nums">
                {item.salesConfirmedZeroCostCount} / {item.salesConfirmedZeroSalePriceCount}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Custo desconhecido (escolhido)</dt>
              <dd className="font-semibold tabular-nums">{item.salesConfirmedAbsentCostCount}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-[var(--hm-text-muted)]">Sem custo / sem quantidade</dt>
              <dd className="font-semibold tabular-nums">
                {item.salesMissingCostCount} / {item.salesMissingQuantityCount}
              </dd>
            </div>
          </dl>
        </li>
      ))}
    </ul>
  )
}

export function PendingPoliciesNote() {
  return (
    <details className="hm-surface-subtle rounded-xl p-3 text-xs">
      <summary className="cursor-pointer text-xs font-semibold text-[var(--hm-text)]">
        Fora desta confirmação
      </summary>
      <ul className="mt-2 flex flex-col gap-1 text-[11px] leading-snug text-[var(--hm-text-secondary)]">
        <li>O Painel consolida as fontes após a confirmação da abertura.</li>
        <li>Vincular ou mesclar com registro existente e alterar registro já confirmado.</li>
        <li>Vincular “operação em andamento” a uma aquisição real.</li>
        <li>Desfazer um lote confirmado. A exclusão em cascata continua proibida.</li>
        <li>Confirmar zeros em massa e exportar o relatório: aguardam decisão de produto.</li>
        <li>Estoque inicial e saldos de abertura: MIG-03. Fotografias patrimoniais: MIG-04.</li>
      </ul>
    </details>
  )
}

export function EffectStats({
  summary,
  settled = false,
}: {
  readonly summary: MigrationBatchEffectSummary
  /** Lote já confirmado: os rótulos falam de gravação concluída, não de gravação futura. */
  readonly settled?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dl aria-label="Efeito por tipo de linha" className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label={settled ? 'Vendas gravadas no histórico' : 'Vendas a gravar no histórico'} value={summary.salesReadyToConfirmCount} tone="gain" />
        <Stat label={settled ? 'Despesas gravadas no histórico' : 'Despesas a gravar no histórico'} value={summary.expensesReadyToConfirmCount} tone="gain" />
        <Stat
          label="Mantidas em revisão"
          value={summary.salesKeptInReviewCount + summary.expensesKeptInReviewCount}
        />
        <Stat label="Ignoradas" value={summary.salesIgnoredCount + summary.expensesIgnoredCount} />
        <Stat
          label="Origem já importada"
          value={summary.salesAlreadyExistingCount + summary.expensesAlreadyExistingCount}
        />
        <Stat
          label="Linhas bloqueadas"
          value={summary.salesBlockedCount + summary.expensesBlockedCount}
          tone={summary.salesBlockedCount + summary.expensesBlockedCount > 0 ? 'attention' : 'default'}
        />
        <Stat
          label="Conflitos (sem decisão / total)"
          value={`${summary.conflictsUnresolvedCount} / ${summary.conflictsTotalCount}`}
          tone={summary.conflictsUnresolvedCount > 0 ? 'attention' : 'default'}
        />
        <Stat label="Zeros confirmados por campo" value={summary.confirmedZeroFieldsCount} />
        <Stat label="Vendas com custo desconhecido" value={summary.confirmedAbsentCostCount} />
        <Stat label="Fora da seleção da prévia" value={summary.unselectedCandidateRowsCount} />
        <Stat label="Unidades vendidas" value={summary.totalSalesQuantity} />
        <Stat
          label={summary.confirmedAbsentCostCount > 0 ? 'Custo total (só as vendas com custo)' : 'Custo total das vendas'}
          value={formatBrlCents(summary.totalSalesCostAggregateCents)}
        />
        <Stat label="Receita total das vendas" value={formatBrlCents(summary.totalSalesRevenueAggregateCents)} />
        <Stat label="Total das despesas" value={formatBrlCents(summary.totalExpensesAggregateCents)} />
      </dl>
    </div>
  )
}

export function BlockerList({
  errors,
  labels,
  onOpenRow,
}: {
  readonly errors: readonly MigrationFieldValidationError[]
  readonly labels: Readonly<Record<string, string>>
  readonly onOpenRow: (rowId: string) => void
}) {
  const blocking = errors.filter((error) => error.severity === 'error' && error.rowId !== null)
  if (blocking.length === 0) {
    return null
  }
  const visible = blocking.slice(0, 12)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs font-semibold text-[var(--hm-attention)]">
        {blocking.length} pendência(s) impedem a confirmação
      </p>
      <ul aria-label="Pendências que impedem a confirmação" className="flex flex-col gap-1.5">
        {visible.map((error, index) => (
          <li
            key={`${error.rowId}-${error.field}-${error.code}-${index}`}
            className="hm-badge-attention flex min-w-0 flex-col gap-1 rounded-lg p-2 text-[11px] leading-snug sm:flex-row sm:items-center sm:justify-between"
          >
            <span className="min-w-0 break-words">
              <strong>{labels[error.rowId!] ?? 'Linha'}: </strong>
              {error.message}
            </span>
            <button
              type="button"
              onClick={() => onOpenRow(error.rowId!)}
              className="min-h-11 shrink-0 cursor-pointer rounded-lg border border-[var(--hm-attention-border)] px-3 text-xs font-semibold"
            >
              Abrir {labels[error.rowId!] ?? 'linha'}
            </button>
          </li>
        ))}
      </ul>
      {blocking.length > visible.length ? (
        <p className="text-[11px] text-[var(--hm-text-muted)]">
          Mostrando {visible.length} de {blocking.length}. Corrija estas e refaça a conferência para ver as demais.
        </p>
      ) : null}
    </div>
  )
}
