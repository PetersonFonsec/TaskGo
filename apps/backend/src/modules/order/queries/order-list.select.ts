import { Prisma } from '@prisma/client';
import { orderPaymentSelect } from '../../payments/mappers/order-payment.select';

/** Explicit API projection: adding a database field must never expose it in lists. */
export const orderListSelect = {
  id: true,
  clientId: true,
  serviceId: true,
  status: true,
  finalPrice: true,
  estimatedPrice: true,
  requestedAt: true,
  scheduledFor: true,
  scheduledEnd: true,
  providerFinishedAt: true,
  clientConfirmedAt: true,
  priceAdjusted: true,
  priceAdjustmentReason: true,
  cancellationReason: true,
  cancellationNote: true,
  channel: true,
  client: { select: { id: true, name: true, photoUrl: true } },
  service: {
    select: {
      id: true,
      providerId: true,
      title: true,
      description: true,
      category: true,
      basePrice: true,
      status: true,
      provider: {
        select: {
          id: true,
          bio: true,
          ratingAvg: true,
          ratingCount: true,
          verified: true,
          user: { select: { id: true, name: true, photoUrl: true } },
        },
      },
    },
  },
  payment: { select: orderPaymentSelect },
  addressSnap: {
    select: {
      id: true,
      orderId: true,
      street: true,
      number: true,
      complement: true,
      neighborhood: true,
      city: true,
      state: true,
      cep: true,
    },
  },
  review: {
    select: { id: true, rating: true, comment: true, reviewedAt: true },
  },
  orderTimeline: {
    where: { event: { in: ['ACCEPTED', 'CANCELED', 'EXPIRED'] } },
    select: { event: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 3,
  },
} satisfies Prisma.OrderSelect;
