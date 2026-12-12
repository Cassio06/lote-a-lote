import { describe, expect, it } from 'vitest'
import { resolveBusinessTimezone, resolveCompanyBusinessDate } from './businessDate'

describe('resolveCompanyBusinessDate', () => {
  // 2026-12-01 02:30 UTC ainda é 30/11 às 23:30 em São Paulo (UTC-3) e já é 01/12 em Tóquio.
  const instant = new Date('2026-12-01T02:30:00.000Z')

  it('usa o fuso da empresa, não o do computador', () => {
    expect(resolveCompanyBusinessDate('America/Sao_Paulo', instant)).toBe('2026-11-30')
    expect(resolveCompanyBusinessDate('Asia/Tokyo', instant)).toBe('2026-12-01')
    expect(resolveCompanyBusinessDate('Pacific/Kiritimati', instant)).toBe('2026-12-01')
    expect(resolveCompanyBusinessDate('Pacific/Pago_Pago', instant)).toBe('2026-11-30')
  })

  it('vira o dia exatamente na meia-noite do fuso da empresa', () => {
    expect(resolveCompanyBusinessDate('America/Sao_Paulo', new Date('2026-12-01T02:59:59.000Z'))).toBe('2026-11-30')
    expect(resolveCompanyBusinessDate('America/Sao_Paulo', new Date('2026-12-01T03:00:00.000Z'))).toBe('2026-12-01')
  })

  it('cai em America/Sao_Paulo para fuso vazio ou inválido, como o backend', () => {
    expect(resolveBusinessTimezone('')).toBe('America/Sao_Paulo')
    expect(resolveBusinessTimezone('   ')).toBe('America/Sao_Paulo')
    expect(resolveBusinessTimezone('Mars/Olympus_Mons')).toBe('America/Sao_Paulo')
    expect(resolveBusinessTimezone(null)).toBe('America/Sao_Paulo')
    expect(resolveCompanyBusinessDate('Mars/Olympus_Mons', instant)).toBe('2026-11-30')
    expect(resolveCompanyBusinessDate('', instant)).toBe('2026-11-30')
  })

  it('preserva um fuso válido tal como cadastrado', () => {
    expect(resolveBusinessTimezone(' Asia/Tokyo ')).toBe('Asia/Tokyo')
  })
})
