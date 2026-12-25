export { CapabilityDisabledError } from './capability-disabled.error';
export type {
  CapabilityHealth,
  CapabilityStatus,
  HealthCheckable,
} from './capability-status';
export {
  capabilityDisabled,
  capabilityDown,
  capabilityUp,
  probeCapability,
} from './capability-status';
export { CapabilityHealthIndicator } from './capability-health.indicator';
export { adapter, defineCapability } from './define-capability';
export { selectAdapter } from './adapter-selection';
export { assertPositiveInteger } from './ttl';
export { PermanentFailureError } from './permanent-failure';
export { WorkInProgressError } from './work-in-progress';
export {
  CapabilityUnavailableError,
  classifyFailure,
  isInfraFailure,
  type FailureClass,
} from './failure-class';
export { measured } from './capability-metrics';
