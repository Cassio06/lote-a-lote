import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { GrowthSimulatorPanel } from './GrowthSimulatorPanel'
import { SIMULATOR_STORAGE_KEY } from './simulatorDraft'

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial))
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  }
}

function scenarioCard(name: RegExp) {
  return screen.getByRole('region', { name })
}

describe('GrowthSimulatorPanel', () => {
  it('abre com os dois cenários de exemplo e os resultados do exemplo', () => {
    render(<GrowthSimulatorPanel storage={memoryStorage()} />)
    expect(screen.getByText(/Valores de exemplo/)).toBeInTheDocument()
    const mei = scenarioCard(/Cenário 1: Hoje \(MEI\)/)
    const simples = scenarioCard(/Cenário 2: Microempresa/)
    expect(within(mei).getByLabelText('Nome do cenário')).toHaveValue('Hoje (MEI)')
    expect(within(mei).getByLabelText('DAS por mês (R$)')).toHaveValue('90,00')
    // MEI: 10.000 × 20% - 90 - 0 = 1.910; menos retirada de 800 = 1.110.
    const meiResult = within(mei).getByRole('group', { name: /Resultado de Hoje/ })
    expect(meiResult).toHaveTextContent('R$ 1.910,00')
    expect(meiResult).toHaveTextContent('R$ 1.110,00')
    expect(meiResult).toHaveTextContent('R$ 120.000,00') // faturamento em 12 meses
    // Simples: 2.000 - 400 - 300 = 1.300; menos retirada = 500.
    const simplesResult = within(simples).getByRole('group', { name: /Resultado de Microempresa/ })
    expect(simplesResult).toHaveTextContent('R$ 1.300,00')
    expect(simplesResult).toHaveTextContent('R$ 500,00')
    expect(within(simples).getByLabelText('Alíquota efetiva estimada (%)')).toHaveValue('4')
    expect(within(simples).getByLabelText('Honorários do contador por mês (R$)')).toHaveValue('300,00')
    expect(screen.getAllByText('A reserva separa dinheiro do caixa; não é gasto.')).toHaveLength(2)
    expect(
      screen.getByText('Estimativa gerencial. Impostos e enquadramento reais dependem do contador.'),
    ).toBeInTheDocument()
  })

  it('avisa quando o MEI passa do limite editável e some ao subir o limite', async () => {
    const user = userEvent.setup()
    render(<GrowthSimulatorPanel storage={memoryStorage()} />)
    const mei = scenarioCard(/Cenário 1/)
    // 120.000 em 12 meses contra o limite de exemplo de 110.000.
    expect(within(mei).getByText('Neste cenário o faturamento passa do limite do MEI.')).toBeInTheDocument()
    expect(within(scenarioCard(/Cenário 2/)).queryByText(/passa do limite/)).not.toBeInTheDocument()
    const limit = screen.getByLabelText('Limite anual do MEI usado na simulação')
    expect(limit).toHaveValue('110.000,00')
    await user.clear(limit)
    await user.type(limit, '130.000,00')
    expect(within(mei).queryByText(/passa do limite/)).not.toBeInTheDocument()
    expect(within(mei).getByText(/Ainda cabem R\$ 10\.000,00/)).toBeInTheDocument()
  })

  it('edita campos, nome e regime e recalcula', async () => {
    const user = userEvent.setup()
    render(<GrowthSimulatorPanel storage={memoryStorage()} />)
    const mei = scenarioCard(/Cenário 1/)
    await user.clear(within(mei).getByLabelText('Nome do cenário'))
    await user.type(within(mei).getByLabelText('Nome do cenário'), 'Plano B')
    const renamed = scenarioCard(/Cenário 1: Plano B/)
    await user.clear(within(renamed).getByLabelText('Faturamento mensal (R$)'))
    await user.type(within(renamed).getByLabelText('Faturamento mensal (R$)'), '5.000,00')
    // 5.000 × 20% - 90 = 910; menos 800 = 110.
    expect(within(renamed).getByRole('group', { name: /Resultado de Plano B/ })).toHaveTextContent('R$ 910,00')
    await user.selectOptions(within(renamed).getByLabelText('Regime'), 'simples')
    expect(within(renamed).queryByLabelText('DAS por mês (R$)')).not.toBeInTheDocument()
    expect(within(renamed).getByLabelText('Alíquota efetiva estimada (%)')).toBeInTheDocument()
  })

  it('mostra erro de campo inválido e não calcula até corrigir', async () => {
    const user = userEvent.setup()
    render(<GrowthSimulatorPanel storage={memoryStorage()} />)
    const mei = scenarioCard(/Cenário 1/)
    const margin = within(mei).getByLabelText('Margem bruta (%)')
    await user.clear(margin)
    await user.type(margin, 'abc')
    expect(margin).toHaveAttribute('aria-invalid', 'true')
    expect(within(mei).getByText('Corrija os campos destacados para ver o resultado.')).toBeInTheDocument()
    expect(within(mei).queryByRole('group', { name: /Resultado/ })).not.toBeInTheDocument()
    await user.clear(margin)
    await user.type(margin, '25,5')
    expect(within(mei).getByRole('group', { name: /Resultado/ })).toBeInTheDocument()
  })

  it('aceita no máximo 3 cenários e permite remover', async () => {
    const user = userEvent.setup()
    render(<GrowthSimulatorPanel storage={memoryStorage()} />)
    const add = screen.getByRole('button', { name: 'Adicionar cenário' })
    expect(screen.getAllByRole('region', { name: /^Cenário \d/ })).toHaveLength(2)
    await user.click(add)
    expect(screen.getAllByRole('region', { name: /^Cenário \d/ })).toHaveLength(3)
    expect(add).toBeDisabled()
    expect(screen.getByText('Limite de 3 cenários.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover Cenário 3' }))
    expect(screen.getAllByRole('region', { name: /^Cenário \d/ })).toHaveLength(2)
    expect(add).toBeEnabled()
  })

  it('guarda os cenários no armazenamento e os recupera na próxima abertura', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage()
    const first = render(<GrowthSimulatorPanel storage={storage} />)
    const mei = scenarioCard(/Cenário 1/)
    await user.clear(within(mei).getByLabelText('Faturamento mensal (R$)'))
    await user.type(within(mei).getByLabelText('Faturamento mensal (R$)'), '7.000,00')
    await user.click(screen.getByRole('button', { name: 'Adicionar cenário' }))
    const saved = JSON.parse(storage.getItem(SIMULATOR_STORAGE_KEY) ?? 'null') as { version: number; scenarios: { revenue: string }[] }
    expect(saved.version).toBe(1)
    expect(saved.scenarios).toHaveLength(3)
    expect(saved.scenarios[0]!.revenue).toBe('7.000,00')
    first.unmount()

    render(<GrowthSimulatorPanel storage={storage} />)
    expect(screen.getAllByRole('region', { name: /^Cenário \d/ })).toHaveLength(3)
    expect(within(scenarioCard(/Cenário 1/)).getByLabelText('Faturamento mensal (R$)')).toHaveValue('7.000,00')
  })

  it('ignora armazenamento corrompido ou de outra versão', () => {
    render(<GrowthSimulatorPanel storage={memoryStorage({ [SIMULATOR_STORAGE_KEY]: '{"version":99,"limit":"1","scenarios":[]}' })} />)
    expect(screen.getAllByRole('region', { name: /^Cenário \d/ })).toHaveLength(2)
    expect(screen.getByLabelText('Limite anual do MEI usado na simulação')).toHaveValue('110.000,00')
  })

  it('restaura o exemplo', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage()
    render(<GrowthSimulatorPanel storage={storage} />)
    await user.click(screen.getByRole('button', { name: 'Adicionar cenário' }))
    await user.clear(within(scenarioCard(/Cenário 1/)).getByLabelText('Faturamento mensal (R$)'))
    await user.type(within(scenarioCard(/Cenário 1/)).getByLabelText('Faturamento mensal (R$)'), '1,00')
    await user.click(screen.getByRole('button', { name: 'Restaurar exemplo' }))
    expect(screen.getAllByRole('region', { name: /^Cenário \d/ })).toHaveLength(2)
    expect(within(scenarioCard(/Cenário 1/)).getByLabelText('Faturamento mensal (R$)')).toHaveValue('10.000,00')
    expect(JSON.parse(storage.getItem(SIMULATOR_STORAGE_KEY)!).scenarios).toHaveLength(2)
  })

  describe('Usar meus últimos 3 meses', () => {
    it('não aparece sem dados', () => {
      render(<GrowthSimulatorPanel storage={memoryStorage()} recentSummary={null} />)
      expect(screen.queryByRole('button', { name: 'Usar meus últimos 3 meses' })).not.toBeInTheDocument()
    })

    it('preenche faturamento e margem só do cenário 1', async () => {
      const user = userEvent.setup()
      render(
        <GrowthSimulatorPanel
          storage={memoryStorage()}
          recentSummary={{ monthCount: 3, averageRevenueCents: 533_333n, marginBp: 2688 }}
        />,
      )
      expect(screen.getAllByRole('button', { name: 'Usar meus últimos 3 meses' })).toHaveLength(1)
      await user.click(screen.getByRole('button', { name: 'Usar meus últimos 3 meses' }))
      const mei = scenarioCard(/Cenário 1/)
      expect(within(mei).getByLabelText('Faturamento mensal (R$)')).toHaveValue('5.333,33')
      expect(within(mei).getByLabelText('Margem bruta (%)')).toHaveValue('26,88')
      expect(within(scenarioCard(/Cenário 2/)).getByLabelText('Faturamento mensal (R$)')).toHaveValue('10.000,00')
    })
  })
})
