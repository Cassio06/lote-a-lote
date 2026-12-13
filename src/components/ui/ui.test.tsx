// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { DataTable } from './DataTable'
import { FilterBar } from './FilterBar'
import { InfoHint } from './InfoHint'

afterEach(cleanup)

it('abre uma linha da tabela com clique, Enter e Espaço', async () => {
  const user = userEvent.setup()
  const onClick = vi.fn()
  render(<DataTable label="Unidades" rows={['GPU-01']} rowKey={(sku) => sku}
    columns={[{ label: 'SKU', cell: (sku) => sku }]}
    openRow={(sku) => ({ label: `Abrir ${sku}`, onClick })} />)

  const row = screen.getByRole('button', { name: 'Abrir GPU-01' })
  await user.tab()
  expect(row).toHaveFocus()
  await user.keyboard('{Enter} ')
  await user.click(row)
  expect(onClick).toHaveBeenCalledTimes(3)
  expect(screen.getByRole('cell')).toHaveTextContent('GPU-01')
})

it('mostra filtros ativos e aplica com Enter ou pelo painel', async () => {
  const user = userEvent.setup()
  const onRemove = vi.fn()
  const onClear = vi.fn()
  const onApply = vi.fn((event: React.FormEvent<HTMLFormElement>) => event.preventDefault())
  const props = { search: 'GPU', searchLabel: 'Buscar', onSearchChange: vi.fn(), onRemove, onClear, onApply }
  const { rerender } = render(<FilterBar {...props} chips={[{ id: 'gpu', label: 'GPU' }]}>
    <label>Condição <select><option>Usado</option></select></label>
  </FilterBar>)

  const toggle = screen.getByRole('button', { name: 'Filtros (1)' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByRole('searchbox'))
  await user.keyboard('{Enter}')
  expect(onApply).toHaveBeenCalledTimes(1)
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('combobox', { name: 'Condição' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Aplicar busca e filtros' }))
  expect(onApply).toHaveBeenCalledTimes(2)
  await user.keyboard('{Escape}')
  expect(toggle).toHaveFocus()
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByRole('button', { name: 'Remover GPU' }))
  await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
  expect(onRemove).toHaveBeenCalledExactlyOnceWith('gpu')
  expect(onClear).toHaveBeenCalledOnce()
  rerender(<FilterBar {...props} chips={[]}>{null}</FilterBar>)
  expect(screen.getByRole('button', { name: 'Filtros' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Limpar filtros' })).toBeNull()
})

it('expõe a descrição do ícone ao focar e tocar e fecha com Escape ou ao sair', async () => {
  const user = userEvent.setup()
  render(<><InfoHint label="Sobre a idade">Data de referência da empresa.</InfoHint><button>Sair</button></>)
  const hint = screen.getByRole('button', { name: 'Sobre a idade' })
  expect(hint).toHaveAccessibleDescription('Data de referência da empresa.')
  expect(screen.queryByRole('tooltip')).toBeNull()
  await user.tab()
  expect(hint).toHaveFocus()
  expect(screen.getByRole('tooltip')).toBeVisible()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('tooltip')).toBeNull()
  await user.pointer([{ keys: '[TouchA>]', target: hint }, '[/TouchA]'])
  expect(screen.getByRole('tooltip')).toBeVisible()
  await user.tab()
  expect(screen.queryByRole('tooltip')).toBeNull()
})
