import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Min,
} from 'class-validator';
import { ListQuery, trim } from '../common/dto.js';
import { userRole, type Role } from '../db/schema.js';

const ROLES = userRole.enumValues;
const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class CreateUserDto {
  @Transform(lower)
  @IsEmail()
  @Length(3, 254)
  email!: string;

  @Transform(trim)
  @IsString()
  @Length(1, 120)
  displayName!: string;

  @IsIn(ROLES)
  role!: Role;
}

export class UpdateUserDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  displayName!: string;

  @IsIn(ROLES)
  role!: Role;

  @IsInt()
  @Min(1)
  version!: number;
}

export class ListUsersQuery extends ListQuery {
  @IsOptional()
  @IsIn(ROLES)
  role?: Role;
}
