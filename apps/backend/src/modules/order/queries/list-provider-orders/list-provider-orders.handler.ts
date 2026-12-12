import { toOrderListItem } from '../order-list.mapper';
import { orderListSelect } from '../order-list.select';
import { orderPagination } from '../../policies/order-pagination';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';

import { PrismaService } from '../../../../prisma/prisma.service';
import { OrderExpirationPolicy } from '../../expiration/order-expiration.policy';
import { ListProviderOrdersQuery } from './list-provider-orders.query';

@QueryHandler(ListProviderOrdersQuery)
export class ListProviderOrdersHandler
  implements IQueryHandler<ListProviderOrdersQuery>
{
  constructor(
    private readonly prisma: PrismaService,
    private readonly expiration: OrderExpirationPolicy,
  ) {}

  async execute({ providerId, pagination }: ListProviderOrdersQuery) {
    const orders = await this.prisma.order.findMany({
      where: { service: { is: { providerId } } },
      ...orderPagination(pagination),
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      select: orderListSelect,
    });
    return orders.map((order) => ({
      ...toOrderListItem(order),
      expiresAt: this.expiration.expiresAt({
        ...order,
        acceptedAt:
          order.orderTimeline.find(({ event }) => event === 'ACCEPTED')
            ?.createdAt ?? null,
      }),
    }));
  }
}
