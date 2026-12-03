import { BadRequestException, HttpStatus, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PaginationQuery } from '../../common/dto/pagination.js';
import { Paginated } from '../../common/dto/pagination.js';
import { apiError } from '../../common/errors.js';
import type { User } from '../../generated/prisma/client.js';
import { AiClient } from '../../integrations/openai/ai-client.js';
import { FileStorage } from '../../integrations/supabase/file-storage.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BUSINESS_CATEGORIES } from '../onboarding/onboarding.options.js';
import { AiCredits } from '../plans/ai-credits.service.js';
import type { CreateProjectDto, ProjectCaptionDto, ProjectPlanDto, UpdateProjectDto } from './dto/project.dto.js';
import { findMyProject, isProjectFile } from './studio-pieces.js';
import { cleanPlan, PLAN_SCHEMA, tidy } from './studio-plan.js';
import { PROJECT_PLAN_SYSTEM, projectCaptionPrompt, projectPlanPrompt, type ProjectPlanContext } from './studio-project-plan.js';
import { PHOTO_TYPES, type UploadedPhoto } from './studio.service.js';

const PLATFORM_NAMES: Record<string, string> = { TIKTOK: 'TikTok', INSTAGRAM: 'Instagram', YOUTUBE: 'YouTube', FACEBOOK: 'Facebook' };

/**
 * My projects: Studio content made without a campaign (cebi-studio skill,
 * decision 11). Basic tools only (light fixes, polish, moving ads, AI plans
 * and captions); every AI use costs credits.
 */
@Injectable()
export class StudioProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiClient,
    private readonly credits: AiCredits,
    private readonly storage: FileStorage,
  ) {}

  async list(owner: User, query: PaginationQuery) {
    const where = { ownerId: owner.id };
    const [items, total] = await Promise.all([
      this.prisma.studioProject.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: query.skip, take: query.pageSize }),
      this.prisma.studioProject.count({ where }),
    ]);
    return new Paginated(items, total, query.page, query.pageSize);
  }

  create(owner: User, dto: CreateProjectDto) {
    return this.prisma.studioProject.create({
      data: { ownerId: owner.id, format: dto.format, platforms: dto.platforms ?? [], title: dto.title.trim(), about: dto.about.trim() },
    });
  }

  get(owner: User, id: string) {
    return findMyProject(this.prisma, owner, id);
  }

  /** Edits details, or saves the finished content. Files must be ones made in Cebi for this project. */
  async update(owner: User, id: string, dto: UpdateProjectDto) {
    const project = await findMyProject(this.prisma, owner, id);
    for (const url of [dto.contentUrl, dto.originalUrl]) {
      if (url && (!this.storage.isOurs(url) || !isProjectFile(url, owner, id))) {
        throw new BadRequestException(['Files must be ones you added or made in Cebi for this project']);
      }
    }
    const saving = dto.contentUrl !== undefined;
    return this.prisma.studioProject.update({
      where: { id: project.id },
      data: {
        ...(dto.title !== undefined && { title: dto.title.trim() }),
        ...(dto.about !== undefined && { about: dto.about.trim() }),
        ...(dto.platforms !== undefined && { platforms: dto.platforms }),
        ...(dto.caption !== undefined && { caption: dto.caption.trim() || null }),
        // A new save replaces the old one, original and label included.
        ...(saving && { contentUrl: dto.contentUrl, originalUrl: dto.originalUrl ?? null, aiEnhanced: !!dto.originalUrl }),
      },
    });
  }

  async remove(owner: User, id: string) {
    const project = await findMyProject(this.prisma, owner, id);
    await this.prisma.studioProject.delete({ where: { id: project.id } });
    await this.storage.removeByUrl([project.contentUrl, project.originalUrl].filter((u): u is string => !!u));
    return { ok: true };
  }

  /**
   * Posts the saved content on Cebi (Watch), with its caption. Projects go out
   * on Cebi only; nobody reviews them, so the owner can take it down anytime.
   */
  async post(owner: User, id: string) {
    const project = await findMyProject(this.prisma, owner, id);
    if (!project.contentUrl) throw apiError(HttpStatus.CONFLICT, 'NOTHING_TO_POST', 'Save your photo or video first.');
    if (project.postedAt) return project;
    return this.prisma.studioProject.update({ where: { id: project.id }, data: { postedAt: new Date() } });
  }

  /** Takes it off Cebi. The project and its file stay. */
  async unpost(owner: User, id: string) {
    const project = await findMyProject(this.prisma, owner, id);
    return this.prisma.studioProject.update({ where: { id: project.id }, data: { postedAt: null } });
  }

  /** Saves my own photo for the project (no AI). */
  async uploadPhoto(owner: User, id: string, file?: UploadedPhoto) {
    if (!file) throw new BadRequestException(['file is required']);
    const ext = PHOTO_TYPES[file.mimetype];
    if (!ext) throw apiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'UNSUPPORTED_FILE', 'Use a JPEG, PNG or WebP photo.');
    await findMyProject(this.prisma, owner, id);
    const url = await this.storage.upload(`projects/${id}/${Date.now()}.${ext}`, file.buffer, file.mimetype);
    return { url };
  }

  /** Hooks, shots, script and a caption, from the owner's own description. 1 credit. */
  async plan(owner: User, id: string, dto: ProjectPlanDto) {
    this.requireAi();
    const context = await this.context(owner, id, dto.tone);
    const raw = await this.credits.run(owner.id, 'PLAN', {}, () =>
      this.ai.json({ name: 'studio_plan', system: PROJECT_PLAN_SYSTEM, user: projectPlanPrompt(context), schema: PLAN_SCHEMA, maxOutputTokens: 1500 }),
    );
    const plan = cleanPlan(raw);
    if (!plan) throw apiError(HttpStatus.BAD_GATEWAY, 'AI_UNAVAILABLE', "AI couldn't plan this right now. Try again.");
    return { ...plan, checks: [], tagBusiness: null };
  }

  /** A new caption, or a rewrite of the current one. 1 credit. */
  async caption(owner: User, id: string, dto: ProjectCaptionDto) {
    this.requireAi();
    const context = await this.context(owner, id, dto.tone);
    const raw = await this.credits.run(owner.id, 'CAPTION', {}, () =>
      this.ai.json({
        name: 'caption',
        system: PROJECT_PLAN_SYSTEM,
        user: projectCaptionPrompt(context, dto.current?.trim() || undefined),
        schema: { type: 'object', properties: { caption: { type: 'string' } }, required: ['caption'], additionalProperties: false },
        maxOutputTokens: 500,
      }),
    );
    const parsed = z.object({ caption: z.string() }).safeParse(raw);
    if (!parsed.success || !parsed.data.caption.trim()) {
      throw apiError(HttpStatus.BAD_GATEWAY, 'AI_UNAVAILABLE', "AI couldn't write a caption right now. Try again.");
    }
    return { caption: tidy(parsed.data.caption).slice(0, 1500), checks: [] };
  }

  private requireAi() {
    if (!this.ai.enabled) throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'AI_NOT_CONFIGURED', 'AI features are not set up yet.');
  }

  /** What the AI may use: the project, the business's name, category and city, or the creator's city and interests. */
  private async context(owner: User, id: string, tone: ProjectPlanContext['tone'] = 'Natural'): Promise<ProjectPlanContext> {
    const project = await findMyProject(this.prisma, owner, id);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: owner.id }, include: { creatorProfile: true, businessProfile: true } });
    const business = user.role === 'BUSINESS';
    return {
      owner: business ? 'business' : 'creator',
      businessName: business ? user.name : null,
      businessCategory: business ? (BUSINESS_CATEGORIES.find((c) => c.id === user.businessProfile?.category)?.name ?? null) : null,
      city: user.businessProfile?.city ?? user.creatorProfile?.city ?? null,
      title: project.title,
      about: project.about,
      format: project.format === 'VIDEO' ? 'VIDEO' : 'PHOTO',
      platforms: project.platforms.map((p) => PLATFORM_NAMES[p]),
      interests: user.creatorProfile?.niches ?? [],
      tone,
    };
  }
}
