import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { achievements } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AchievementHandler,
  EvaluationResult,
  ProgressResult,
  ValidationResult,
} from './handler.interface';
import { HandlerRegistry } from './handler.registry';
import { computeStreakFromDates } from './streak-periods';

interface StreakCriteria {
  event: string;
  operator: 'streak';
  target: number;
  streak_unit: 'day' | 'week' | 'month';
  grace_period?: number;
}

@Injectable()
export class StreakHandler implements AchievementHandler, OnModuleInit {
  private readonly logger = new Logger(StreakHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: HandlerRegistry,
  ) {}

  onModuleInit() {
    this.registry.register('STREAK', this);
    this.logger.log('StreakHandler registered');
  }

  validateCriteria(criteria: unknown): ValidationResult {
    const errors: string[] = [];

    if (!criteria || typeof criteria !== 'object') {
      return { valid: false, errors: ['criteria must be an object'] };
    }

    const c = criteria as Record<string, unknown>;

    if (typeof c.event !== 'string' || !c.event) {
      errors.push('event must be a non-empty string');
    }

    if (
      typeof c.target !== 'number' ||
      !Number.isFinite(c.target) ||
      c.target < 1
    ) {
      errors.push('target must be a positive finite number');
    }

    if (!['day', 'week', 'month'].includes(c.streak_unit as string)) {
      errors.push('streak_unit must be one of: day, week, month');
    }

    if (c.grace_period !== undefined) {
      if (typeof c.grace_period !== 'number' || c.grace_period < 0) {
        errors.push('grace_period must be a non-negative number when provided');
      }
    }

    return {
      valid: errors.length === 0,
      errors: errors.length > 0 ? errors : undefined,
    };
  }

  async evaluate(
    userId: string,
    achievement: achievements,
    _event: { eventType: string; payload: Record<string, unknown> },
  ): Promise<EvaluationResult> {
    const criteria = achievement.criteria as unknown as StreakCriteria;
    const currentStreak = await this.computeCurrentStreak(userId, criteria);
    const matched = currentStreak >= criteria.target;

    return {
      matched,
      currentProgress: currentStreak,
      targetProgress: criteria.target,
    };
  }

  async calculateProgress(
    userId: string,
    achievement: achievements,
  ): Promise<ProgressResult> {
    const criteria = achievement.criteria as unknown as StreakCriteria;
    const current = await this.computeCurrentStreak(userId, criteria);
    const target = criteria.target;
    const percentage = Math.min(100, Math.round((current / target) * 100));

    return { current, target, percentage };
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Compute the current consecutive streak (in streak_unit windows) for the
   * given user and event type. See computeStreakFromDates for the rules.
   */
  private async computeCurrentStreak(
    userId: string,
    criteria: StreakCriteria,
  ): Promise<number> {
    const events = await this.prisma.achievement_event_log.findMany({
      where: {
        user_id: userId,
        event_type: criteria.event,
      },
      select: { created_at: true },
      orderBy: { created_at: 'desc' },
    });

    return computeStreakFromDates(
      events.map((e) => e.created_at),
      criteria.streak_unit,
      criteria.grace_period ?? 0,
    );
  }
}
