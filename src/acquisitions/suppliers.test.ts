import { describe, expect, it } from 'vitest'
import { formatSupplierDocument, normalizeSupplierName, similarSuppliers, validSupplierDocument } from './suppliers'

// Bases sintéticas de teste com dígitos verificadores calculados pelo módulo 11.
const cpf = '00000000191'
const cnpj = '00000001000055'

describe('Fornecedores', () => {
  it('valida tamanho, tipo e os dois dígitos verificadores de CPF e CNPJ', () => {
    expect(validSupplierDocument('person', cpf)).toBe(true)
    expect(validSupplierDocument('company', cnpj)).toBe(true)
    expect(validSupplierDocument('company', cpf)).toBe(false)
    expect(validSupplierDocument('person', cnpj)).toBe(false)
    expect(validSupplierDocument('person', '00000000181')).toBe(false)
    expect(validSupplierDocument('person', '00000000192')).toBe(false)
    expect(validSupplierDocument('company', '00000001000045')).toBe(false)
    expect(validSupplierDocument('company', '00000001000056')).toBe(false)
    expect(validSupplierDocument('person', '00000000000')).toBe(false)
    expect(validSupplierDocument('company', '00000000000000')).toBe(false)
    expect(validSupplierDocument('person', '000.000.001-91')).toBe(false)
  })

  it('sugere nomes equivalentes ou parciais, incluindo fichas arquivadas', () => {
    const suppliers = [
      { id: '1', name: '  João   Peças  ', kind: 'person', masked_document: null, archived: true },
      { id: '2', name: 'Ana', kind: 'person', masked_document: null, archived: false },
    ] as const
    expect(normalizeSupplierName('\tJOÃO   PEÇAS')).toBe('joao pecas')
    expect(similarSuppliers('Joao pecas', suppliers)).toEqual([suppliers[0]])
    expect(similarSuppliers('João', suppliers)).toEqual([suppliers[0]])
    expect(similarSuppliers('j', suppliers)).toEqual([])
    expect(similarSuppliers('   ', suppliers)).toEqual([])
  })

  it('mascara a identificação e formata a ficha completa', () => {
    expect(formatSupplierDocument('person', cpf)).toBe('***.000.001-**')
    expect(formatSupplierDocument('person', cpf, false)).toBe('000.000.001-91')
    expect(formatSupplierDocument('company', cnpj)).toBe('**.000.001/****-**')
    expect(formatSupplierDocument('company', cnpj, false)).toBe('00.000.001/0000-55')
  })
})
