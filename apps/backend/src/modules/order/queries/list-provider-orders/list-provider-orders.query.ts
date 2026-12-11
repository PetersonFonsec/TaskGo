import { OrderListQueryDto } from '../../dto/order-list-query.dto';
export class ListProviderOrdersQuery {
  constructor(
    public readonly providerId: bigint,
    public readonly pagination: OrderListQueryDto = {},
  ) {}
}
