import { Module } from '@nestjs/common';
import { FieldPaymentOrdersModule } from '../field-payment-orders/field-payment-orders.module';
import { InsuranceService } from './insurance.service';
import { InsuranceController } from './insurance.controller';
import { InsuranceAnnualConfigController } from './insurance-annual-config.controller';
import { InsuranceAnnualConfigService } from './insurance-annual-config.service';
import { InsuranceConfigService } from './insurance-config.service';
import { InsuranceConfigScopeResolver } from './insurance-config-scope';
import { InsuranceEvidenceService } from './insurance-evidence.service';
import { InsurancePurchasesService } from './insurance-purchases.service';
import { InsurancePurchasesController } from './insurance-purchases.controller';
import { CoordinationModule } from '../coordination/coordination.module';

@Module({
  imports: [CoordinationModule, FieldPaymentOrdersModule],
  controllers: [
    InsuranceController,
    InsurancePurchasesController,
    InsuranceAnnualConfigController,
  ],
  providers: [
    InsuranceService,
    InsuranceConfigService,
    InsuranceAnnualConfigService,
    InsuranceConfigScopeResolver,
    InsuranceEvidenceService,
    InsurancePurchasesService,
  ],
})
export class InsuranceModule {}
