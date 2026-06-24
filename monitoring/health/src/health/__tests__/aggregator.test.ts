import { DependencyGraph, InMemoryDependencyGraph } from '../dependency-graph';
import { CascadingModel } from '../cascading-model';
import { AlertRules } from '../alert-rules';
import { HealthChecker, HealthCheckProbe } from '../checker';

describe('Health Aggregator Components', () => {
  let dependencyGraph: InMemoryDependencyGraph;
  let cascadingModel: CascadingModel;
  let alertRules: AlertRules;

  beforeEach(() => {
    // Create a simple dependency graph for testing
    dependencyGraph = new InMemoryDependencyGraph({
      'service-a': ['service-b', 'service-c'],
      'service-b': ['service-c'],
      'service-c': []
    });

    cascadingModel = new CascadingModel(dependencyGraph);
    alertRules = new AlertRules(dependencyGraph);
  });

  test('DependencyGraph should load dependencies correctly', () => {
    const depsA = dependencyGraph.getDependencies('service-a');
    expect(depsA.has('service-b')).toBe(true);
    expect(depsA.has('service-c')).toBe(true);
    
    const depsB = dependencyGraph.getDependencies('service-b');
    expect(depsB.has('service-c')).toBe(true);
    
    const depsC = dependencyGraph.getDependencies('service-c');
    expect(depsC.size).toBe(0);
  });

  test('CascadingModel should calculate transition probabilities', () => {
    const prob = cascadingModel.calculateUnhealthyProbability('service-a', 'healthy');
    expect(prob).toBeGreaterThanOrEqual(0);
    expect(prob).toBeLessThanOrEqual(1);
  });

  test('AlertRules should be instantiable', () => {
    expect(alertRules).toBeDefined();
  });

  test('Should get all services from dependency graph', () => {
    // Access dependency graph through alertRules (it's public now)
    const services = alertRules.dependencyGraph.getAllServices();
    expect(services.has('service-a')).toBe(true);
    expect(services.has('service-b')).toBe(true);
    expect(services.has('service-c')).toBe(true);
  });

  test('DependencyGraph normalizes empty YAML-style dependency declarations', () => {
    const graph = new InMemoryDependencyGraph({
      'api-gateway': ['database'],
      database: [[]] as unknown as string[]
    });

    expect(graph.getDependencies('database').size).toBe(0);
    expect(graph.getAllServices().has('')).toBe(false);
  });

  test('AlertRules calculates weighted aggregate score from latest checks', async () => {
    const probe: HealthCheckProbe = async (_service, type) => {
      if (type === 'readiness') {
        return { status: 'degraded' };
      }
      if (type === 'depth') {
        return { status: 'unhealthy' };
      }
      return { status: 'healthy' };
    };
    const checker = new HealthChecker(probe, {
      liveness: 50,
      readiness: 50,
      depth: 50
    });
    const rules = new AlertRules(dependencyGraph, {}, checker);

    await rules.evaluateAndAlert('service-a');

    expect(rules.calculateAggregatedScore('service-a')).toBeCloseTo(0.5);
    expect(rules.determineOverallState(0.5)).toBe('degraded');
    expect(rules.getLatestCheckResults('service-a')).toHaveLength(3);
  });

  test('simulated downstream degradation emits cascading warning with path trace', async () => {
    const graph = new InMemoryDependencyGraph({
      'service-a': ['service-b'],
      'service-b': ['service-c'],
      'service-c': []
    });
    const probe: HealthCheckProbe = async (service) => {
      if (service === 'service-b') {
        return { status: 'unhealthy', error: 'simulated dependency outage' };
      }
      return { status: 'healthy' };
    };
    const checker = new HealthChecker(probe, {
      liveness: 50,
      readiness: 50,
      depth: 50
    });
    const rules = new AlertRules(graph, { cascadingFailureThreshold: 0.15 }, checker);

    await rules.evaluateAndAlert('service-b');
    const alerts = await rules.evaluateAndAlert('service-a');

    expect(alerts).toHaveLength(1);
    expect(alerts[0].level).toBe('WARNING');
    expect(alerts[0].details?.path).toEqual(['service-a', 'service-b']);
    expect(alerts[0].details?.probability).toBeGreaterThan(0.15);
    expect(alerts[0].message).toContain('service-a -> service-b');
  });
});
