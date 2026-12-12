import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import type { Role } from '@kargo/platform';

const normalizeEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class LoginDto {
  @ApiProperty({ example: 'ayse@example.com' })
  @Transform(normalizeEmail)
  @IsEmail()
  email: string;

  /** Girişte uzunluk kuralı uygulanmaz; yanlış şifre her durumda aynı "hatalı bilgi" yanıtını alır. */
  @ApiProperty({ example: 'Guclu-Sifre-123' })
  @IsString()
  @Length(1, 72)
  password: string;
}

export class RegisterDto extends LoginDto {
  @ApiProperty({ example: 'Guclu-Sifre-123', minLength: 8, maxLength: 72 })
  @IsString()
  @Length(8, 72)
  declare password: string;

  @ApiProperty({ example: 'Ayşe Yılmaz' })
  @IsString()
  @Length(2, 120)
  fullName: string;

  @ApiPropertyOptional({ example: '+905551112233' })
  @IsOptional()
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'phone geçerli bir telefon numarası olmalı' })
  phone?: string;
}

export const STAFF_ROLES = ['staff', 'courier', 'admin'] as const satisfies readonly Role[];

export class CreateUserDto extends RegisterDto {
  @ApiProperty({ enum: STAFF_ROLES })
  @IsIn(STAFF_ROLES)
  role: (typeof STAFF_ROLES)[number];
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  refreshToken: string;
}

export class TokenResponse {
  @ApiProperty() accessToken: string;
  @ApiProperty() refreshToken: string;
  @ApiProperty({ example: 'Bearer' }) tokenType: 'Bearer';
  @ApiProperty({ example: 900, description: 'Erişim belirtecinin geçerlilik süresi (saniye)' }) expiresIn: number;
}
