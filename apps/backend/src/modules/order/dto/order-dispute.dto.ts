import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
export class OpenDisputeDto {
  @IsString() @MinLength(3) @MaxLength(120) reason: string;
  @IsString() @MinLength(10) @MaxLength(2000) description: string;
}
export class ResolveDisputeDto {
  @IsIn(['RESOLVED', 'REJECTED']) status: 'RESOLVED' | 'REJECTED';
  @IsString() @MinLength(10) @MaxLength(2000) resolution: string;
}
