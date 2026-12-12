import { useSyncExternalStore } from 'react'
import type { AdjustmentCommandController, AdjustmentSnapshot } from './adjustmentCommandController'

/** Assina o controlador de comandos pós-venda; o estado continua fora do React. */
export function useAdjustmentSnapshot(controller: AdjustmentCommandController): AdjustmentSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
}
