import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { PixDestination } from '../payment-gateway';

export class PayoutDestinationDto {
  @IsIn(['CPF', 'CNPJ', 'PHONE', 'EMAIL', 'RANDOM'])
  type: PixDestination['type'];
  @IsString() @MinLength(3) @MaxLength(254) key: string;
}
