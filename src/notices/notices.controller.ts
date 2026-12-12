import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { Roles } from '../common/request-context.js';
import { noticeStatus, type NoticeRequestRow } from '../db/schema.js';
import { NoticeOutboxService } from './notice-outbox.service.js';

class ListNoticeRequestsQuery {
  @IsOptional()
  @IsIn(noticeStatus.enumValues)
  status?: NoticeRequestRow['status'];

  @IsOptional()
  @IsUUID()
  referenceId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

/** Notice requests that have not reached Notification Service yet, for the admin (Avisos). */
@Controller('v1/notice-requests')
export class NoticesController {
  constructor(private readonly outbox: NoticeOutboxService) {}

  @Get()
  @Roles('ADMIN')
  list(@Query() query: ListNoticeRequestsQuery) {
    return this.outbox.list(query);
  }

  @Post(':id/retry')
  @Roles('ADMIN')
  @HttpCode(202)
  async retry(@Param('id', ParseUUIDPipe) id: string) {
    return { requeued: await this.outbox.retry({ id }) };
  }
}
