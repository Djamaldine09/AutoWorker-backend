import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { Product, ProductSchema } from '../products/product.schema';
import { OrdersController } from './orders.controller';
import { Order, OrderSchema } from './orders.schema';
import { OrderService } from './orders.service';
import { ConversationsModule } from '../conversations/conversations.module';
import { MerchantPapiService } from './merchant-papi.service';
import { MerchantPapiController } from './merchant-papi.controller';
import { PaymentProofService } from './payment-proof.service';

@Module({
  imports: [
    IdentityModule,
    ConversationsModule,
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Product.name, schema: ProductSchema },
    ]),
  ],
  controllers: [OrdersController, MerchantPapiController],
  providers: [OrderService, PaymentProofService, MerchantPapiService],
  exports: [OrderService, PaymentProofService, MerchantPapiService],
})
export class OrdersModule {}