import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { META_DM_RECEIPT, MetaDirectMessageReceiptSchema, MetaDirectMessageDedupService } from './meta-direct-message-dedup.service';
import { ConversationsModule } from '../conversations/conversations.module';
import { AiModule } from '../ai/ai.module';
import { IdentityModule } from '../identity/identity.module';
import { ProductsModule } from '../products/products.module';
import { MetaImportModule } from '../meta-import/meta-import.module';
import { CommentsModule } from '../comments/comments.module';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';

@Module({
  imports: [MongooseModule.forFeature([{ name: META_DM_RECEIPT, schema: MetaDirectMessageReceiptSchema }]), ConversationsModule, AiModule, IdentityModule, ProductsModule, MetaImportModule, CommentsModule],
  controllers: [WebhookController],
  providers: [WebhookService, MetaDirectMessageDedupService]
})
export class WebhookModule {}
