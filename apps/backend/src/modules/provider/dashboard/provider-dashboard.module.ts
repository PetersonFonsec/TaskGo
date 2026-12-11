import { Module } from '@nestjs/common';
import { PrismaModule } from '../../../prisma/prisma.module';
import { ProviderHomeService } from './provider-home.service';

/** Independent read model; importing it does not import authentication. */
@Module({
  imports: [PrismaModule],
  providers: [ProviderHomeService],
  exports: [ProviderHomeService],
})
export class ProviderDashboardModule {}
