import { toOrderListItem } from '../order-list.mapper';
import { orderListSelect } from '../order-list.select';
import { orderPagination } from '../../policies/order-pagination';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';

import { PrismaService } from '../../../../prisma/prisma.service';
import { OrderExpirationPolicy } from '../../expiration/order-expiration.policy';
import { ListClientOrdersQuery } from './list-client-orders.query';

@QueryHandler(ListClientOrdersQuery)
export class ListClientOrdersHandler
  implements IQueryHandler<ListClientOrdersQuery>
{
  constructor(
    private readonly prisma: PrismaService,
    private readonly expiration: OrderExpirationPolicy,
  ) {}

  async execute({ clientId, pagination }: ListClientOrdersQuery) {
    const orders = await this.prisma.order.findMany({
      where: { clientId },
      ...orderPagination(pagination),
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      select: orderListSelect,
    });
    return orders.map((order) => ({
      ...toOrderListItem(order),
      canceledAt:
        order.orderTimeline.find(
          ({ event }) => event === 'CANCELED' || event === 'EXPIRED',
        )?.createdAt ?? null,
      expiresAt: this.expiration.expiresAt({
        ...order,
        acceptedAt:
          order.orderTimeline.find(({ event }) => event === 'ACCEPTED')
            ?.createdAt ?? null,
      }),
    }));
  }
}
