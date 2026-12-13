import { useSyncExternalStore } from 'react'
import type { AdjustmentCommandController, AdjustmentSnapshot } from './adjustmentCommandController'
import type { DisposalCommandController, DisposalSnapshot } from './disposalCommandController'

const NO_LISTENERS = () => () => undefined

/** Assina o controlador de comandos pós-venda; o estado continua fora do React. Aceita ausência do serviço. */
export function useAdjustmentSnapshot(controller: AdjustmentCommandController): AdjustmentSnapshot
export function useAdjustmentSnapshot(controller: AdjustmentCommandController | null): AdjustmentSnapshot | null
export function useAdjustmentSnapshot(controller: AdjustmentCommandController | null): AdjustmentSnapshot | null {
  return useSyncExternalStore(
    controller ? controller.subscribe : NO_LISTENERS,
    controller ? controller.getSnapshot : () => null,
    controller ? controller.getSnapshot : () => null,
  )
}

/** Assina o controlador de descarte; aceita ausência das operações de descarte no serviço. */
export function useDisposalSnapshot(controller: DisposalCommandController): DisposalSnapshot
export function useDisposalSnapshot(controller: DisposalCommandController | null): DisposalSnapshot | null
export function useDisposalSnapshot(controller: DisposalCommandController | null): DisposalSnapshot | null {
  return useSyncExternalStore(
    controller ? controller.subscribe : NO_LISTENERS,
    controller ? controller.getSnapshot : () => null,
    controller ? controller.getSnapshot : () => null,
  )
}
