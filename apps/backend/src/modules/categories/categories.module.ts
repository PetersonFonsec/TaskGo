import { AdminAuthModule } from '../admin/auth/admin-auth.module';
import { CategoryImagesController } from './category-images.controller';
import { Module } from '@nestjs/common';
import { CategoryServicesService } from './category-services.service';
import { AdminCategoriesService } from './admin-categories.service';
import { CategoriesService } from './categories.service';
import { AdminCategoriesController } from './admin-categories.controller';
import { AdminCategoryServicesController } from './admin-category-services.controller';
import { CategoriesController } from './categories.controller';

@Module({
  imports: [AdminAuthModule],
  controllers: [
    CategoriesController,
    AdminCategoriesController,
    AdminCategoryServicesController,
    CategoryImagesController,
  ],
  providers: [
    CategoriesService,
    CategoryServicesService,
    AdminCategoriesService,
  ],
  exports: [CategoriesService],
})
export class CategoriesModule {}
