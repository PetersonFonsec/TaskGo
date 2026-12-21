import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AdminCreateCategoryServiceDto,
  AdminUpdateCategoryServiceDto,
} from './dto/admin-category-service.dto';
import { rethrowSubcategoryConflict } from './subcategory-conflict';

const SERVICE_FIELDS = {
  id: true,
  categoryId: true,
  name: true,
  slug: true,
  description: true,
  sortOrder: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class CategoryServicesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(categoryId: string) {
    const category = await this.category(categoryId);
    const data = await this.prisma.subcategory.findMany({
      where: { categoryId: category.id },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: SERVICE_FIELDS,
    });
    return { category, data };
  }

  async create(categoryId: string, body: AdminCreateCategoryServiceDto) {
    const category = await this.category(categoryId);
    return this.prisma.subcategory
      .create({
        data: {
          categoryId: category.id,
          name: body.name,
          description: body.description || null,
          sortOrder: body.sortOrder ?? 0,
          isActive: body.isActive ?? true,
          slug: `${slugify(body.name)}-${randomUUID().slice(0, 8)}`,
        },
        select: SERVICE_FIELDS,
      })
      .catch(rethrowSubcategoryConflict);
  }

  async update(
    categoryId: string,
    serviceId: string,
    body: AdminUpdateCategoryServiceDto,
  ) {
    return this.prisma.subcategory
      .update({
        where: serviceKey(categoryId, serviceId),
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined
            ? { description: body.description || null }
            : {}),
          ...(body.sortOrder !== undefined
            ? { sortOrder: body.sortOrder }
            : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
        select: SERVICE_FIELDS,
      })
      .catch(rethrowMutationError);
  }

  /**
   * Remover só tira o serviço da lista do cadastro. Os serviços que
   * prestadores já criaram a partir dele são cópias e continuam intactos.
   */
  async remove(categoryId: string, serviceId: string) {
    return this.prisma.subcategory
      .delete({
        where: serviceKey(categoryId, serviceId),
        select: SERVICE_FIELDS,
      })
      .catch(rethrowMutationError);
  }

  private async category(value: string) {
    const category = await this.prisma.category.findUnique({
      where: { id: parseId(value, 'Categoria inválida.') },
      select: { id: true, name: true, isActive: true },
    });
    if (!category) throw new NotFoundException('Categoria não encontrada.');
    return category;
  }
}

function serviceKey(categoryId: string, serviceId: string) {
  return {
    id: parseId(serviceId, 'Serviço inválido.'),
    categoryId: parseId(categoryId, 'Categoria inválida.'),
  };
}

function rethrowMutationError(error: unknown): never {
  if ((error as { code?: string } | null)?.code === 'P2025')
    throw new NotFoundException('Serviço não encontrado.');
  return rethrowSubcategoryConflict(error);
}

function parseId(value: string, message: string): bigint {
  if (!/^[1-9]\d*$/.test(value)) throw new BadRequestException(message);
  return BigInt(value);
}

function slugify(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'servico'
  );
}
