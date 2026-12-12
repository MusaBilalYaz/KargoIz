import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '@kargo/platform';
import { CreateShipmentDto, ListShipmentsQuery } from './dto';
import { ShipmentsService, ShipmentView } from './shipments.service';

@ApiTags('shipments')
@ApiBearerAuth()
@Roles('customer')
@Controller('shipments')
export class ShipmentsController {
  constructor(private readonly shipments: ShipmentsService) {}

  @Post()
  @ApiOperation({ summary: 'Gönderi oluşturur; ödeme bekleyen durumda açılır (FR-05)' })
  create(@Body() dto: CreateShipmentDto, @CurrentUser() user: AuthUser): Promise<ShipmentView> {
    return this.shipments.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Müşterinin gönderileri, isteğe bağlı duruma göre (FR-09)' })
  list(@Query() query: ListShipmentsQuery, @CurrentUser() user: AuthUser): Promise<ShipmentView[]> {
    return this.shipments.list(user.id, query.status);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Gönderi ayrıntısı ve durum geçmişi' })
  get(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser): Promise<ShipmentView> {
    return this.shipments.get(user.id, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Şubeye teslim edilmemiş gönderiyi iptal eder (FR-07)' })
  cancel(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser): Promise<ShipmentView> {
    return this.shipments.cancelByCustomer(user.id, id);
  }
}
