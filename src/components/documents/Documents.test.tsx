import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DocumentsContext } from '../../documents/documentsContext'
import { documentPageSize, type DocumentRow, type DocumentsService } from '../../documents/documentsService'
import { DocumentsBlock, DocumentsSearch } from './Documents'

const companyId = 'company-test'
const link = { type: 'acquisition', id: 'e43034d5-0441-4b27-9f15-be8e48a41678' } as const
const row: DocumentRow = {
  id: 'document-test', storage_path: 'private', original_name: 'Recibo sintético.txt',
  mime: 'text/plain', size_bytes: 12, sha256: 'a'.repeat(64), document_type: 'purchase_receipt',
  reference_month: '2026-12-01', description: 'Pagamento sintético', link_type: link.type, link_id: link.id,
  created_at: '2026-12-01T00:00:00Z',
}

function stubService() {
  return {
    query: vi.fn<DocumentsService['query']>().mockResolvedValue({ rows: [], has_more: false }),
    upload: vi.fn<DocumentsService['upload']>().mockResolvedValue({ duplicate: false }),
    archive: vi.fn<DocumentsService['archive']>().mockResolvedValue(undefined),
    signedUrl: vi.fn<DocumentsService['signedUrl']>().mockResolvedValue('https://example.invalid/document'),
    suppliers: vi.fn<DocumentsService['suppliers']>().mockResolvedValue([{ id: 'supplier-test', name: 'Fornecedor sintético' }]),
  }
}

function mount(service: DocumentsService, search = false) {
  render(<DocumentsContext.Provider value={service}>
    {search ? <DocumentsSearch companyId={companyId} /> : <DocumentsBlock {...{ companyId, link }} initialMonth="2026-12" />}
  </DocumentsContext.Provider>)
}

function attach() {
  const file = new File(['ficção'], 'arquivo.txt', { type: 'text/plain' })
  fireEvent.change(screen.getByLabelText('Arquivo'), { target: { files: [file] } })
  fireEvent.submit(screen.getByRole('form', { name: 'Anexar documento' }))
  return file
}

it('mostra o bloco vazio com busca restrita à compra', async () => {
  const service = stubService()
  mount(service)
  expect(await screen.findByText('Nenhum documento encontrado.')).toBeVisible()
  expect(service.query).toHaveBeenCalledWith(companyId, { linkType: link.type, linkId: link.id }, 0)
})

it('exibe progresso real, erro em texto e aviso de arquivo já anexado depois da tentativa', async () => {
  const service = stubService()
  let rejectUpload: (error: Error) => void = () => { throw new Error('Upload não começou.') }
  service.upload.mockImplementationOnce((_company, _input, report) => {
    report(42)
    return new Promise((_, reject) => { rejectUpload = reject })
  }).mockResolvedValueOnce({ duplicate: true })
  mount(service)
  await screen.findByText('Nenhum documento encontrado.')
  fireEvent.click(screen.getByRole('button', { name: 'Anexar documento' }))
  const file = attach()
  expect(await screen.findByRole('progressbar')).toHaveProperty('value', 42)
  expect(service.upload).toHaveBeenCalledWith(companyId, expect.objectContaining({ file, link, month: '2026-12' }), expect.any(Function))
  rejectUpload(new Error('Envio de teste interrompido.'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Envio de teste interrompido.')
  attach()
  expect(await screen.findByText('Arquivo já anexado.')).toBeVisible()
})

it('lista o documento, abre pelo serviço e retira a linha após arquivar', async () => {
  const service = stubService()
  service.query.mockResolvedValueOnce({ rows: [row], has_more: false })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    mount(service)
    expect(await screen.findByText(row.original_name)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Abrir' }))
    await waitFor(() => expect(click).toHaveBeenCalledOnce())
    expect(service.signedUrl).toHaveBeenCalledWith(row)
    fireEvent.click(screen.getByRole('button', { name: 'Arquivar' }))
    expect(service.archive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar arquivamento' }))
    expect(await screen.findByText('Nenhum documento encontrado.')).toBeVisible()
    expect(service.archive).toHaveBeenCalledWith(companyId, row.id)
  } finally {
    click.mockRestore()
  }
})

it('busca por todos os filtros, avança página e reinicia pela primeira página ao buscar de novo', async () => {
  const service = stubService()
  service.query.mockResolvedValue({ rows: [row], has_more: true })
  mount(service, true)
  expect(service.query).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Buscar ou anexar documentos' }))
  await screen.findByRole('option', { name: 'Fornecedor sintético' })
  fireEvent.change(screen.getByLabelText('Nome ou descrição'), { target: { value: 'recibo' } })
  fireEvent.change(screen.getByLabelText('Mês', { exact: true }), { target: { value: '12' } })
  fireEvent.change(screen.getByLabelText('Ano'), { target: { value: '2026' } })
  fireEvent.change(screen.getByLabelText('Tipo de documento'), { target: { value: 'purchase_receipt' } })
  fireEvent.change(screen.getByLabelText('Vínculo', { exact: true }), { target: { value: link.type } })
  fireEvent.change(screen.getByLabelText('Código do vínculo (opcional)'), { target: { value: link.id } })
  fireEvent.change(screen.getByLabelText('Fornecedor', { exact: true }), { target: { value: 'supplier-test' } })
  const filters = { month: 12, year: 2026, text: 'recibo', type: 'purchase_receipt', linkType: link.type,
    linkId: link.id, supplierId: 'supplier-test' }
  fireEvent.click(screen.getByRole('button', { name: 'Buscar documentos' }))
  expect(await screen.findByText('Página 1')).toBeVisible()
  expect(service.query).toHaveBeenLastCalledWith(companyId, filters, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Próxima' }))
  expect(await screen.findByText('Página 2')).toBeVisible()
  expect(service.query).toHaveBeenLastCalledWith(companyId, filters, documentPageSize)
  fireEvent.click(screen.getByRole('button', { name: 'Buscar documentos' }))
  expect(await screen.findByText('Página 1')).toBeVisible()
  expect(service.query).toHaveBeenLastCalledWith(companyId, filters, 0)
})

it('mostra falha de busca e permite repetir', async () => {
  const service = stubService()
  service.query.mockRejectedValueOnce(new Error('Busca indisponível.'))
  mount(service, true)
  fireEvent.click(screen.getByRole('button', { name: 'Buscar ou anexar documentos' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Busca indisponível.')
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  expect(await screen.findByText('Nenhum documento encontrado.')).toBeVisible()
})
