import { CascadingModel } from './cascading-model';
import { HealthChecker, HealthCheckResult } from './checker';
import { DependencyGraph, InMemoryDependencyGraph } from './dependency-graph';

export type ServiceName = string;
export type HealthState = 'healthy' | 'degraded' | 'unhealthy';

export interface Alert {
  id: string;
  service: ServiceName;
  level: 'WARNING' | 'CRITICAL';
  message: string;
  timestamp: number; // Unix timestamp
  details?: {
    path?: ServiceName[];
    probability?: number;
    currentState?: HealthState;
    checkResults?: HealthCheckResult[];
  };
}

export interface AlertRuleOptions {
  // Probability threshold for triggering warnings
  cascadingFailureThreshold: number;
  // Check intervals in seconds
  livenessInterval: number;
  readinessInterval: number;
  depthInterval: number;
  // Aggregation window in seconds
  aggregationWindow: number;
}

export class AlertRules {
  public cascadingModel: CascadingModel;
  private healthChecker: HealthChecker;
  public dependencyGraph: DependencyGraph;
  private options: AlertRuleOptions;
  
  // In-memory storage for recent check results (rolling window)
  private checkResults: Map<ServiceName, HealthCheckResult[]> = new Map();
  
  // Alert deduplication
  private recentAlerts: Map<string, number> = new Map();
  
  constructor(
    dependencyGraph: InMemoryDependencyGraph,
    options: Partial<AlertRuleOptions> = {},
    healthChecker: HealthChecker = new HealthChecker(),
    cascadingModel?: CascadingModel
  ) {
    this.dependencyGraph = dependencyGraph;
    this.options = {
      cascadingFailureThreshold: 0.15,
      livenessInterval: 10,
      readinessInterval: 30,
      depthInterval: 60,
      aggregationWindow: 300, // 5 minutes
      ...options
    };
    
    this.cascadingModel = cascadingModel ?? new CascadingModel(dependencyGraph);
    this.healthChecker = healthChecker;
  }

  /**
   * Evaluate health check results and generate alerts if needed
   */
  async evaluateAndAlert(service: ServiceName): Promise<Alert[]> {
    // Run all health checks for the service
    const checkResults = await this.healthChecker.checkAll(service);
    
    // Store results for aggregation window
    this.storeCheckResults(service, checkResults);
    
    // Clean up old results outside the aggregation window
    this.cleanupOldResults(service);
    
    // Calculate aggregated health score
    const aggregatedScore = this.calculateAggregatedScore(service);
    
    // Determine current overall state based on aggregated score
    const currentState = this.determineOverallState(aggregatedScore);
    this.cascadingModel.setServiceState(service, currentState);
    
    // Check for cascading failure risk
    const cascadingAlert = await this.checkCascadingFailureRisk(
      service, 
      currentState, 
      checkResults
    );
    
    const alerts: Alert[] = [];
    if (cascadingAlert) {
      alerts.push(cascadingAlert);
    }
    
    return alerts;
  }

  /**
   * Store check results for rolling window aggregation
   */
  private storeCheckResults(service: ServiceName, results: HealthCheckResult[]): void {
    if (!this.checkResults.has(service)) {
      this.checkResults.set(service, []);
    }
    
    const serviceResults = this.checkResults.get(service)!;
    serviceResults.push(...results);
  }

  /**
   * Remove results older than the aggregation window
   */
  private cleanupOldResults(service: ServiceName): void {
    if (!this.checkResults.has(service)) {
      return;
    }
    
    const cutoffTime = Date.now() - (this.options.aggregationWindow * 1000);
    const serviceResults = this.checkResults.get(service)!;
    
    const filteredResults = serviceResults.filter(
      result => result.timestamp >= cutoffTime
    );
    
    this.checkResults.set(service, filteredResults);
  }

  /**
   * Calculate aggregated health score using weighted formula:
   * score = 0.3 * liveness + 0.4 * readiness + 0.3 * depth
   */
  public calculateAggregatedScore(service: ServiceName): number {
    if (!this.checkResults.has(service)) {
      return 1.0; // Default to healthy if no data
    }
    
    const results = this.checkResults.get(service)!;
    if (results.length === 0) {
      return 1.0;
    }
    
    // Group results by type and get the most recent for each type
    const latestByType: Record<string, HealthCheckResult> = {};
    
    for (const result of results) {
      if (!latestByType[result.type] || 
          result.timestamp > latestByType[result.type].timestamp) {
        latestByType[result.type] = result;
      }
    }
    
    // Convert status to numeric values: healthy=1.0, degraded=0.5, unhealthy=0.0
    const statusToValue: Record<string, number> = {
      healthy: 1.0,
      degraded: 0.5,
      unhealthy: 0.0
    };
    
    const livenessValue = statusToValue[latestByType.liveness?.status ?? 'unhealthy'] || 0.0;
    const readinessValue = statusToValue[latestByType.readiness?.status ?? 'unhealthy'] || 0.0;
    const depthValue = statusToValue[latestByType.depth?.status ?? 'unhealthy'] || 0.0;
    
    // Apply weights: 0.3 * liveness + 0.4 * readiness + 0.3 * depth
    const score = 
      0.3 * livenessValue +
      0.4 * readinessValue +
      0.3 * depthValue;
    
    return Math.max(0, Math.min(1, score)); // Clamp between 0 and 1
  }

  /**
   * Determine overall health state based on aggregated score
   */
  public determineOverallState(score: number): HealthState {
    if (score >= 0.8) {
      return 'healthy';
    } else if (score >= 0.4) {
      return 'degraded';
    } else {
      return 'unhealthy';
    }
  }

  /**
   * Check if there's a risk of cascading failure that warrants an alert
   */
  private async checkCascadingFailureRisk(
    service: ServiceName,
    currentState: HealthState,
    checkResults: HealthCheckResult[]
  ): Promise<Alert | null> {
    // Skip if service is already unhealthy (no point in predicting)
    if (currentState === 'unhealthy') {
      return null;
    }
    
    // Get the highest risk path
    const riskyPath = this.cascadingModel.getHighestRiskPath(
      service,
      currentState,
      this.options.cascadingFailureThreshold
    );
    
    if (!riskyPath) {
      return null;
    }
    
    // Create alert ID for deduplication
    const alertId = `cascading-${service}-${riskyPath.path.join('-')}`;
    const now = Date.now();
    
    // Check if we've alerted recently (within last 5 minutes)
    if (this.recentAlerts.has(alertId)) {
      const lastAlertTime = this.recentAlerts.get(alertId)!;
      if (now - lastAlertTime < 5 * 60 * 1000) { // 5 minutes
        return null; // Skip duplicate alert
      }
    }
    
    // Record this alert time
    this.recentAlerts.set(alertId, now);
    
    // Clean up old alert records (older than 1 hour)
    const oneHourAgo = now - 60 * 60 * 1000;
    for (const [id, time] of this.recentAlerts.entries()) {
      if (time < oneHourAgo) {
        this.recentAlerts.delete(id);
      }
    }
    
    // Create the alert
    return {
      id: alertId,
      service,
      level: 'WARNING',
      message: `Cascading failure risk detected: ${riskyPath.path.join(' -> ')} (P=${riskyPath.probability.toFixed(2)})`,
      timestamp: now,
      details: {
        path: riskyPath.path,
        probability: Number(riskyPath.probability.toFixed(3)),
        currentState,
        checkResults
      }
    };
  }

  /**
   * Get all services that should be monitored
   */
  getServicesToMonitor(): Set<string> {
    return this.dependencyGraph.getAllServices();
  }

  getLatestCheckResults(service: ServiceName): HealthCheckResult[] {
    const results = this.checkResults.get(service) ?? [];
    const latestByType = new Map<string, HealthCheckResult>();

    for (const result of results) {
      const existing = latestByType.get(result.type);
      if (!existing || result.timestamp > existing.timestamp) {
        latestByType.set(result.type, result);
      }
    }

    return Array.from(latestByType.values());
  }

  getRiskyPaths(service: ServiceName, currentState: HealthState): ReturnType<CascadingModel['findRiskyPaths']> {
    return this.cascadingModel.findRiskyPaths(
      service,
      currentState,
      this.options.cascadingFailureThreshold
    );
  }
}
