import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '@kargo/platform';
import { NotificationStats, NotificationStatsService } from './stats.service';

@ApiTags('admin-stats')
@ApiBearerAuth()
@Roles('admin')
@Controller('admin/stats/notifications')
export class NotificationStatsController {
  constructor(private readonly stats: NotificationStatsService) {}

  @Get()
  @ApiOperation({ summary: 'Yönetici özeti: kanala göre gönderim sonuçları, başarı oranı, günlük gönderim' })
  summary(): Promise<NotificationStats> {
    return this.stats.summary();
  }
}
