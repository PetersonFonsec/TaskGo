import { createHash } from 'node:crypto';
import { OrderChannel, PaymentMethod } from '@prisma/client';
export type IntentPayload = {
  serviceId: string;
  scheduledFor?: string;
  addressId: string;
  paymentMethod?: PaymentMethod;
  channel?: OrderChannel;
};
export function orderIntentFingerprint(payload: IntentPayload) {
  const id = (value: string) =>
    /^\d+$/.test(value) ? BigInt(value).toString() : value;
  return createHash('sha256')
    .update(
      JSON.stringify([
        'order-intent-v1',
        id(payload.serviceId),
        new Date(payload.scheduledFor ?? '').getTime(),
        id(payload.addressId),
        payload.paymentMethod || PaymentMethod.PIX,
        payload.channel ?? OrderChannel.WEB,
      ]),
    )
    .digest('hex');
}
