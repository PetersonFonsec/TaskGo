import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';

type Money = Prisma.Decimal | number;

export interface ConfirmationFacts {
  status: OrderStatus;
  providerFinishedAt: Date | null;
  finalPrice: Money | null;
  payment: { method: string; status: string; amount: Money } | null;
}

export interface ConfirmationEligibility {
  hasOpenDispute: boolean;
  canConfirm: boolean;
  reason: string | null;
}

const CONFIRMATION_BLOCK_REASONS = {
  openDispute: 'Há um problema em análise para este pedido.',
  notAwaitingConfirmation: 'Este pedido ainda não está aguardando confirmação.',
  providerNotFinished: 'O prestador ainda não informou a conclusão do serviço.',
  paymentNotFound: 'O pagamento deste pedido não foi encontrado.',
  paymentNotPix:
    'A confirmação está disponível apenas para pagamentos via Pix neste MVP.',
  paymentNotConfirmed: 'O pagamento ainda não foi confirmado.',
  finalPriceMissing: 'O pedido não possui um valor final.',
  priceMismatch: 'O valor final diverge do valor pago.',
} as const;

const PAID_FOR_COMPLETION_STATUSES: readonly string[] = [
  PaymentStatus.PAGO,
  PaymentStatus.CAPTURED,
  PaymentStatus.RELEASED,
];

/**
 * Diz se o cliente pode confirmar a conclusão do pedido e, se não puder, por quê.
 * As regras são checadas em ordem e só o primeiro bloqueio é reportado.
 */
export function confirmationEligibility(
  order: ConfirmationFacts,
  hasOpenDispute = false,
): ConfirmationEligibility {
  const reason = firstBlockingReason(order, hasOpenDispute);
  return { hasOpenDispute, canConfirm: reason === null, reason };
}

export function isPaidForCompletion(status: string): boolean {
  return PAID_FOR_COMPLETION_STATUSES.includes(status);
}

function firstBlockingReason(
  order: ConfirmationFacts,
  hasOpenDispute: boolean,
): string | null {
  const reasons = CONFIRMATION_BLOCK_REASONS;

  if (hasOpenDispute) return reasons.openDispute;
  if (order.status !== OrderStatus.AGUARDANDO_CONFIRMACAO_CLIENTE)
    return reasons.notAwaitingConfirmation;
  if (!order.providerFinishedAt) return reasons.providerNotFinished;

  const { payment, finalPrice } = order;
  if (!payment) return reasons.paymentNotFound;
  if (payment.method !== PaymentMethod.PIX) return reasons.paymentNotPix;
  if (!isPaidForCompletion(payment.status)) return reasons.paymentNotConfirmed;
  if (finalPrice === null) return reasons.finalPriceMissing;
  if (!sameAmountInCents(finalPrice, payment.amount))
    return reasons.priceMismatch;

  return null;
}

function sameAmountInCents(a: Money, b: Money): boolean {
  return toCents(a) === toCents(b);
}

function toCents(value: Money): number {
  return Math.round(Number(value) * 100);
}
