import express, { Request, Response } from 'express';
import client from 'prom-client';
import { AlertRules } from './alert-rules';
import { InMemoryDependencyGraph } from './dependency-graph';
import { resolve } from 'path';

// Define Prometheus metrics
const healthCheckStatus = new client.Gauge({
  name: 'health_check_status',
  help: 'Health check status (1=healthy, 0.5=degraded, 0=unhealthy)',
  labelNames: ['service', 'type']
});

const healthAggregatedScore = new client.Gauge({
  name: 'health_aggregated_score',
  help: 'Aggregated health score for service',
  labelNames: ['service']
});

const cascadingFailureProbability = new client.Gauge({
  name: 'cascading_failure_probability',
  help: 'Probability of cascading failure for service',
  labelNames: ['service', 'path']
});

const statusToMetricValue: Record<string, number> = {
  healthy: 1,
  degraded: 0.5,
  unhealthy: 0
};

// Collect default metrics
client.collectDefaultMetrics();

export class HealthAggregator {
  private app: express.Express;
  private alertRules: AlertRules;
  private readonly port: number;
  private dependencyGraph: InMemoryDependencyGraph;

  constructor(port: number = 3000) {
    this.app = express();
    this.port = port;
    
    // Middleware
    this.app.use(express.json());
    
    // Initialize components
    this.dependencyGraph = this.loadDependencyGraph();
    this.alertRules = new AlertRules(this.dependencyGraph);
    
    // Setup routes
    this.setupRoutes();
    
    // Start periodic health checks
    this.startHealthCheckLoop();
  }

  private loadDependencyGraph(): InMemoryDependencyGraph {
    const candidatePaths = [
      resolve(process.cwd(), 'config', 'dependencies.yaml'),
      resolve(process.cwd(), '..', '..', 'config', 'dependencies.yaml'),
      resolve(__dirname, '..', '..', '..', 'config', 'dependencies.yaml'),
      resolve(__dirname, '..', '..', '..', '..', 'config', 'dependencies.yaml')
    ];

    for (const filePath of candidatePaths) {
      const graph = InMemoryDependencyGraph.fromYamlFile(filePath);
      if (graph.getAllServices().size > 0) {
        return graph;
      }
    }

    console.warn('Failed to load dependencies.yaml, using empty graph');
    return new InMemoryDependencyGraph();
  }

  private setupRoutes(): void {
    // Health endpoint - returns all services status
    this.app.get('/health', async (req: Request, res: Response) => {
      try {
        const services = this.alertRules.getServicesToMonitor();
        const serviceStatuses: Record<string, any> = {};
        
        for (const service of services) {
          try {
            // Evaluate and get alerts for this service
            const alerts = await this.alertRules.evaluateAndAlert(service);
            
            // Get latest check results
            const latestResults = this.alertRules.getLatestCheckResults(service);
            
            // Calculate aggregated score
            const aggregatedScore = this.alertRules.calculateAggregatedScore(service);
            const currentState = this.alertRules.determineOverallState(aggregatedScore);
            
            // Get cascading failure probability
            const cascadingProb = this.alertRules.cascadingModel.calculateUnhealthyProbability(
              service,
              currentState
            );
            const riskyPaths = this.alertRules.getRiskyPaths(service, currentState);
            
            serviceStatuses[service] = {
              status: currentState,
              aggregatedScore: Number(aggregatedScore.toFixed(3)),
              cascadingFailureProbability: Number(cascadingProb.toFixed(3)),
              cascadingPaths: riskyPaths.map(path => ({
                path: path.path,
                trace: path.path.join(' -> '),
                probability: Number(path.probability.toFixed(3))
              })),
              checks: latestResults,
              alerts: alerts.map(alert => ({
                id: alert.id,
                level: alert.level,
                message: alert.message,
                timestamp: alert.timestamp
              }))
            };
            
            // Update Prometheus metrics
            this.updatePrometheusMetrics(service, latestResults, aggregatedScore, cascadingProb, riskyPaths);
          } catch (serviceError) {
            console.error(`Error evaluating service ${service}:`, serviceError);
            serviceStatuses[service] = {
              status: 'unhealthy',
              error: 'Evaluation failed',
              aggregatedScore: 0,
              cascadingFailureProbability: 1,
              checks: [],
              alerts: []
            };
          }
        }
        
        res.json({
          timestamp: Date.now(),
          services: serviceStatuses,
          summary: this.generateSummary(serviceStatuses)
        });
      } catch (error) {
        console.error('Error in health endpoint:', error);
        res.status(500).json({
          error: 'Internal server error',
          timestamp: Date.now()
        });
      }
    });

    // Prometheus metrics endpoint
    this.app.get('/metrics', async (req: Request, res: Response) => {
      try {
        res.set('Content-Type', client.register.contentType);
        res.end(await client.register.metrics());
      } catch (error) {
        console.error('Error serving metrics:', error);
        res.status(500).end('# Error serving metrics\n');
      }
    });

    // Dependency graph endpoint
    this.app.get('/dependencies', (req: Request, res: Response) => {
      const dependencies: Record<string, string[]> = {};
      const services = this.alertRules.getServicesToMonitor();
      
      for (const service of services) {
        const deps = Array.from(this.dependencyGraph.getDependencies(service));
        if (deps.length > 0) {
          dependencies[service] = deps;
        }
      }
      
      res.json({
        timestamp: Date.now(),
        dependencies
      });
    });

    // Health check for the aggregator itself
    this.app.get('/ping', (req: Request, res: Response) => {
      res.json({ status: 'ok', timestamp: Date.now() });
    });
  }

  private updatePrometheusMetrics(
    service: string,
    checkResults: any[],
    aggregatedScore: number,
    cascadingProb: number,
    riskyPaths: Array<{ path: string[]; probability: number }>
  ): void {
    for (const result of checkResults) {
      healthCheckStatus.set(
        { service, type: result.type },
        statusToMetricValue[result.status] ?? 0
      );
    }

    // Update aggregated score
    healthAggregatedScore.set({ service }, aggregatedScore);
    
    // Update cascading failure probability
    cascadingFailureProbability.set({ 
      service, 
      path: 'overall' 
    }, cascadingProb);

    for (const riskyPath of riskyPaths) {
      cascadingFailureProbability.set({
        service,
        path: riskyPath.path.join('->')
      }, riskyPath.probability);
    }
  }

  private generateSummary(serviceStatuses: Record<string, any>): any {
    const services = Object.keys(serviceStatuses);
    const healthy = services.filter(s => serviceStatuses[s].status === 'healthy').length;
    const degraded = services.filter(s => serviceStatuses[s].status === 'degraded').length;
    const unhealthy = services.filter(s => serviceStatuses[s].status === 'unhealthy').length;
    
    const servicesWithRisk = services.filter(
      s => serviceStatuses[s].cascadingFailureProbability > 0.15
    ).length;
    
    return {
      totalServices: services.length,
      healthy,
      degraded,
      unhealthy,
      servicesWithCascadingRisk: servicesWithRisk
    };
  }

  private startHealthCheckLoop(): void {
    // In a production system, this would be more sophisticated
    // For now, we rely on on-demand checks via the /health endpoint
    console.log(`Health aggregator started on port ${this.port}`);
    console.log('Health checks will be performed on-demand via /health endpoint');
  }

  start(): void {
    this.app.listen(this.port, () => {
      console.log(`Health Check Aggregator listening on port ${this.port}`);
      console.log(`Metrics available at http://localhost:${this.port}/metrics`);
      console.log(`Health status available at http://localhost:${this.port}/health`);
    });
  }
}

// If this file is run directly, start the aggregator
if (require.main === module) {
  const port = parseInt(process.env.PORT || '3000', 10);
  const aggregator = new HealthAggregator(port);
  aggregator.start();
}
