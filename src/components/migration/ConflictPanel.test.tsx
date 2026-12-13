import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { MoneyCents } from '../../domain/contracts'
import type { ExistingLegacyRecordSummary, MigrationConflictAction } from '../../migration'
import { CANDIDATE_REVEAL_STEP, ConflictPanel, INITIAL_VISIBLE_CANDIDATES } from './ConflictPanel'
import { describeConflictCoverage, type ConflictWithCoverage } from './reviewModel'

type RecordKind = ExistingLegacyRecordSummary['recordKind']

const ALL_SIMILARITY: readonly MigrationConflictAction[] = [
  'import_as_distinct_occurrence',
  'discard_as_same_record',
  'keep_in_review_decide_later',
]

function record(kind: RecordKind, index: number): ExistingLegacyRecordSummary {
  const id = `rec-${kind}-${String(index).padStart(3, '0')}`
  return {
    recordId: id,
    recordKind: kind,
    companyId: 'comp-1',
    canonicalOriginKey: `origem-${id}`,
    provenance: {
      fileName: `arquivo-${index}.xlsx`,
      contentSha256: 'a'.repeat(64),
      sheetName: 'Março',
      sheetIndex: 0,
      rowNumber: index + 2,
      mappingVersion: 'mig-01.v1',
      importedByUserId: 'user-1',
      importedAt: '2026-11-01T10:00:00.000Z',
      preparedAt: '2026-11-01T10:00:00.000Z',
    },
    productOrLabel: kind === 'legacy_sale' ? `Produto parecido ${index}` : `Despesa parecida ${index}`,
    competence: { precision: 'month_only', businessDate: null, competenceYear: 2026, competenceMonth: 3 },
    quantity: kind === 'legacy_sale' ? 1 : null,
    unitCostCents: kind === 'legacy_sale' ? (10_000 as MoneyCents) : null,
    unitSalePriceCents: kind === 'legacy_sale' ? (15_000 as MoneyCents) : null,
    totalCostCents: null,
    totalRevenueCents: null,
    expenseAmountCents: kind === 'legacy_expense' ? (4_100 as MoneyCents) : null,
    expensePercentBasisPoints: null,
  }
}

interface ConflictOptions {
  readonly kind: RecordKind
  /** Quantos candidatos o servidor mostrou (e reconhece). */
  readonly shown: number
  readonly allowed?: readonly MigrationConflictAction[]
  readonly extra?: Partial<
    Pick<ConflictWithCoverage, 'candidateCoverage' | 'totalCandidateCount' | 'omittedCandidateCount'>
  >
}

function similarityConflict({
  kind,
  shown,
  allowed = ALL_SIMILARITY,
  extra = {},
}: ConflictOptions): ConflictWithCoverage {
  const similarRecords = Array.from({ length: shown }, (_, index) => record(kind, index + 1))
  return {
    kind: 'similar_cross_file_record',
    sourceScope: 'existing_record',
    resolutionScope: 'per_row',
    allowedActions: allowed,
    candidateIds: similarRecords.map((item) => `existing:${item.recordId}`),
    revisionDiffersFromExisting: false,
    existingRecord: null,
    similarRecords,
    intraBatchSimilarRows: [],
    fieldComparisons: [],
    message: 'Linha semelhante encontrada em outro arquivo.',
    ...extra,
  }
}

function renderPanel(
  conflict: ConflictWithCoverage,
  resolution = null as Parameters<typeof ConflictPanel>[0]['resolution'],
) {
  const onResolve = vi.fn()
  render(
    <ConflictPanel
      idBase="linha-1"
      conflict={conflict}
      resolution={resolution}
      requiresDecision
      serverErrors={[]}
      stale={false}
      onResolve={onResolve}
    />,
  )
  return onResolve
}

const compared = () => within(screen.getByRole('list', { name: 'Registros comparados' })).getAllByRole('listitem')

describe.each([
  { label: 'venda', kind: 'legacy_sale' as const, text: /Produto parecido/ },
  { label: 'despesa', kind: 'legacy_expense' as const, text: /Despesa parecida/ },
])('ConflictPanel · $label', ({ kind, text }) => {
  it('mostra cobertura completa com 101 candidatos e reconhece todos na decisão', async () => {
    const user = userEvent.setup()
    const conflict = similarityConflict({
      kind,
      shown: 101,
      extra: { candidateCoverage: 'complete', totalCandidateCount: 101, omittedCandidateCount: 0 },
    })
    const onResolve = renderPanel(conflict)

    const notice = screen.getByText(/Cobertura completa:/).closest('p')!
    expect(notice).toHaveTextContent(
      'o servidor comparou 101 candidato(s) e todos estão reconhecidos nesta decisão. Nenhum ficou de fora.',
    )
    expect(screen.getByText(/101 candidato\(s\) reconhecido\(s\)/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    // Os três caminhos reais seguem disponíveis; vincular continua fora (D-11/D-18).
    expect(screen.getByRole('radio', { name: 'É outra ocorrência legítima' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /É o mesmo registro/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Não sei agora/ })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /vincular|mesclar/i })).toBeNull()

    // A lista é limitada e cresce sob demanda, com o foco no primeiro registro novo.
    expect(compared()).toHaveLength(INITIAL_VISIBLE_CANDIDATES)
    expect(screen.getByText(/Mostrando 5 de 101 registro\(s\) comparado\(s\) recebidos\./)).toBeInTheDocument()
    expect(screen.getAllByText(text).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: `Mostrar mais ${CANDIDATE_REVEAL_STEP}` }))
    expect(compared()).toHaveLength(INITIAL_VISIBLE_CANDIDATES + CANDIDATE_REVEAL_STEP)
    expect(compared()[INITIAL_VISIBLE_CANDIDATES]).toHaveFocus()
    for (let guard = 0; guard < 6 && screen.queryByRole('button', { name: /Mostrar mais/ }); guard += 1) {
      await user.click(screen.getByRole('button', { name: /Mostrar mais/ }))
    }
    expect(compared()).toHaveLength(101)
    expect(screen.queryByRole('button', { name: /Mostrar mais/ })).toBeNull()
    expect(screen.getByText(/Mostrando 101 de 101/)).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: 'É outra ocorrência legítima' }))
    expect(onResolve).toHaveBeenCalledWith({
      action: 'import_as_distinct_occurrence',
      acknowledgedCandidateIds: conflict.candidateIds,
    })
    expect(onResolve.mock.calls[0]![0].acknowledgedCandidateIds).toHaveLength(101)
  })

  it('com mais de 200 candidatos e cobertura parcial, diz quantos faltam e só oferece o autorizado', async () => {
    const user = userEvent.setup()
    const conflict = similarityConflict({
      kind,
      shown: 200,
      allowed: ['discard_as_same_record', 'keep_in_review_decide_later'],
      extra: { candidateCoverage: 'partial_bounded', totalCandidateCount: 263, omittedCandidateCount: 63 },
    })
    const onResolve = renderPanel(conflict)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Cobertura parcial dos candidatos.')
    expect(alert).toHaveTextContent(
      'Você está vendo 200 de 263 candidato(s) semelhantes; 63 ficaram fora da lista e não foram comparados.',
    )
    expect(alert).toHaveTextContent('“É outra ocorrência legítima” não é oferecida')
    expect(screen.getByText(/200 de 263 candidato\(s\) reconhecido\(s\); 63 fora da lista/)).toBeInTheDocument()
    expect(screen.getByText(/mais 63 ficaram fora da lista do servidor/)).toBeInTheDocument()
    expect(screen.queryByText(/Cobertura completa/)).toBeNull()

    expect(screen.queryByRole('radio', { name: 'É outra ocorrência legítima' })).toBeNull()
    expect(screen.getAllByRole('radio')).toHaveLength(2)
    await user.click(screen.getByRole('radio', { name: /É o mesmo registro/ }))
    expect(onResolve).toHaveBeenCalledWith({
      action: 'discard_as_same_record',
      acknowledgedCandidateIds: conflict.candidateIds,
    })
    expect(onResolve.mock.calls[0]![0].acknowledgedCandidateIds).toHaveLength(200)
  })

  it('com cobertura parcial e ocorrência distinta autorizada pelo servidor, oferece com aviso claro', () => {
    renderPanel(
      similarityConflict({
        kind,
        shown: 200,
        extra: { candidateCoverage: 'partial_bounded', totalCandidateCount: 230, omittedCandidateCount: 30 },
      }),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('a decisão vale só para os candidatos mostrados')
    expect(screen.getByRole('radio', { name: 'É outra ocorrência legítima' })).toBeInTheDocument()
  })

  it('aceita cobertura parcial sem quantidade omitida e não inventa número', () => {
    renderPanel(
      similarityConflict({
        kind,
        shown: 200,
        allowed: ['keep_in_review_decide_later'],
        extra: { candidateCoverage: 'partial_bounded' },
      }),
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'o servidor limitou a lista e não informou quantos ficaram de fora',
    )
    expect(screen.getByText(/200 candidato\(s\) reconhecido\(s\)/)).toBeInTheDocument()
    expect(screen.getAllByRole('radio')).toHaveLength(1)
  })

  it('continua igual quando o servidor não envia os campos novos', async () => {
    const user = userEvent.setup()
    const conflict = similarityConflict({ kind, shown: 1 })
    expect('candidateCoverage' in conflict).toBe(false)
    const onResolve = renderPanel(conflict)
    expect(screen.queryByText(/Cobertura/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/1 candidato\(s\) reconhecido\(s\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Mostrar mais/ })).toBeNull()
    await user.click(screen.getByRole('radio', { name: /Não sei agora/ }))
    expect(onResolve).toHaveBeenCalledWith({
      action: 'keep_in_review_decide_later',
      acknowledgedCandidateIds: conflict.candidateIds,
    })
  })
})

describe('ConflictPanel · ações autorizadas', () => {
  it('não oferece decisão nenhuma quando o servidor não autoriza nenhuma', () => {
    renderPanel(similarityConflict({ kind: 'legacy_sale', shown: 2, allowed: [] }))
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.getByText(/O servidor não autorizou nenhuma decisão/)).toBeInTheDocument()
  })

  it('ignora ações que a interface não executa (vincular, atualizar) mesmo se autorizadas', () => {
    renderPanel(
      similarityConflict({
        kind: 'legacy_sale',
        shown: 2,
        allowed: ['discard_as_same_record', 'link_existing_pending_decision', 'refresh_review'],
      }),
    )
    expect(screen.getAllByRole('radio')).toHaveLength(1)
    expect(screen.getByText(/Vincular ou mesclar com um registro existente não está disponível/)).toBeInTheDocument()
  })

  it('na origem idêntica, só oferece manter o histórico quando o servidor autoriza', () => {
    const base = similarityConflict({ kind: 'legacy_sale', shown: 0 })
    const exact = (allowed: readonly MigrationConflictAction[]): ConflictWithCoverage => ({
      ...base,
      kind: 'exact_origin_already_confirmed',
      allowedActions: allowed,
      candidateIds: ['existing:rec-legacy_sale-001'],
      existingRecord: record('legacy_sale', 1),
    })
    const { unmount } = render(
      <ConflictPanel
        idBase="a"
        conflict={exact(['keep_existing_history'])}
        resolution={null}
        requiresDecision
        serverErrors={[]}
        stale={false}
        onResolve={vi.fn()}
      />,
    )
    expect(screen.getByRole('checkbox', { name: /Manter o histórico já confirmado/ })).toBeInTheDocument()
    unmount()
    render(
      <ConflictPanel
        idBase="b"
        conflict={exact([])}
        resolution={null}
        requiresDecision
        serverErrors={[]}
        stale={false}
        onResolve={vi.fn()}
      />,
    )
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText(/O servidor não autorizou nenhuma decisão/)).toBeInTheDocument()
  })
})

describe('ConflictPanel · tipo original do registro comparado', () => {
  function exactCrossType(recordKind: RecordKind): ConflictWithCoverage {
    const existing = record(recordKind, 1)
    return {
      ...similarityConflict({
        kind: recordKind,
        shown: 0,
        allowed: ['keep_existing_history', 'link_existing_pending_decision'],
      }),
      kind: 'exact_origin_already_confirmed',
      candidateIds: [`existing:${existing.recordId}`],
      revisionDiffersFromExisting: true,
      existingRecord: existing,
      message: 'Esta origem já foi confirmada.',
    }
  }

  it.each([
    { recordKind: 'legacy_expense' as const, rowKind: 'sales' as const, recorded: 'despesa legada', edited: 'venda' },
    { recordKind: 'legacy_sale' as const, rowKind: 'expense' as const, recorded: 'venda legada', edited: 'despesa' },
  ])(
    'avisa que o registro foi gravado como $recorded e a linha é $edited, sem olhar a proveniência',
    ({ recordKind, rowKind, recorded, edited }) => {
      render(
        <ConflictPanel
          idBase="x"
          conflict={exactCrossType(recordKind)}
          rowKind={rowKind}
          resolution={null}
          requiresDecision
          serverErrors={[]}
          stale={false}
          onResolve={vi.fn()}
        />,
      )
      const note = screen.getByRole('note')
      expect(note).toHaveTextContent('Tipo diferente do desta linha.')
      expect(note).toHaveTextContent(`Há registro gravado como ${recorded}`)
      expect(note).toHaveTextContent(`esta linha está sendo editada como ${edited}`)
      expect(note).toHaveTextContent('não é reclassificado')
      // O cartão do registro diz o tipo original e usa os campos desse tipo.
      expect(screen.getByText(`Gravado como ${recorded}`)).toBeInTheDocument()
      expect(screen.getByRole('checkbox', { name: /Manter o histórico já confirmado/ })).toBeInTheDocument()
      expect(screen.queryByRole('checkbox', { name: /vincular/i })).toBeNull()
    },
  )

  it('não avisa quando o tipo coincide ou quando a linha não informa o tipo', () => {
    const { unmount } = render(
      <ConflictPanel
        idBase="x"
        conflict={exactCrossType('legacy_sale')}
        rowKind="sales"
        resolution={null}
        requiresDecision
        serverErrors={[]}
        stale={false}
        onResolve={vi.fn()}
      />,
    )
    expect(screen.queryByRole('note')).toBeNull()
    expect(screen.getByText('Gravado como venda legada')).toBeInTheDocument()
    unmount()
    render(
      <ConflictPanel
        idBase="y"
        conflict={exactCrossType('legacy_expense')}
        resolution={null}
        requiresDecision
        serverErrors={[]}
        stale={false}
        onResolve={vi.fn()}
      />,
    )
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('describeConflictCoverage', () => {
  const base = similarityConflict({ kind: 'legacy_sale', shown: 3 })
  it('trata a ausência dos campos como cobertura completa', () => {
    expect(describeConflictCoverage(base)).toEqual({ coverage: 'complete', seen: 3, total: 3, omitted: 0 })
  })
  it('deriva o omitido do total e trata contradição como parcial', () => {
    expect(describeConflictCoverage({ ...base, totalCandidateCount: 10 })).toEqual({
      coverage: 'partial_bounded',
      seen: 3,
      total: 10,
      omitted: 7,
    })
    expect(
      describeConflictCoverage({ ...base, candidateCoverage: 'complete', omittedCandidateCount: 2 }),
    ).toMatchObject({
      coverage: 'partial_bounded',
      omitted: 2,
      total: 5,
    })
  })
  it('descarta valores inválidos em vez de exibir números sem sentido', () => {
    expect(describeConflictCoverage({ ...base, totalCandidateCount: Number.NaN, omittedCandidateCount: -4 })).toEqual({
      coverage: 'complete',
      seen: 3,
      total: 3,
      omitted: 0,
    })
  })
})
