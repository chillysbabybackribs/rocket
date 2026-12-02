import type { ModelInfo } from './types.ts'

// Provider catalogs list effort levels from lightest to strongest. Rocket's automatic mode uses
// the last live level, while an explicit picker choice still wins.
export function strongestEffort(model: Pick<ModelInfo, 'efforts'> | null | undefined): string | null {
  return model?.efforts?.at(-1)?.id ?? null
}
