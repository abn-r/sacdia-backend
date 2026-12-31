import { Module } from '@nestjs/common';
import { YearEndController } from './year-end.controller';
import { YearEndClosureService } from './year-end-closure.service';
import { YearEndCronService } from './year-end-cron.service';
import { YearEndOverviewService } from './year-end-overview.service';
import { PrismaModule } from '../prisma/prisma.module';
import { CommonModule } from '../common/common.module';
import { CatalogsModule } from '../catalogs/catalogs.module';
import { MonthlyReportsModule } from '../monthly-reports/monthly-reports.module';
import { MemberOfMonthModule } from '../member-of-month/member-of-month.module';
import { AnnualReportsModule } from '../annual-reports/annual-reports.module';
import { QuarterlyReportsModule } from '../quarterly-reports/quarterly-reports.module';
import { FinancesModule } from '../finances/finances.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { YearCutModule } from '../year-cut/year-cut.module';

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    CatalogsModule,
    MonthlyReportsModule,
    MemberOfMonthModule,
    AnnualReportsModule,
    QuarterlyReportsModule,
    FinancesModule,
    NotificationsModule,
    YearCutModule,
  ],
  controllers: [YearEndController],
  providers: [
    YearEndClosureService,
    YearEndCronService,
    YearEndOverviewService,
  ],
  exports: [YearEndClosureService],
})
export class YearEndModule {}
