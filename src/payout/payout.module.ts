import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { PayoutSettingsSchema, PayoutSimulationSchema } from './payout.schema';
import { PayoutService } from './payout.service';
import { AdminPayoutController, ShopPayoutController } from './payout.controller';
@Module({
  imports:[IdentityModule,MongooseModule.forFeature([{name:'PayoutSettings',schema:PayoutSettingsSchema},{name:'PayoutSimulation',schema:PayoutSimulationSchema}])],
  controllers:[ShopPayoutController,AdminPayoutController],providers:[PayoutService],
})
export class PayoutModule {}
