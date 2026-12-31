import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CommonModule } from '../common/common.module';
import { CoordinationModule } from '../coordination/coordination.module';
import { FinanceAggregationModule } from '../finances/finance-aggregation.module';
import { QuarterlyReportsModule } from '../quarterly-reports/quarterly-reports.module';
import { AnnualReportsModule } from '../annual-reports/annual-reports.module';
import { ReportsComplianceController } from './reports-compliance.controller';
import { ReportsComplianceService } from './reports-compliance.service';
import { ReportsDeliveryController } from './reports-delivery.controller';
import { ReportsDeliveryService } from './reports-delivery.service';
import { PeriodicReportDataService } from './periodic-report-data.service';

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    CoordinationModule,
    FinanceAggregationModule,
    QuarterlyReportsModule,
    AnnualReportsModule,
  ],
  controllers: [ReportsComplianceController, ReportsDeliveryController],
  providers: [
    ReportsComplianceService,
    ReportsDeliveryService,
    PeriodicReportDataService,
  ],
  exports: [ReportsDeliveryService],
})
export class ReportsModule {}
