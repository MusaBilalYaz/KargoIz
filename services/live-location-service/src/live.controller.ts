import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public, Roles } from '@kargo/platform';
import type { CourierOverview, LiveView } from './domain/types';
import { LiveService } from './live.service';

@ApiTags('live')
@Controller('live')
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @Get('links/:token')
  @Public()
  @ApiOperation({ summary: 'Alıcının SMS ile aldığı süreli bağlantıdan canlı konum görünümü; giriş gerektirmez (FR-29)' })
  byToken(@Param('token') token: string): Promise<LiveView> {
    return this.live.viewByToken(token);
  }

  @Get('shipments/:shipmentId')
  @ApiBearerAuth()
  @Roles('customer', 'admin')
  @ApiOperation({ summary: 'Göndericinin kendi paketini, dağıtımdayken canlı izlemesi (FR-29)' })
  byShipment(@Param('shipmentId', ParseUUIDPipe) shipmentId: string, @CurrentUser() user: AuthUser): Promise<LiveView> {
    return this.live.viewByShipment(shipmentId, user);
  }

  @Get('lookup/:trackingNumber')
  @ApiBearerAuth()
  @Roles('customer', 'admin')
  @ApiOperation({ summary: 'Takip numarasından canlı izlenebilir gönderi kimliği; yalnızca gönderici veya yönetici (takip sayfası için)' })
  lookup(@Param('trackingNumber') trackingNumber: string, @CurrentUser() user: AuthUser): Promise<{ shipmentId: string }> {
    return this.live.shipmentIdByTracking(trackingNumber.replace(/[\s-]/g, '').toUpperCase(), user);
  }

  @Get('couriers')
  @ApiBearerAuth()
  @Roles('admin')
  @ApiOperation({ summary: 'Yoldaki tüm kuryelerin son konumu ve durakları (FR-30)' })
  couriers(): Promise<CourierOverview[]> {
    return this.live.couriers();
  }
}
