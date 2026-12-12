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
import {
  type Actor,
  CurrentActor,
  RequestId,
  Roles,
} from '../common/request-context.js';
import {
  CreatePlanDto,
  ListExecutionsQuery,
  UpdateExecutionDto,
  UpdatePlanDto,
} from './preventive.dto.js';
import { PreventiveService } from './preventive.service.js';

/**
 * RF-07 (section 4.3): ADMIN schedules and changes plans; TECHNICIAN sees and runs the
 * executions assigned to them; AUDITOR reads.
 */
@Controller('v1')
export class PreventiveController {
  constructor(private readonly preventive: PreventiveService) {}

  @Get('preventive-plans')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  listPlans(@Query() query: ListQuery) {
    return this.preventive.listPlans(query);
  }

  @Get('preventive-plans/:id')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  getPlan(@Param('id', ParseUUIDPipe) id: string) {
    return this.preventive.getPlan(id);
  }

  @Post('preventive-plans')
  @Roles('ADMIN')
  createPlan(
    @Body() dto: CreatePlanDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.preventive.createPlan(dto, actor, requestId);
  }

  @Put('preventive-plans/:id')
  @Roles('ADMIN')
  updatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlanDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.preventive.updatePlan(id, dto, actor, requestId);
  }

  @Delete('preventive-plans/:id')
  @Roles('ADMIN')
  @HttpCode(204)
  async deactivatePlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.preventive.deactivatePlan(id, dto.reason, actor, requestId);
  }

  /** Calendar by date range (default: the next 30 days). */
  @Get('preventive-executions')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  listExecutions(
    @Query() query: ListExecutionsQuery,
    @CurrentActor() actor: Actor,
  ) {
    return this.preventive.listExecutions(query, actor);
  }

  @Get('preventive-executions/:id')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  getExecution(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.preventive.getExecution(id, actor);
  }

  @Put('preventive-executions/:id')
  @Roles('ADMIN', 'TECHNICIAN')
  updateExecution(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExecutionDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.preventive.updateExecution(id, dto, actor, requestId);
  }
}
