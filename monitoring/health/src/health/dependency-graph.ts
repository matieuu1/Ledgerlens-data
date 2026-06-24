import * as yaml from 'yaml';
import { readFileSync } from 'fs';

export type ServiceName = string;
const MAX_MONITORED_SERVICES = 200;

export interface DependencyGraph {
  getDependencies(service: ServiceName): Set<ServiceName>;
  getDependents(service: ServiceName): Set<ServiceName>;
  getAllServices(): Set<ServiceName>;
  addDependency(from: ServiceName, to: ServiceName): void;
  removeDependency(from: ServiceName, to: ServiceName): void;
}

export class InMemoryDependencyGraph implements DependencyGraph {
  private dependencies: Map<ServiceName, Set<ServiceName>> = new Map();
  private dependents: Map<ServiceName, Set<ServiceName>> = new Map();
  private allServices: Set<ServiceName> = new Set();

  constructor(dependenciesConfig?: Record<string, string[]>) {
    if (dependenciesConfig) {
      this.loadFromConfig(dependenciesConfig);
    }
  }

  /**
   * Load dependency graph from configuration
   */
  loadFromConfig(config: Record<string, unknown>): void {
    this.dependencies.clear();
    this.dependents.clear();
    this.allServices.clear();

    const normalized = this.normalizeConfig(config);

    if (normalized.size > MAX_MONITORED_SERVICES) {
      throw new Error(
        `Dependency graph contains ${normalized.size} services, maximum is ${MAX_MONITORED_SERVICES}`
      );
    }

    for (const [service, deps] of normalized.entries()) {
      this.allServices.add(service);
      for (const dep of deps) {
        this.allServices.add(dep);
      }
    }

    for (const [service, deps] of normalized.entries()) {
      if (!this.dependencies.has(service)) {
        this.dependencies.set(service, new Set());
      }
      
      for (const dep of deps) {
        this.dependencies.get(service)!.add(dep);
        
        if (!this.dependents.has(dep)) {
          this.dependents.set(dep, new Set());
        }
        this.dependents.get(dep)!.add(service);
      }
    }
  }

  private normalizeConfig(config: Record<string, unknown>): Map<string, string[]> {
    const source = this.unwrapConfig(config);
    const normalized = new Map<string, string[]>();

    for (const [service, rawDeps] of Object.entries(source)) {
      const deps = Array.isArray(rawDeps)
        ? rawDeps
            .flat()
            .filter((dep): dep is string => typeof dep === 'string' && dep.trim().length > 0)
            .map(dep => dep.trim())
        : [];

      normalized.set(service, deps);
      for (const dep of deps) {
        if (!normalized.has(dep)) {
          normalized.set(dep, []);
        }
      }
    }

    return normalized;
  }

  private unwrapConfig(config: Record<string, unknown>): Record<string, unknown> {
    const maybeNested = config.dependencies;
    if (maybeNested && typeof maybeNested === 'object' && !Array.isArray(maybeNested)) {
      return maybeNested as Record<string, unknown>;
    }

    return config;
  }

  /**
   * Load dependency graph from YAML file
   */
  static fromYamlFile(filePath: string): InMemoryDependencyGraph {
    try {
      const fileContent = readFileSync(filePath, 'utf8');
      const parsed = yaml.parse(fileContent);
      return new InMemoryDependencyGraph(parsed);
    } catch (error) {
      if (error instanceof Error && error.message.includes('maximum is')) {
        throw error;
      }
      console.warn(`Failed to load dependency graph from ${filePath}:`, error);
      return new InMemoryDependencyGraph(); // Return empty graph
    }
  }

  getDependencies(service: ServiceName): Set<ServiceName> {
    return this.dependencies.get(service) ?? new Set();
  }

  getDependents(service: ServiceName): Set<ServiceName> {
    return this.dependents.get(service) ?? new Set();
  }

  getAllServices(): Set<ServiceName> {
    return new Set(this.allServices);
  }

  addDependency(from: ServiceName, to: ServiceName): void {
    const newServices = new Set([from, to]);
    for (const service of this.allServices) {
      newServices.delete(service);
    }

    if (this.allServices.size + newServices.size > MAX_MONITORED_SERVICES) {
      throw new Error(`Cannot add dependency: maximum monitored services is ${MAX_MONITORED_SERVICES}`);
    }

    this.allServices.add(from);
    this.allServices.add(to);

    if (!this.dependencies.has(from)) {
      this.dependencies.set(from, new Set());
    }
    this.dependencies.get(from)!.add(to);

    if (!this.dependents.has(to)) {
      this.dependents.set(to, new Set());
    }
    this.dependents.get(to)!.add(from);
  }

  removeDependency(from: ServiceName, to: ServiceName): void {
    if (this.dependencies.has(from)) {
      this.dependencies.get(from)!.delete(to);
      if (this.dependencies.get(from)!.size === 0) {
        this.dependencies.delete(from);
      }
    }

    if (this.dependents.has(to)) {
      this.dependents.get(to)!.delete(from);
      if (this.dependents.get(to)!.size === 0) {
        this.dependents.delete(to);
      }
    }
  }
}
