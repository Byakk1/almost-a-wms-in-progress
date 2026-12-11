import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { CreateDepartmentDto, UpdateDepartmentDto } from './dto/org-system.dto';

@Injectable()
export class DepartmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list() {
    return this.prisma.department.findMany({
      include: {
        parent: { select: { id: true, code: true, name: true } },
        manager: { select: { id: true, name: true, email: true } },
        _count: { select: { members: true, customers: true, children: true } },
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
  }

  async create(dto: CreateDepartmentDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.department.findUnique({ where: { code } });
    if (existing) throw new ConflictException(`部门编码 ${code} 已存在`);

    const created = await this.prisma.department.create({
      data: {
        code,
        name: dto.name.trim(),
        parentId: dto.parentId || null,
        managerId: dto.managerId || null,
        sortOrder: dto.sortOrder ?? 0,
      },
      include: {
        parent: { select: { id: true, code: true, name: true } },
        manager: { select: { id: true, name: true, email: true } },
        _count: { select: { members: true, customers: true } },
      },
    });

    await this.opLog.log({
      entityType: 'Department',
      entityId: created.id,
      action: 'CREATE',
      afterData: { code: created.code, name: created.name },
      description: `创建部门 ${created.code} · ${created.name}`,
    });

    return created;
  }

  async update(id: string, dto: UpdateDepartmentDto) {
    const existing = await this.prisma.department.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('部门不存在');
    if (dto.parentId === id) throw new BadRequestException('部门不能将自身设为上级部门');

    return this.prisma.department.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.parentId !== undefined ? { parentId: dto.parentId || null } : {}),
        ...(dto.managerId !== undefined ? { managerId: dto.managerId || null } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
      include: {
        parent: { select: { id: true, code: true, name: true } },
        manager: { select: { id: true, name: true, email: true } },
        _count: { select: { members: true, customers: true } },
      },
    });
  }

  async assignUser(departmentId: string, userId: string) {
    const [dept, user] = await Promise.all([
      this.prisma.department.findUnique({ where: { id: departmentId } }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true } }),
    ]);
    if (!dept) throw new NotFoundException('部门不存在');
    if (!user) throw new NotFoundException('用户不存在');

    await this.prisma.user.update({ where: { id: userId }, data: { departmentId } });
    return { departmentId, userId, assigned: true };
  }
}
