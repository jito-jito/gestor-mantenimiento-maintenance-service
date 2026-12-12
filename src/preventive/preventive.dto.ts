import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ListQuery, trim } from '../common/dto.js';

export class CreatePlanDto {
  @Transform(trim)
  @IsString()
  @Length(3, 150)
  name!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 2000)
  description?: string;

  @IsUUID()
  assetId!: string;

  /** Every how many days (1 to 366). */
  @IsInt()
  @Min(1)
  @Max(366)
  frequencyDays!: number;

  @IsDateString({ strict: true })
  startDate!: string;

  @IsUUID()
  assignedTechnicianId!: string;
}

export class UpdatePlanDto {
  @Transform(trim)
  @IsString()
  @Length(3, 150)
  name!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 2000)
  description?: string;

  @IsInt()
  @Min(1)
  @Max(366)
  frequencyDays!: number;

  @IsDateString({ strict: true })
  startDate!: string;

  @IsUUID()
  assignedTechnicianId!: string;

  @IsInt()
  @Min(1)
  version!: number;
}

export const EXECUTION_VIEW_STATUSES = [
  'PLANNED',
  'IN_PROGRESS',
  'DONE',
  'OVERDUE',
  'CANCELLED',
] as const;
export type ExecutionViewStatus = (typeof EXECUTION_VIEW_STATUSES)[number];

export class ListExecutionsQuery {
  /** Calendar range (YYYY-MM-DD); defaults to the next 30 days. */
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;

  @IsOptional()
  @IsUUID()
  planId?: string;

  @IsOptional()
  @IsIn(EXECUTION_VIEW_STATUSES)
  status?: ExecutionViewStatus;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  mine?: boolean;
}

export class UpdateExecutionDto {
  @IsIn(['IN_PROGRESS', 'DONE', 'CANCELLED'])
  status!: 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 2000)
  notes?: string;

  @IsInt()
  @Min(1)
  version!: number;
}

export { ListQuery as ListPlansQuery };
