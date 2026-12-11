import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { MarketingController } from './marketing.controller';
import { SandboxController } from './sandbox.controller';
import { SandboxService } from './sandbox.service';
import { MarketingService } from './marketing.service';
import { MarketingDraft, MarketingDraftSchema } from './marketing.schema';

@Module({
  imports: [IdentityModule, MongooseModule.forFeature([{ name: MarketingDraft.name, schema: MarketingDraftSchema }])],
  controllers: [MarketingController, SandboxController],
  providers: [MarketingService, SandboxService],
})
export class MarketingModule {}
