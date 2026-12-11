import { normalizePixDestination } from './pix-destination';
import { PayoutDestinationService } from './payout-destination.service';

describe('Provider PIX destination', () => {
  it('normalizes numeric keys and validates type-specific syntax', () => {
    expect(
      normalizePixDestination({ type: 'CPF', key: '529.982.247-25' }),
    ).toEqual({ type: 'CPF', key: '52998224725' });
    expect(() =>
      normalizePixDestination({ type: 'CPF', key: 'another@example.test' }),
    ).toThrow('Chave PIX inválida');
    expect(() =>
      normalizePixDestination({ type: 'RANDOM', key: 'invalid' }),
    ).toThrow('Chave PIX inválida');
  });
  it('derives the destination owner only from authenticated identity', async () => {
    const db: any = {
      provider: { findUnique: jest.fn().mockResolvedValue({ id: 42n }) },
      providerPayoutProfile: { upsert: jest.fn() },
    };
    await new PayoutDestinationService(db).save('42', {
      type: 'EMAIL',
      key: 'own@example.test',
    });
    expect(db.provider.findUnique).toHaveBeenCalledWith({
      where: { id: 42n },
      select: { id: true },
    });
    expect(db.providerPayoutProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerId: 42n } }),
    );
  });
  it('rejects customers without a provider record', async () => {
    const db: any = {
      provider: { findUnique: jest.fn().mockResolvedValue(null) },
      providerPayoutProfile: { upsert: jest.fn() },
    };
    await expect(
      new PayoutDestinationService(db).save('42', {
        type: 'EMAIL',
        key: 'own@example.test',
      }),
    ).rejects.toThrow('apenas para prestadores');
    expect(db.providerPayoutProfile.upsert).not.toHaveBeenCalled();
  });
  it('limits settlement history to the authenticated provider and maps amounts', async () => {
    const completedAt = new Date();
    const db: any = {
      provider: { findUnique: jest.fn().mockResolvedValue({ id: 42n }) },
      paymentSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            amountCents: 1255,
            status: 'SUCCEEDED',
            completedAt,
            payment: { orderId: 5n },
          },
        ]),
      },
    };
    await expect(
      new PayoutDestinationService(db).settlements('42'),
    ).resolves.toEqual([
      { orderId: '5', amount: 12.55, status: 'SUCCEEDED', completedAt },
    ]);
    expect(db.paymentSettlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { payment: { order: { service: { providerId: 42n } } } },
        take: 50,
      }),
    );
  });
  it('updates only the profile, preserving destinations already captured by payments', async () => {
    const db: any = {
      provider: { findUnique: jest.fn().mockResolvedValue({ id: 42n }) },
      providerPayoutProfile: { upsert: jest.fn() },
      payment: { update: jest.fn(), updateMany: jest.fn() },
      paymentSettlement: { update: jest.fn(), updateMany: jest.fn() },
    };
    await new PayoutDestinationService(db).save('42', {
      type: 'EMAIL',
      key: ' new@example.test ',
    });
    expect(db.providerPayoutProfile.upsert).toHaveBeenCalledWith({
      where: { providerId: 42n },
      create: {
        providerId: 42n,
        pixKey: 'new@example.test',
        pixKeyType: 'EMAIL',
      },
      update: { pixKey: 'new@example.test', pixKeyType: 'EMAIL' },
    });
    for (const delegate of [db.payment, db.paymentSettlement]) {
      expect(delegate.update).not.toHaveBeenCalled();
      expect(delegate.updateMany).not.toHaveBeenCalled();
    }
  });
});
