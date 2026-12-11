import { Injectable, BadRequestException } from '@nestjs/common';
import { ProviderService } from '../../provider/provider.service';
import { formatBookingDate } from './booking-date.policy';
@Injectable()
export class BookingAvailabilityPolicy {
  constructor(private readonly providerService: ProviderService) {}
  async ensureAvailable(
    service: { id: bigint; providerId: bigint },
    scheduledAt: Date,
    tx: import('@prisma/client').Prisma.TransactionClient,
  ) {
    const bookingDate = formatBookingDate(scheduledAt);
    const availability = await this.providerService.getAvailability(
      service.providerId.toString(),
      {
        from: bookingDate,
        to: bookingDate,
        serviceId: service.id.toString(),
      },
      tx,
    );
    const requestedTime = scheduledAt.getTime();
    const slot = availability.days
      .flatMap((day) => day.slots)
      .find(
        (candidate) =>
          candidate.available &&
          candidate.serviceId === service.id.toString() &&
          new Date(candidate.startsAt).getTime() === requestedTime,
      );
    if (!slot)
      throw new BadRequestException(
        'Selected scheduled slot is no longer available',
      );
    return slot;
  }
}
