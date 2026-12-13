import { useEffect } from 'react'
import { useHomeStock, type HomeStock } from '../components/dashboard/useHomeStock'

export function HomeStockLoader({ onChange, ...options }: Parameters<typeof useHomeStock>[0] & {
  onChange: (stock: HomeStock) => void
}) {
  const stock = useHomeStock(options)
  useEffect(() => { onChange(stock) }, [onChange, stock])
  return null
}
