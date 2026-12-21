import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdminAuthGuard } from '../admin/auth/admin-auth.guard';
import { AdminRolesGuard } from '../admin/authorization/admin-roles.guard';
import { ADMIN_CAPABILITIES_KEY } from '../admin/authorization/admin-roles.decorator';
import { AdminCapability } from '../admin/authorization/admin-permissions';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminCategoryServicesController } from './admin-category-services.controller';
import { CategoryServicesService } from './category-services.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AdminCreateCategoryServiceDto,
  AdminUpdateCategoryServiceDto,
} from './dto/admin-category-service.dto';

describe('AdminCategoryServicesController', () => {
  const category = { findUnique: jest.fn() };
  const subcategory = {
    findMany: jest.fn(),

    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const controller = new AdminCategoryServicesController(
    new CategoryServicesService({
      category,
      subcategory,
    } as unknown as PrismaService),
  );
  const limpeza = { id: 12n, name: 'Limpeza', isActive: true };

  beforeEach(() => {
    jest.resetAllMocks();
    category.findUnique.mockResolvedValue(limpeza);
    subcategory.delete.mockResolvedValue({ id: 5n });
    subcategory.create.mockResolvedValue({ id: 1n });
    subcategory.update.mockResolvedValue({ id: 5n });
  });

  it('lists every service of the category, inactive included, in display order', async () => {
    const services = [{ id: 1n, name: 'Faxina', isActive: false }];
    subcategory.findMany.mockResolvedValue(services);
    await expect(controller.list('12')).resolves.toEqual({
      category: limpeza,
      data: services,
    });
    expect(subcategory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { categoryId: 12n },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
    );
  });

  it('reports a missing or invalid category', async () => {
    category.findUnique.mockResolvedValue(null);
    await expect(controller.list('99')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(controller.list('abc')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('creates a service in the category with a generated slug', async () => {
    await controller.create('12', { name: 'Faxina pós-obra' });
    expect(subcategory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          categoryId: 12n,
          name: 'Faxina pós-obra',
          description: null,
          sortOrder: 0,
          isActive: true,
          slug: expect.stringMatching(/^faxina-pos-obra-[0-9a-f]{8}$/),
        },
      }),
    );
  });

  it('maps a database uniqueness conflict on create to HTTP 409', async () => {
    subcategory.create.mockRejectedValue({ code: 'P2002' });
    await expect(
      controller.create('12', { name: 'faxina' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('maps a concurrent rename conflict to HTTP 409', async () => {
    subcategory.update.mockRejectedValue({ code: 'P2002' });
    await expect(
      controller.update('12', '5', { name: 'FAXINA' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('preserves unexpected persistence errors', async () => {
    const error = new Error('database unavailable');
    subcategory.create.mockRejectedValue(error);
    await expect(controller.create('12', { name: 'Faxina' })).rejects.toBe(
      error,
    );
  });

  it('updates only the sent fields of a service of that category', async () => {
    await controller.update('12', '5', {
      name: 'Diarista',
      description: '',
      isActive: false,
    });
    expect(subcategory.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 5n, categoryId: 12n },
        data: { name: 'Diarista', description: null, isActive: false },
      }),
    );
  });

  it('requires catalog permissions and both administrative guards', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminCategoryServicesController),
    ).toEqual([AdminAuthGuard, AdminRolesGuard]);
    expect(
      Reflect.getMetadata(
        ADMIN_CAPABILITIES_KEY,
        AdminCategoryServicesController,
      ),
    ).toEqual([AdminCapability.ManageCatalog]);
  });

  it('does not touch a service from another category', async () => {
    subcategory.update.mockRejectedValueOnce({ code: 'P2025' });
    subcategory.delete.mockRejectedValueOnce({ code: 'P2025' });

    await expect(
      controller.update('12', '5', { isActive: false }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.remove('12', '5')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects invalid identifiers before writing', async () => {
    await expect(
      controller.update('abc', '5', { isActive: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.remove('12', '0')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(subcategory.update).not.toHaveBeenCalled();
    expect(subcategory.delete).not.toHaveBeenCalled();
  });

  it('removes a service of the category', async () => {
    await controller.remove('12', '5');
    expect(subcategory.delete).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 5n, categoryId: 12n } }),
    );
  });

  it('validates the payload', async () => {
    const create = (body: object) =>
      validate(plainToInstance(AdminCreateCategoryServiceDto, body));
    expect(await create({ name: '  ' })).not.toHaveLength(0);
    expect(await create({ name: 'a'.repeat(121) })).not.toHaveLength(0);
    expect(await create({ name: 'Faxina', sortOrder: -1 })).not.toHaveLength(0);
    expect(await create({ name: 'Faxina', isActive: 'sim' })).not.toHaveLength(
      0,
    );
    expect(
      await create({ name: 'Faxina', description: 'Limpeza completa' }),
    ).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(AdminUpdateCategoryServiceDto, { isActive: true }),
      ),
    ).toHaveLength(0);
  });
});
