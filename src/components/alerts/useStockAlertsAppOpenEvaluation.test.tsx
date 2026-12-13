import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FIXTURE_COMPANY_ID, FIXTURE_USER_ID, createFixtureStockAlertsService } from './alertsFixtures'
import { useStockAlertsAppOpenEvaluation, resetStockAlertsAppOpenEvaluations } from './useStockAlertsAppOpenEvaluation'

function setup(overrides: Partial<Parameters<typeof useStockAlertsAppOpenEvaluation>[0]> = {}) {
  const service = createFixtureStockAlertsService()
  const onSessionExpired = vi.fn()
  const options = { service, companyId: FIXTURE_COMPANY_ID, userId: FIXTURE_USER_ID, onSessionExpired, ...overrides }
  const hook = renderHook((props: typeof options) => useStockAlertsAppOpenEvaluation(props), { initialProps: options })
  return { service, onSessionExpired, options, ...hook }
}

describe('verificação ao abrir o app', () => {
  it('começa verificando, executa app_open e devolve as contagens para a navegação', async () => {
    const { result, service } = setup()
    expect(result.current.status).toBe('running')
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(1)
    expect(service.callsOf('evaluateOnAppOpen')[0]!.args[0]).toEqual({ companyId: FIXTURE_COMPANY_ID, trigger: 'app_open' })
    expect(result.current.result).toMatchObject({ actionableCount: 5, unreadCount: 6, suspendedCount: 2 })
  })

  it('compartilha uma única chamada entre montagens do mesmo escopo', async () => {
    const service = createFixtureStockAlertsService()
    const options = { service, companyId: FIXTURE_COMPANY_ID, userId: FIXTURE_USER_ID }
    const first = renderHook(() => useStockAlertsAppOpenEvaluation(options))
    const second = renderHook(() => useStockAlertsAppOpenEvaluation(options))
    await waitFor(() => expect(first.result.current.status).toBe('done'))
    await waitFor(() => expect(second.result.current.status).toBe('done'))
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(1)
  })

  it('não verifica enquanto estiver desligado ou sem sessão', async () => {
    const off = setup({ enabled: false })
    await Promise.resolve()
    expect(off.result.current.status).toBe('idle')
    expect(off.service.callsOf('evaluateOnAppOpen')).toHaveLength(0)

    const noUser = setup({ userId: null })
    await Promise.resolve()
    expect(noUser.result.current.status).toBe('idle')
    expect(noUser.service.callsOf('evaluateOnAppOpen')).toHaveLength(0)
  })

  it('registra a falha, permite repetir e não guarda o erro como sucesso', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('evaluateOnAppOpen', 'network', 'Não foi possível falar com o servidor. Verifique a conexão.')
    const { result } = renderHook(() => useStockAlertsAppOpenEvaluation({ service, companyId: FIXTURE_COMPANY_ID, userId: FIXTURE_USER_ID }))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.errorCode).toBe('network')
    expect(result.current.result).toBeNull()
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(2)
    expect(result.current.errorMessage).toBeNull()
  })

  it('avisa o integrador quando a sessão expirou', async () => {
    const service = createFixtureStockAlertsService()
    service.failNext('evaluateOnAppOpen', 'session_expired', 'Sua sessão expirou. Entre novamente para continuar.')
    const onSessionExpired = vi.fn()
    const { result } = renderHook(() => useStockAlertsAppOpenEvaluation({ service, companyId: FIXTURE_COMPANY_ID, userId: FIXTURE_USER_ID, onSessionExpired }))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('aplica verificações feitas em outro lugar sem refazer a chamada', async () => {
    const { result, service } = setup()
    await waitFor(() => expect(result.current.status).toBe('done'))
    const later = { ...result.current.result!, evaluatedAt: '2026-12-12T18:00:00.000Z', actionableCount: 9, trigger: 'manual_refresh' as const }
    act(() => result.current.applyResult(later))
    expect(result.current.result).toMatchObject({ actionableCount: 9, trigger: 'manual_refresh' })
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(1)
  })

  it('não vaza o resultado de uma empresa para outra e repete a verificação para a nova', async () => {
    const { result, rerender, service, options } = setup()
    await waitFor(() => expect(result.current.status).toBe('done'))
    rerender({ ...options, companyId: 'empresa-b' })
    expect(result.current.result).toBeNull()
    expect(result.current.status).toBe('running')
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(service.callsOf('evaluateOnAppOpen').map((call) => (call.args[0] as { companyId: string }).companyId)).toEqual([FIXTURE_COMPANY_ID, 'empresa-b'])
  })

  it('permite limpar o registro de um serviço ao encerrar a sessão', async () => {
    const service = createFixtureStockAlertsService()
    const options = { service, companyId: FIXTURE_COMPANY_ID, userId: FIXTURE_USER_ID }
    const first = renderHook(() => useStockAlertsAppOpenEvaluation(options))
    await waitFor(() => expect(first.result.current.status).toBe('done'))
    first.unmount()
    resetStockAlertsAppOpenEvaluations(service)
    const second = renderHook(() => useStockAlertsAppOpenEvaluation(options))
    await waitFor(() => expect(second.result.current.status).toBe('done'))
    expect(service.callsOf('evaluateOnAppOpen')).toHaveLength(2)
  })

  it('acompanha as contagens da fila sem alterar o restante da verificação', async () => {
    const { result } = setup()
    await waitFor(() => expect(result.current.status).toBe('done'))
    const evaluatedAt = result.current.result!.evaluatedAt
    act(() => result.current.applyCounts({ actionableCount: 4, unreadCount: 5, suspendedCount: 3 }))
    expect(result.current.result).toMatchObject({ actionableCount: 4, unreadCount: 5, suspendedCount: 3, evaluatedAt })
  })

  it('ignora contagens e resultados que chegam de uma sessão anterior', async () => {
    const { result, rerender, options } = setup()
    await waitFor(() => expect(result.current.status).toBe('done'))
    const staleApplyResult = result.current.applyResult
    const staleApplyCounts = result.current.applyCounts
    const staleResult = { ...result.current.result!, actionableCount: 99 }

    rerender({ ...options, companyId: 'empresa-b' })
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(result.current.result!.actionableCount).toBe(5)

    act(() => {
      staleApplyResult(staleResult)
      staleApplyCounts({ actionableCount: 98, unreadCount: 98, suspendedCount: 98 })
    })
    expect(result.current.result!.actionableCount).toBe(5)
    expect(result.current.result!.unreadCount).toBe(6)
  })

  it('descarta o resultado ao perder a sessão, mesmo quando o mesmo escopo volta', async () => {
    const { result, rerender, options, service } = setup()
    await waitFor(() => expect(result.current.status).toBe('done'))
    rerender({ ...options, userId: null })
    expect(result.current.status).toBe('idle')
    expect(result.current.result).toBeNull()

    const hold = service.holdNext('evaluateOnAppOpen')
    resetStockAlertsAppOpenEvaluations(service)
    rerender(options)
    expect(result.current.status).toBe('running')
    expect(result.current.result).toBeNull()
    hold.release()
    await waitFor(() => expect(result.current.status).toBe('done'))
  })
})
