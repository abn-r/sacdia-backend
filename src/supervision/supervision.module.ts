import { Module } from '@nestjs/common';
import { CertificateBulkImportsModule } from '../certificate-bulk-imports/certificate-bulk-imports.module';
import { CertificationsModule } from '../certifications/certifications.module';
import { CoordinationModule } from '../coordination/coordination.module';
import { EvidenceReviewModule } from '../evidence-review/evidence-review.module';
import { HonorsModule } from '../honors/honors.module';
import { InvestitureRequestsModule } from '../investiture-requests/investiture-requests.module';
import { MembershipRequestsModule } from '../membership-requests/membership-requests.module';
import { ServiceCredentialsModule } from '../service-credentials/service-credentials.module';
import { ValidationModule } from '../validation/validation.module';
import { AnnualFoldersModule } from '../annual-folders/annual-folders.module';
import { CamporeesModule } from '../camporees/camporees.module';
import { ClubEnrollmentsModule } from '../club-enrollments/club-enrollments.module';
import { RequestsModule } from '../requests/requests.module';
import { ReviewQueueCountsController } from './review-queue-counts.controller';
import { ReviewQueueCountsService } from './review-queue-counts.service';
import { SupervisionController } from './supervision.controller';
import { SupervisionService } from './supervision.service';

/**
 * Hub aggregates: the territorial supervision app surface and the admin
 * review queue counts. They only consume count methods of domain modules
 * (nothing imports this module, so no DI cycle can form;
 * `AuthorizationContextService` and `EcclesiasticalYearService` come from the
 * global `CommonModule`).
 */
@Module({
  imports: [
    ClubEnrollmentsModule,
    AnnualFoldersModule,
    RequestsModule,
    CamporeesModule,
    CoordinationModule,
    MembershipRequestsModule,
    ValidationModule,
    EvidenceReviewModule,
    HonorsModule,
    InvestitureRequestsModule,
    CertificateBulkImportsModule,
    CertificationsModule,
    ServiceCredentialsModule,
  ],
  controllers: [SupervisionController, ReviewQueueCountsController],
  providers: [SupervisionService, ReviewQueueCountsService],
})
export class SupervisionModule {}
