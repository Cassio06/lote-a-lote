import { formatBrlCents } from '../../domain/acquisitions'
import type { MoneyCents } from '../../domain/contracts'
import type {
  DetectedLayoutKind,
  InformedAmountSource,
  MigrationErrorCode,
  RowClassificationKind,
  RowIssue,
} from '../../migration'

export const ROW_KIND_LABELS: Readonly<Record<RowClassificationKind, string>> = {
  pre_header_title: 'Título antes do cabeçalho',
  header: 'Cabeçalho',
  data_sales: 'Registro de venda',
  data_stock: 'Registro de estoque',
  control_total: 'Controle TOTAL',
  control_subtotal: 'Subtotal',
  control_final_report: 'Relatório final',
  control_section_header: 'Título de seção',
  expense_conference: 'Despesa em conferência',
  empty_template: 'Modelo sem preenchimento',
  ignored_after_total: 'Depois do TOTAL',
  ignored_other: 'Outras linhas ignoradas',
}

export const LAYOUT_KIND_LABELS: Readonly<Record<DetectedLayoutKind, string>> = {
  monthly_sales: 'Vendas mensais',
  initial_stock: 'Estoque inicial',
  patrimony_optional: 'Patrimônio (opcional)',
  custom_tabular: 'Tabela não reconhecida',
  empty_sheet: 'Aba vazia',
}

export const ERROR_CODE_LABELS: Readonly<Record<MigrationErrorCode, string>> = {
  unsupported_extension: 'Tipo de arquivo não aceito',
  file_too_large: 'Arquivo acima do limite',
  total_size_exceeded: 'Limite do lote excedido',
  too_many_files: 'Arquivos demais',
  corrupted_file: 'Arquivo inválido ou corrompido',
  file_read_failed: 'Falha ao ler o arquivo local',
  active_content_rejected: 'Conteúdo ativo recusado',
  unsafe_archive_path: 'Estrutura interna insegura',
  xlsx_expansion_exceeded: 'Expansão acima do limite',
  limit_exceeded: 'Limite de leitura excedido',
  batch_cell_limit_exceeded: 'Limite de células do lote excedido',
  cancelled: 'Leitura cancelada',
}

export const SEVERITY_LABELS: Readonly<Record<RowIssue['severity'], string>> = {
  error: 'Erro',
  warning: 'Aviso',
  info: 'Informação',
}

export function sourceLabel(source: InformedAmountSource): string {
  switch (source) {
    case 'direct':
      return 'valor digitado'
    case 'formula_cache':
      return 'cache de fórmula, a conferir'
    case 'invalid':
      return 'valor inválido'
    default:
      return 'ausente'
  }
}

/** Dinheiro sem converter ausência em zero e sem confundir zero informado com ausente. */
export function describeMoney(cents: MoneyCents | null, isExplicitZero: boolean): string {
  if (cents === null) {
    return 'Ausente'
  }
  return isExplicitZero ? `${formatBrlCents(cents)} (zero informado)` : formatBrlCents(cents)
}

export function describeQuantity(quantity: number | null): string {
  if (quantity === null) {
    return 'Ausente'
  }
  return quantity === 0 ? '0 (zero informado)' : String(quantity)
}

export function shortHash(sha256: string): string {
  return sha256.slice(0, 12)
}
