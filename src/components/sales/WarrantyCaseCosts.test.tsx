import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { WarrantyCostOperations } from '../../sales/warrantyCosts'
import { WarrantyCaseCosts } from './WarrantyCaseCosts'

afterEach(() => sessionStorage.clear())

it('registra a pagar, consulta tentativa sem resposta e só oferece cancelamento para custo aberto', async () => {
  const user = userEvent.setup()
  const manage = vi.fn<WarrantyCostOperations['manageWarrantyCost']>().mockResolvedValue({
    ok: false, code: 'network', message: 'Sem resposta',
  })
  const check = vi.fn<WarrantyCostOperations['checkWarrantyCost']>().mockResolvedValue({ ok: true, data: 'committed' })
  const refresh = vi.fn()
  const target = { companyId: 'empresa', saleId: 'venda', caseId: 'atendimento' }
  render(<WarrantyCaseCosts target={target} today="2026-12-17" locked={false} onRefresh={refresh} onSessionExpired={vi.fn()}
    service={{ manageWarrantyCost: manage, checkWarrantyCost: check }} costs={[{
      id: 'pago', caseId: target.caseId, type: 'parts', amountCents: '1000', date: '2026-12-17',
      description: 'Peça usada', status: 'paid', version: 1, dueOn: null, cancelReason: null,
    }, {
      id: 'aberto', caseId: target.caseId, type: 'shipping', amountCents: '500', date: '2026-12-17',
      description: 'Frete', status: 'open', version: 1, dueOn: '2026-12-18', cancelReason: null,
    }]} />)
  expect(screen.getAllByRole('button', { name: 'Cancelar custo' })).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Adicionar custo' }))
  await user.type(screen.getByLabelText('Descrição do custo'), 'Frete adicional')
  await user.type(screen.getByLabelText('Valor do custo (R$)'), '12,34')
  await user.selectOptions(screen.getByLabelText('Pagamento', { exact: true }), 'later')
  expect(screen.queryByLabelText('Forma de pagamento')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Registrar custo' }))
  expect(manage).toHaveBeenCalledWith(target, expect.any(String), {
    action: 'add', type: 'parts', date: '2026-12-17', description: 'Frete adicional',
    amountCents: 1234, dueOn: '2026-12-17',
  })
  expect(JSON.stringify(sessionStorage)).not.toContain('Frete adicional')
  await user.click(await screen.findByRole('button', { name: 'Verificar custo no servidor' }))
  expect(check).toHaveBeenCalledWith(target.companyId, manage.mock.calls[0]![1], false)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(sessionStorage.length).toBe(0)
})
