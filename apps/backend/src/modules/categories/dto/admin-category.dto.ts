import {
  IsBoolean,
  IsNotEmpty,
  ValidateIf,
  IsString,
  MaxLength,
  Matches,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { PartialType } from '@nestjs/swagger';

export class AdminCreateCategoryDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(2048)
  @Matches(/^(https?:\/\/[^\s]+|)$/i, {
    message: 'Informe uma URL HTTP ou HTTPS para a thumbnail.',
  })
  thumb?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}
export class AdminUpdateCategoryDto extends PartialType(
  AdminCreateCategoryDto,
  { skipNullProperties: false },
) {}
