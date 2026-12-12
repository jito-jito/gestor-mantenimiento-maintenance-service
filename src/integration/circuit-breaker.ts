/**
 * Minimal circuit breaker: after `threshold` consecutive failures it opens and fails fast;
 * after `resetMs` it lets one call through (half-open) and closes again if it succeeds.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;

  constructor(
    private readonly threshold = 5,
    private readonly resetMs = 30_000,
  ) {}

  get isOpen(): boolean {
    return (
      this.failures >= this.threshold &&
      Date.now() - this.openedAt < this.resetMs
    );
  }

  async exec<T>(call: () => Promise<T>): Promise<T> {
    if (this.isOpen) {
      throw new CircuitOpenError();
    }
    try {
      const result = await call();
      this.failures = 0;
      return result;
    } catch (error) {
      this.failures += 1;
      if (this.failures >= this.threshold) {
        this.openedAt = Date.now();
      }
      throw error;
    }
  }
}

export class CircuitOpenError extends Error {
  constructor() {
    super('circuit open');
  }
}
