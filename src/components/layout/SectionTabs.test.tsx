import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { NAV_TABS, type NavSectionId } from '../../app/navigation'
import { SectionTabs } from './SectionTabs'
import { SECTION_TABPANEL_ID } from './sectionTabIds'

function Harness({ initial = 'vendas' as NavSectionId }) {
  const [selected, setSelected] = useState<NavSectionId>(initial)
  return (
    <>
      <SectionTabs label="Telas de vendas" tabs={NAV_TABS.vendas!} selected={selected} onSelect={setSelected} />
      <div role="tabpanel" id={SECTION_TABPANEL_ID}>{selected}</div>
    </>
  )
}

describe('SectionTabs', () => {
  it('expõe tablist, tabs e a aba atual', () => {
    render(<Harness />)
    expect(screen.getByRole('tablist', { name: 'Telas de vendas' })).toBeVisible()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Vendas', 'Reservas', 'Trocas'])
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1])
    for (const tab of tabs) expect(tab).toHaveAttribute('aria-controls', SECTION_TABPANEL_ID)
  })

  it('setas, Home e End movem o foco e a seleção', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    screen.getByRole('tab', { name: 'Vendas' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Reservas' })).toHaveFocus()
    expect(screen.getByRole('tab', { name: 'Reservas' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('reservas')
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Vendas' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Trocas' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Vendas' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Trocas' })).toHaveAttribute('aria-selected', 'true')
  })

  it('a faixa rola na horizontal sem alargar a página', () => {
    render(<Harness />)
    expect(screen.getByTestId('abas-secao')).toHaveClass('overflow-x-auto', 'max-w-full', 'min-w-0')
  })

  it('mostra a contagem de uma aba no nome acessível', () => {
    render(
      <SectionTabs
        label="Telas de estoque"
        tabs={NAV_TABS.estoque!}
        selected="estoque"
        onSelect={() => undefined}
        badges={{ alertas: { count: 5, label: '5 avisos na fila' } }}
      />,
    )
    expect(screen.getByRole('tab', { name: 'Alertas, 5 avisos na fila' })).toHaveTextContent('5')
  })
})
