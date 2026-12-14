import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Product, ProductSchema } from '../products/product.schema';
import { MetaPublication, MetaPublicationSchema } from '../meta-import/meta-publication.schema';
import { IdentityModule } from '../identity/identity.module';
import { MarketingController } from './marketing.controller';
import { SandboxController } from './sandbox.controller';
import { SandboxService } from './sandbox.service';
import { MarketingService } from './marketing.service';
import { Order, OrderSchema } from '../orders/orders.schema';
import { MarketingDraft, MarketingDraftSchema, MarketingOrderLink, MarketingOrderLinkSchema } from './marketing.schema';

@Module({
  imports: [IdentityModule, MongooseModule.forFeature([{ name: MarketingDraft.name, schema: MarketingDraftSchema }, {name:MarketingOrderLink.name,schema:MarketingOrderLinkSchema}, {name:Order.name,schema:OrderSchema}, { name: Product.name, schema: ProductSchema }, { name: MetaPublication.name, schema: MetaPublicationSchema }])],
  controllers: [MarketingController, SandboxController],
  providers: [MarketingService, SandboxService],
})
export class MarketingModule {}
