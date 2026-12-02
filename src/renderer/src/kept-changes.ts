import { useSyncExternalStore } from 'react'

// Keep acknowledges already-applied edits. It never changes files or removes the Undo action.
const key = 'rocket.kept-changes'
const listeners = new Set<() => void>()
const kept = new Set<string>()
try {
  const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
  if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') kept.add(id)
} catch { /* A missing or damaged preference does not block review. */ }

export function keepChanges(turnId: string): void {
  kept.add(turnId)
  try { localStorage.setItem(key, JSON.stringify([...kept])) } catch { /* Keep the acknowledgement for this session. */ }
  for (const listener of listeners) listener()
}

export function useKeptChanges(turnId: string): boolean {
  return useSyncExternalStore(listener => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => kept.has(turnId))
}
