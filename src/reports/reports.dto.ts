import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { trim } from '../common/dto.js';
import {
  reportType,
  ticketPriority,
  type ReportType,
  type TicketPriority,
} from '../db/schema.js';

export class ReportParams {
  /** Range in YYYY-MM-DD (Chile time). Without it, the last 30 days. */
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;

  @IsOptional()
  @IsIn(ticketPriority.enumValues)
  priority?: TicketPriority;

  /** FAILURES_BY_ASSET: how many assets to show. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  top?: number;
}

export class CreateReportDto {
  @Transform(trim)
  @IsString()
  @Length(3, 150)
  name!: string;

  @IsIn(reportType.enumValues)
  type!: ReportType;

  @ValidateNested()
  @Type(() => ReportParams)
  params: ReportParams = {};
}

export class UpdateReportDto extends CreateReportDto {
  @IsInt()
  @Min(1)
  version!: number;
}

export class RangeQuery {
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;
}
