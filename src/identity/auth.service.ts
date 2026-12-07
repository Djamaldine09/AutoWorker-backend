import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import type { Model } from 'mongoose';
import {
  Invitation,
  Shop,
  User,
} from './identity.schema';
import type {
  InvitationDocument,
  ShopDocument,
  UserDocument,
  UserRole,
} from './identity.schema';
import type { AuthenticatedUser } from './auth.decorators';

export interface LoginResult {
  accessToken: string;
  user: AuthenticatedUser;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Shop.name)
    private readonly shopModel: Model<ShopDocument>,
    @InjectModel(Invitation.name)
    private readonly invitationModel: Model<InvitationDocument>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    const email = this.configService.get<string>('SUPER_ADMIN_EMAIL')?.trim().toLowerCase();
    const password = this.configService.get<string>('SUPER_ADMIN_PASSWORD');

    if (!email && !password) {
      this.logger.warn(
        'SUPER_ADMIN_EMAIL et SUPER_ADMIN_PASSWORD ne sont pas définis; le super-admin ne sera pas créé.',
      );
      return;
    }
    if (!email || !password || password.length < 12) {
      throw new Error(
        'Définissez SUPER_ADMIN_EMAIL et un SUPER_ADMIN_PASSWORD d’au moins 12 caractères.',
      );
    }

    const existing = await this.userModel.findOne({ email }).exec();
    if (existing) {
      if (existing.role !== 'super_admin') {
        throw new Error('SUPER_ADMIN_EMAIL est déjà utilisé par un autre rôle.');
      }
      return;
    }

    await this.userModel.create({
      email,
      name: 'Super administrateur',
      passwordHash: await bcrypt.hash(password, 12),
      role: 'super_admin',
      active: true,
    });
    this.logger.log(`Compte super-admin initial créé pour ${email}.`);
  }

  async login(emailInput: string, password: string): Promise<LoginResult> {
    if (
      typeof emailInput !== 'string' ||
      typeof password !== 'string' ||
      !emailInput.trim() ||
      !password
    ) {
      throw new UnauthorizedException('Adresse e-mail ou mot de passe invalide.');
    }

    const email = emailInput.trim().toLowerCase();
    const user = await this.userModel
      .findOne({ email })
      .select('+passwordHash')
      .exec();

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException('Adresse e-mail ou mot de passe invalide.');
    }
    if (!user.active) {
      throw new UnauthorizedException('Ce compte est désactivé.');
    }

    const safeUser = await this.toAuthenticatedUser(user);
    const accessToken = await this.jwtService.signAsync({
      sub: String(user._id),
    });

    return { accessToken, user: safeUser };
  }

  async register(input: {
    name: string;
    email: string;
    password: string;
    shopName: string;
  }): Promise<LoginResult> {
    if (
      !input ||
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name.trim().length > 100 ||
      typeof input.shopName !== 'string' ||
      !input.shopName.trim() ||
      input.shopName.trim().length > 120 ||
      typeof input.email !== 'string' ||
      typeof input.password !== 'string' ||
      input.password.length < 12 ||
      Buffer.byteLength(input.password, 'utf8') > 72
    ) {
      throw new BadRequestException(
        'Nom, boutique, e-mail ou mot de passe invalide. Le mot de passe doit contenir au moins 12 caractères et 72 octets maximum.',
      );
    }

    const email = input.email.trim().toLowerCase();
    if (
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      throw new BadRequestException('Adresse e-mail invalide.');
    }
    if (await this.userModel.exists({ email })) {
      throw new ConflictException('Un compte existe déjà pour cette adresse e-mail.');
    }
    if (
      await this.invitationModel.exists({
        email,
        acceptedAt: null,
        expiresAt: { $gt: new Date() },
      })
    ) {
      throw new ConflictException(
        'Une invitation est en attente pour cette adresse. Utilisez son lien d’activation.',
      );
    }

    const shop = await this.shopModel.create({
      name: input.shopName.trim(),
      ownerEmail: email,
      status: 'active',
      subscriptionStatus: 'inactive',
    });

    let user: UserDocument;
    try {
      user = await this.userModel.create({
        email,
        name: input.name.trim(),
        passwordHash: await bcrypt.hash(input.password, 12),
        role: 'shop_owner',
        shopId: String(shop._id),
        active: true,
      });
    } catch (error) {
      await this.shopModel.deleteOne({ _id: shop._id }).exec();
      if (isDuplicateKeyError(error)) {
        throw new ConflictException(
          'Un compte existe déjà pour cette adresse e-mail.',
        );
      }
      throw error;
    }

    const safeUser = await this.toAuthenticatedUser(user);
    return {
      accessToken: await this.jwtService.signAsync({ sub: String(user._id) }),
      user: safeUser,
    };
  }

  async getAuthenticatedUser(userId: string): Promise<AuthenticatedUser> {
    const user = await this.userModel.findById(userId).exec();
    if (!user || !user.active) {
      throw new UnauthorizedException('Ce compte est invalide ou désactivé.');
    }
    return this.toAuthenticatedUser(user);
  }

  async acceptInvitation(input: {
    token: string;
    name: string;
    password: string;
  }): Promise<LoginResult> {
    if (
      !input ||
      typeof input.token !== 'string' ||
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      typeof input.password !== 'string' ||
      input.password.length < 12
    ) {
      throw new UnauthorizedException(
        'Invitation invalide ou mot de passe trop court (12 caractères minimum).',
      );
    }

    const tokenHash = createHash('sha256').update(input.token).digest('hex');
    const invitation = await this.invitationModel
      .findOne({
        tokenHash,
        acceptedAt: null,
        expiresAt: { $gt: new Date() },
      })
      .exec();

    if (!invitation) {
      throw new UnauthorizedException('Invitation expirée ou déjà utilisée.');
    }
    if (invitation.shopId) {
      const shop = await this.shopModel.findById(invitation.shopId).exec();
      if (!shop || shop.status !== 'active') {
        throw new UnauthorizedException('La boutique liée à cette invitation est suspendue.');
      }
    }
    if (await this.userModel.exists({ email: invitation.email })) {
      throw new ConflictException('Un compte existe déjà pour cette adresse e-mail.');
    }

    const acceptedInvitation = await this.invitationModel
      .findOneAndUpdate(
        {
          _id: invitation._id,
          acceptedAt: null,
          expiresAt: { $gt: new Date() },
        },
        { $set: { acceptedAt: new Date() } },
        { new: true },
      )
      .exec();
    if (!acceptedInvitation) {
      throw new UnauthorizedException('Cette invitation a déjà été utilisée.');
    }

    const user = await this.userModel.create({
      email: invitation.email,
      name: input.name.trim(),
      passwordHash: await bcrypt.hash(input.password, 12),
      role: invitation.role,
      shopId: invitation.shopId,
      active: true,
    });

    return {
      accessToken: await this.jwtService.signAsync({ sub: String(user._id) }),
      user: this.toSafeUser(user),
    };
  }

  async createInvitation(input: {
    email: string;
    role: Exclude<UserRole, 'super_admin'>;
    shopId: string | null;
    invitedBy: string;
  }): Promise<{ token: string; expiresAt: Date }> {
    if (
      !input ||
      typeof input.email !== 'string' ||
      typeof input.invitedBy !== 'string' ||
      !input.invitedBy ||
      (input.role !== 'shop_owner' &&
        input.role !== 'preparateur' &&
        input.role !== 'conseiller')
    ) {
      throw new BadRequestException('Paramètres d’invitation invalides.');
    }

    const email = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Adresse e-mail invalide.');
    }
    if (await this.userModel.exists({ email })) {
      throw new ConflictException('Un compte existe déjà pour cette adresse e-mail.');
    }
    if (
      await this.invitationModel.exists({
        email,
        acceptedAt: null,
        expiresAt: { $gt: new Date() },
      })
    ) {
      throw new ConflictException('Une invitation est déjà en attente pour cette adresse.');
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
    await this.invitationModel.create({
      tokenHash: createHash('sha256').update(token).digest('hex'),
      email,
      role: input.role,
      shopId: input.shopId,
      expiresAt,
      invitedBy: input.invitedBy,
    });
    return { token, expiresAt };
  }

  private async toAuthenticatedUser(user: UserDocument): Promise<AuthenticatedUser> {
    if (user.shopId) {
      const shop = await this.shopModel.findById(user.shopId).exec();
      if (!shop || shop.status !== 'active') {
        throw new UnauthorizedException('La boutique associée à ce compte est suspendue.');
      }
    }
    return this.toSafeUser(user);
  }

  private toSafeUser(user: UserDocument): AuthenticatedUser {
    return {
      id: String(user._id),
      email: user.email,
      name: user.name,
      role: user.role,
      shopId: user.shopId,
    };
  }
}
