import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import {
  ConfirmationFacts,
  confirmationEligibility,
  isPaidForCompletion,
} from './confirmation-eligibility.policy';

function eligibleOrder(
  overrides: Partial<ConfirmationFacts> = {},
): ConfirmationFacts {
  return {
    status: OrderStatus.AGUARDANDO_CONFIRMACAO_CLIENTE,
    providerFinishedAt: new Date('2026-10-01T11:00:00Z'),
    finalPrice: 150,
    payment: { method: 'PIX', status: PaymentStatus.PAGO, amount: 150 },
    ...overrides,
  };
}

describe('confirmationEligibility', () => {
  it('allows confirmation when every rule is satisfied', () => {
    expect(confirmationEligibility(eligibleOrder())).toEqual({
      hasOpenDispute: false,
      canConfirm: true,
      reason: null,
    });
  });

  it.each<[string, ConfirmationFacts, string]>([
    [
      'order is not awaiting confirmation',
      eligibleOrder({ status: OrderStatus.EM_ANDAMENTO }),
      'Este pedido ainda não está aguardando confirmação.',
    ],
    [
      'provider has not finished',
      eligibleOrder({ providerFinishedAt: null }),
      'O prestador ainda não informou a conclusão do serviço.',
    ],
    [
      'payment is missing',
      eligibleOrder({ payment: null }),
      'O pagamento deste pedido não foi encontrado.',
    ],
    [
      'payment is not Pix',
      eligibleOrder({
        payment: { method: 'CARTAO', status: PaymentStatus.PAGO, amount: 150 },
      }),
      'A confirmação está disponível apenas para pagamentos via Pix neste MVP.',
    ],
    [
      'payment is not paid',
      eligibleOrder({
        payment: { method: 'PIX', status: PaymentStatus.PENDENTE, amount: 150 },
      }),
      'O pagamento ainda não foi confirmado.',
    ],
    [
      'final price is missing',
      eligibleOrder({ finalPrice: null }),
      'O pedido não possui um valor final.',
    ],
    [
      'final price differs from the paid amount',
      eligibleOrder({ finalPrice: 150.5 }),
      'O valor final diverge do valor pago.',
    ],
  ])('blocks confirmation when %s', (_case, order, reason) => {
    expect(confirmationEligibility(order)).toEqual({
      hasOpenDispute: false,
      canConfirm: false,
      reason,
    });
  });

  it('reports an open dispute before any other rule', () => {
    expect(
      confirmationEligibility(
        eligibleOrder({ status: OrderStatus.EM_ANDAMENTO }),
        true,
      ),
    ).toEqual({
      hasOpenDispute: true,
      canConfirm: false,
      reason: 'Há um problema em análise para este pedido.',
    });
  });

  it('checks the rules in order and reports only the first failure', () => {
    const order = eligibleOrder({
      providerFinishedAt: null,
      payment: null,
      finalPrice: null,
    });
    expect(confirmationEligibility(order).reason).toBe(
      'O prestador ainda não informou a conclusão do serviço.',
    );
  });

  it('compares prices in cents, ignoring sub-cent differences', () => {
    const order = eligibleOrder({
      finalPrice: new Prisma.Decimal('150.004'),
      payment: {
        method: 'PIX',
        status: PaymentStatus.CAPTURED,
        amount: new Prisma.Decimal('150.00'),
      },
    });
    expect(confirmationEligibility(order).canConfirm).toBe(true);
  });

  it('accepts a zero final price as a real value', () => {
    const order = eligibleOrder({
      finalPrice: 0,
      payment: { method: 'PIX', status: PaymentStatus.PAGO, amount: 0 },
    });
    expect(confirmationEligibility(order).canConfirm).toBe(true);
  });
});

describe('isPaidForCompletion', () => {
  it.each([PaymentStatus.PAGO, PaymentStatus.CAPTURED, PaymentStatus.RELEASED])(
    'treats %s as paid',
    (status) => expect(isPaidForCompletion(status)).toBe(true),
  );

  it.each([PaymentStatus.PENDENTE, 'UNKNOWN'])(
    'treats %s as not paid',
    (status) => expect(isPaidForCompletion(status)).toBe(false),
  );
});
