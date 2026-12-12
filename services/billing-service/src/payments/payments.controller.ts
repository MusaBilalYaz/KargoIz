import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { AppError, AuthUser, CurrentUser, Roles } from '@kargo/platform';
import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { AuthenticationView, PaymentsService, PaymentView } from './payments.service';

const digitsOnly = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : value);

export class CardDto {
  @ApiProperty()
  @IsUUID()
  shipmentId: string;

  @ApiProperty({ example: '4111 1111 1111 1111' })
  @Transform(digitsOnly)
  @Matches(/^[0-9]{12,19}$/, { message: 'cardNumber 12-19 haneli olmalı' })
  cardNumber: string;

  @ApiProperty({ example: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  expiryMonth: number;

  @ApiProperty({ example: 2028 })
  @IsInt()
  @Min(2024)
  @Max(2045)
  expiryYear: number;

  @ApiProperty({ example: '123' })
  @Matches(/^[0-9]{3,4}$/, { message: 'cvc 3 veya 4 haneli olmalı' })
  cvc: string;

  @ApiProperty({ example: 'AYSE YILMAZ' })
  @IsString()
  @Length(2, 64)
  cardHolder: string;
}

export class PayDto extends CardDto {
  @ApiProperty({ example: '3ds_0a1b2c3d4e5f6a7b8c9d' })
  @IsString()
  @Length(8, 64)
  authenticationId: string;

  @ApiProperty({ example: '482913' })
  @Matches(/^[0-9]{6}$/, { message: 'code 6 haneli olmalı' })
  code: string;
}

@ApiTags('payments')
@ApiBearerAuth()
@Roles('customer')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('authentications')
  @HttpCode(200)
  @ApiOperation({ summary: '3D Secure başlatır: kartı doğrular, 6 haneli kodu üretir (simülasyonda yanıtta döner)' })
  startAuthentication(@Body() dto: CardDto, @CurrentUser() user: AuthUser): Promise<AuthenticationView> {
    const { shipmentId, ...card } = dto;
    return this.payments.startAuthentication(user.id, shipmentId, card);
  }

  @Post()
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Her ödeme denemesi için istemcinin ürettiği benzersiz anahtar' })
  @ApiOperation({ summary: 'Kartla ödeme; reddedilirse 402 ve kalan deneme hakkı döner (FR-11, FR-12)' })
  pay(
    @Body() dto: PayDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() user: AuthUser,
  ): Promise<PaymentView> {
    if (!idempotencyKey || !/^[A-Za-z0-9-]{8,64}$/.test(idempotencyKey)) {
      throw AppError.badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key başlığı 8-64 karakter olmalı');
    }
    const { shipmentId, authenticationId, code, ...card } = dto;
    return this.payments.pay(user.id, shipmentId, idempotencyKey, card, { authenticationId, code });
  }

  @Get(':shipmentId')
  @ApiOperation({ summary: 'Ödeme durumu ve kalan deneme hakkı' })
  get(@Param('shipmentId', new ParseUUIDPipe()) shipmentId: string, @CurrentUser() user: AuthUser): Promise<PaymentView> {
    return this.payments.getForCustomer(shipmentId, user.id);
  }
}
