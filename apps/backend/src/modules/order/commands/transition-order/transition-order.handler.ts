import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { OrderTransitionsService } from '../../order-transitions.service';
import {
  ProviderOnTheWayCommand,
  StartOrderCommand,
} from './transition-order.command';
@CommandHandler(ProviderOnTheWayCommand)
export class ProviderOnTheWayHandler
  implements ICommandHandler<ProviderOnTheWayCommand>
{
  constructor(private readonly transitions: OrderTransitionsService) {}
  execute({ id, actor }: ProviderOnTheWayCommand) {
    return this.transitions.transition(
      id,
      actor,
      'AGENDADO',
      'EM_DESLOCAMENTO',
      'PROVIDER_ON_THE_WAY',
    );
  }
}
@CommandHandler(StartOrderCommand)
export class StartOrderHandler implements ICommandHandler<StartOrderCommand> {
  constructor(private readonly transitions: OrderTransitionsService) {}
  execute({ id, actor }: StartOrderCommand) {
    return this.transitions.transition(
      id,
      actor,
      'EM_DESLOCAMENTO',
      'EM_ANDAMENTO',
      'SERVICE_STARTED',
    );
  }
}
