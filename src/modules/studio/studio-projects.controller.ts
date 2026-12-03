import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { diskStorage } from 'multer';
import { tmpdir } from 'node:os';
import { CurrentUser, Roles } from '../../common/decorators/auth.decorators.js';
import { PaginationQuery } from '../../common/dto/pagination.js';
import type { User } from '../../generated/prisma/client.js';
import { CreateProjectDto, ProjectCaptionDto, ProjectPlanDto, UpdateProjectDto } from './dto/project.dto.js';
import { MotionOptionsDto, PickVariantDto, PolishOptionsDto, RedoVariantDto } from './dto/video.dto.js';
import { StudioMotionService } from './studio-motion.service.js';
import { StudioProjectsService } from './studio-projects.service.js';
import { StudioVideoService, VIDEO_UPLOAD_MAX_BYTES, type UploadedVideo } from './studio-video.service.js';
import { PHOTO_MAX_BYTES, type UploadedPhoto } from './studio.service.js';

const AI_ERRORS = 'Costs 1 AI credit. Errors: AI_NOT_CONFIGURED (503), OUT_OF_CREDITS (402), AI_UNAVAILABLE (502), NOT_FOUND.';

/**
 * Mobile app, creators and businesses: My projects, Studio content made
 * without a campaign. Basic tools only (light Enhance, polish, moving ads,
 * AI plans and captions); AI clips and full Enhance stay campaign only.
 */
@ApiTags('Studio')
@Roles('CREATOR', 'BUSINESS')
@Controller('studio')
export class StudioProjectsController {
  constructor(
    private readonly projects: StudioProjectsService,
    private readonly videos: StudioVideoService,
    private readonly motion: StudioMotionService,
  ) {}

  @Get('projects')
  @ApiOperation({ summary: 'My projects, last changed first' })
  @ApiOkResponse({ schema: { type: 'object' } })
  list(@CurrentUser() user: User, @Query() query: PaginationQuery) {
    return this.projects.list(user, query);
  }

  @Post('projects')
  @ApiOperation({ summary: 'Start a project: photo or video, a title and what it is for' })
  @ApiOkResponse({ schema: { type: 'object' } })
  create(@CurrentUser() user: User, @Body() dto: CreateProjectDto) {
    return this.projects.create(user, dto);
  }

  @Get('projects/:id')
  @ApiOperation({ summary: 'One of my projects', description: 'Errors: NOT_FOUND.' })
  @ApiOkResponse({ schema: { type: 'object' } })
  get(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.get(user, id);
  }

  @Patch('projects/:id')
  @ApiOperation({
    summary: 'Change the details, or save the finished content and caption',
    description: 'contentUrl and originalUrl must be files made in Cebi for this project. Errors: VALIDATION_ERROR, NOT_FOUND.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  update(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProjectDto) {
    return this.projects.update(user, id, dto);
  }

  @Delete('projects/:id')
  @ApiOperation({ summary: 'Delete a project and its saved files', description: 'Errors: NOT_FOUND.' })
  @ApiOkResponse({ schema: { properties: { ok: { type: 'boolean' } } } })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.remove(user, id);
  }

  @Post('projects/:id/post')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Post the saved content on Cebi (Watch) with its caption',
    description: 'Cebi only, no other platforms. Posting twice keeps the first time. Errors: NOTHING_TO_POST (409), NOT_FOUND.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  post(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.post(user, id);
  }

  @Delete('projects/:id/post')
  @ApiOperation({ summary: 'Take it off Cebi (the project stays)', description: 'Errors: NOT_FOUND.' })
  @ApiOkResponse({ schema: { type: 'object' } })
  unpost(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.unpost(user, id);
  }

  @Post('projects/:id/photo')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: PHOTO_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Save my own photo for a project (no AI); returns its URL', description: 'Errors: UNSUPPORTED_FILE, NOT_FOUND.' })
  @ApiOkResponse({ schema: { properties: { url: { type: 'string' } } } })
  photo(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: UploadedPhoto) {
    return this.projects.uploadPhoto(user, id, file);
  }

  @Post('projects/:id/plan')
  @HttpCode(200)
  @ApiOperation({ summary: 'AI hooks, shot list, script and caption from what the project is for', description: AI_ERRORS })
  @ApiOkResponse({ schema: { type: 'object' } })
  plan(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProjectPlanDto) {
    return this.projects.plan(user, id, dto);
  }

  @Post('projects/:id/caption')
  @HttpCode(200)
  @ApiOperation({ summary: 'AI caption for the project (new or a rewrite)', description: AI_ERRORS })
  @ApiOkResponse({ schema: { type: 'object' } })
  caption(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProjectCaptionDto) {
    return this.projects.caption(user, id, dto);
  }

  @Post('projects/:id/videos/polish')
  @HttpCode(200)
  // Videos go to the API's temp folder (not memory) while ffmpeg works on them.
  @UseInterceptors(FileInterceptor('file', { storage: diskStorage({ destination: tmpdir() }), limits: { fileSize: VIDEO_UPLOAD_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        look: { type: 'string', enum: ['natural', 'bright', 'warm'] },
        fit: { type: 'string', enum: ['fill', 'blur'] },
        subtitles: { type: 'boolean' },
      },
    },
  })
  @ApiOperation({
    summary: 'Polish my own video for a project: 9:16, color and subtitles (1 credit). Runs as a job',
    description: 'Errors: UNSUPPORTED_FILE, VIDEO_TOO_LONG, PAYLOAD_TOO_LARGE, OUT_OF_CREDITS, NOT_FOUND.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  polish(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PolishOptionsDto, @UploadedFile() file?: UploadedVideo) {
    return this.videos.polish(user, { projectId: id }, dto, file);
  }

  @Post('projects/:id/videos/motion')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Moving ad from a project photo: 3 variations. Runs as a job',
    description: 'Costs 2 AI credits (redo is free). No end card call to action. Errors: MOTION_BUSY, OUT_OF_CREDITS, VALIDATION_ERROR, NOT_FOUND.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  startMotion(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MotionOptionsDto) {
    return this.motion.start(user, { projectId: id }, dto);
  }

  @Post('motion/:jobId/pick')
  @HttpCode(200)
  @ApiOperation({ summary: 'Keep one moving ad variation' })
  @ApiOkResponse({ schema: { type: 'object' } })
  pickMotion(@CurrentUser() user: User, @Param('jobId', ParseUUIDPipe) jobId: string, @Body() dto: PickVariantDto) {
    return this.motion.pick(user, jobId, dto.key);
  }

  @Post('motion/:jobId/redo')
  @HttpCode(200)
  @ApiOperation({ summary: 'Make one variation again, with new words if given' })
  @ApiOkResponse({ schema: { type: 'object' } })
  redoMotion(@CurrentUser() user: User, @Param('jobId', ParseUUIDPipe) jobId: string, @Body() dto: RedoVariantDto) {
    return this.motion.redo(user, jobId, dto);
  }

  @Get('jobs/:id')
  @ApiOperation({ summary: 'One of my video jobs: QUEUED, RUNNING, DONE (with outputUrl) or FAILED (with error)' })
  @ApiOkResponse({ schema: { type: 'object' } })
  job(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.videos.job(user, id);
  }
}
