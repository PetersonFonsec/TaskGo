import { BadRequestException } from '@nestjs/common';
import { OrderListQueryDto } from '../dto/order-list-query.dto';
export function orderPagination({
  page = 1,
  limit = 25,
}: OrderListQueryDto = {}) {
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 1000000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new BadRequestException('Paginação inválida');
  return { skip: (page - 1) * limit, take: limit };
}
