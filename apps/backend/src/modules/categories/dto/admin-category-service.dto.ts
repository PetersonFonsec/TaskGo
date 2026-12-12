import { PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Um "serviço" de uma categoria é uma subcategoria: é a lista que o
 * prestador escolhe no cadastro (passo "Serviços") e que vira os seus
 * serviços iniciais.
 */
export class AdminCreateCategoryServiceDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome do serviço.' })
  @MaxLength(120)
  name: string;

  @Transform(trim)
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder?: number;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}

export class AdminUpdateCategoryServiceDto extends PartialType(
  AdminCreateCategoryServiceDto,
  { skipNullProperties: false },
) {}
