import { DependencyGraph, InMemoryDependencyGraph } from './dependency-graph';

export type ServiceName = string;
export type HealthState = 'healthy' | 'degraded' | 'unhealthy';

export interface TransitionProbability {
  from: HealthState;
  to: HealthState;
  probability: number;
}

export interface CascadingFailurePath {
  path: ServiceName[];
  probability: number;
}

export interface CascadingModelOptions {
  // Transition probabilities based on historical data
  baseTransitionProbabilities?: Record<HealthState, Record<HealthState, number>>;
  // How much dependencies affect transition probabilities
  dependencyImpactFactor?: number;
  // Time window for prediction in minutes
  predictionWindowMinutes?: number;
  // Current dependency states used to derive path risk
  serviceStates?: Partial<Record<ServiceName, HealthState>>;
}

export class CascadingModel {
  private dependencyGraph: DependencyGraph;
  private baseTransitionProbabilities: Record<HealthState, Record<HealthState, number>>;
  private dependencyImpactFactor: number;
  private predictionWindowMinutes: number;
  private serviceStates: Map<ServiceName, HealthState> = new Map();

  constructor(
    dependencyGraph: InMemoryDependencyGraph,
    options: CascadingModelOptions = {}
  ) {
    this.dependencyGraph = dependencyGraph;
    
    // Default base transition probabilities (Markov chain)
    this.baseTransitionProbabilities = {
      healthy: {
        healthy: 0.85,
        degraded: 0.13,
        unhealthy: 0.02
      },
      degraded: {
        healthy: 0.30,
        degraded: 0.50,
        unhealthy: 0.20
      },
      unhealthy: {
        healthy: 0.10,
        degraded: 0.20,
        unhealthy: 0.70
      },
      ...options.baseTransitionProbabilities
    };
    
    this.dependencyImpactFactor = options.dependencyImpactFactor ?? 0.3;
    this.predictionWindowMinutes = options.predictionWindowMinutes ?? 5;
    this.setServiceStates(options.serviceStates ?? {});
  }

  setServiceStates(states: Partial<Record<ServiceName, HealthState>>): void {
    this.serviceStates.clear();
    for (const [service, state] of Object.entries(states)) {
      if (state) {
        this.serviceStates.set(service, state);
      }
    }
  }

  setServiceState(service: ServiceName, state: HealthState): void {
    this.serviceStates.set(service, state);
  }

  /**
   * Calculate transition probabilities for a service based on its dependencies
   */
  private calculateTransitionProbabilities(service: ServiceName): Record<HealthState, Record<HealthState, number>> {
    const dependencies = this.dependencyGraph.getDependencies(service);
    const dependentsCount = dependencies.size;
    
    // Start with base probabilities
    const probabilities: Record<HealthState, Record<HealthState, number>> = {
      healthy: { ...this.baseTransitionProbabilities.healthy },
      degraded: { ...this.baseTransitionProbabilities.degraded },
      unhealthy: { ...this.baseTransitionProbabilities.unhealthy }
    };

    // Adjust probabilities based on dependency health
    // In a real implementation, we would use actual dependency health states
    // For now, we'll simulate based on dependency count
    
    const dependencyStateImpact = Array.from(dependencies).reduce((impact, dependency) => {
      const state = this.serviceStates.get(dependency) ?? 'healthy';
      if (state === 'unhealthy') {
        return impact + this.dependencyImpactFactor;
      }
      if (state === 'degraded') {
        return impact + this.dependencyImpactFactor * 0.5;
      }
      return impact;
    }, 0);

    const dependencyImpact = Math.min(
      dependentsCount * 0.01 + dependencyStateImpact,
      0.4
    );
    
    // Increase probability of degrading/unhealthy based on dependency count
    probabilities.healthy.degraded = Math.min(0.95, probabilities.healthy.degraded + dependencyImpact);
    probabilities.healthy.unhealthy = Math.min(0.95, probabilities.healthy.unhealthy + dependencyImpact * 0.5);
    probabilities.healthy.healthy = 1 - probabilities.healthy.degraded - probabilities.healthy.unhealthy;
    
    probabilities.degraded.unhealthy = Math.min(0.95, probabilities.degraded.unhealthy + dependencyImpact);
    probabilities.degraded.degraded = Math.max(0.05, probabilities.degraded.degraded - dependencyImpact * 0.5);
    probabilities.degraded.healthy = 1 - probabilities.degraded.degraded - probabilities.degraded.unhealthy;
    
    return probabilities;
  }

  /**
   * Multiply two matrices (state transition matrices)
   */
  private multiplyMatrices(
    a: Record<HealthState, Record<HealthState, number>>,
    b: Record<HealthState, Record<HealthState, number>>
  ): Record<HealthState, Record<HealthState, number>> {
    const result: Record<HealthState, Record<HealthState, number>> = {
      healthy: { healthy: 0, degraded: 0, unhealthy: 0 },
      degraded: { healthy: 0, degraded: 0, unhealthy: 0 },
      unhealthy: { healthy: 0, degraded: 0, unhealthy: 0 }
    };

    const states: HealthState[] = ['healthy', 'degraded', 'unhealthy'];
    
    for (const from of states) {
      for (const to of states) {
        let sum = 0;
        for (const intermediate of states) {
          sum += a[from][intermediate] * b[intermediate][to];
        }
        result[from][to] = sum;
      }
    }
    
    return result;
  }

  /**
   * Raise a transition matrix to the power of n (for n time steps)
   */
  private matrixPower(
    matrix: Record<HealthState, Record<HealthState, number>>,
    power: number
  ): Record<HealthState, Record<HealthState, number>> {
    // Identity matrix
    let result: Record<HealthState, Record<HealthState, number>> = {
      healthy: { healthy: 1, degraded: 0, unhealthy: 0 },
      degraded: { healthy: 0, degraded: 1, unhealthy: 0 },
      unhealthy: { healthy: 0, degraded: 0, unhealthy: 1 }
    };

    let base = { ...matrix };
    
    while (power > 0) {
      if (power % 2 === 1) {
        result = this.multiplyMatrices(result, base);
      }
      base = this.multiplyMatrices(base, base);
      power = Math.floor(power / 2);
    }
    
    return result;
  }

  /**
   * Calculate the probability of reaching unhealthy state within the prediction window
   */
  calculateUnhealthyProbability(
    service: ServiceName,
    currentState: HealthState
  ): number {
    const transitionMatrix = this.calculateTransitionProbabilities(service);
    
    // Convert minutes to time steps (assuming 1-minute steps for simplicity)
    const timeSteps = this.predictionWindowMinutes;
    
    // Calculate transition matrix for the time window
    const futureMatrix = this.matrixPower(transitionMatrix, timeSteps);
    
    // Return probability of being in unhealthy state after time window
    return futureMatrix[currentState]['unhealthy'];
  }

  /**
   * Find all paths that could lead to cascading failure and their probabilities
   */
  findRiskyPaths(
    service: ServiceName,
    currentState: HealthState,
    threshold: number = 0.15
  ): CascadingFailurePath[] {
    const riskyPaths: CascadingFailurePath[] = [];
    const visited: Set<string> = new Set();
    
    const dfs = (currentService: ServiceName, path: ServiceName[], probSoFar: number): void => {
      const pathKey = path.join('->');
      if (visited.has(pathKey)) return;
      visited.add(pathKey);
      
      const serviceState = currentService === service
        ? currentState
        : this.serviceStates.get(currentService) ?? 'healthy';
      const unhealthyProb = this.calculateUnhealthyProbability(currentService, serviceState);
      const pathProbability = Math.max(unhealthyProb, probSoFar * unhealthyProb);
      
      // If this path exceeds threshold, add it to results
      if (pathProbability > threshold && path.length > 1) {
        riskyPaths.push({
          path: [...path],
          probability: pathProbability
        });
      }
      
      // Continue exploring dependencies
      const dependencies = this.dependencyGraph.getDependencies(currentService);
      for (const dep of dependencies) {
        if (!path.includes(dep)) { // Avoid cycles
          const propagationProbability = Math.min(1, probSoFar * unhealthyProb);
          dfs(dep, [...path, dep], propagationProbability);
        }
      }
    };
    
    dfs(service, [service], 1.0);
    return riskyPaths;
  }

  /**
   * Get the highest risk path for a service
   */
  getHighestRiskPath(
    service: ServiceName,
    currentState: HealthState,
    threshold: number = 0.15
  ): CascadingFailurePath | null {
    const riskyPaths = this.findRiskyPaths(service, currentState, threshold);
    
    if (riskyPaths.length === 0) {
      return null;
    }
    
    return riskyPaths.reduce((max, current) => 
      current.probability > max.probability ? current : max
    );
  }
}
