import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { Product, ProductSchema } from '../products/product.schema';
import { OrdersController } from './orders.controller';
import { Order, OrderSchema } from './orders.schema';
import { OrderService } from './orders.service';

@Module({
  imports: [
    IdentityModule,
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Product.name, schema: ProductSchema },
    ]),
  ],
  controllers: [OrdersController],
  providers: [OrderService],
  exports: [OrderService],
})
export class OrdersModule {}