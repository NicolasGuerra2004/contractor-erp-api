import { GetUser } from '../auth/decorators/get-user.decorator';
import { FileInterceptor } from '@nestjs/platform-express';
import { CommercialService } from './commercial.service';
import { CommercialDecisionDto } from './dto/commercial-decision.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { parseExpectedVersion } from '../common/utils/version.util';
import { CreateProjectDto } from './dto/create-project.dto';
import { FindProjectsDto } from './dto/find-projects.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { ProjectStatus } from './enums/projects-status.enum';
import { ProjectsService } from './projects.service';

@Controller('projects')
@Auth()
@ApiTags('Projects')
@ApiBearerAuth()
export class ProjectsController {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly commercial: CommercialService,
  ) {}

  @Get(':id/commercial-decisions')
  commercialHistory(@Param('id', ParseUUIDPipe) id: string) {
    return this.commercial.history(id);
  }

  @Post(':id/commercial-decisions')
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        fields: 7,
        fieldSize: 4096,
      },
    }),
  )
  decide(
    @GetUser('id') actor: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommercialDecisionDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.commercial.decide(id, dto, actor, file);
  }

  @Post()
  @ApiOperation({ summary: 'Create a project' })
  create(
    @Body() createProjectDto: CreateProjectDto,
    @GetUser('id') actor: string,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.projectsService.create(createProjectDto, { actor, key });
  }

  @Get()
  @ApiOperation({ summary: 'List projects' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ProjectStatus })
  findAll(@Query() query: FindProjectsDto) {
    return this.projectsService.findAll(query);
  }

  @Get('contacts/:clientId')
  contacts(@Param('clientId', ParseUUIDPipe) clientId: string) {
    return this.projectsService.contacts(clientId);
  }

  @Get(':term')
  @ApiOperation({ summary: 'Get a project by identifier or sheet number' })
  findOne(@Param('term') term: string) {
    return this.projectsService.findOne(term);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a project' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateProjectDto: UpdateProjectDto,
  ) {
    return this.projectsService.update(id, updateProjectDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a project' })
  @ApiQuery({ name: 'expected_version', type: Number })
  remove(
    @GetUser('id') actor: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('expected_version') version: unknown,
  ) {
    return this.projectsService.remove(
      id,
      parseExpectedVersion(version),
      actor,
    );
  }
}
