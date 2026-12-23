import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  WORKFLOW,
  type WorkflowExecution,
  type WorkflowPort,
} from '../../../infrastructure/workflow/workflow.port';
import {
  ONBOARDING_ID_PREFIX,
  ONBOARDING_SUMMARY_LIMIT,
  ONBOARDING_TIMEOUT_MARGIN_MS,
  ONBOARDING_WATCH_INTERVAL_MS,
  ONBOARDING_WORKFLOW,
  type OnboardingInput,
} from '../constants/onboarding.constants';

export interface OnboardingItem {
  workflowId: string;
  userId: string;
  status: string;
  /** ISO 8601 UTC, or null while unknown. */
  startTime: string | null;
  closeTime: string | null;
}

export interface OnboardingSummary {
  available: boolean;
  summary: { running: number; completed: number };
  items: OnboardingItem[];
}

/** The durable onboarding follow-up of a new user, over the workflow port. */
@Injectable()
export class OnboardingService {
  private readonly logger = createLogger('user');
  private readonly followUpDelayMs: number;

  constructor(
    @Inject(WORKFLOW) private readonly workflows: WorkflowPort,
    config: ConfigService,
  ) {
    this.followUpDelayMs = config.getOrThrow<number>(
      'ONBOARDING_FOLLOWUP_DELAY_MS',
    );
  }

  /**
   * Starts the user's follow-up. Idempotent: the workflow id is the user's,
   * so a redelivered `created` event finds it already started. Awaited by
   * the user projection as one of its sinks, so a start that fails (the
   * engine unreachable) fails the event and it is retried; a disabled engine
   * rejects with CapabilityDisabledError, which the projection does not
   * count as a failure. Only ids go into the workflow: the activity reads
   * the user's current email when it sends, so no address sits in the
   * workflow history.
   */
  async start(tenantId: TenantId, userId: string): Promise<void> {
    const input: OnboardingInput = {
      tenantId,
      userId,
      delayMs: this.followUpDelayMs,
    };
    const { alreadyStarted } = await this.workflows.start(
      tenantId,
      ONBOARDING_WORKFLOW,
      [input],
      {
        workflowId: `${ONBOARDING_ID_PREFIX}${userId}`,
        executionTimeoutMs: this.followUpDelayMs + ONBOARDING_TIMEOUT_MARGIN_MS,
      },
    );
    this.logger.info(
      alreadyStarted ? 'onboarding-already-started' : 'onboarding-started',
      alreadyStarted
        ? 'Onboarding follow-up was already started for this user'
        : 'Onboarding follow-up started',
      { tenantId, 'user.id': userId },
    );
  }

  /** The tenant's onboarding counts and recent executions; empty while the engine is unavailable. */
  async summary(tenantId: TenantId): Promise<OnboardingSummary> {
    if (!this.workflows.isAvailable()) {
      return {
        available: false,
        summary: { running: 0, completed: 0 },
        items: [],
      };
    }
    const [running, completed, executions] = await Promise.all([
      this.workflows.count(tenantId, ONBOARDING_WORKFLOW, 'running'),
      this.workflows.count(tenantId, ONBOARDING_WORKFLOW, 'completed'),
      this.workflows.list(
        tenantId,
        ONBOARDING_WORKFLOW,
        ONBOARDING_SUMMARY_LIMIT,
      ),
    ]);
    return {
      available: true,
      summary: { running, completed },
      items: executions.map(toItem),
    };
  }

  /**
   * One user's run now, then again each time its status changes, ending when
   * it closes or `signal` aborts. Yields nothing when the user has no run.
   * The engine has no way to be told, so it is asked; one describe a second
   * per watcher is a lookup by id.
   */
  async *watch(
    tenantId: TenantId,
    userId: string,
    signal: AbortSignal,
  ): AsyncGenerator<OnboardingItem> {
    let last: string | undefined;
    while (!signal.aborted) {
      const run = await this.workflows.describe(
        tenantId,
        `${ONBOARDING_ID_PREFIX}${userId}`,
      );
      if (!run) return;
      if (run.status !== last) yield toItem(run);
      if (run.closeTime !== null) return;
      last = run.status;
      await sleep(ONBOARDING_WATCH_INTERVAL_MS, undefined, { signal }).catch(
        () => undefined, // aborted: the loop ends
      );
    }
  }
}

function toItem(wf: WorkflowExecution): OnboardingItem {
  return {
    workflowId: wf.workflowId,
    userId: wf.workflowId.startsWith(ONBOARDING_ID_PREFIX)
      ? wf.workflowId.slice(ONBOARDING_ID_PREFIX.length)
      : wf.workflowId,
    status: wf.status,
    startTime: isoOrNull(wf.startTime),
    closeTime: isoOrNull(wf.closeTime),
  };
}

function isoOrNull(epochMs: number | null): string | null {
  return epochMs === null ? null : new Date(epochMs).toISOString();
}
