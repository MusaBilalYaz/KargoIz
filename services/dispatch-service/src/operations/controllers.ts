import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '@kargo/platform';
import { AcceptanceDto, AssignmentDto, DeliverDto, FailDto, HandoverDto, ListParcelsQuery, MovementDto, normalizeTrackingNumber } from './dto';
import { AcceptanceResult, AssignmentResult, OperationsService } from './operations.service';
import { ParcelView, RouteView, TaskView } from './views';

@ApiTags('dispatch')
@ApiBearerAuth()
@Roles('staff')
@Controller('dispatch')
export class DispatchController {
  constructor(private readonly operations: OperationsService) {}

  @Get('parcels')
  @ApiOperation({ summary: 'Şubedeki paketler; scope=incoming ile şubeye/merkeze doğru yoldakiler (FR-17)' })
  list(@Query() query: ListParcelsQuery, @CurrentUser() user: AuthUser): Promise<ParcelView[]> {
    return this.operations.listParcels(user.id, query.status, query.scope);
  }

  @Get('parcels/:trackingNumber')
  @ApiOperation({ summary: 'Takip numarasıyla paket ayrıntısı ve personelin yapabileceği işlemler' })
  get(@Param('trackingNumber') trackingNumber: string, @CurrentUser() user: AuthUser): Promise<ParcelView> {
    return this.operations.getParcel(user.id, normalizeTrackingNumber({ value: trackingNumber }) as string);
  }

  @Post('acceptances')
  @HttpCode(200)
  @ApiOperation({ summary: 'Paketi şubede tartar, ölçer ve kabul eder (FR-16)' })
  accept(@Body() dto: AcceptanceDto, @CurrentUser() user: AuthUser): Promise<AcceptanceResult> {
    return this.operations.accept(user.id, dto);
  }

  @Post('movements')
  @HttpCode(200)
  @ApiOperation({ summary: 'Transfer çıkışı veya varışı kaydeder (FR-17, FR-18)' })
  move(@Body() dto: MovementDto, @CurrentUser() user: AuthUser): Promise<ParcelView> {
    return this.operations.move(user.id, dto);
  }

  @Post('assignments')
  @HttpCode(200)
  @ApiOperation({ summary: 'Paketleri kuryeye atar (FR-19)' })
  assign(@Body() dto: AssignmentDto, @CurrentUser() user: AuthUser): Promise<AssignmentResult> {
    return this.operations.assign(user.id, dto);
  }

  @Post('handovers')
  @HttpCode(200)
  @ApiOperation({ summary: 'Paketi şubede alıcıya (iade ise göndericiye) kimlik kontrolüyle teslim eder (FR-24)' })
  handover(@Body() dto: HandoverDto, @CurrentUser() user: AuthUser): Promise<ParcelView> {
    return this.operations.handover(user.id, dto);
  }
}

@ApiTags('courier')
@ApiBearerAuth()
@Roles('courier')
@Controller('courier/tasks')
export class CourierController {
  constructor(private readonly operations: OperationsService) {}

  @Get()
  @ApiOperation({ summary: 'Kuryenin atanmış ve dağıtımdaki görevleri' })
  list(@CurrentUser() user: AuthUser): Promise<TaskView[]> {
    return this.operations.courierTasks(user.id);
  }

  @Post('route')
  @HttpCode(200)
  @ApiOperation({ summary: 'Günün teslim sırasını optimize eder ve kaydeder; Rota servisi yanıt vermezse atama sırası döner (FR-31)' })
  route(@CurrentUser() user: AuthUser): Promise<RouteView> {
    return this.operations.planRoute(user.id);
  }

  @Post('start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atanan tüm paketler için dağıtıma çıkar (FR-20)' })
  start(@CurrentUser() user: AuthUser): Promise<TaskView[]> {
    return this.operations.startDelivery(user.id);
  }

  @Post(':id/deliver')
  @HttpCode(200)
  @ApiOperation({ summary: 'Adreste teslimi kaydeder; teslim alanın adı ve yakınlığı girilir (FR-23)' })
  deliver(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: DeliverDto, @CurrentUser() user: AuthUser): Promise<TaskView> {
    return this.operations.deliver(user.id, id, dto);
  }

  @Post(':id/fail')
  @HttpCode(200)
  @ApiOperation({ summary: 'Teslim edilemedi kaydı; paket şubeye döner (FR-21)' })
  fail(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: FailDto, @CurrentUser() user: AuthUser): Promise<TaskView> {
    return this.operations.fail(user.id, id, dto);
  }
}
