/**
 * A per-isolate token bucket, mirroring the Go rate limiter.
 *
 * The limiter is deliberately in-process — Chyme does not add Redis to its
 * infrastructure — and each Workers isolate keeps its own buckets. A client
 * that lands on many isolates gets that many times the rate; the
 * authoritative global limit belongs at the edge, where a Cloudflare rate
 * limiting rule can enforce one. This layer still absorbs bursts and keeps
 * abusive clients from holding a Worker open.
 */

interface Bucket {
  tokens: number;
  last: number;
}

export class TokenBucketStore {
  private buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(
    private readonly rps: number,
    private readonly burst: number,
  ) {}

  /** Reports whether a request from key may proceed. */
  allow(key: string, now: number = Date.now()): boolean {
    if (this.rps <= 0 || this.burst <= 0) return true;
    this.sweep(now);

    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.burst, last: now };
      this.buckets.set(key, bucket);
    }

    const elapsed = (now - bucket.last) / 1_000;
    if (elapsed > 0) {
      bucket.tokens = Math.min(this.burst, bucket.tokens + elapsed * this.rps);
      bucket.last = now;
    }
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Drop buckets idle long enough to be forgotten. */
  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    if (this.buckets.size < 1_000) return;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.last > 5 * 60_000) this.buckets.delete(key);
    }
  }
}
