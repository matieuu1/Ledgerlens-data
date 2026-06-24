import { setTimeout as delay } from 'timers/promises';

export type HealthCheckType = 'liveness' | 'readiness' | 'depth';
export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';

export interface HealthCheckResult {
  service: string;
  type: HealthCheckType;
  status: HealthStatus;
  latency: number; // in milliseconds
  error?: string;
  timestamp: number; // Unix timestamp in milliseconds
}

export type HealthCheckProbe = (
  service: string,
  type: HealthCheckType,
  signal: AbortSignal
) => Promise<{ status: HealthStatus; error?: string }>;

export class HealthChecker {
  static readonly intervalsSeconds: Record<HealthCheckType, number> = {
    liveness: 10,
    readiness: 30,
    depth: 60
  };

  static readonly timeoutsMs: Record<HealthCheckType, number> = {
    liveness: 5000,   // 5 seconds
    readiness: 10000, // 10 seconds
    depth: 30000      // 30 seconds
  };

  private readonly probe: HealthCheckProbe;
  private readonly timeouts: Record<HealthCheckType, number>;

  constructor(
    probe?: HealthCheckProbe,
    timeouts: Partial<Record<HealthCheckType, number>> = {}
  ) {
    this.probe = probe ?? this.performHealthCheck.bind(this);
    this.timeouts = { ...HealthChecker.timeoutsMs, ...timeouts };
  }

  /**
   * Execute a health check for a service with timeout
   */
  async checkService(service: string, type: HealthCheckType): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const timeout = this.timeouts[type];
    const abortController = new AbortController();

    try {
      const timeoutPromise = delay(timeout, undefined, {
        signal: abortController.signal
      }).then(() => {
        throw new Error(`${type} check timed out after ${timeout}ms`);
      });

      const result = await Promise.race([
        this.probe(service, type, abortController.signal),
        timeoutPromise
      ]);
      
      const latency = Date.now() - startTime;
      
      return {
        service,
        type,
        status: result.status,
        latency,
        error: result.error,
        timestamp: Date.now()
      };
    } catch (error) {
      const latency = Date.now() - startTime;
      
      return {
        service,
        type,
        status: 'unhealthy',
        latency,
        error: error instanceof Error ? error.message : String(error),
        timestamp: Date.now()
      };
    } finally {
      abortController.abort();
    }
  }

  /**
   * Perform the actual health check logic
   * In a real implementation, this would contain service-specific checks
   */
  private async performHealthCheck(
    service: string, 
    type: HealthCheckType
  ): Promise<{ status: HealthStatus; error?: string }> {
    // This is a simplified simulation - in reality, each service would have
    // its own health check endpoints or mechanisms
    
    // Simulate network delay
    await delay(Math.random() * 100);
    
    // Simulate different failure rates for different check types
    const failureRates: Record<HealthCheckType, number> = {
      liveness: 0.02,    // 2% failure rate
      readiness: 0.05,   // 5% failure rate (depends on dependencies)
      depth: 0.10        // 10% failure rate (end-to-end transaction)
    };
    
    const randomValue = Math.random();
    const failureRate = failureRates[type];
    
    if (randomValue < failureRate * 0.5) {
      // Degraded state
      return { 
        status: 'degraded',
        error: `${type} check showing degraded performance for ${service}`
      };
    } else if (randomValue < failureRate) {
      // Unhealthy state
      return { 
        status: 'unhealthy',
        error: `${type} check failed for ${service}`
      };
    } else {
      // Healthy state
      return { status: 'healthy' };
    }
  }

  /**
   * Run all three health check types concurrently for a service
   */
  async checkAll(service: string): Promise<HealthCheckResult[]> {
    const checks = [
      this.checkService(service, 'liveness'),
      this.checkService(service, 'readiness'),
      this.checkService(service, 'depth')
    ];
    
    return Promise.all(checks);
  }
}
