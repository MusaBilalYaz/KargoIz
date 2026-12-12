import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@kargo/platform';
import type { PublicTracking } from './domain/record';
import { TrackingService } from './tracking.service';

@ApiTags('tracking')
@Controller('tracking')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Get(':trackingNumber')
  @Public()
  @ApiOperation({ summary: 'Takip numarasıyla gönderi hareketleri; giriş gerektirmez, adlar maskelenir (FR-25)' })
  get(@Param('trackingNumber') trackingNumber: string): Promise<PublicTracking> {
    return this.tracking.get(trackingNumber);
  }
}
