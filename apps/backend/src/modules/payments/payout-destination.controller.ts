import { Body, Controller, Get, Put } from '@nestjs/common';
import { User } from '../../shared/decorators/user.decorator';
import { PayoutDestinationDto } from './dto/payout-destination.dto';
import { PayoutDestinationService } from './payout-destination.service';

@Controller('payments/payout-destination')
export class PayoutDestinationController {
  constructor(private readonly destinations: PayoutDestinationService) {}

  @Get()
  get(@User('id') userId: string) {
    return this.destinations.get(userId);
  }

  @Get('settlements')
  settlements(@User('id') userId: string) {
    return this.destinations.settlements(userId);
  }

  @Put()
  save(@User('id') userId: string, @Body() input: PayoutDestinationDto) {
    return this.destinations.save(userId, input);
  }
}
