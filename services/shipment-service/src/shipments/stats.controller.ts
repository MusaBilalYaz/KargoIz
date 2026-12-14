import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '@kargo/platform';
import { ShipmentStats, ShipmentStatsService } from './stats.service';

@ApiTags('admin-stats')
@ApiBearerAuth()
@Roles('admin')
@Controller('admin/stats/shipments')
export class ShipmentStatsController {
  constructor(private readonly stats: ShipmentStatsService) {}

  @Get()
  @ApiOperation({ summary: 'Yönetici özeti: durum dağılımı, iptal nedenleri, yoğun hatlar, günlük gönderi sayısı' })
  summary(): Promise<ShipmentStats> {
    return this.stats.summary();
  }
}
