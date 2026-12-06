import { ListClientOrdersHandler } from './list-client-orders/list-client-orders.handler';
import { ListProviderOrdersHandler } from './list-provider-orders/list-provider-orders.handler';

describe.each(['client', 'provider'] as const)(
  '%s order list contract',
  (kind) => {
    const acceptedAt = new Date('2026-01-01T12:00:00Z');
    const canceledAt = new Date('2026-01-02T12:00:00Z');
    const expiresAt = new Date('2026-01-03T12:00:00Z');
    const internal = 'INTERNAL_MUST_NOT_LEAK';
    const fixture = () => ({
      id: 1n,
      clientId: 7n,
      serviceId: 3n,
      status: 'CANCELADO',
      requestedAt: acceptedAt,
      scheduledFor: null,
      finalPrice: 100,
      estimatedPrice: 100,
      idempotencyKey: internal,
      idempotencyFingerprint: internal,
      futureInternalField: internal,
      client: {
        id: 7n,
        name: 'Client',
        photoUrl: null,
        email: internal,
        cpf: internal,
        passwordHash: internal,
      },
      service: {
        id: 3n,
        providerId: 8n,
        title: 'Repair',
        category: 'test',
        basePrice: 100,
        status: 'ATIVO',
        availability: internal,
        platformFeePct: internal,
        provider: {
          id: 8n,
          bio: 'Public bio',
          verified: true,
          ratingAvg: 5,
          ratingCount: 2,
          pagarmeRecipientId: internal,
          futureInternalField: internal,
          user: {
            id: 8n,
            name: 'Provider',
            photoUrl: null,
            passwordHash: internal,
            email: internal,
            cpf: internal,
          },
        },
      },
      payment: {
        id: 9n,
        orderId: 1n,
        method: 'PIX',
        status: 'PAGO',
        amount: 100,
        pixQrCode: 'public-qr',
        providerChargeId: 'charge-9',
        destinationSnapshot: internal,
        rawPayload: internal,
        futureInternalField: internal,
      },
      addressSnap: {
        id: 4n,
        orderId: 1n,
        street: 'Street',
        number: '10',
        city: 'City',
        lat: internal,
        lng: internal,
      },
      review: {
        id: 5n,
        rating: 5,
        comment: 'Good',
        reviewedAt: acceptedAt,
        futureInternalField: internal,
      },
      orderTimeline: [
        { event: 'CANCELED', createdAt: canceledAt, description: internal },
        { event: 'ACCEPTED', createdAt: acceptedAt },
      ],
    });

    const run = async (order = fixture()) => {
      const db = { order: { findMany: jest.fn().mockResolvedValue([order]) } };
      const expiration = { expiresAt: jest.fn().mockReturnValue(expiresAt) };
      const result =
        kind === 'client'
          ? await new ListClientOrdersHandler(
              db as any,
              expiration as any,
            ).execute({ clientId: 7n })
          : await new ListProviderOrdersHandler(
              db as any,
              expiration as any,
            ).execute({ providerId: 8n });
      return { item: result[0], db, expiration };
    };

    it('drops internal fields even if the database projection is accidentally widened', async () => {
      const { item } = await run();
      const serialized = JSON.stringify(item, (_, value) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      expect(serialized).not.toContain(internal);
      expect(item).not.toHaveProperty('orderTimeline');
      expect(Object.keys(item.service.provider).sort()).toEqual([
        'bio',
        'id',
        'ratingAvg',
        'ratingCount',
        'user',
        'verified',
      ]);
      expect(Object.keys(item.client).sort()).toEqual([
        'id',
        'name',
        'photoUrl',
      ]);
      expect(Object.keys(item.service.provider.user).sort()).toEqual([
        'id',
        'name',
        'photoUrl',
      ]);
    });

    it('preserves fields consumed by the screens and derived timeline values', async () => {
      const { item, expiration } = await run();
      expect(item).toMatchObject({
        id: 1n,
        status: 'CANCELADO',
        finalPrice: 100,
        expiresAt,
        client: { name: 'Client' },
        service: {
          title: 'Repair',
          provider: { user: { name: 'Provider' }, ratingAvg: 5 },
        },
        payment: {
          amount: 100,
          pixQrCode: 'public-qr',
          providerChargeId: 'charge-9',
        },
        addressSnap: { street: 'Street', number: '10' },
        review: { rating: 5, comment: 'Good' },
      });
      expect(expiration.expiresAt).toHaveBeenCalledWith(
        expect.objectContaining({ acceptedAt }),
      );
      if (kind === 'client')
        expect(item).toHaveProperty('canceledAt', canceledAt);
    });

    it('retains null optional relations', async () => {
      const { item } = await run({
        ...fixture(),
        payment: null,
        addressSnap: null,
        review: null,
      } as any);
      expect(item.payment).toBeNull();
      expect(item.addressSnap).toBeNull();
      expect(item.review).toBeNull();
    });

    it('selects only explicit fields at the persistence boundary', async () => {
      const { db } = await run();
      const query = db.order.findMany.mock.calls[0][0];
      expect(query).not.toHaveProperty('include');
      expect(query.select).not.toHaveProperty('idempotencyKey');
      expect(query.select.service.select.provider.select).not.toHaveProperty(
        'pagarmeRecipientId',
      );
      expect(query.select.client.select).not.toHaveProperty('passwordHash');
      expect(query.select.payment.select).not.toHaveProperty(
        'destinationSnapshot',
      );
    });
  },
);
