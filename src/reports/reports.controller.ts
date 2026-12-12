import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ListQuery, ReasonDto } from '../common/dto.js';
import { type Actor, CurrentActor, Roles } from '../common/request-context.js';
import { CreateReportDto, RangeQuery, UpdateReportDto } from './reports.dto.js';
import { ReportsService } from './reports.service.js';

/** RF-04 (section 4.3): ADMIN and AUDITOR read and create; the auditor edits only their own. */
@Controller('v1/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('summary')
  @Roles('ADMIN', 'AUDITOR')
  summary(@Query() query: RangeQuery) {
    return this.reports.summary(query);
  }

  @Get()
  @Roles('ADMIN', 'AUDITOR')
  list(@Query() query: ListQuery) {
    return this.reports.list(query);
  }

  @Get(':id')
  @Roles('ADMIN', 'AUDITOR')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.reports.get(id);
  }

  @Get(':id/results')
  @Roles('ADMIN', 'AUDITOR')
  results(@Param('id', ParseUUIDPipe) id: string) {
    return this.reports.results(id);
  }

  @Post()
  @Roles('ADMIN', 'AUDITOR')
  create(@Body() dto: CreateReportDto, @CurrentActor() actor: Actor) {
    return this.reports.create(dto, actor);
  }

  @Put(':id')
  @Roles('ADMIN', 'AUDITOR')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReportDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.reports.update(id, dto, actor);
  }

  @Delete(':id')
  @Roles('ADMIN', 'AUDITOR')
  @HttpCode(204)
  async deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    await this.reports.deactivate(id, dto.reason, actor);
  }
}
