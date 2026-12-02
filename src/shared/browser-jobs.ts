/** Structured collection plans shared by the host, CLI and MCP adapters. */
export type ReadBatchFocus = 'all' | 'text' | 'elements' | 'network' | 'a11y'

export type CollectionStep = {
  id: string
  after?: string[]
  operation: { kind: 'http'; url: string; headers?: Record<string, string> }
    | { kind: 'browser'; op: Record<string, unknown> }
    | { kind: 'reads'; urls: string[]; concurrency?: number; focus?: ReadBatchFocus; max?: number }
}
export type NetworkCaptureOptions = {
  /** No in-flight requests for this long before bodies are fetched. */
  quietMs?: number
  /** Upper bound waiting for network quiet after navigation-heavy browser ops. */
  maxWaitMs?: number
  /** When false (default), skip fonts, images, bundler chunks, and common tracker beacons. */
  includeStatic?: boolean
}
export type CollectionPlan = {
  steps: CollectionStep[]
  concurrency?: number
  cleanupTabs?: boolean
  networkCapture?: NetworkCaptureOptions
}
export type CollectionResult = {
  id: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  artifact?: string
  error?: string
  startedAt?: string
  finishedAt?: string
}
export type CollectionJob = {
  id: string
  status: 'running' | 'completed' | 'cancelled'
  directory: string
  manifest: string
  cleanupErrors?: string[]
  steps: CollectionResult[]
}
