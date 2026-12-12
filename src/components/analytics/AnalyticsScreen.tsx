/**
 * Entrada da tela de Inteligência no App: resolve o dia de negócio no fuso cadastrado da empresa
 * (com o fallback `America/Sao_Paulo` do backend), nunca no fuso do computador, e repassa o resto
 * ao `AnalyticsSection`. O dia é fixado na montagem: a janela inicial não muda enquanto a tela
 * está aberta e uma consulta restaurada (`initialQuery`) tem prioridade sobre ela.
 */
import { useState } from 'react'
import { resolveCompanyBusinessDate } from '../../app/businessDate'
import { AnalyticsSection, type AnalyticsSectionProps } from './AnalyticsSection'

export interface AnalyticsScreenProps extends Omit<AnalyticsSectionProps, 'businessDate'> {
  /** Fuso cadastrado da empresa (`companies.timezone`). */
  readonly timezone: string
}

export function AnalyticsScreen({ timezone, ...props }: AnalyticsScreenProps) {
  const [businessDate] = useState(() => resolveCompanyBusinessDate(timezone))
  return <AnalyticsSection {...props} businessDate={businessDate} />
}
