import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { Conversation, ConversationSchema } from '../conversations/conversations.schema';
import { Order, OrderSchema } from '../orders/orders.schema';
import { AdminController } from './admin.controller';
import { AuthController } from './auth.controller';
import { JwtAuthGuard, RolesGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { CryptoService } from './crypto.service';
import { FacebookOAuthService } from './facebook-oauth.service';
import { DeliveryRecognitionService } from './delivery-recognition.service';
import {
  Invitation,
  InvitationSchema,
  Shop,
  ShopSchema,
  User,
  UserSchema,
} from './identity.schema';
import { PlatformService } from './platform.service';
import { InstagramOAuthController } from './instagram-oauth.controller';
import { ShopController } from './shop.controller';
import { CrmController, CrmProfile, CrmProfileSchema } from './crm.controller';

@Module({
  imports: [
    ConfigModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret || secret.length < 32) {
          throw new Error('JWT_SECRET doit contenir au moins 32 caractères.');
        }
        return {
          secret,
          signOptions: { expiresIn: '8h' },
        };
      },
    }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Shop.name, schema: ShopSchema },
      { name: Invitation.name, schema: InvitationSchema },
      { name: Order.name, schema: OrderSchema },
      { name: Conversation.name, schema: ConversationSchema },
      { name: CrmProfile.name, schema: CrmProfileSchema },
    ]),
  ],
  controllers: [AuthController, AdminController, ShopController, InstagramOAuthController, CrmController],
  providers: [
    AuthService,
    PlatformService,
    CryptoService,
    FacebookOAuthService,
    DeliveryRecognitionService,
    JwtAuthGuard,
    RolesGuard,
  ],
  exports: [
    DeliveryRecognitionService,
    JwtModule,
    AuthService,
    PlatformService,
    CryptoService,
    JwtAuthGuard,
    RolesGuard,
  ],
})
export class IdentityModule {}
