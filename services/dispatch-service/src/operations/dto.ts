import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { FAILURE_REASONS, FailureReason, Relationship, RELATIONSHIPS } from '../domain/labels';
import { PARCEL_STATUS_LABELS, ParcelStatus } from '../domain/parcel.entity';

/** Takip numarasını boşluk ve tireden arındırıp büyük harfe çevirir: "kt 1234-..." → "KT1234...". */
export const normalizeTrackingNumber = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : value;

const TRACKING_PATTERN = /^KT[0-9]{12}$/;

export class TrackingNumberDto {
  @ApiProperty({ example: 'KT482019374615' })
  @Transform(normalizeTrackingNumber)
  @Matches(TRACKING_PATTERN, { message: 'trackingNumber KT ile başlayan 12 haneli bir numara olmalı' })
  trackingNumber: string;
}

export class AcceptanceDto extends TrackingNumberDto {
  @ApiProperty({ example: 2.4, description: 'Tartılan gerçek ağırlık (kg)' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.1)
  @Max(100)
  weightKg: number;

  @ApiProperty({ example: 30 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  lengthCm: number;

  @ApiProperty({ example: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  widthCm: number;

  @ApiProperty({ example: 15 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  heightCm: number;

  @ApiPropertyOptional({ description: 'Ölçüm beyandan yüksek çıktıysa fark ücretinin şubede tahsil edildiği (simülasyon)' })
  @IsOptional()
  @IsBoolean()
  additionalChargeCollected?: boolean;
}

export class MovementDto extends TrackingNumberDto {
  @ApiProperty({ enum: ['DEPART', 'ARRIVE'], description: 'DEPART: bulunduğu şubeden çıkış; ARRIVE: bu şubeye/merkeze varış' })
  @IsIn(['DEPART', 'ARRIVE'])
  type: 'DEPART' | 'ARRIVE';
}

export class AssignmentDto {
  @ApiProperty()
  @IsUUID()
  courierId: string;

  @ApiProperty({ type: [String], example: ['KT482019374615'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @Transform(({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((item) => normalizeTrackingNumber({ value: item })) : value))
  @Matches(TRACKING_PATTERN, { each: true, message: 'trackingNumbers içindeki her numara KT ile başlayan 12 haneli olmalı' })
  trackingNumbers: string[];
}

export class HandoverDto extends TrackingNumberDto {
  @ApiProperty({ example: 'Mehmet Demir', description: 'Kimlikte yazan ad soyad; alıcı (iade ise gönderici) bilgisiyle karşılaştırılır' })
  @IsString()
  @Length(2, 120)
  idName: string;
}

export class DeliverDto {
  @ApiProperty({ example: 'Mehmet Demir' })
  @IsString()
  @Length(2, 120)
  receivedBy: string;

  @ApiProperty({ enum: RELATIONSHIPS })
  @IsIn(RELATIONSHIPS)
  relationship: Relationship;
}

export class FailDto {
  @ApiProperty({ enum: FAILURE_REASONS })
  @IsIn(FAILURE_REASONS)
  reason: FailureReason;
}

export class ListParcelsQuery {
  @ApiPropertyOptional({ enum: Object.keys(PARCEL_STATUS_LABELS) })
  @IsOptional()
  @IsIn(Object.keys(PARCEL_STATUS_LABELS))
  status?: ParcelStatus;

  @ApiPropertyOptional({ enum: ['here', 'incoming'], description: 'here: şubede bulunanlar; incoming: bu konuma doğru yoldakiler' })
  @IsOptional()
  @IsIn(['here', 'incoming'])
  scope?: 'here' | 'incoming';
}
