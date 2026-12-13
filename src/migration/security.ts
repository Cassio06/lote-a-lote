import {
  ALLOWED_MIGRATION_EXTENSIONS,
  DEFAULT_MIGRATION_LIMITS,
  formatBytesHuman,
  type AllowedMigrationExtension,
  type MigrationLimits,
} from './limits'
import type { MigrationIssueError } from './types'

const FORBIDDEN_ZIP_ENTRY_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)vbaproject\.bin$/i,
  /(?:^|\/)xl\/macrosheets\//i,
  /(?:^|\/)xl\/dialogsheets\//i,
  /(?:^|\/)xl\/activex\//i,
  /(?:^|\/)xl\/ctrlprops\//i,
  /(?:^|\/)xl\/embeddings\//i,
  /(?:^|\/)xl\/externallinks\//i,
  /(?:^|\/)xl\/connections\.xml$/i,
  /(?:^|\/)xl\/querytables\//i,
  /(?:^|\/)xl\/webextensions\//i,
  /\.bin$/i,
]

const FORBIDDEN_CONTENT_TYPE_PATTERNS: readonly RegExp[] = [
  /macroEnabled/i,
  /vbaProject/i,
  /activeX/i,
  /externalLink/i,
  /oleObject/i,
  /webextension/i,
]

const FORBIDDEN_REL_TYPE_PATTERNS: readonly RegExp[] = [
  /\/vbaProject$/i,
  /\/externalLink$/i,
  /\/externalLinkPath$/i,
  /\/oleObject$/i,
  /\/control$/i,
  /\/attachedTemplate$/i,
  /\/webextension/i,
]

const UNTRUSTED_FORMULA_PATTERNS: readonly RegExp[] = [
  /\b(?:WEBSERVICE|FILTERXML|HYPERLINK|IMPORTXML|IMPORTRANGE|IMPORTHTML|IMPORTDATA|IMPORTFEED|CALL|REGISTER|REGISTER\.ID|EXEC|SYSTEM|SHELL|SQL\.REQUEST|RTD|DDE)\s*\(/i,
  /^[=+\-@]\s*[A-Za-z0-9_.\\/-]+\s*\|/,
  /^=\s*CMD\b/i,
]

export function detectAllowedExtension(fileName: string): AllowedMigrationExtension | null {
  const lower = fileName.trim().toLowerCase()
  for (const ext of ALLOWED_MIGRATION_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return ext
    }
  }
  return null
}

export function validateFileExtensionAndSize(
  fileName: string,
  sizeBytes: number,
  limits: MigrationLimits = DEFAULT_MIGRATION_LIMITS,
): { readonly ok: true; readonly extension: AllowedMigrationExtension } | { readonly ok: false; readonly error: MigrationIssueError } {
  const extension = detectAllowedExtension(fileName)
  if (!extension) {
    const lower = fileName.trim().toLowerCase()
    const isMacroWorkbook = lower.endsWith('.xlsm') || lower.endsWith('.xlsb') || lower.endsWith('.xltm')
    return {
      ok: false,
      error: {
        code: isMacroWorkbook ? 'active_content_rejected' : 'unsupported_extension',
        message: isMacroWorkbook
          ? 'Planilhas com macros (.xlsm, .xlsb, .xltm) são recusadas por segurança.'
          : 'Extensão não suportada. Envie somente arquivos .xlsx ou .csv.',
      },
    }
  }

  if (sizeBytes > limits.maxFileSizeBytes) {
    return {
      ok: false,
      error: {
        code: 'file_too_large',
        message: `Arquivo excede o limite máximo de ${formatBytesHuman(limits.maxFileSizeBytes)} (${formatBytesHuman(sizeBytes)}).`,
      },
    }
  }

  return { ok: true, extension }
}

/**
 * Verifica assinatura ZIP (PK\x03\x04 ou PK\x05\x06) esperada para .xlsx.
 */
export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) {
    return false
  }
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  )
}

/**
 * Normaliza caminho interno de entrada ZIP e bloqueia path traversal / caminhos absolutos / bytes nulos.
 */
export function validateZipEntryPath(entryName: string): { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly error: MigrationIssueError } {
  if (entryName.includes('\0') || entryName.includes('\\')) {
    return {
      ok: false,
      error: {
        code: 'unsafe_archive_path',
        message: 'Estrutura interna insegura detectada no arquivo XLSX (caminho inválido).',
      },
    }
  }
  if (entryName.startsWith('/') || /^[A-Za-z]:/.test(entryName)) {
    return {
      ok: false,
      error: {
        code: 'unsafe_archive_path',
        message: 'Estrutura interna insegura detectada no arquivo XLSX (caminho absoluto).',
      },
    }
  }
  const segments = entryName.split('/')
  if (segments.some((seg) => seg === '..')) {
    return {
      ok: false,
      error: {
        code: 'unsafe_archive_path',
        message: 'Estrutura interna insegura detectada no arquivo XLSX (travessia de diretório).',
      },
    }
  }
  const normalized = segments.filter((seg) => seg.length > 0 && seg !== '.').join('/')
  return { ok: true, normalized }
}

const INERT_PRINTER_SETTINGS_PATTERN = /^xl\/printerSettings\/printerSettings\d+\.bin$/i

export function isForbiddenActiveZipEntry(normalizedPath: string): boolean {
  if (INERT_PRINTER_SETTINGS_PATTERN.test(normalizedPath)) {
    return false
  }
  return FORBIDDEN_ZIP_ENTRY_PATTERNS.some((pattern) => pattern.test(normalizedPath))
}

export function hasForbiddenContentTypes(contentTypesXml: string): boolean {
  return FORBIDDEN_CONTENT_TYPE_PATTERNS.some((pattern) => pattern.test(contentTypesXml))
}

export function isForbiddenRelationship(typeAttr: string, targetModeAttr?: string): boolean {
  if (FORBIDDEN_REL_TYPE_PATTERNS.some((pattern) => pattern.test(typeAttr))) {
    return true
  }
  // Relacionamento externo que não seja hyperlink simples de célula (ex.: externalLink/template/ole)
  if (targetModeAttr?.toLowerCase() === 'external' && !/\/hyperlink$/i.test(typeAttr)) {
    return true
  }
  return false
}

/**
 * Identifica fórmulas com padrões externos, DDE ou de execução arbitrária.
 * Nenhuma fórmula é executada — este detector apenas classifica alertas adicionais.
 */
export function isUntrustedFormulaPattern(formulaText: string): boolean {
  const trimmed = formulaText.trim()
  if (trimmed.length === 0) {
    return false
  }
  const withEquals = trimmed.startsWith('=') ? trimmed : `=${trimmed}`
  return UNTRUSTED_FORMULA_PATTERNS.some((pattern) => pattern.test(trimmed) || pattern.test(withEquals))
}

/**
 * Implementação SHA-256 pura (FIPS 180-4) como fallback determinístico quando
 * Web Crypto (`crypto.subtle`) não está disponível em contexto HTTP local.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

function sha256Pure(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buffer = new Uint8Array(paddedLen)
  buffer.set(bytes)
  buffer[bytes.length] = 0x80

  const view = new DataView(buffer.buffer)
  const highBits = Math.floor(bitLen / 0x100000000)
  const lowBits = bitLen >>> 0
  view.setUint32(paddedLen - 8, highBits, false)
  view.setUint32(paddedLen - 4, lowBits, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((part) => part.toString(16).padStart(8, '0'))
    .join('')
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    try {
      const digestInput: ArrayBuffer | Uint8Array<ArrayBuffer> =
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.slice()
      const digest = await globalThis.crypto.subtle.digest('SHA-256', digestInput)
      return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
    } catch {
      // Cai para a implementação determinística em JS puro se SubtleCrypto não puder rodar.
    }
  }
  return sha256Pure(bytes)
}
