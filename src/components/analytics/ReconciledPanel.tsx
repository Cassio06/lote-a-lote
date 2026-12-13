/** Diagnóstico da BI-01. O cálculo mensal entre fontes é exibido no Painel. */
import { formatBrlCents } from '../../domain/acquisitions'
import type { CrossSourceOverlapDiagnostic, ReconciledMonthlyAnalyticsUnavailable } from '../../analytics'
import { monthLabel } from './analyticsModel'
import { Card, EmptyNote, Notice, ShortList } from './analyticsUi'
import { ROW_CLASS, SMALL_TEXT } from './analyticsStyles'

const MATCH_REASON_LABELS: Record<CrossSourceOverlapDiagnostic['matchReasons'][number], string> = {
  same_competence_month: 'mesmo mês de competência',
  similar_title: 'título parecido',
  equal_revenue: 'mesmo valor de venda',
}

export function ReconciledPanel({ report }: { readonly report: ReconciledMonthlyAnalyticsUnavailable }) {
  return (
    <Card
      descriptionAsHint
      id="titulo-bi-conciliada"
      title="Consolidado conciliado no Painel"
      description="Esta consulta mostra possíveis sobreposições entre as fontes."
    >
      <Notice tone="attention" role="note">
        <strong>Nenhum total foi calculado.</strong> {report.message}
      </Notice>

      <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-3">
        <div className="hm-surface-subtle min-w-0 rounded-xl p-3.5">
          <dt className="text-xs font-semibold text-[var(--hm-text-secondary)]">Meses com operações do aplicativo</dt>
          <dd className="mt-1 text-lg font-bold tabular-nums">{report.operationalMonthKeysPresent.length}</dd>
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-xl p-3.5">
          <dt className="text-xs font-semibold text-[var(--hm-text-secondary)]">Meses com histórico legado</dt>
          <dd className="mt-1 text-lg font-bold tabular-nums">{report.legacyMonthKeysPresent.length}</dd>
        </div>
        <div className="hm-surface-subtle min-w-0 rounded-xl p-3.5">
          <dt className="text-xs font-semibold text-[var(--hm-text-secondary)]">Meses nas duas fontes</dt>
          <dd className="mt-1 text-lg font-bold tabular-nums">{report.overlappingCompetenceKeys.length}</dd>
          {report.overlappingCompetenceKeys.length > 0 ? (
            <dd className="mt-0.5 text-xs text-[var(--hm-text-secondary)]">{report.overlappingCompetenceKeys.map(monthLabel).join(', ')}</dd>
          ) : null}
        </div>
      </dl>

      <section aria-labelledby="titulo-bi-sobreposicao" className="flex min-w-0 flex-col gap-2">
        <h3 id="titulo-bi-sobreposicao" className="text-sm font-bold text-[var(--hm-text)]">
          Possíveis sobreposições entre as fontes
        </h3>
        {report.potentialOverlapDiagnostics.length === 0 ? (
          <EmptyNote>Nenhuma venda do aplicativo se parece com um registro do histórico na janela consultada.</EmptyNote>
        ) : (
          <ShortList
            items={report.potentialOverlapDiagnostics}
            label="Possíveis sobreposições"
            render={(item) => (
              <li key={`${item.operationalSaleLineId}-${item.legacyRecordId}`} className={ROW_CLASS}>
                <p className="text-sm font-bold text-[var(--hm-text)]">{monthLabel(item.competenceKey)}</p>
                <p className={`${SMALL_TEXT} tabular-nums`}>
                  Aplicativo: {item.operationalItemTitle}, {formatBrlCents(item.operationalChargedAmountCents)}
                </p>
                <p className={`${SMALL_TEXT} tabular-nums`}>
                  Histórico: {item.legacyProductName}, {formatBrlCents(item.legacyTotalRevenueCents, 'valor não informado')}
                </p>
                <p className={SMALL_TEXT}>
                  Parecem iguais por: {item.matchReasons.map((reason) => MATCH_REASON_LABELS[reason]).join(', ')}. Confira os vínculos na abertura.
                </p>
              </li>
            )}
          />
        )}
      </section>
    </Card>
  )
}
