import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { IdentityModule } from '../identity/identity.module';
import { OrdersModule } from '../orders/orders.module';
import { ProductsModule } from '../products/products.module';
import { AiService } from './ai.service';

@Module({
  imports: [ConversationsModule, IdentityModule, OrdersModule, ProductsModule],
  providers: [AiService],
  exports: [AiService],
})
export class AiModule {}
