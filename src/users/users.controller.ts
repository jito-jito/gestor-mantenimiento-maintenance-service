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
import { CreateUserDto, ListUsersQuery, UpdateUserDto } from './users.dto.js';
import { UsersService } from './users.service.js';

/** RF-06. Registering, editing and deactivating users is ADMIN only (section 4.3). */
@Controller('v1/users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** The caller as a domain user (registered on first use). */
  @Get('me')
  @Roles('ADMIN', 'TECHNICIAN', 'AUDITOR')
  me(@CurrentActor() actor: Actor) {
    return this.users.current(actor);
  }

  @Get()
  @Roles('ADMIN', 'AUDITOR')
  list(@Query() query: ListUsersQuery) {
    return this.users.list(query);
  }

  @Get(':id')
  @Roles('ADMIN', 'AUDITOR')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  @Post()
  @Roles('ADMIN')
  create(
    @Body() dto: CreateUserDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.users.create(dto, actor, requestId);
  }

  @Put(':id')
  @Roles('ADMIN')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ) {
    return this.users.update(id, dto, actor, requestId);
  }

  @Delete(':id')
  @Roles('ADMIN')
  @HttpCode(204)
  async deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @CurrentActor() actor: Actor,
    @RequestId() requestId: string,
  ): Promise<void> {
    await this.users.deactivate(id, dto.reason, actor, requestId);
  }
}
