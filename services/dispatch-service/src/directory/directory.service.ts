import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AppError } from '@kargo/platform';
import { DataSource, EntityManager } from 'typeorm';
import { Branch, Courier, StaffMember } from '../domain/entities';
import type { CreateBranchDto, CreateCourierDto, CreateStaffDto } from './dto';

export interface MeView {
  role: 'staff' | 'courier';
  fullName: string;
  branch: Branch;
  courierId?: string;
  capacityDesi?: number;
}

const isUniqueViolation = (error: unknown): boolean => (error as { code?: string })?.code === '23505';

/** Şube, personel ve kurye tanımları (FR-15). Yalnızca yönetici yazar; personel okur. */
@Injectable()
export class DirectoryService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async createBranch(dto: CreateBranchDto): Promise<Branch> {
    const repository = this.dataSource.getRepository(Branch);
    if (await repository.existsBy({ code: dto.code })) {
      throw AppError.conflict('BRANCH_CODE_TAKEN', `"${dto.code}" kodlu bir şube zaten var`);
    }
    try {
      return await repository.save(repository.create({ id: randomUUID(), ...dto, active: true }));
    } catch (error) {
      if (isUniqueViolation(error)) throw AppError.conflict('BRANCH_CODE_TAKEN', `"${dto.code}" kodlu bir şube zaten var`);
      throw error;
    }
  }

  listBranches(): Promise<Branch[]> {
    return this.dataSource.getRepository(Branch).find({ order: { city: 'ASC', name: 'ASC' } });
  }

  async setBranchActive(id: string, active: boolean): Promise<Branch> {
    const repository = this.dataSource.getRepository(Branch);
    const branch = await repository.findOneBy({ id });
    if (!branch) throw AppError.notFound('BRANCH_NOT_FOUND', 'Şube bulunamadı');
    branch.active = active;
    return repository.save(branch);
  }

  async createStaff(dto: CreateStaffDto): Promise<StaffMember> {
    const branch = await this.requireBranch(this.dataSource.manager, dto.branchId);
    const repository = this.dataSource.getRepository(StaffMember);
    if (await repository.existsBy({ userId: dto.userId })) {
      throw AppError.conflict('STAFF_EXISTS', 'Bu kullanıcı zaten bir şubeye bağlı');
    }
    return repository.save(repository.create({ userId: dto.userId, fullName: dto.fullName, branchId: branch.id }));
  }

  listStaff(): Promise<StaffMember[]> {
    return this.dataSource.getRepository(StaffMember).find({ order: { fullName: 'ASC' } });
  }

  // Kurye yalnızca şubeye bağlanır; transfer merkezinde dağıtım yapılmaz. Kapasite verilmezse 150 desi varsayılır.
  async createCourier(dto: CreateCourierDto): Promise<Courier> {
    const branch = await this.requireBranch(this.dataSource.manager, dto.branchId);
    if (branch.type !== 'BRANCH') {
      throw AppError.badRequest('INVALID_BRANCH', 'Kurye yalnızca şubeye bağlanabilir; transfer merkezi seçilemez');
    }
    const repository = this.dataSource.getRepository(Courier);
    if (await repository.existsBy({ userId: dto.userId })) {
      throw AppError.conflict('COURIER_EXISTS', 'Bu kullanıcı zaten kurye olarak kayıtlı');
    }
    return repository.save(
      repository.create({
        id: randomUUID(),
        userId: dto.userId,
        fullName: dto.fullName,
        branchId: branch.id,
        capacityDesi: dto.capacityDesi ?? 150,
        active: true,
      }),
    );
  }

  listCouriers(branchId?: string): Promise<Courier[]> {
    return this.dataSource.getRepository(Courier).find({
      where: { ...(branchId ? { branchId } : {}) },
      order: { fullName: 'ASC' },
    });
  }

  /** Oturum açan personelin veya kuryenin bağlı olduğu şube. */
  async me(userId: string, role: string): Promise<MeView> {
    if (role === 'courier') {
      const courier = await this.dataSource.getRepository(Courier).findOneBy({ userId });
      if (!courier) throw this.notAssigned();
      return {
        role: 'courier',
        fullName: courier.fullName,
        branch: await this.requireBranch(this.dataSource.manager, courier.branchId),
        courierId: courier.id,
        capacityDesi: courier.capacityDesi,
      };
    }
    const staff = await this.requireStaff(this.dataSource.manager, userId);
    return { role: 'staff', fullName: staff.fullName, branch: await this.requireBranch(this.dataSource.manager, staff.branchId) };
  }

  /** İşlemi yapan personelin şubesi; personel bir şubeye bağlı değilse işlem yapamaz. */
  async requireStaffBranch(manager: EntityManager, userId: string): Promise<Branch> {
    const staff = await this.requireStaff(manager, userId);
    const branch = await this.requireBranch(manager, staff.branchId);
    if (!branch.active) throw AppError.conflict('BRANCH_INACTIVE', 'Bağlı olduğunuz şube pasif durumda');
    return branch;
  }

  async requireCourier(manager: EntityManager, userId: string): Promise<Courier> {
    const courier = await manager.getRepository(Courier).findOneBy({ userId });
    if (!courier || !courier.active) throw this.notAssigned();
    return courier;
  }

  async requireBranch(manager: EntityManager, id: string): Promise<Branch> {
    const branch = await manager.getRepository(Branch).findOneBy({ id });
    if (!branch) throw AppError.notFound('BRANCH_NOT_FOUND', 'Şube bulunamadı');
    return branch;
  }

  private async requireStaff(manager: EntityManager, userId: string): Promise<StaffMember> {
    const staff = await manager.getRepository(StaffMember).findOneBy({ userId });
    if (!staff) throw this.notAssigned();
    return staff;
  }

  private notAssigned(): AppError {
    return AppError.forbidden('NOT_ASSIGNED', 'Hesabınız henüz bir şubeye bağlanmamış; lütfen yöneticinizle iletişime geçin');
  }
}
