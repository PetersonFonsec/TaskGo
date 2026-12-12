import { ADMIN_ACTOR_KEY, AdminRequest } from '../admin/auth/admin-actor';
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { OpenDisputeDto, ResolveDisputeDto } from './dto/order-dispute.dto';
export { OpenDisputeDto, ResolveDisputeDto } from './dto/order-dispute.dto';
import { OrderDisputesService } from './order-disputes.service';
import { User } from '../../shared/decorators/user.decorator';
import { ParseBigIntPipe } from '../../shared/pipes/parse-bigint.pipe';
import type { AuthenticatedIdentity } from '../../shared/auth/authenticated-identity';
import { Public } from '../../shared/decorators/public.decorator';
import { AdminAuthGuard } from '../admin/auth/admin-auth.guard';
import { AdminRolesGuard } from '../admin/authorization/admin-roles.guard';
import { AdminPermissions } from '../admin/authorization/admin-roles.decorator';
import { AdminCapability } from '../admin/authorization/admin-permissions';

@Controller('orders')
export class OrderDisputesController {
  constructor(private readonly disputes: OrderDisputesService) {}
  @Post(':id/disputes')
  async open(
    @Param('id', ParseBigIntPipe) id: bigint,
    @Body() body: OpenDisputeDto,
    @User() actor: AuthenticatedIdentity,
  ) {
    return this.disputes.open(id, body, actor);
  }
  @Get(':id/disputes')
  async list(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() actor: AuthenticatedIdentity,
  ) {
    return this.disputes.list(id, actor);
  }
}
@Public()
@UseGuards(AdminAuthGuard, AdminRolesGuard)
@AdminPermissions(AdminCapability.ManageDisputes)
@Controller('admin/disputes')
export class AdminOrderDisputesController {
  constructor(private readonly disputes: OrderDisputesService) {}
  @Get()
  list() {
    return this.disputes.listOpen();
  }
  @Post(':id/resolve')
  async resolve(
    @Param('id', ParseBigIntPipe) id: bigint,
    @Body() body: ResolveDisputeDto,
    @Req() request: AdminRequest,
  ) {
    return this.disputes.resolve(id, body, request[ADMIN_ACTOR_KEY]!.id);
  }
}
