import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { CurrentUser, Public } from './auth.decorators';
import type { AuthenticatedUser } from './auth.decorators';
import { JwtAuthGuard } from './auth.guard';

interface LoginBody {
  email: string;
  password: string;
}

interface RegisterBody {
  name: string;
  email: string;
  password: string;
  shopName: string;
}

interface AcceptInvitationBody {
  token: string;
  name: string;
  password: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  login(@Body() body: LoginBody) {
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('Identifiants manquants.');
    }
    return this.authService.login(body.email, body.password);
  }

  @Public()
  @Post('facebook')
  facebook(@Body() body: { accessToken?: string; email?: string; password?: string }) {
    return this.authService.loginWithFacebook(body);
  }

  @Public()
  @Post('register')
  register(@Body() body: RegisterBody) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Les informations d’inscription sont requises.');
    }
    return this.authService.register(body);
  }

  @Public()
  @Post('accept-invitation')
  acceptInvitation(@Body() body: AcceptInvitationBody) {
    return this.authService.acceptInvitation(body);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  getCurrentUser(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }
}
