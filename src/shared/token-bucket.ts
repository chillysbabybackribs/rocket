// A continuous token bucket: tokens refill smoothly with wall-clock time rather than in ticks.

export type TokenBucketOptions = {
  capacity: number
  refillPerSecond: number
}

export type TokenBucket = {
  /** Consume one token if available; return whether the call was allowed. */
  allow(): boolean
  /** Current token level (may be fractional). */
  snapshot(): { tokens: number }
}

export function createTokenBucket(options: TokenBucketOptions): TokenBucket {
  const { capacity, refillPerSecond } = options
  let tokens = capacity
  let last = Date.now()

  const refill = (): void => {
    const now = Date.now()
    const elapsedSeconds = Math.max(0, now - last) / 1000
    last = now
    tokens = Math.min(capacity, tokens + refillPerSecond * elapsedSeconds)
  }

  return {
    allow() {
      refill()
      if (tokens < 1) return false
      tokens -= 1
      return true
    },
    snapshot() {
      refill()
      return { tokens }
    },
  }
}
