import { Inject, Injectable } from '@nestjs/common';
import { isTenantId, toTenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  REALTIME,
  type RealtimePort,
} from '../../../infrastructure/realtime/realtime.port';
import type { WorkflowActivityProvider } from '../../../infrastructure/workflow/workflow.registry';
import { EMAIL_TEMPLATE } from '../../notification/constants/notification.constants';
import {
  NOTIFIER,
  type NotifierPort,
} from '../../notification/interfaces/notifier.port';
import { UserStatus } from '../../user/constants/user.enums';
import { UserService } from '../../user/services/user.service';
import type {
  FollowUpInput,
  OnboardingActivityFns,
} from '../constants/onboarding.constants';
import { REALTIME_EVENTS } from '@tropis/shared';

/** The onboarding workflow's activities, run by the worker of ONBOARDING_QUEUE. */
@Injectable()
export class OnboardingActivities implements WorkflowActivityProvider {
  private readonly logger = createLogger('onboarding');

  constructor(
    @Inject(NOTIFIER) private readonly notifier: NotifierPort,
    @Inject(REALTIME) private readonly realtime: RealtimePort,
    private readonly users: UserService,
  ) {}

  activities(): OnboardingActivityFns {
    return {
      sendFollowUpEmail: (input) => this.sendFollowUpEmail(input),
    };
  }

  /**
   * Sends the follow-up to the user as they are now: the account is read
   * when the timer fires, and a user deleted or no longer active in the
   * meantime gets nothing (the activity completes, so it is not retried).
   */
  async sendFollowUpEmail({ tenantId, userId }: FollowUpInput): Promise<void> {
    const user = await this.users.findRecipient(toTenantId(tenantId), userId);
    if (!user || user.status !== UserStatus.ACTIVE || !user.email) {
      this.logger.info(
        'follow-up-skipped',
        'Onboarding follow-up skipped: the account is gone or not active',
        { tenantId, 'user.id': userId, 'user.status': user?.status },
      );
      return;
    }
    const name = user.name || 'there';
    const sent = await this.notifier.sendEmailNow(
      toTenantId(tenantId),
      userId,
      EMAIL_TEMPLATE.ONBOARDING_FOLLOW_UP,
    );
    // Deleted between the read above and the render: nothing was sent.
    if (sent === 'skipped') return;
    this.logger.info(
      'follow-up-email-sent',
      'Onboarding follow-up email sent',
      { tenantId, 'user.id': userId },
    );

    // Cosmetic console toast, after the email and swallowed: a throw here
    // would make Temporal retry the activity and resend the email.
    try {
      if (isTenantId(tenantId)) {
        await this.realtime.publishToUser(
          tenantId,
          userId,
          REALTIME_EVENTS.NOTIFICATION,
          {
            message: `Onboarding follow-up sent to ${name}`,
          },
        );
      }
    } catch (err) {
      this.logger.warn(
        'follow-up-push-failed',
        'Onboarding follow-up push failed; the email was sent',
        { 'user.id': userId },
        err,
      );
    }
  }
}
