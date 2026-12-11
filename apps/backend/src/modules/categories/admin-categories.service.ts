import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { PaginationQuery } from '../../shared/services/pagination/pagination.interface';
import { CategoriesService } from './categories.service';
import {
  AdminCreateCategoryDto,
  AdminUpdateCategoryDto,
} from './dto/admin-category.dto';

@Injectable()
export class AdminCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly categories: CategoriesService,
  ) {}

  list(query: PaginationQuery) {
    return this.categories.listPaginated(query);
  }

  create(body: AdminCreateCategoryDto) {
    return this.prisma.category.create({
      data: {
        name: body.name,
        thumb: body.thumb || null,
        isActive: body.isActive ?? true,
        slug: `${
          body.name
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'categoria'
        }-${randomUUID()}`,
      },
    });
  }

  async update(id: string, body: AdminUpdateCategoryDto) {
    try {
      return await this.prisma.category.update({
        where: { id: this.id(id) },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.thumb !== undefined ? { thumb: body.thumb || null } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });
    } catch (error) {
      this.rethrow(error);
    }
  }

  async remove(id: string) {
    const current = await this.prisma.category.findUnique({
      where: { id: this.id(id) },
    });
    if (!current) throw new NotFoundException('Categoria não encontrada.');
    const linkedService = await this.prisma.service.findFirst({
      where: { category: current.slug },
      select: { id: true },
    });
    if (linkedService)
      throw new ConflictException(
        'A categoria possui serviços vinculados. Desabilite a categoria.',
      );
    try {
      return await this.prisma.category.delete({
        where: { id: this.id(id), subcategories: { none: {} } },
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2025') {
        const exists = await this.prisma.category.findUnique({
          where: { id: this.id(id) },
        });
        if (exists)
          throw new ConflictException(
            'A categoria possui subcategorias. Remova os vínculos ou desabilite a categoria.',
          );
      }
      this.rethrow(error);
    }
  }

  private id(value: string): bigint {
    if (!/^[1-9]\d*$/.test(value))
      throw new BadRequestException('Categoria inválida.');
    return BigInt(value);
  }
  private rethrow(error: unknown): never {
    if ((error as { code?: string }).code === 'P2025')
      throw new NotFoundException('Categoria não encontrada.');
    if ((error as { code?: string }).code === 'P2003')
      throw new ConflictException(
        'Categoria possui vínculos e não pode ser excluída.',
      );
    throw error;
  }
}
