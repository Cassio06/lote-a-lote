import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createSupabaseSalesService } from '../../sales/supabaseSalesService'
import { SalesSection } from './SalesSection'
import { createService } from './saleTestService'

const row = {
  id: 'r1', product: 'GPU de teste', quantity: 2, batchId: 'lote-1', fileName: 'março.xlsx',
  year: 2026, month: 3, costCents: '1550', revenueCents: '1499',
}
const page = {
  companyId: 'empresa', nextAfter: null, items: [row, { ...row, id: 'r2', product: 'Cabo', costCents: null }],
  totals: { sales: 2, missingCost: 1, costCents: '1550', revenueCents: '2998', profitCents: '-51' },
}

function setup() {
  const user = userEvent.setup()
  const rpc = vi.fn().mockResolvedValue({ data: page })
  const { listLegacySales } = createSupabaseSalesService({ rpc } as unknown as SupabaseClient)
  const service = { ...createService(), listLegacySales }
  render(<SalesSection companyId="empresa" userId="user" service={service}
    onPendingMarkerChanged={vi.fn()} onSessionExpired={vi.fn()} />)
  const open = () => user.click(screen.getByRole('button', { name: 'Histórico (planilhas)' }))
  return { rpc, user, open }
}

describe('Vendas · Histórico das planilhas', () => {
  it('consulta apenas ao abrir, preserva competência, lote, custo ausente e lucro negativo', async () => {
    const { open, rpc, user } = setup()
    expect(rpc).not.toHaveBeenCalled()
    await open()
    const table = within(await screen.findByRole('table', { name: 'Vendas das planilhas' }))
    const [, gpu, cable] = table.getAllByRole('row')
    expect(gpu).toHaveTextContent('GPU de teste')
    expect(gpu).toHaveTextContent('03/2026')
    expect(gpu).not.toHaveTextContent(/\d\d\/03\/2026/)
    expect(within(gpu!).getByRole('cell', { name: '2' })).toBeInTheDocument()
    expect(gpu).toHaveTextContent('Lote de importação lote-1')
    expect(gpu).toHaveTextContent('-R$ 0,51')
    expect(within(cable!).getAllByText('Sem dado')).toHaveLength(2)
    const totals = screen.getByRole('region', { name: 'Totais do recorte' })
    expect(totals).toHaveTextContent('R$ 29,98')
    expect(totals).toHaveTextContent('R$ 15,50')
    expect(totals).toHaveTextContent('-R$ 0,51')
    expect(totals).toHaveTextContent('1 venda sem custo informado ficou fora')
    await user.click(screen.getByRole('button', { name: 'Vendas' }))
    expect(screen.queryByText('GPU de teste')).not.toBeInTheDocument()
  })

  it('navega pelo cursor e reinicia a paginação ao filtrar por mês e produto', async () => {
    const { open, rpc, user } = setup()
    rpc.mockResolvedValueOnce({ data: { ...page, nextAfter: 'r2' } })
    await open()
    await user.click(await screen.findByRole('button', { name: 'Próxima' }))
    expect(rpc).toHaveBeenLastCalledWith('query_legacy_sales', expect.objectContaining({ p_after: 'r2' }))
    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    fireEvent.change(screen.getByLabelText('Mês da venda'), { target: { value: '2026-03' } })
    await user.type(screen.getByLabelText('Produto'), ' GPU ')
    await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
    expect(rpc).toHaveBeenLastCalledWith('query_legacy_sales', {
      p_company_id: 'empresa', p_after: null, p_month: '2026-03', p_search: 'GPU',
    })
  })

  it('mantém nulos os totais sem nenhum custo e formata centavos acima do limite seguro de number', async () => {
    const { open, rpc } = setup()
    rpc.mockResolvedValueOnce({ data: { ...page, items: [{ ...row, costCents: null, revenueCents: '9007199254740993' }],
      totals: { sales: 1, missingCost: 1, revenueCents: '9007199254740993', costCents: null, profitCents: null },
    } })
    await open()
    const totals = await screen.findByRole('region', { name: 'Totais do recorte' })
    expect(within(totals).getAllByText('Sem dado')).toHaveLength(2)
    expect(totals).toHaveTextContent('R$ 90.071.992.547.409,93')
  })

  it('explica recorte vazio', async () => {
    const { open, rpc } = setup()
    rpc.mockResolvedValueOnce({ data: { ...page, items: [], totals: {
      sales: 0, missingCost: 0, revenueCents: null, costCents: null, profitCents: null,
    } } })
    await open()
    expect(await screen.findByText(/Nenhuma venda encontrada no histórico/)).toBeInTheDocument()
  })

  it('recusa resposta de outra empresa e permite repetir após 42501', async () => {
    const { open, rpc, user } = setup()
    rpc.mockResolvedValueOnce({ error: { code: '42501' } })
      .mockResolvedValueOnce({ data: { ...page, companyId: 'outra' } })
    await open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Acesso negado')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(screen.queryByText('GPU de teste')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText('GPU de teste')).toBeInTheDocument()
  })
})
