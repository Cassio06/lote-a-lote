// Segurança para texto livre em CSV (anti-formula injection + RFC 4180).
// Extraído de bi04Domain para ser reutilizado sem alterar o comportamento do CSV do BI-04.

const FORMULA_TRIGGER_START = /^[=+\-@\t\r]/
const FORMULA_TRIGGER_AFTER_WHITESPACE = /^[\s\p{Cc}]+[=+\-@]/u
const PURE_SIGNED_NUMBER = /^-?\d+(?:[.,]\d+)?$/

/**
 * Neutraliza injeção de fórmulas em planilhas (CSV/Excel/Calc DDE e fórmulas iniciadas por
 * `=`, `+`, `-`, `@`, `\t`, `\r`, inclusive após espaços ou quebras de linha) e remove bytes NUL.
 *
 * Para `kind: 'numeric_or_code'`, números puros assinados (ex.: `"-40000"`) passam sem aspa
 * simples para preservar interoperabilidade exata em centavos.
 */
export function sanitizeCsvCell(
  raw: string,
  kind: 'free_text' | 'numeric_or_code' = 'free_text',
): { readonly value: string; readonly neutralized: boolean } {
  const withoutNulls = raw.replace(/\0/g, '')
  if (kind === 'numeric_or_code' && PURE_SIGNED_NUMBER.test(withoutNulls)) {
    return { value: withoutNulls, neutralized: false }
  }
  if (
    FORMULA_TRIGGER_START.test(withoutNulls) ||
    FORMULA_TRIGGER_AFTER_WHITESPACE.test(withoutNulls)
  ) {
    return { value: `'${withoutNulls}`, neutralized: true }
  }
  return { value: withoutNulls, neutralized: false }
}

export function escapeCsvField(value: string, delimiter: ';' | ','): string {
  const needsQuotes =
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.startsWith(' ') ||
    value.endsWith(' ')
  if (!needsQuotes) {
    return value
  }
  return `"${value.replace(/"/g, '""')}"`
}
