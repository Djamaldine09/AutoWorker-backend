import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { IdentityModule } from '../identity/identity.module';
import { ProductsModule } from '../products/products.module';
import { MetaImportModule } from '../meta-import/meta-import.module';
import { CommentsModule } from '../comments/comments.module';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';

@Module({
  imports: [AiModule, IdentityModule, ProductsModule, MetaImportModule, CommentsModule],
  controllers: [WebhookController],
  providers: [WebhookService]
})
export class WebhookModule {}
