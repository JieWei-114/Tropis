/** Workflow type of the onboarding follow-up (workflows/onboarding.workflow.ts). */
export const ONBOARDING_WORKFLOW = 'userOnboardingWorkflow';

/** Queue the onboarding worker polls. */
export const ONBOARDING_QUEUE = 'user-onboarding';

/** Tenant-local workflow id of a user's onboarding: `onboarding-<userId>`. */
export const ONBOARDING_ID_PREFIX = 'onboarding-';

/**
 * Execution timeout beyond the follow-up delay: longer than the day the email
 * activity may be retried for, so a run that gives up ends with the reason.
 */
export const ONBOARDING_TIMEOUT_MARGIN_MS = 25 * 60 * 60 * 1000;

/** How often a watched run is looked up. */
export const ONBOARDING_WATCH_INTERVAL_MS = 1_000;

/** Most recent executions the onboarding summary lists. */
export const ONBOARDING_SUMMARY_LIMIT = 200;

/**
 * Ids only: the workflow history is kept by the engine and readable by its
 * operators, so it carries no email or name. Executions started before this
 * shape still carry `email` and `name`; nothing reads them.
 */
export interface OnboardingInput {
  tenantId: string;
  userId: string;
  /** How long to wait before the follow-up. A durable timer, not setTimeout. */
  delayMs: number;
}

export interface FollowUpInput {
  tenantId: string;
  userId: string;
}

/** The activities the onboarding workflow calls (workflows/onboarding.activities.ts). */
export interface OnboardingActivityFns {
  /** Sends the delayed onboarding follow-up email. */
  sendFollowUpEmail(input: FollowUpInput): Promise<void>;
}
