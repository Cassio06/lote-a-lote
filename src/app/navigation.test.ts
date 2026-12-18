import { describe, expect, it } from 'vitest'
import {
  MOBILE_MORE_ITEMS,
  MOBILE_NAV_ITEMS,
  NAV_GROUPS,
  NAV_ITEMS,
  NAV_TABS,
  navMenuIdOf,
  type NavSectionId,
} from './navigation'

describe('Menu enxuto (MENU-01)', () => {
  it('tem sete itens, na ordem combinada', () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual([
      'Início',
      'Estoque',
      'Aquisições',
      'Vendas',
      'Financeiro',
      'Inteligência',
      'Importação',
    ])
    expect(NAV_ITEMS.map((item) => item.id)).not.toEqual(expect.arrayContaining(['reservas']))
  })

  it('agrupa todos os itens do menu sem repetir nenhum', () => {
    const grouped = NAV_GROUPS.flatMap((group) => group.sections)
    expect(grouped).toEqual(NAV_ITEMS.map((item) => item.id))
  })

  it('barra do celular: Início, Estoque, Vendas e Financeiro; o resto fica em Mais', () => {
    expect(MOBILE_NAV_ITEMS.map((item) => item.label)).toEqual(['Início', 'Estoque', 'Vendas', 'Financeiro'])
    expect(MOBILE_MORE_ITEMS.map((item) => item.label)).toEqual(['Aquisições', 'Inteligência', 'Importação'])
  })

  it('Vendas tem as abas Vendas, Reservas e Trocas; Estoque tem Estoque e Alertas', () => {
    expect(NAV_TABS.vendas?.map((tab) => [tab.id, tab.label])).toEqual([
      ['vendas', 'Vendas'],
      ['reservas', 'Reservas'],
      ['trocas', 'Trocas'],
    ])
    expect(NAV_TABS.estoque?.map((tab) => [tab.id, tab.label])).toEqual([
      ['estoque', 'Estoque'],
      ['alertas', 'Alertas'],
    ])
    expect(Object.keys(NAV_TABS).sort()).toEqual(['estoque', 'vendas'])
  })

  it('os ids antigos continuam aceitos e apontam para o item pai', () => {
    const expected: Record<NavSectionId, string> = {
      inicio: 'inicio',
      estoque: 'estoque',
      aquisicoes: 'aquisicoes',
      vendas: 'vendas',
      financeiro: 'financeiro',
      inteligencia: 'inteligencia',
      importacao: 'importacao',
      reservas: 'vendas',
      trocas: 'vendas',
      alertas: 'estoque',
    }
    for (const [id, parent] of Object.entries(expected)) {
      expect(navMenuIdOf(id as NavSectionId)).toBe(parent)
    }
  })

  it('toda aba pertence a um item do menu e toda tela de aba é alcançável por ele', () => {
    for (const [parent, tabs] of Object.entries(NAV_TABS)) {
      expect(NAV_ITEMS.some((item) => item.id === parent)).toBe(true)
      for (const tab of tabs!) expect(navMenuIdOf(tab.id)).toBe(parent)
    }
  })
})
