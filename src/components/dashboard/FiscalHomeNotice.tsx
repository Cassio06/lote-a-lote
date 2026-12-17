import { useEffect, useState } from 'react'
import { fiscalMonthName, fiscalPercentage, fiscalRegimeLabels } from '../../finance/fiscalRevenue'
import type { FinanceService } from '../../finance/types'

export function FiscalHomeNotice({ companyId, query, onOpen, onSessionExpired }: {
  companyId: string
  query: NonNullable<FinanceService['queryFiscalRevenue']>
  onOpen: () => void
  onSessionExpired: () => void
}) {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    void query(companyId, null, true).then(result => {
      if (!active) return
      if (!result.ok) {
        setNotice('')
        if (result.code === 'session_expired') onSessionExpired()
        return
      }
      const data = result.data
      if (!data?.regime || data.warning === 'normal') {
        setNotice('')
        return
      }
      const used = data.usedBasisPoints === null ? 'Limite atingido.' : fiscalPercentage(data.usedBasisPoints) + ' usado.'
      const forecast = data.forecastMonth ? ' Previsão de atingir em ' + fiscalMonthName(data.forecastMonth) + '.' : ''
      const subject = data.regime === 'mei' ? 'Limite do MEI' : 'Limite da ' + fiscalRegimeLabels[data.regime]
      setNotice(subject + ': ' + used + forecast)
    })
    return () => { active = false }
  }, [companyId, query, onSessionExpired])
  if (!notice) return null
  return <a href="#fiscal-revenue" className="hm-badge-attention mb-4 flex min-h-11 items-center rounded-xl px-4 py-2 text-sm underline"
    onClick={event => { event.preventDefault(); onOpen() }}>{notice}</a>
}
