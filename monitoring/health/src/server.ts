import { HealthAggregator } from './health/aggregator';

// Create and start the health aggregator
const port = parseInt(process.env.PORT || '3000', 10);
const aggregator = new HealthAggregator(port);
aggregator.start();

console.log(`Health Check Aggregator started on port ${port}`);
console.log(`Available endpoints:`);
console.log(`  GET /health - Health status of all services`);
console.log(`  GET /metrics - Prometheus metrics`);
console.log(`  GET /dependencies - Dependency graph`);
console.log(`  GET /ping - Service health check`);