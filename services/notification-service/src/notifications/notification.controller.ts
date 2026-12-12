import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from '@kargo/platform';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { Channel, NotificationStatus } from '../domain/entities';
import { NotificationService, NotificationView } from './notification.service';

class ListQuery {
  @IsOptional()
  @IsIn(['PENDING', 'SENT', 'FAILED'])
  status?: NotificationStatus;

  @IsOptional()
  @IsIn(['EMAIL', 'SMS'])
  channel?: Channel;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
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
  list(@Query() query: ListQuery): Promise<NotificationView[]> {
    return this.notifications.list(query);
  }
}
