import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Public } from '../../shared/decorators/public.decorator';
import { AdminAuthGuard } from '../admin/auth/admin-auth.guard';
import { AdminRolesGuard } from '../admin/authorization/admin-roles.guard';
import { AdminPermissions } from '../admin/authorization/admin-roles.decorator';
import { AdminCapability } from '../admin/authorization/admin-permissions';
import { CategoryServicesService } from './category-services.service';
import {
  AdminCreateCategoryServiceDto,
  AdminUpdateCategoryServiceDto,
} from './dto/admin-category-service.dto';

@Public()
@UseGuards(AdminAuthGuard, AdminRolesGuard)
@AdminPermissions(AdminCapability.ManageCatalog)
@Controller('admin/categories/:categoryId/services')
export class AdminCategoryServicesController {
  constructor(private readonly services: CategoryServicesService) {}

  @Get()
  list(@Param('categoryId') categoryId: string) {
    return this.services.list(categoryId);
  }

  @Post()
  create(
    @Param('categoryId') categoryId: string,
    @Body() body: AdminCreateCategoryServiceDto,
  ) {
    return this.services.create(categoryId, body);
  }

  @Patch(':serviceId')
  update(
    @Param('categoryId') categoryId: string,
    @Param('serviceId') serviceId: string,
    @Body() body: AdminUpdateCategoryServiceDto,
  ) {
    return this.services.update(categoryId, serviceId, body);
  }

  @Delete(':serviceId')
  remove(
    @Param('categoryId') categoryId: string,
    @Param('serviceId') serviceId: string,
  ) {
    return this.services.remove(categoryId, serviceId);
  }
}
