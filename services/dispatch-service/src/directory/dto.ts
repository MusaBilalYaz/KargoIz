import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

export class CreateBranchDto {
  @ApiProperty({ example: 'IST-KDK', description: 'Benzersiz kısa kod' })
  @IsString()
  @Length(2, 16)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  code: string;

  @ApiProperty({ example: 'Kadıköy Şubesi' })
  @IsString()
  @Length(2, 80)
  name: string;

  @ApiProperty({ enum: ['BRANCH', 'HUB'], description: 'BRANCH: paket kabul ve teslim eden şube; HUB: transfer merkezi' })
  @IsIn(['BRANCH', 'HUB'])
  type: 'BRANCH' | 'HUB';

  @ApiProperty({ example: 'İstanbul' })
  @IsString()
  @Length(2, 32)
  city: string;

  @ApiProperty({ example: 'Caferağa Mah. Moda Cad. No: 100, Kadıköy' })
  @IsString()
  @Length(5, 200)
  address: string;
}

export class SetBranchActiveDto {
  @ApiProperty()
  @IsBoolean()
  active: boolean;
}

export class CreateStaffDto {
  @ApiProperty({ description: 'Kimlik servisinde oluşturulmuş personel (staff) kullanıcısının kimliği' })
  @IsUUID()
  userId: string;

  @ApiProperty({ example: 'Deniz Kaya' })
  @IsString()
  @Length(2, 120)
  fullName: string;

  @ApiProperty()
  @IsUUID()
  branchId: string;
}

export class CreateCourierDto extends CreateStaffDto {
  @ApiPropertyOptional({ example: 150, description: 'Aracın taşıyabileceği toplam desi' })
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(1000)
  capacityDesi?: number;
}

export class ListCouriersQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  branchId?: string;
}
