import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ListQuery, trim } from '../common/dto.js';

export class CreateWorkLogDto {
  @IsOptional()
  @IsUUID()
  ticketId?: string;

  @IsOptional()
  @IsUUID()
  executionId?: string;

  /** Only needed when the log is not about a ticket or an execution. */
  @IsOptional()
  @IsUUID()
  assetId?: string;

  @Transform(trim)
  @IsString()
  @Length(3, 4000)
  description!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  minutesSpent?: number;
}

export class UpdateWorkLogDto {
  @Transform(trim)
  @IsString()
  @Length(3, 4000)
  description!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  minutesSpent?: number;

  @IsInt()
  @Min(1)
  version!: number;
}

export class ListWorkLogsQuery extends ListQuery {
  @IsOptional()
  @IsUUID()
  ticketId?: string;

  @IsOptional()
  @IsUUID()
  executionId?: string;

  @IsOptional()
  @IsUUID()
  assetId?: string;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  mine?: boolean;
}
