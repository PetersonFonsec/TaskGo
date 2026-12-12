import {
  ProviderOnTheWayCommand,
  StartOrderCommand,
} from './commands/transition-order/transition-order.command';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Headers,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import { OrderListQueryDto } from './dto/order-list-query.dto';

import { ScheduleOrderDto } from './dto/schedule-order.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  GetOrderDetailsQuery,
  GetOrderSummaryQuery,
  ListClientOrdersQuery,
  ListProviderOrdersQuery,
} from './queries';
import {
  CancelOrderByProviderCommand,
  ConfirmOrderByProviderCommand,
  ConfirmOrderCompletionCommand,
  CreateOrderCommand,
  CreateOrderReviewCommand,
  FinishOrderCommand,
} from './commands';
import { FinishOrderDto } from './dto/finish-order.dto';
import { User } from '../../shared/decorators/user.decorator';
import { ConfirmOrderCompletionDto } from './dto/confirm-order-completion.dto';
import { CreateOrderReviewDto } from './dto/create-order-review.dto';
import { CancelOrderByProviderDto } from './dto/cancel-order-by-provider.dto';
import { ParseBigIntPipe } from '../../shared/pipes/parse-bigint.pipe';

import type { AuthenticatedIdentity } from '../../shared/auth/authenticated-identity';

@Controller(['order', 'orders'])
export class OrderController {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly commandBus: CommandBus,
  ) {}

  @Post()
  create(
    @Body() createOrderDto: CreateOrderDto,
    @User() user: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    this.identity(user, 'CLIENTE');
    createOrderDto.clientId = user.id;
    return this.commandBus.execute(
      new CreateOrderCommand(createOrderDto, idempotencyKey),
    );
  }

  @Get()
  findAll(
    @Query() query: OrderListQueryDto,
    @User() user: AuthenticatedIdentity,
  ) {
    this.identity(user);
    return this.queryBus.execute(
      user.role === 'CLIENTE'
        ? new ListClientOrdersQuery(BigInt(user.id), query)
        : new ListProviderOrdersQuery(BigInt(user.id), query),
    );
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
  ) {
    this.identity(user);
    return this.queryBus.execute(new GetOrderDetailsQuery(id, user));
  }

  @Get(':id/summary')
  async getSummary(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
  ) {
    this.identity(user);
    return this.queryBus.execute(new GetOrderSummaryQuery(id, user));
  }

  @Get('client/:clientId')
  findByClient(
    @Param('clientId', ParseBigIntPipe) clientId: bigint,
    @User() user: AuthenticatedIdentity,
    @Query() query: OrderListQueryDto = {},
  ) {
    this.identity(user, 'CLIENTE');
    if (BigInt(user.id) !== clientId) throw new ForbiddenException();
    return this.queryBus.execute(new ListClientOrdersQuery(clientId, query));
  }

  @Get('provider/:providerId')
  findByProvider(
    @Param('providerId', ParseBigIntPipe) providerId: bigint,
    @User() user: AuthenticatedIdentity,
    @Query() query: OrderListQueryDto = {},
  ) {
    this.identity(user, 'PRESTADOR');
    if (BigInt(user.id) !== providerId) throw new ForbiddenException();
    return this.queryBus.execute(
      new ListProviderOrdersQuery(providerId, query),
    );
  }

  @Patch(':id')
  update(
    @Param('id', ParseBigIntPipe) _id: bigint,
    @Body() _updateOrderDto: UpdateOrderDto,
  ) {
    throw new ForbiddenException('Use an explicit order lifecycle action');
  }

  @Patch(':id/finish')
  finish(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
    @Body() payload: FinishOrderDto,
  ) {
    return this.commandBus.execute(
      new FinishOrderCommand(
        id,
        BigInt(this.identity(user, 'PRESTADOR').id),
        payload,
      ),
    );
  }

  @Patch(':id/confirm')
  confirmCompletion(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
    @Body() payload: ConfirmOrderCompletionDto,
  ) {
    return this.commandBus.execute(
      new ConfirmOrderCompletionCommand(
        id,
        BigInt(this.identity(user, 'CLIENTE').id),
        payload,
      ),
    );
  }

  @Post(':id/review')
  createReview(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
    @Body() payload: CreateOrderReviewDto,
  ) {
    return this.commandBus.execute(
      new CreateOrderReviewCommand(
        id,
        BigInt(this.identity(user, 'CLIENTE').id),
        payload,
      ),
    );
  }

  @Delete(':id')
  remove(@Param('id', ParseBigIntPipe) _id: bigint) {
    throw new ForbiddenException('Order history cannot be deleted');
  }

  @Post(':id/schedule')
  schedule(
    @Param('id', ParseBigIntPipe) _id: bigint,
    @Body() _body: ScheduleOrderDto,
  ) {
    throw new ForbiddenException('Rescheduling is not available');
  }

  @Post(':id/provider/:providerId/confirm')
  confirmByProvider(
    @Param('id', ParseBigIntPipe) id: bigint,
    @Param('providerId', ParseBigIntPipe) providerId: bigint,
    @User() user: AuthenticatedIdentity,
  ) {
    this.identity(user, 'PRESTADOR');
    if (BigInt(user.id) !== providerId) throw new ForbiddenException();
    return this.commandBus.execute(
      new ConfirmOrderByProviderCommand(id, providerId),
    );
  }

  @Post(':id/provider/:providerId/cancel')
  cancelByProvider(
    @Param('id', ParseBigIntPipe) id: bigint,
    @Param('providerId', ParseBigIntPipe) providerId: bigint,
    @User() user: AuthenticatedIdentity,
    @Body() payload: CancelOrderByProviderDto,
  ) {
    this.identity(user, 'PRESTADOR');
    if (BigInt(user.id) !== providerId) throw new ForbiddenException();
    return this.commandBus.execute(
      new CancelOrderByProviderCommand(id, providerId, payload),
    );
  }

  @Patch(':id/on-the-way')
  onTheWay(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
  ) {
    return this.commandBus.execute(
      new ProviderOnTheWayCommand(id, this.identity(user, 'PRESTADOR')),
    );
  }

  @Patch(':id/start')
  start(
    @Param('id', ParseBigIntPipe) id: bigint,
    @User() user: AuthenticatedIdentity,
  ) {
    return this.commandBus.execute(
      new StartOrderCommand(id, this.identity(user, 'PRESTADOR')),
    );
  }

  private identity(user: AuthenticatedIdentity, role?: string) {
    if (!user?.id) throw new UnauthorizedException();
    if (role && user.role !== role) throw new ForbiddenException();
    return user;
  }
}
