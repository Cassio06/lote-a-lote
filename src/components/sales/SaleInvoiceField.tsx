import { FIELD, FIELD_LABEL } from '../finance/financeStyles'

export function SaleInvoiceField({ issued, onChange }: { issued: boolean; onChange: (issued: boolean) => void }) {
  return <label className={FIELD_LABEL + ' grid min-w-0 gap-1.5'}>Nota fiscal emitida?
    <select className={FIELD} value={issued ? 'yes' : 'no'} onChange={event => onChange(event.target.value === 'yes')}>
      <option value="no">Não</option>
      <option value="yes">Sim</option>
    </select>
  </label>
}
