import { Prisma } from '@prisma/client';
import { ProviderService } from '../../provider/provider.service';
import { BookingAvailabilityPolicy } from './booking-availability.policy';
import { orderIntentFingerprint } from './order-intent.policy';
import { isAddressCovered } from './service-coverage.policy';

describe('Order creation policies', () => {
  const scheduledFor = '2026-08-01T01:00:00Z';
  it('preserves the v1 fingerprint stored for existing orders', () => {
    expect(
      orderIntentFingerprint({
        serviceId: '007',
        addressId: '05',
        scheduledFor,
      }),
    ).toBe('69d1b2c332e0aea4e10092d24fd22e6b740266114ca20d6254d5b2e613de11fe');
  });
  it('uses the radius in km and ignores missing coordinates and non-radius areas', () => {
    const area = {
      mode: 'RADIUS',
      centerLat: 0,
      centerLng: 0,
      radiusKm: new Prisma.Decimal(1),
    };
    expect(isAddressCovered([area], { lat: null, lng: 0 })).toBe(false);
    expect(
      isAddressCovered([{ ...area, mode: 'CITY' }], { lat: 0, lng: 0 }),
    ).toBe(false);
    expect(isAddressCovered([area], { lat: 0, lng: 0.008 })).toBe(true);
    expect(isAddressCovered([area], { lat: 0, lng: 0.01 })).toBe(false);
  });
  it('checks the São Paulo day in the caller transaction and matches only the available service and instant', async () => {
    const tx = {} as Prisma.TransactionClient;
    const slot = {
      available: true,
      serviceId: '7',
      startsAt: '2026-07-31T22:00:00-03:00',
    };
    const slots = [
      { ...slot, available: false },
      { ...slot, serviceId: '8' },
      { ...slot, startsAt: '2026-08-01T02:00:00Z' },
    ];
    const getAvailability = jest
      .fn()
      .mockResolvedValueOnce({ days: [{ slots }] })
      .mockResolvedValueOnce({ days: [{ slots: [...slots, slot] }] });
    const policy = new BookingAvailabilityPolicy({
      getAvailability,
    } as unknown as ProviderService);
    const check = () =>
      policy.ensureAvailable(
        { providerId: 2n, id: 7n },
        new Date(scheduledFor),
        tx,
      );
    await expect(check()).rejects.toThrow('no longer available');
    expect(getAvailability).toHaveBeenCalledWith(
      '2',
      { from: '2026-07-31', to: '2026-07-31', serviceId: '7' },
      tx,
    );
    await expect(check()).resolves.toBe(slot);
  });
});
