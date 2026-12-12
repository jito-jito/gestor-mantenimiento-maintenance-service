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
  ApproveTicketDto,
  AssignTicketDto,
  CreateTicketDto,
  ListTicketsQuery,
  SubmitTicketDto,
  UpdateTicketDto,
  VersionDto,
} from './tickets.dto.js';
import { TicketsService } from './tickets.service.js';

/**
 * RF-02 (section 4.3): ADMIN creates, edits, assigns, approves and cancels; TECHNICIAN creates,
 * starts and submits the ones assigned to them and sees those assigned or reported by them;
 * AUDITOR reads.
 */
@Controller('v1/tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get()
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  list(@Query() query: ListTicketsQuery, @CurrentActor() actor: Actor) {
    return this.tickets.list(query, actor);
  }

  @Get(':id')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.tickets.get(id, actor);
  }

  @Get(':id/history')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  history(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.tickets.history(id, actor);
  }

  @Post()
  @Roles('ADMIN', 'TECHNICIAN')
  create(
    @Body() dto: CreateTicketDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.tickets.create(dto, actor, requestId);
  }

  @Put(':id')
  @Roles('ADMIN')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTicketDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.tickets.update(id, dto, actor, requestId);
  }

  @Post(':id/assign')
  @Roles('ADMIN')
  @HttpCode(200)
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignTicketDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.tickets.assign(id, dto, actor, requestId);
  }

  @Post(':id/start')
  @Roles('TECHNICIAN')
  @HttpCode(200)
  start(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VersionDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.tickets.start(id, dto, actor, requestId);
  }

  @Post(':id/submit')
  @Roles('TECHNICIAN')
  @HttpCode(200)
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SubmitTicketDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.tickets.submit(id, dto, actor, requestId);
  }

  @Post(':id/approve')
  @Roles('ADMIN')
  @HttpCode(200)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveTicketDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.tickets.approve(id, dto, actor, requestId);
  }

  @Post(':id/notifications/resend')
  @Roles('ADMIN')
  @HttpCode(202)
  resend(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.tickets.resendNotices(id, actor);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @HttpCode(204)
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.tickets.cancel(id, dto.reason, actor, requestId);
  }
}
