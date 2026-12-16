import { DataTable } from '../ui/DataTable'
/**
 * Caixa efetivo: dinheiro que entrou e saiu nas datas reais. Sempre mostra a janela e o escopo
 * (empresa inteira ou só o que é verificável para a aquisição filtrada), e distingue os quatro
 * estados do contrato: disponível, omitido na consulta, não se aplica ao legado e fora de escopo.
 */
import { formatBrlCents } from '../../domain/acquisitions'
import type {
  CashSeriesFilterScope,
  LegacyCashSeriesUnavailable,
  OperationalCashSeriesResult,
  UnsupportedCashFilterDimension,
} from '../../analytics'
import { PRIMARY_BUTTON } from '../finance/financeStyles'
import { describeWindow, monthLabel } from './analyticsModel'
import { Card, EmptyNote, Notice, Stat } from './analyticsUi'
import { SMALL_TEXT } from './analyticsStyles'

const SCOPE_LABELS: Record<CashSeriesFilterScope['scopeKind'], string> = {
  company_wide: 'Empresa inteira',
  acquisition_verifiable_only: 'Só o que é verificável para a aquisição filtrada',
  company_wide_ignoring_unsupported_unit_filters: 'Empresa inteira (filtros por peça não se aplicam ao caixa)',
  acquisition_verifiable_ignoring_unsupported_unit_filters: 'Aquisição filtrada, só o verificável (filtros por peça não se aplicam ao caixa)',
}

const FILTER_LABELS: Record<UnsupportedCashFilterDimension, string> = {
  category: 'categoria',
  condition: 'condição',
  salesChannel: 'canal de venda',
}

export interface CashPanelProps {
  readonly cashSeries: OperationalCashSeriesResult | LegacyCashSeriesUnavailable
  readonly onIncludeCash?: () => void
}

export function CashPanel({ cashSeries, onIncludeCash }: CashPanelProps) {
  const description = 'Dinheiro que realmente entrou e saiu, na data efetiva. Não segue o mês da venda e não redistribui o lucro.'

  if (cashSeries.status === 'not_applicable_legacy_no_cash') {
    return (
      <Card id="titulo-bi-caixa" title="Caixa efetivo" description={description}>
        <EmptyNote>
          <strong>Não se aplica ao histórico legado.</strong> O histórico importado registra vendas e despesas por mês de referência, mas não cria
          movimentos de caixa. Para ver o caixa, use a fonte “Operações do aplicativo”.
        </EmptyNote>
      </Card>
    )
  }

  if (cashSeries.status === 'omitted_by_query') {
    return (
      <Card id="titulo-bi-caixa" title="Caixa efetivo" description={description}>
        <EmptyNote>
          <strong>Caixa omitido nesta consulta.</strong> Os meses mostram só mês de referência: nenhum valor de caixa foi zerado ou estimado. Inclua o
          caixa para ver a janela e o escopo dos movimentos.
        </EmptyNote>
        {onIncludeCash ? (
          <button type="button" onClick={onIncludeCash} className={`${PRIMARY_BUTTON} self-start`}>
            Incluir caixa efetivo
          </button>
        ) : null}
      </Card>
    )
  }

  const cashWindow = cashSeries.cashWindow
  const scope = cashSeries.filterScope
  const gap = cashSeries.unattributedCash
  const sameAsCompany = scope.scopeKind === 'company_wide' || scope.scopeKind === 'company_wide_ignoring_unsupported_unit_filters'

  return (
    <Card id="titulo-bi-caixa" title="Caixa efetivo" description={description}>
      <dl className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Stat label="Janela do caixa">
          {cashWindow.kind === 'query_period'
            ? describeWindow(cashWindow.startMonth, cashWindow.endMonth)
            : 'Todo o histórico carregado (sem janela declarada)'}
        </Stat>
        <Stat label="Escopo" note={scope.note}>
          {SCOPE_LABELS[scope.scopeKind]}
        </Stat>
      </dl>

      {scope.unsupportedActiveFilters.length > 0 ? (
        <Notice tone="attention">
          Filtro de {scope.unsupportedActiveFilters.map((filter) => FILTER_LABELS[filter]).join(', ')} não se aplica ao caixa: os movimentos
          não têm peça, condição ou canal. O caixa abaixo não foi reduzido por esse filtro.
        </Notice>
      ) : null}

      <section aria-labelledby="titulo-bi-caixa-totais" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi-caixa-totais" className="text-sm font-bold text-[var(--hm-text)]">
          {sameAsCompany ? 'Totais da janela' : 'Totais do escopo filtrado'}
        </h3>
        <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-3">
          <Stat label="Entradas" note={`${cashSeries.totalEntryCount} movimento(s)`}>
            {formatBrlCents(cashSeries.totalInflowsCents)}
          </Stat>
          <Stat label="Saídas">{formatBrlCents(cashSeries.totalOutflowsCents)}</Stat>
          <Stat label="Saldo líquido">{formatBrlCents(cashSeries.totalNetCashFlowCents)}</Stat>
        </dl>
        {!sameAsCompany ? (
          <>
            <h3 className="mt-1 text-sm font-bold text-[var(--hm-text)]">Total da empresa na mesma janela</h3>
            <p className={SMALL_TEXT}>Para comparar: o caixa da empresa inteira, sem o recorte da aquisição.</p>
            <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-3">
              <Stat label="Entradas" note={`${cashSeries.companyCashWindowTotals.entryCount} movimento(s)`}>
                {formatBrlCents(cashSeries.companyCashWindowTotals.inflowsCents)}
              </Stat>
              <Stat label="Saídas">{formatBrlCents(cashSeries.companyCashWindowTotals.outflowsCents)}</Stat>
              <Stat label="Saldo líquido">{formatBrlCents(cashSeries.companyCashWindowTotals.netCashFlowCents)}</Stat>
            </dl>
          </>
        ) : null}
      </section>

      <section aria-labelledby="titulo-bi-caixa-lacuna" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi-caixa-lacuna" className="text-sm font-bold text-[var(--hm-text)]">
          Movimentos sem atribuição
        </h3>
        {gap.hasUnattributedEntries ? (
          <Notice tone="attention" role="note">
            {gap.entryCount} movimento(s) de venda mista ou sem vínculo verificável ficaram no nível da empresa: entradas{' '}
            {formatBrlCents(gap.inflowsCents)}, saídas {formatBrlCents(gap.outflowsCents)}. Não foram rateados entre aquisições.
          </Notice>
        ) : (
          <EmptyNote>Nenhum movimento ficou sem atribuição neste escopo.</EmptyNote>
        )}
      </section>

      <section aria-labelledby="titulo-bi-caixa-meses" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi-caixa-meses" className="text-sm font-bold text-[var(--hm-text)]">
          Caixa por mês de efeito
        </h3>
        <DataTable
          label="Entradas, saídas e saldo de caixa por mês, na data efetiva do movimento"
          rows={cashSeries.byMonth}
          rowKey={(point) => point.competenceKey}
          columns={[
            { label: "Mês", cell: (point) => monthLabel(point.competenceKey) },
            { label: "Entradas", numeric: true, cell: (point) => formatBrlCents(point.inflowsCents) },
            { label: "Saídas", numeric: true, cell: (point) => formatBrlCents(point.outflowsCents) },
            { label: "Saldo", numeric: true, cell: (point) => formatBrlCents(point.netCashFlowCents) },
          ]}
        />
      </section>
    </Card>
  )
}
