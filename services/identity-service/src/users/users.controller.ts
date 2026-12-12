import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '@kargo/platform';
import { AuthService } from '../auth/auth.service';
import { CreateUserDto } from '../auth/dto';
import type { PublicUser } from './user.entity';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly auth: AuthService) {}

  @Get('me')
  @ApiOperation({ summary: 'Oturumdaki kullanıcının bilgileri' })
  me(@CurrentUser() user: AuthUser): Promise<PublicUser> {
    return this.auth.getUser(user.id);
  }

  @Roles('admin')
  @Post()
  @ApiOperation({ summary: 'Personel, kurye veya yönetici hesabı oluşturur (FR-03)' })
  create(@Body() dto: CreateUserDto): Promise<PublicUser> {
    return this.auth.createUser(dto);
  }
}
