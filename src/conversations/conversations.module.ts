import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IdentityModule } from '../identity/identity.module';
import { Conversation, ConversationSchema } from './conversations.schema';
import { ConversationsController } from './conversations.controller';
import { ConversationService } from './conversations.service';

@Module({
  imports: [
    IdentityModule,
    MongooseModule.forFeature([{ name: Conversation.name, schema: ConversationSchema }]),
  ],
  controllers: [ConversationsController],
  providers: [ConversationService],
  exports: [ConversationService],
})
export class ConversationsModule {}