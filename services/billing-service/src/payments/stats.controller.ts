import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '@kargo/platform';
import { PaymentStats, PaymentStatsService } from './stats.service';

@ApiTags('admin-stats')
@ApiBearerAuth()
@Roles('admin')
@Controller('admin/stats/payments')
export class PaymentStatsController {
  constructor(private readonly stats: PaymentStatsService) {}

  @Get()
  @ApiOperation({ summary: 'Yönetici özeti: tahsilat, iade, ek ücret, ödeme denemesi sonuçları ve günlük tahsilat' })
  summary(): Promise<PaymentStats> {
    return this.stats.summary();
  }
}
