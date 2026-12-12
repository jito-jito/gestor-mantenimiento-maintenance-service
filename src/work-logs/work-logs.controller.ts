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
import { ReasonDto } from '../common/dto.js';
import {
  type Actor,
  CurrentActor,
  RequestId,
  Roles,
} from '../common/request-context.js';
import {
  CreateWorkLogDto,
  ListWorkLogsQuery,
  UpdateWorkLogDto,
} from './work-logs.dto.js';
import { WorkLogsService } from './work-logs.service.js';

/** RF-03 (section 4.3): ADMIN and TECHNICIAN (on their assignments) write; AUDITOR reads. */
@Controller('v1/work-logs')
export class WorkLogsController {
  constructor(private readonly logs: WorkLogsService) {}

  @Get()
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  list(@Query() query: ListWorkLogsQuery, @CurrentActor() actor: Actor) {
    return this.logs.list(query, actor);
  }

  @Get(':id')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.logs.get(id, actor);
  }

  @Get(':id/revisions')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  revisions(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.logs.revisions(id, actor);
  }

  @Post()
  @Roles('ADMIN', 'TECHNICIAN')
  create(
    @Body() dto: CreateWorkLogDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.logs.create(dto, actor, requestId);
  }

  @Put(':id')
  @Roles('ADMIN', 'TECHNICIAN')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateWorkLogDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.logs.update(id, dto, actor, requestId);
  }

  @Delete(':id')
  @Roles('ADMIN', 'TECHNICIAN')
  @HttpCode(204)
  async deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.logs.deactivate(id, dto.reason, actor, requestId);
  }
}
