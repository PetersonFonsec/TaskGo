import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { OrderListQueryDto } from './order-list-query.dto';
import { orderPagination } from '../policies/order-pagination';

describe('Order pagination input contract', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const parse = (value: unknown) =>
    pipe.transform(value, { type: 'query', metatype: OrderListQueryDto });

  it('transforms query strings before calculating the requested page', async () => {
    expect(orderPagination(await parse({ page: '3', limit: '10' }))).toEqual({
      skip: 20,
      take: 10,
    });
    expect(orderPagination(await parse({}))).toEqual({ skip: 0, take: 25 });
  });

  it.each([
    { page: '0' },
    { page: '-1' },
    { page: '1.5' },
    { page: 'abc' },
    { page: '1000001' },
    { limit: '0' },
    { limit: '101' },
    { limit: '1.5' },
    { limit: 'Infinity' },
    { limit: '' },
    { page: ['1', '2'] },
    { unexpected: '1' },
  ])('rejects invalid HTTP pagination %j', async (value) => {
    await expect(parse(value)).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    { page: 0 },
    { page: 1000001 },
    { limit: 101 },
    { limit: NaN },
    { page: 1.5 },
  ])('also rejects invalid input in direct handler calls %j', (value) => {
    expect(() => orderPagination(value)).toThrow(BadRequestException);
  });

  it('accepts the documented upper bounds', async () => {
    expect(
      orderPagination(await parse({ page: '1000000', limit: '100' })),
    ).toEqual({
      skip: 99999900,
      take: 100,
    });
  });
});
