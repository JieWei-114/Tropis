import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AppError } from '../../../kernel/errors';
import { Public } from '../../../transport/http/decorators/public.decorator';
import { serviceInfo } from '../../../kernel/observability/service-info';
import { requiredProbes } from '../constants/health.probes';
import { HealthProbesService } from '../services/health-probes.service';

/**
 * Whether the API can serve, for an uptime check from outside: 503 (a
 * HEALTH_CHECK_FAILED problem document) when a dependency it cannot do
 * without is down. It names none of them: anyone may ask, and what the system
 * is built from is for its admins (OpsAdminService/GetStack). Probe results
 * are shared for a few seconds and the route is rate limited, so it cannot be
 * used to amplify load onto the dependencies. Orchestrator probes use /livez and /readyz on
 * the ops port instead (ops-server.ts).
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly probes: HealthProbesService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Whether the API can serve' })
  async check(): Promise<{ status: 'ok' }> {
    const { status } = await this.probes.report(
      requiredProbes(serviceInfo().role),
      'readiness',
    );
    if (status !== 'ok') throw new AppError('HEALTH_CHECK_FAILED');
    return { status };
  }
}
