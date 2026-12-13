import { lazy } from 'react'

export class ChunkLoadError extends Error {}

type LazyComponent = Awaited<ReturnType<Parameters<typeof lazy>[0]>>['default']

export async function loadSectionModule<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch {
    throw new ChunkLoadError()
  }
}

export function lazySection<T extends LazyComponent>(load: () => Promise<{ default: T }>) {
  return lazy<T>(() => loadSectionModule(load))
}
