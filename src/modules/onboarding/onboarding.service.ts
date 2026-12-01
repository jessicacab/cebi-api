import { BadRequestException, HttpStatus, Injectable } from '@nestjs/common';
import { apiError } from '../../common/errors.js';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { freeHandleFrom, handleBaseFrom, handleProblem, isHandleFree, normalizeHandle } from '../users/creator-handles.js';
import { UsersService, type Account } from '../users/users.service.js';
import type { CompleteOnboardingDto } from './dto/onboarding.dto.js';
import { DEFAULT_CITY } from './onboarding.options.js';

/** Fields each account type needs, as validation messages. */
const missingFields = (dto: CompleteOnboardingDto): string[] => {
  if (dto.role === 'CREATOR') {
    const problems = !dto.platforms?.length ? ['platforms must have at least one item'] : [];
    if (dto.category) problems.push('category is only for businesses');
    return problems;
  }
  const problems = !dto.category ? ['category is required for businesses'] : [];
  if (dto.handle || dto.platforms?.length || dto.niches?.length) {
    problems.push('handle, platforms and niches are only for creators');
  }
  return problems;
};

/** Finishes sign-up: saves the account type, name and creator or business profile. */
@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  /**
   * Whether a creator can use a handle: its shape, reserved names and who has
   * it. When it can't be used, a free one close to it.
   */
  async checkHandle(user: User, raw: string) {
    const handle = normalizeHandle(raw);
    const problem = handleProblem(handle);
    if (!problem && (await isHandleFree(this.prisma, handle, user.id))) return { handle, available: true, reason: null, suggestion: null };
    const base = problem ? handleBaseFrom(handle) : handle;
    return {
      handle,
      available: false,
      reason: problem ?? 'That handle is already on Cebi',
      suggestion: await freeHandleFrom(this.prisma, base === 'creator' ? handleBaseFrom(user.name) : base, user.id),
    };
  }

  async complete(user: User, dto: CompleteOnboardingDto): Promise<Account> {
    if (user.onboardedAt) {
      throw apiError(HttpStatus.CONFLICT, 'ALREADY_ONBOARDED', 'Sign-up is already finished.');
    }
    if (user.role === 'ADMIN') {
      throw apiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Admins do not go through sign-up.');
    }
    if (user.role && user.role !== dto.role) {
      throw apiError(HttpStatus.CONFLICT, 'ROLE_ALREADY_SET', 'Account type is already set.');
    }
    const problems = missingFields(dto);
    if (problems.length) throw new BadRequestException(problems);
    const reason = dto.handle ? handleProblem(dto.handle) : null;
    if (reason) throw apiError(HttpStatus.BAD_REQUEST, 'INVALID_HANDLE', `${reason}.`);
    if (dto.handle && !(await isHandleFree(this.prisma, dto.handle, user.id))) {
      throw apiError(HttpStatus.CONFLICT, 'HANDLE_TAKEN', 'That handle is already on Cebi.');
    }
    // Creators who skip the handle get one made from their name.
    const handle = dto.role === 'CREATOR' ? (dto.handle ?? (await freeHandleFrom(this.prisma, handleBaseFrom(dto.name)))) : undefined;

    const saveProfile =
      dto.role === 'CREATOR'
        ? this.prisma.creatorProfile.create({
            data: {
              userId: user.id,
              handle,
              city: dto.city,
              platforms: dto.platforms ?? [],
              niches: dto.niches ?? [],
            },
          })
        : this.prisma.businessProfile.create({
            data: { userId: user.id, city: dto.city ?? DEFAULT_CITY, category: dto.category! },
          });

    try {
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: user.id },
          data: { name: dto.name, role: dto.role, onboardedAt: new Date() },
        }),
        saveProfile,
      ]);
    } catch (e) {
      // Someone took the handle between the check and the save.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw apiError(HttpStatus.CONFLICT, 'HANDLE_TAKEN', 'That handle is already on Cebi.');
      }
      throw e;
    }
    return this.users.getAccount(user.id);
  }
}
