export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

/** Small fixed-window limiter. Sufficient for a single signaling instance. */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private lastPrune = 0;

  consume(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitResult {
    if (now - this.lastPrune > windowMs) {
      this.prune(now);
      this.lastPrune = now;
    }
    const bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfterMs: 0 };
    }
    if (bucket.count >= limit) {
      return { allowed: false, retryAfterMs: Math.max(0, bucket.resetAt - now) };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  prune(now = Date.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) this.buckets.delete(key);
    }
  }

  clear(): void {
    this.buckets.clear();
  }
}
