import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { ProductsModule } from '../products/products.module';
import { AiModule } from '../ai/ai.module';
import { CommentsModule } from '../comments/comments.module';
import { MetaImportController } from './meta-import.controller';
import { MetaImportService } from './meta-import.service';
import { MetaPublication, MetaPublicationSchema } from './meta-publication.schema';

@Module({
  imports: [
    IdentityModule,
    ProductsModule,
    AiModule,
    CommentsModule,
    MongooseModule.forFeature([
      { name: MetaPublication.name, schema: MetaPublicationSchema },
    ]),
  ],
  controllers: [MetaImportController],
  providers: [MetaImportService],
  exports: [MetaImportService],
})
export class MetaImportModule {}
