import type { SupabaseClient } from '@supabase/supabase-js'
import type { SupabasePublicConfig } from '../app/config'

export const documentTypes = {
  purchase_invoice: 'Nota de compra',
  sales_invoice: 'Nota de venda',
  xml: 'XML',
  purchase_receipt: 'Recibo de compra',
  sale_receipt: 'Recibo de venda',
  payment_receipt: 'Comprovante de pagamento',
  bank_statement: 'Extrato bancário',
  provenance: 'Origem da compra',
  cnpj: 'Documento do CNPJ',
  tax_receipt: 'Comprovante de imposto',
  warranty: 'Garantia',
  contract: 'Contrato',
  other: 'Outro',
} as const

export const documentLinks = {
  acquisition: 'Compra',
  sale: 'Venda',
  inventory_item: 'Unidade',
  obligation: 'Conta ou despesa',
  cash_entry: 'Lançamento de caixa',
  supplier: 'Fornecedor',
  warranty_case: 'Chamado de garantia',
} as const

export type DocumentType = keyof typeof documentTypes
export type DocumentLinkType = keyof typeof documentLinks
export type DocumentLink = { type: DocumentLinkType; id: string }
export type DocumentFilters = {
  month?: number
  year?: number
  type?: DocumentType
  linkType?: DocumentLinkType
  linkId?: string
  supplierId?: string
  text?: string
}

export type DocumentRow = {
  id: string
  storage_path: string
  original_name: string
  mime: string
  size_bytes: number
  sha256: string
  document_type: DocumentType
  reference_month: string
  description: string | null
  link_type: DocumentLinkType | null
  link_id: string | null
  created_at: string
}

type UploadInput = {
  file: File
  type: DocumentType
  month: string
  description: string
  link?: DocumentLink
}

export const documentPageSize = 25
const maxBytes = 10 * 1024 * 1024
const mimeByExtension = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  xml: 'application/xml',
  txt: 'text/plain',
} as const

export const documentAccept = Object.keys(mimeByExtension).map(extension => `.${extension}`).join(',')

function classifyFile(file: File) {
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? ''
  if (!file.name.includes('.') || !Object.hasOwn(mimeByExtension, extension)) {
    throw new Error('Use um arquivo PDF, JPG, PNG, WEBP, XML ou TXT.')
  }
  const mime = mimeByExtension[extension as keyof typeof mimeByExtension]
  if (file.type && file.type !== 'application/octet-stream' && file.type !== mime
    && !(extension === 'xml' && file.type === 'text/xml')) {
    throw new Error('O formato do arquivo não corresponde à extensão.')
  }
  if (file.size === 0 || file.size > maxBytes) {
    throw new Error('Escolha um arquivo com conteúdo e até 10 MB.')
  }
  if (file.name.length > 255) throw new Error('Encurte o nome do arquivo para até 255 caracteres.')
  return { extension: extension === 'jpeg' ? 'jpg' : extension, mime }
}

async function sha256(bytes: BufferSource) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function uploadObject(
  config: SupabasePublicConfig, token: string, path: string, file: File, mime: string,
  onProgress: (percent: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${config.url.replace(/\/$/, '')}/storage/v1/object/documents/${path}`)
    request.setRequestHeader('Authorization', `Bearer ${token}`)
    request.setRequestHeader('apikey', config.publishableKey)
    request.setRequestHeader('Content-Type', mime)
    request.setRequestHeader('x-upsert', 'false')
    request.timeout = 120_000
    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded * 100 / event.total))
    }
    request.onload = () => {
      const response = request.response
      // A retry can find the same immutable object after a lost upload response.
      if ((request.status >= 200 && request.status < 300) ||
        (request.status === 409 && (response?.code === 'ResourceAlreadyExists' || response?.error === 'Duplicate')) ||
        (request.status === 400 && response?.statusCode === '409' && response?.error === 'Duplicate')) {
        resolve()
      } else if (request.status === 401) {
        reject(new Error('Sua sessão terminou. Entre novamente para anexar.'))
      } else {
        reject(new Error('Não foi possível enviar o arquivo. Tente novamente.'))
      }
    }
    request.onerror = request.ontimeout = () => reject(new Error('O envio foi interrompido. Tente novamente.'))
    request.send(file)
  })
}

export function createDocumentsService(client: SupabaseClient, config: SupabasePublicConfig) {
  return {
    async query(companyId: string, filters: DocumentFilters, offset: number): Promise<{
      rows: DocumentRow[]; has_more: boolean
    }> {
      const { data, error } = await client.rpc('query_documents', {
        p_company_id: companyId,
        p_month: filters.month ?? null,
        p_year: filters.year ?? null,
        p_document_type: filters.type ?? null,
        p_link_type: filters.linkType ?? null,
        p_link_id: filters.linkId ?? null,
        p_supplier_id: filters.supplierId ?? null,
        p_text: filters.text?.trim() || null,
        p_offset: offset,
        p_limit: documentPageSize,
      })
      if (error) throw new Error('Não foi possível buscar os documentos. Tente novamente.')
      return data
    },
    async suppliers(companyId: string) {
      const { data, error } = await client.from('suppliers').select('id,name').eq('company_id', companyId).order('name')
      if (error) throw new Error('Não foi possível carregar os fornecedores.')
      return data
    },
    async upload(companyId: string, input: UploadInput, onProgress: (percent: number) => void) {
      const { file, type, month, description, link } = input
      const { extension, mime } = classifyFile(file)
      if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        throw new Error('Informe um mês de referência válido.')
      }
      const hash = await sha256(await file.arrayBuffer())
      let duplicates = client.from('documents').select('id').eq('company_id', companyId).eq('sha256', hash)
      duplicates = link
        ? duplicates.eq('link_type', link.type).eq('link_id', link.id)
        : duplicates.is('link_type', null)
      const { data: duplicate, error: checkError } = await duplicates.maybeSingle()
      if (checkError) throw new Error('Não foi possível conferir se o arquivo já está anexado.')
      if (duplicate) return { duplicate: true }

      const { data, error } = await client.auth.getSession()
      if (error || !data.session) throw new Error('Sua sessão terminou. Entre novamente para anexar.')
      // Reuse the object path when the same file is retried, without allowing overwrite.
      const pathHash = await sha256(new TextEncoder().encode(JSON.stringify([companyId, link, hash, month, extension])))
      const uuid = `${pathHash.slice(0, 8)}-${pathHash.slice(8, 12)}-8${pathHash.slice(13, 16)}-a${pathHash.slice(17, 20)}-${pathHash.slice(20, 32)}`
      const path = `${companyId}/${month.replace('-', '/')}/${uuid}.${extension}`
      await uploadObject(config, data.session.access_token, path, file, mime, onProgress)
      onProgress(100)
      const key = await sha256(new TextEncoder().encode(JSON.stringify([path, file.name, type, description])))
      const result = await client.rpc('register_document', {
        p_company_id: companyId, p_idempotency_key: key, p_storage_path: path, p_original_name: file.name,
        p_mime: mime, p_size_bytes: file.size, p_sha256: hash, p_document_type: type,
        p_reference_month: `${month}-01`, p_description: description || null,
        p_link_type: link?.type ?? null, p_link_id: link?.id ?? null,
      })
      if (result.error) throw new Error('Não foi possível registrar o arquivo. Tente anexar novamente.')
      return result.data as { duplicate: boolean }
    },
    async archive(companyId: string, id: string) {
      const { error } = await client.rpc('archive_document', {
        p_company_id: companyId, p_idempotency_key: id, p_document_id: id,
      })
      if (error) throw new Error('Não foi possível arquivar o documento. Tente novamente.')
    },
    async signedUrl(row: DocumentRow) {
      const { data, error } = await client.storage.from('documents').createSignedUrl(row.storage_path, 60, {
        download: row.original_name,
      })
      if (error) throw new Error('Não foi possível abrir o arquivo. Tente novamente.')
      return data.signedUrl
    },
  }
}

export type DocumentsService = ReturnType<typeof createDocumentsService>
