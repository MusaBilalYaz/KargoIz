import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';
import { SHIPMENT_STATUSES, ShipmentStatus } from '../domain/shipment-status';

export class PartyDto {
  @ApiProperty({ example: 'Ayşe Yılmaz' })
  @IsString()
  @Length(2, 80)
  name: string;

  @ApiProperty({ example: '+905551112233' })
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'phone geçerli bir telefon numarası olmalı' })
  phone: string;

  @ApiPropertyOptional({ example: 'ayse@example.com' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ example: 'İstanbul' })
  @IsString()
  @Length(2, 32)
  city: string;

  @ApiProperty({ example: 'Kadıköy' })
  @IsString()
  @Length(2, 40)
  district: string;

  @ApiProperty({ example: 'Caferağa Mah. Moda Cad. No: 10 D: 3' })
  @IsString()
  @Length(5, 200)
  addressLine: string;
}

export class CreateShipmentDto {
  @ApiProperty({ description: 'Fiyat ve Ödeme servisinden alınan, süresi dolmamış teklif kimliği' })
  @IsUUID()
  quoteId: string;

  @ApiProperty({ type: PartyDto })
  @ValidateNested()
  @Type(() => PartyDto)
  sender: PartyDto;

  @ApiProperty({ type: PartyDto })
  @ValidateNested()
  @Type(() => PartyDto)
  recipient: PartyDto;
}

export class ListShipmentsQuery {
  @ApiPropertyOptional({ enum: SHIPMENT_STATUSES })
  @IsOptional()
  @IsIn(SHIPMENT_STATUSES)
  status?: ShipmentStatus;
}
