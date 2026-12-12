import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Min,
} from 'class-validator';
import { ListQuery, trim } from '../common/dto.js';
import {
  ticketPriority,
  ticketStatus,
  type TicketPriority,
  type TicketStatus,
} from '../db/schema.js';

export class CreateTicketDto {
  @Transform(trim)
  @IsString()
  @Length(3, 150)
  title!: string;

  @Transform(trim)
  @IsString()
  @Length(3, 4000)
  description!: string;

  @IsIn(ticketPriority.enumValues)
  priority!: TicketPriority;

  @IsUUID()
  assetId!: string;
}

export class UpdateTicketDto {
  @Transform(trim)
  @IsString()
  @Length(3, 150)
  title!: string;

  @Transform(trim)
  @IsString()
  @Length(3, 4000)
  description!: string;

  @IsIn(ticketPriority.enumValues)
  priority!: TicketPriority;

  @IsInt()
  @Min(1)
  version!: number;
}

export class VersionDto {
  @IsInt()
  @Min(1)
  version!: number;
}

export class AssignTicketDto extends VersionDto {
  @IsUUID()
  technicianId!: string;
}

export class SubmitTicketDto extends VersionDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 2000)
  note?: string;
}

export class ApproveTicketDto extends VersionDto {
  @IsIn(['APPROVE', 'REJECT'])
  decision!: 'APPROVE' | 'REJECT';

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 1000)
  reason?: string;
}

export class ListTicketsQuery extends ListQuery {
  @IsOptional()
  @IsIn(ticketStatus.enumValues)
  status?: TicketStatus;

  @IsOptional()
  @IsIn(ticketPriority.enumValues)
  priority?: TicketPriority;

  @IsOptional()
  @IsUUID()
  assetId?: string;

  /** Only the caller's work: assigned to them (technician view "Mis tareas"). */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  mine?: boolean;
}
