import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { PayoutSettingsSchema, PayoutSimulationSchema } from './payout.schema';
import { PayoutService } from './payout.service';
import { AdminPayoutController, ShopPayoutController } from './payout.controller';
import { PapiSandboxService, SandboxPayoutSchema } from './papi-sandbox.service';
import { PapiSandboxController, PapiSandboxWebhookController } from './papi-sandbox.controller';
@Module({
  imports:[IdentityModule,MongooseModule.forFeature([{name:'PayoutSettings',schema:PayoutSettingsSchema},{name:'PayoutSimulation',schema:PayoutSimulationSchema},{name:'SandboxPayout',schema:SandboxPayoutSchema}])],
  controllers:[ShopPayoutController,AdminPayoutController,PapiSandboxController,PapiSandboxWebhookController],providers:[PayoutService,PapiSandboxService],
})
export class PayoutModule {}
