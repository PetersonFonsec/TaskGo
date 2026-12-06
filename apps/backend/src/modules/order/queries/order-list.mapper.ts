import { Prisma } from '@prisma/client';
import { orderListSelect } from './order-list.select';

export type OrderListRecord = Prisma.OrderGetPayload<{
  select: typeof orderListSelect;
}>;

/** Explicit response boundary, independent from future additions to the query projection. */
export function toOrderListItem(order: OrderListRecord) {
  return {
    id: order.id,
    clientId: order.clientId,
    serviceId: order.serviceId,
    status: order.status,
    finalPrice: order.finalPrice,
    estimatedPrice: order.estimatedPrice,
    requestedAt: order.requestedAt,
    scheduledFor: order.scheduledFor,
    scheduledEnd: order.scheduledEnd,
    providerFinishedAt: order.providerFinishedAt,
    clientConfirmedAt: order.clientConfirmedAt,
    priceAdjusted: order.priceAdjusted,
    priceAdjustmentReason: order.priceAdjustmentReason,
    cancellationReason: order.cancellationReason,
    cancellationNote: order.cancellationNote,
    channel: order.channel,
    client: {
      id: order.client.id,
      name: order.client.name,
      photoUrl: order.client.photoUrl,
    },
    service: {
      id: order.service.id,
      providerId: order.service.providerId,
      title: order.service.title,
      description: order.service.description,
      category: order.service.category,
      basePrice: order.service.basePrice,
      status: order.service.status,
      provider: {
        id: order.service.provider.id,
        bio: order.service.provider.bio,
        ratingAvg: order.service.provider.ratingAvg,
        ratingCount: order.service.provider.ratingCount,
        verified: order.service.provider.verified,
        user: {
          id: order.service.provider.user.id,
          name: order.service.provider.user.name,
          photoUrl: order.service.provider.user.photoUrl,
        },
      },
    },
    payment: order.payment
      ? {
          id: order.payment.id,
          orderId: order.payment.orderId,
          method: order.payment.method,
          status: order.payment.status,
          amount: order.payment.amount,
          platformAmount: order.payment.platformAmount,
          providerAmount: order.payment.providerAmount,
          feePct: order.payment.feePct,
          paidAt: order.payment.paidAt,
          authorizedAt: order.payment.authorizedAt,
          capturedAt: order.payment.capturedAt,
          canceledAt: order.payment.canceledAt,
          refundedAt: order.payment.refundedAt,
          providerChargeId: order.payment.providerChargeId,
          providerOrderId: order.payment.providerOrderId,
          pixQrCode: order.payment.pixQrCode,
          pixQrCodeBase64: order.payment.pixQrCodeBase64,
          pixExpiresAt: order.payment.pixExpiresAt,
          paymentUrl: order.payment.paymentUrl,
        }
      : null,
    addressSnap: order.addressSnap
      ? {
          id: order.addressSnap.id,
          orderId: order.addressSnap.orderId,
          street: order.addressSnap.street,
          number: order.addressSnap.number,
          complement: order.addressSnap.complement,
          neighborhood: order.addressSnap.neighborhood,
          city: order.addressSnap.city,
          state: order.addressSnap.state,
          cep: order.addressSnap.cep,
        }
      : null,
    review: order.review
      ? {
          id: order.review.id,
          rating: order.review.rating,
          comment: order.review.comment,
          reviewedAt: order.review.reviewedAt,
        }
      : null,
  };
}
