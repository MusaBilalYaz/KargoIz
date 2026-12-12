import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Roles } from '@kargo/platform';
import { Branch, Courier, StaffMember } from '../domain/entities';
import { DirectoryService, MeView } from './directory.service';
import { CreateBranchDto, CreateCourierDto, CreateStaffDto, ListCouriersQuery, SetBranchActiveDto } from './dto';

@ApiTags('directory')
@ApiBearerAuth()
@Controller()
export class DirectoryController {
  constructor(private readonly directory: DirectoryService) {}

  @Get('branches')
  @Roles('staff', 'admin')
  @ApiOperation({ summary: 'Şube ve transfer merkezi listesi (FR-15)' })
  listBranches(): Promise<Branch[]> {
    return this.directory.listBranches();
  }

  @Post('branches')
  @Roles('admin')
  @ApiOperation({ summary: 'Şube veya transfer merkezi oluşturur (FR-15)' })
  createBranch(@Body() dto: CreateBranchDto): Promise<Branch> {
    return this.directory.createBranch(dto);
  }

  @Post('branches/:id/active')
  @HttpCode(200)
  @Roles('admin')
  @ApiOperation({ summary: 'Şubeyi etkinleştirir veya pasifleştirir' })
  setActive(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: SetBranchActiveDto): Promise<Branch> {
    return this.directory.setBranchActive(id, dto.active);
  }

  @Get('staff-members')
  @Roles('admin')
  @ApiOperation({ summary: 'Şubeye bağlı personel listesi' })
  listStaff(): Promise<StaffMember[]> {
    return this.directory.listStaff();
  }

  @Post('staff-members')
  @Roles('admin')
  @ApiOperation({ summary: 'Kimlik servisindeki bir personel kullanıcısını şubeye bağlar' })
  createStaff(@Body() dto: CreateStaffDto): Promise<StaffMember> {
    return this.directory.createStaff(dto);
  }

  @Get('couriers')
  @Roles('staff', 'admin')
  @ApiOperation({ summary: 'Kurye listesi (şubeye göre filtrelenebilir)' })
  listCouriers(@Query() query: ListCouriersQuery): Promise<Courier[]> {
    return this.directory.listCouriers(query.branchId);
  }

  @Post('couriers')
  @Roles('admin')
  @ApiOperation({ summary: 'Kimlik servisindeki bir kurye kullanıcısını şubeye bağlar' })
  createCourier(@Body() dto: CreateCourierDto): Promise<Courier> {
    return this.directory.createCourier(dto);
  }

  @Get('dispatch/me')
  @Roles('staff', 'courier')
  @ApiOperation({ summary: 'Oturum açan personelin veya kuryenin bağlı olduğu şube' })
  me(@CurrentUser() user: AuthUser): Promise<MeView> {
    return this.directory.me(user.id, user.role);
  }
}
