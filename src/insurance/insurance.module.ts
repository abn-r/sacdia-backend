import { Module } from '@nestjs/common';
import { FieldPaymentOrdersModule } from '../field-payment-orders/field-payment-orders.module';
import { InsuranceService } from './insurance.service';
import { InsuranceController } from './insurance.controller';
import { InsuranceAnnualConfigController } from './insurance-annual-config.controller';
import { InsuranceAnnualConfigService } from './insurance-annual-config.service';
import { InsuranceConfigService } from './insurance-config.service';
import { InsuranceConfigScopeResolver } from './insurance-config-scope';
import { InsuranceDeadlineReminderService } from './insurance-deadline-reminder.service';
import { CoordinationModule } from '../coordination/coordination.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BackgroundJobsQueueModule } from '../background-jobs/background-jobs-queue.module';

@Module({
  imports: [
    CoordinationModule,
    FieldPaymentOrdersModule,
    NotificationsModule,
    BackgroundJobsQueueModule,
  ],
  controllers: [InsuranceController, InsuranceAnnualConfigController],
  providers: [
    InsuranceService,
    InsuranceConfigService,
    InsuranceAnnualConfigService,
    InsuranceConfigScopeResolver,
    InsuranceDeadlineReminderService,
  ],
  exports: [InsuranceDeadlineReminderService],
})
export class InsuranceModule {}
