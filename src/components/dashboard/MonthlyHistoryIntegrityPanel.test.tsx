import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Bi04DashboardInputs } from '../../analytics'
import { rawEvidence, type RawMonthSpec } from '../../analytics/bi04MonthlyHistoryTestFixtures'
import {
  createFixtureDashboardService,
  FIXTURE_BUSINESS_DATE,
  FIXTURE_COMPANY_ID,
  FIXTURE_USER_ID,
  MONTHLY_HISTORY_SCOPE,
  monthlyHistoryEvidence,
  openingState,
} from './dashboardFixtures'
import { DashboardSection } from './DashboardSection'
import { createDefaultDashboardQuery } from './dashboardModel'

const QUERY = { ...createDefaultDashboardQuery(FIXTURE_BUSINESS_DATE), source: 'reconciled' as const }
const MONTHS: readonly RawMonthSpec[] = [
  { key: '2026-02', seed: 1 },
  { key: '2026-03', seed: 2, linkCounts: { pendingValueDecision: 1, notReviewed: 1 } },
]

async function renderCard(over: Partial<Bi04DashboardInputs>, query = QUERY) {
  render(
    <DashboardSection
      userId={FIXTURE_USER_ID}
      companyId={FIXTURE_COMPANY_ID}
      companyName="Loja Sintética"
      timezone="America/Sao_Paulo"
      service={createFixtureDashboardService({ openingState: { status: 'loaded', data: openingState() }, ...over })}
      initialView={{ scopeKey: `${FIXTURE_USER_ID}:${FIXTURE_COMPANY_ID}`, query }}
      onNavigate={vi.fn()}
      onSessionExpired={vi.fn()}
      onDownload={vi.fn()}
    />,
  )
  await screen.findByRole('heading', { name: 'Para hoje' })
  fireEvent.click(screen.getByText('Ver análises do negócio'))
  return screen.getByRole('heading', { name: 'Consolidado conciliado' }).closest('section') as HTMLElement
}

const plain = (node: HTMLElement) => node.textContent!.replace(/\u00A0/g, ' ')
const evidence = (raw: unknown) => ({ monthlyHistoryEvidence: monthlyHistoryEvidence(raw) })

describe('Painel · Consolidado conciliado · integridade da base mensal', () => {
  it('base gravada confere: mostra janela e meses, destaca vínculo pendente e não diz que algo está conciliado', async () => {
    const card = await renderCard(evidence(rawEvidence('unchanged', MONTHLY_HISTORY_SCOPE, { attested: MONTHS })))
    const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })

    expect(plain(section)).toContain('A base gravada na confirmação confere com a leitura atual.')
    expect(plain(section)).toContain('2 meses a partir de fev/2026')
    const list = within(section).getByRole('list', { name: 'Meses da base com mudança ou vínculo pendente' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(plain(within(list).getByText('mar/2026').closest('li')!)).toContain('2 registros legados sem vínculo resolvido')
    expect(plain(section)).toContain('Esta verificação não concilia nenhum mês e não altera os totais do consolidado.')
    expect(plain(section)).not.toMatch(/R\$|lucro|receita/i)
    // Os meses seguem bloqueados no consolidado, ao lado do diagnóstico: base íntegra não é mês conciliado.
    const months = within(card).getByRole('list', { name: 'Situação de cada mês no consolidado' })
    expect(plain(within(months).getByText('fev/2026').closest('li')!)).toContain('Bloqueado por sobreposição ou cobertura')
    expect(plain(within(months).getByText('mar/2026').closest('li')!)).toContain('Bloqueado por sobreposição ou cobertura')
    expect(within(card).queryByText('Conciliado com prova')).not.toBeInTheDocument()
  })

  it('o diagnóstico não altera nenhum número, mês ou lacuna do cartão', async () => {
    const baseline = plain(await renderCard({}))
    cleanup()
    for (const raw of [
      rawEvidence('unchanged', MONTHLY_HISTORY_SCOPE, { attested: MONTHS }),
      rawEvidence('changed', MONTHLY_HISTORY_SCOPE, { attested: MONTHS, live: [{ key: '2026-02', seed: 9 }, MONTHS[1]!], liveDigestSeed: 4 }),
      { status: 'opening_without_monthly_proof', companyId: FIXTURE_COMPANY_ID },
    ]) {
      const card = await renderCard(evidence(raw))
      const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })
      const rest = plain(card).replace(plain(section), '')
      // O texto restante do cartão é idêntico ao de quem não pediu a prova: totais, meses e lacunas.
      expect(rest.replace(/Base mensal da abertura/, '')).toBe(baseline)
      cleanup()
    }
  })

  it('base mudou: aviso com os meses afetados, sem liberar mês', async () => {
    const live: RawMonthSpec[] = [{ key: '2026-02', seed: 1 }, { key: '2026-03', seed: 33, linkCounts: { pendingValueDecision: 1, notReviewed: 1 } }]
    const card = await renderCard(evidence(rawEvidence('changed', MONTHLY_HISTORY_SCOPE, { attested: MONTHS, live, liveDigestSeed: 4 })))
    const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })

    expect(plain(section)).toContain('O conteúdo da base mensal mudou depois da confirmação.')
    expect(plain(section)).toContain('Meses afetados: mar/2026.')
    expect(plain(section)).toContain('Nenhum mês é liberado por esta verificação.')
    const item = within(section).getByText('mar/2026').closest('li')!
    expect(plain(item)).toContain('operações do aplicativo mudaram')
    expect(plain(item)).toContain('histórico legado mudou')
  })

  it.each<[string, unknown, string]>([
    ['sem prova', { status: 'opening_without_monthly_proof', companyId: FIXTURE_COMPANY_ID }, 'Esta abertura não tem prova mensal gravada.'],
    ['abertura indisponível', { status: 'opening_unavailable', companyId: FIXTURE_COMPANY_ID }, 'A leitura da prova mensal não encontrou a abertura.'],
    ['resumo divergente', { status: 'attested_rows_digest_mismatch', companyId: FIXTURE_COMPANY_ID }, 'A prova mensal gravada não confere com o próprio resumo.'],
  ])('estado %s aparece como aviso com o motivo', async (_label, raw, headline) => {
    const card = await renderCard(evidence(raw))
    const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })
    expect(plain(section)).toContain(headline)
    expect(within(section).queryByRole('list')).not.toBeInTheDocument()
  })

  it('leitura viva indisponível mostra o mês que não pôde ser lido', async () => {
    const card = await renderCard(
      evidence({
        status: 'live_read_unavailable',
        companyId: FIXTURE_COMPANY_ID,
        liveSource: { status: 'unavailable', reason: 'month_unreadable', competenceKey: '2026-03' },
      }),
    )
    const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })
    expect(plain(section)).toContain('Não foi possível reler a base mensal atual.')
    expect(plain(section)).toContain('O mês mar/2026 não pôde ser lido agora.')
  })

  it('erro de leitura degrada com o motivo e o cartão segue utilizável', async () => {
    const card = await renderCard({ monthlyHistoryEvidence: { status: 'unavailable', reason: 'permission_denied' } })
    const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })
    expect(plain(section)).toContain('Não foi possível verificar a base mensal agora.')
    expect(plain(section)).toContain('Motivo: sem permissão para consultar esta fonte.')
    expect(plain(card)).toContain('Não foi possível conferir o histórico e a operação na mesma leitura')
  })

  it('resposta de outra empresa degrada como escopo divergente', async () => {
    const card = await renderCard(
      evidence(rawEvidence('unchanged', { ...MONTHLY_HISTORY_SCOPE, companyId: 'outra-empresa' }, { attested: MONTHS })),
    )
    const section = within(card).getByRole('region', { name: 'Base mensal da abertura' })
    expect(plain(section)).toContain('Não foi possível verificar a base mensal agora.')
    expect(plain(section)).toContain('Motivo: resposta da fonte não corresponde ao recorte solicitado.')
  })

  it('sem leitura da prova (ou fora da visão conciliada) o cartão não ganha seção nova', async () => {
    const card = await renderCard({})
    expect(within(card).queryByRole('region', { name: 'Base mensal da abertura' })).not.toBeInTheDocument()
  })
})
