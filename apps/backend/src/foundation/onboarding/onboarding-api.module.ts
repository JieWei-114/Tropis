import { Module } from '@nestjs/common';
import { OnboardingController } from './controllers/onboarding.controller';
import { OnboardingModule } from './onboarding.module';

/** The onboarding summary for the console (GET /api/workflows/onboarding). */
@Module({
  imports: [OnboardingModule],
  controllers: [OnboardingController],
})
export class OnboardingApiModule {}
