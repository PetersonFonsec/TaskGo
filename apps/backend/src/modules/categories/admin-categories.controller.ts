import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Public } from '../../shared/decorators/public.decorator';
import { PaginationQuery } from '../../shared/services/pagination/pagination.interface';
import { AdminAuthGuard } from '../admin/auth/admin-auth.guard';
import { AdminRolesGuard } from '../admin/authorization/admin-roles.guard';
import { AdminPermissions } from '../admin/authorization/admin-roles.decorator';
import { AdminCapability } from '../admin/authorization/admin-permissions';
import { AdminCategoriesService } from './admin-categories.service';
import {
  AdminCreateCategoryDto,
  AdminUpdateCategoryDto,
} from './dto/admin-category.dto';

@Public()
@UseGuards(AdminAuthGuard, AdminRolesGuard)
@AdminPermissions(AdminCapability.ManageCatalog)
@Controller('admin/categories')
export class AdminCategoriesController {
  constructor(private readonly categories: AdminCategoriesService) {}
  @Get()
  list(@Query() query: PaginationQuery) {
    return this.categories.list(query);
  }
  @Post()
  create(@Body() body: AdminCreateCategoryDto) {
    return this.categories.create(body);
  }
  @Patch(':id')
  update(@Param('id') id: string, @Body() body: AdminUpdateCategoryDto) {
    return this.categories.update(id, body);
  }
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.categories.remove(id);
  }
}
