import { OrderListQueryDto } from '../../dto/order-list-query.dto';
export class ListClientOrdersQuery {
  constructor(
    public readonly clientId: bigint,
    public readonly pagination: OrderListQueryDto = {},
  ) {}
}
