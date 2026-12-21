import { GetUser } from '../auth/decorators/get-user.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { parseExpectedVersion } from '../common/utils/version.util';
import { CreateMaterialDto } from './dto/create-material.dto';
import { FindMaterialsDto } from './dto/find-materials.dto';
import { UpdateMaterialDto } from './dto/update-material.dto';
import { MaterialsService } from './materials.service';

@Controller('materials')
@Auth()
@ApiTags('Materials')
@ApiBearerAuth()
export class MaterialsController {
  constructor(private readonly materialsService: MaterialsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a purchase document' })
  create(@Body() createMaterialDto: CreateMaterialDto) {
    return this.materialsService.create(createMaterialDto);
  }

  @Get()
  @ApiOperation({ summary: 'List purchase documents' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiQuery({ name: 'projectId', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  findAll(@Query() query: FindMaterialsDto) {
    return this.materialsService.findAll(query);
  }

  @Get('project/:projectId')
  @ApiOperation({ summary: 'List materials allocated to a project' })
  findByProject(@Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.materialsService.findByProject(projectId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a purchase document' })
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.materialsService.findOne(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a purchase document' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateMaterialDto: UpdateMaterialDto,
  ) {
    return this.materialsService.update(id, updateMaterialDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a purchase document' })
  @ApiQuery({ name: 'expected_version', type: Number })
  remove(
    @GetUser('id') actor: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('expected_version') version: unknown,
  ) {
    return this.materialsService.remove(
      id,
      parseExpectedVersion(version),
      actor,
    );
  }
}
