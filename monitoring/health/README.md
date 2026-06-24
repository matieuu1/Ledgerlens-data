# Health Check Aggregator Service

A microservice health check aggregation service with cascading failure prediction using Markov-chain modeling.

## Features

- **Individual Health Checks**: Liveness, readiness, and depth checks with configurable timeouts
- **Aggregated Health Scoring**: Weighted scoring formula (0.3 * liveness + 0.4 * readiness + 0.3 * depth)
- **Cascading Failure Prediction**: Markov-chain based modeling to predict failure propagation
- **Alerting System**: Warning alerts when cascading failure probability exceeds threshold (0.15)
- **Prometheus Metrics**: Export metrics for monitoring and alerting
- **Dependency Graph**: Configurable service dependency relationships

## Architecture

```
┌─────────────────┐    ┌──────────────────┐    ┌────────────────────┐
│   HealthChecker │    │ DependencyGraph  │    │  CascadingModel    │
│ (liveness,      │    │ (service deps)   │    │ (Markov chain)     │
│ readiness, depth)│    └──────────────────┘    └────────────────────┘
┌─────────────────┘            │                         │
┌─────────────────┐            ▼                         ▼
│  AlertRules     │    ┌──────────────────┐    ┌────────────────────┐
│ (evaluation &   │    │   Aggregator   │    │  Prometheus        │
│ alerting)       │    │ (HTTP endpoint)  │    │  Metrics           │
└─────────────────┘    └──────────────────┘    └────────────────────┘
```

## Installation

```bash
npm install
```

## Configuration

### Dependencies

Create a `config/dependencies.yaml` file to define service relationships:

```yaml
api-gateway:
  - user-service
  - product-service
  - order-service

user-service:
  - database
  - cache

# ... more services
```

## Usage

```bash
npm start
```

The service will be available at:
- `http://localhost:3000/health` - Health status of all services
- `http://localhost:3000/metrics` - Prometheus metrics
- `http://localhost:3000/dependencies` - Dependency graph
- `http://localhost:3000/ping` - Service health check

## Health Check Types

1. **Liveness** (5s timeout): Checks if the service process is alive
2. **Readiness** (10s timeout): Checks if service dependencies are available
3. **Depth** (30s timeout): End-to-end check with synthetic transaction

## Aggregated Scoring

The overall health score is calculated using:
```
score = 0.3 * liveness + 0.4 * readiness + 0.3 * depth
```

Where each component is scored as:
- Healthy: 1.0
- Degraded: 0.5
- Unhealthy: 0.0

## Cascading Failure Prediction

Uses a Markov chain model with states:
- Healthy
- Degraded  
- Unhealthy

Transition probabilities are calculated based on:
- Historical failure patterns
- Dependency impact factors
- Current service state

Alerts are triggered when the probability of reaching an unhealthy state 
within 5 minutes exceeds 0.15 for any downstream path.

## Metrics

Exported Prometheus metrics:
- `health_check_status{service,type}` - Individual check status
- `health_aggregated_score{service}` - Aggregated health score
- `cascading_failure_probability{service,path}` - Cascading failure probability

## Testing

```bash
npm test
```

## License

MIT