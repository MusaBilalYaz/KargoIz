import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from '@kargo/platform';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { Channel, NotificationStatus } from '../domain/entities';
import { NotificationPage, NotificationService } from './notification.service';

class ListQuery {
  @IsOptional()
  @IsIn(['PENDING', 'SENT', 'FAILED'])
  status?: NotificationStatus;

  @IsOptional()
  @IsIn(['EMAIL', 'SMS'])
  channel?: Channel;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  @Matches(/^[A-Za-z0-9 -]*$/, { message: 'Takip numarası yalnızca harf, rakam, boşluk ve tire içerebilir' })
  trackingNumber?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

@ApiTags('notifications')
@ApiBearerAuth()
@Roles('admin')
@Controller('notifications')
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @ApiOperation({ summary: 'Gönderilen ve bekleyen e-posta ve SMS kayıtları, en yeniden eskiye (FR-27)' })
  @ApiQuery({ name: 'status', required: false, enum: ['PENDING', 'SENT', 'FAILED'] })
  @ApiQuery({ name: 'channel', required: false, enum: ['EMAIL', 'SMS'] })
  @ApiQuery({ name: 'trackingNumber', required: false, description: 'Takip numarasının tamamı ya da bir parçası' })
  @ApiQuery({ name: 'page', required: false, description: 'Sayfa numarası (1\'den başlar)' })
  @ApiQuery({ name: 'pageSize', required: false, description: 'Sayfa başına kayıt (varsayılan 20, en çok 100)' })
  list(@Query() query: ListQuery): Promise<NotificationPage> {
    return this.notifications.search(query, query.page ?? 1, query.pageSize ?? 20);
  }
}
