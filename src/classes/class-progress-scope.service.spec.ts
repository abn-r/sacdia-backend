import { Test } from '@nestjs/testing';
import { ErrorCode } from '../common/errors/error-codes';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import { PrismaService } from '../prisma/prisma.service';
import { ClassProgressScopeService } from './class-progress-scope.service';
import { ClassRequirementEligibilityService } from './class-requirement-eligibility.service';

describe('ClassProgressScopeService', () => {
  let service: ClassProgressScopeService;

  const mockPrisma = {
    club_sections: {
      findUnique: jest.fn(),
    },
    classes: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    class_counselor_assignments: {
      findMany: jest.fn(),
    },
    club_role_assignments: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    ecclesiastical_years: {
      findFirst: jest.fn(),
    },
    enrollments: {
      findMany: jest.fn(),
    },
    class_section_progress: {
      groupBy: jest.fn(),
    },
    class_sections: {
      count: jest.fn(),
    },
  };

  const mockAuthorizationContext = {
    hasAnyGlobalRole: jest.fn(),
    canManageClub: jest.fn(),
  };
  const mockCoordinationService = {
    getEffectiveCoordinatorSectionIds: jest.fn(),
  };
  const mockEligibility = {
    calculateForEnrollments: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockPrisma.club_sections.findUnique.mockResolvedValue({
      club_section_id: 10,
      club_type_id: 2,
      main_club_id: 99,
      active: true,
    });
    mockPrisma.ecclesiastical_years.findFirst.mockResolvedValue({
      year_id: 2026,
    });
    mockAuthorizationContext.hasAnyGlobalRole.mockResolvedValue(false);
    mockAuthorizationContext.canManageClub.mockResolvedValue(true);
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [],
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        ClassProgressScopeService,
        { provide: PrismaService, useValue: mockPrisma },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContext,
        },
        {
          provide: CoordinationService,
          useValue: mockCoordinationService,
        },
        {
          provide: ClassRequirementEligibilityService,
          useValue: mockEligibility,
        },
      ],
    }).compile();

    service = moduleRef.get(ClassProgressScopeService);
  });

  it('returns section-wide classes for global or section-wide actors', async () => {
    mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
      (_userId: string, roles: string[]) =>
        Promise.resolve(roles.includes('admin')),
    );
    mockPrisma.classes.findMany.mockResolvedValue([
      { class_id: 1, name: 'Lección 1', club_type_id: 2, active: true },
      { class_id: 2, name: 'Lección 2', club_type_id: 2, active: true },
    ]);
    mockPrisma.enrollments.findMany.mockResolvedValue([
      { enrollment_id: 11, class_id: 1 },
      { enrollment_id: 12, class_id: 1 },
      { enrollment_id: 13, class_id: 1 },
    ]);
    mockEligibility.calculateForEnrollments.mockResolvedValue(
      new Map([
        [
          11,
          {
            overall_progress: 50,
            status_counts: {
              validated: 2,
              submitted: 1,
              rejected: 0,
              pending: 1,
            },
          },
        ],
        [
          12,
          {
            overall_progress: 25,
            status_counts: {
              validated: 1,
              submitted: 0,
              rejected: 1,
              pending: 2,
            },
          },
        ],
        [
          13,
          {
            overall_progress: 0,
            status_counts: {
              validated: 0,
              submitted: 0,
              rejected: 0,
              pending: 4,
            },
          },
        ],
      ]),
    );
    // Counselor-only users have no club_roles:read: names come from users.
    mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([
      {
        class_id: 1,
        user_id: 'c-1',
        responsibility_type: 'primary',
        users: {
          name: 'Ana',
          paternal_last_name: 'López',
          maternal_last_name: null,
        },
      },
      {
        class_id: 1,
        user_id: 'a-1',
        responsibility_type: 'assistant',
        users: {
          name: 'Luis',
          paternal_last_name: 'Paz',
          maternal_last_name: 'Ruiz',
        },
      },
    ]);

    await expect(
      service.getProgressScope({
        actorUserId: 'actor-1',
        clubId: 99,
        sectionId: 10,
      }),
    ).resolves.toEqual({
      club_section_id: 10,
      club_type_id: 2,
      ecclesiastical_year_id: 2026,
      access_level: 'section',
      classes: [
        {
          class_id: 1,
          name: 'Lección 1',
          club_type_id: 2,
          access_level: 'section',
          members_count: 3,
          avg_progress: 25,
          status_counts: {
            validated: 3,
            submitted: 1,
            rejected: 1,
            pending: 7,
          },
          counselor: { user_id: 'c-1', name: 'Ana López' },
          assistant: { user_id: 'a-1', name: 'Luis Paz Ruiz' },
        },
        {
          class_id: 2,
          name: 'Lección 2',
          club_type_id: 2,
          access_level: 'section',
          members_count: 0,
          avg_progress: 0,
          status_counts: {
            validated: 0,
            submitted: 0,
            rejected: 0,
            pending: 0,
          },
          counselor: null,
          assistant: null,
        },
      ],
    });

    expect(mockPrisma.classes.findMany).toHaveBeenCalledWith({
      where: {
        active: true,
        club_type_id: 2,
      },
      select: {
        class_id: true,
        name: true,
        club_type_id: true,
      },
      orderBy: [{ display_order: 'asc' }, { class_id: 'asc' }],
    });
    // Batched: one enrollments query, one eligibility call, one counselors query.
    expect(mockPrisma.enrollments.findMany).toHaveBeenCalledTimes(1);
    expect(mockEligibility.calculateForEnrollments).toHaveBeenCalledTimes(1);
    expect(
      mockPrisma.class_counselor_assignments.findMany,
    ).toHaveBeenCalledTimes(1);
  });

  it('returns section-wide classes when the coordinator owns that section', async () => {
    mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
      (_userId: string, roles: string[]) =>
        Promise.resolve(roles.includes('coordinator')),
    );
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [10],
    );
    mockPrisma.classes.findMany.mockResolvedValue([
      { class_id: 1, name: 'Lección 1', club_type_id: 2, active: true },
    ]);
    mockPrisma.enrollments.findMany.mockResolvedValue([]);
    mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);
    mockEligibility.calculateForEnrollments.mockResolvedValue(new Map());

    await expect(
      service.getProgressScope({
        actorUserId: 'coordinator-1',
        clubId: 99,
        sectionId: 10,
      }),
    ).resolves.toMatchObject({
      access_level: 'section',
      club_section_id: 10,
    });

    expect(
      mockCoordinationService.getEffectiveCoordinatorSectionIds,
    ).toHaveBeenCalledWith('coordinator-1');
  });

  it('returns only assigned active classes when the actor does not hold section-wide access', async () => {
    mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([
      {
        class_id: 7,
        classes: {
          class_id: 7,
          name: 'Ruta 1',
          club_type_id: 2,
          active: true,
        },
      },
      {
        class_id: 7,
        classes: {
          class_id: 7,
          name: 'Ruta 1',
          club_type_id: 2,
          active: true,
        },
      },
      {
        class_id: 8,
        classes: {
          class_id: 8,
          name: 'Ruta 2',
          club_type_id: 2,
          active: false,
        },
      },
    ]);
    mockPrisma.enrollments.findMany.mockResolvedValue([]);
    mockEligibility.calculateForEnrollments.mockResolvedValue(new Map());

    await expect(
      service.getProgressScope({
        actorUserId: 'actor-2',
        clubId: 99,
        sectionId: 10,
        ecclesiasticalYearId: 2025,
      }),
    ).resolves.toEqual({
      club_section_id: 10,
      club_type_id: 2,
      ecclesiastical_year_id: 2025,
      access_level: 'assigned',
      classes: [
        {
          class_id: 7,
          name: 'Ruta 1',
          club_type_id: 2,
          access_level: 'assigned',
          members_count: 0,
          avg_progress: 0,
          status_counts: {
            validated: 0,
            submitted: 0,
            rejected: 0,
            pending: 0,
          },
          counselor: null,
          assistant: null,
        },
      ],
    });

    expect(
      mockPrisma.class_counselor_assignments.findMany,
    ).toHaveBeenNthCalledWith(1, {
      where: {
        user_id: 'actor-2',
        club_section_id: 10,
        ecclesiastical_year_id: 2025,
        active: true,
      },
      select: {
        class_id: true,
        classes: {
          select: {
            class_id: true,
            name: true,
            club_type_id: true,
            active: true,
            display_order: true,
          },
        },
      },
      orderBy: [{ created_at: 'asc' }, { class_id: 'asc' }],
    });
  });

  it('denies class member progress when the actor has no scope for that class', async () => {
    mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([
      {
        class_id: 7,
        classes: {
          class_id: 7,
          name: 'Ruta 1',
          club_type_id: 2,
          active: true,
        },
      },
    ]);

    await expect(
      service.getClassMembersProgress({
        actorUserId: 'actor-3',
        clubId: 99,
        sectionId: 10,
        classId: 8,
        ecclesiasticalYearId: 2026,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.GUARD_PERMISSION_DENIED,
    });

    expect(mockPrisma.enrollments.findMany).not.toHaveBeenCalled();
  });

  it('lists member progress summaries for an accessible class', async () => {
    mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([
      {
        class_id: 7,
        classes: {
          class_id: 7,
          name: 'Ruta 1',
          club_type_id: 2,
          active: true,
        },
      },
    ]);
    mockPrisma.enrollments.findMany.mockResolvedValue([
      {
        enrollment_id: 101,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        cross_type_enrollment: false,
        users: {
          user_id: 'user-1',
          name: 'Ana',
          paternal_last_name: 'López',
          maternal_last_name: 'García',
        },
      },
      {
        enrollment_id: 102,
        user_id: 'user-2',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'VALIDATED',
        cross_type_enrollment: false,
        users: {
          user_id: 'user-2',
          name: 'Bruno',
          paternal_last_name: 'Pérez',
          maternal_last_name: 'Soto',
        },
      },
    ]);
    mockEligibility.calculateForEnrollments.mockImplementation(
      async (enrollmentIds: number[]) => {
        const summaries = new Map<
          number,
          {
            investiture_progress: { completed: number; total: number };
            overall_progress: number;
            status_counts: Record<string, number>;
          }
        >();
        for (const enrollmentId of enrollmentIds) {
          summaries.set(enrollmentId, {
            investiture_progress: {
              completed: enrollmentId === 101 ? 1 : 2,
              total: 4,
            },
            overall_progress: enrollmentId === 101 ? 25 : 50,
            status_counts:
              enrollmentId === 101
                ? { validated: 1, submitted: 0, rejected: 0, pending: 3 }
                : { validated: 2, submitted: 1, rejected: 1, pending: 0 },
          });
        }
        return summaries;
      },
    );

    await expect(
      service.getClassMembersProgress({
        actorUserId: 'actor-4',
        clubId: 99,
        sectionId: 10,
        classId: 7,
        ecclesiasticalYearId: 2026,
      }),
    ).resolves.toEqual({
      club_section_id: 10,
      club_type_id: 2,
      class_id: 7,
      ecclesiastical_year_id: 2026,
      access_level: 'assigned',
      members: [
        {
          user_id: 'user-1',
          name: 'Ana',
          enrollment_id: 101,
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'IN_PROGRESS',
          cross_type_enrollment: false,
          completed_sections: 1,
          total_sections: 4,
          overall_progress: 25,
          status_counts: {
            validated: 1,
            submitted: 0,
            rejected: 0,
            pending: 3,
          },
        },
        {
          user_id: 'user-2',
          name: 'Bruno',
          enrollment_id: 102,
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'VALIDATED',
          cross_type_enrollment: false,
          completed_sections: 2,
          total_sections: 4,
          overall_progress: 50,
          status_counts: {
            validated: 2,
            submitted: 1,
            rejected: 1,
            pending: 0,
          },
        },
      ],
      summary: {
        avg_progress: 38,
        status_counts: { validated: 3, submitted: 1, rejected: 1, pending: 3 },
      },
      counselor: null,
      assistant: null,
    });

    expect(mockEligibility.calculateForEnrollments).toHaveBeenCalledTimes(1);
    expect(mockEligibility.calculateForEnrollments).toHaveBeenCalledWith([
      101, 102,
    ]);
    expect(mockPrisma.enrollments.findMany).toHaveBeenCalledWith({
      where: {
        class_id: 7,
        ecclesiastical_year_id: 2026,
        active: true,
        record_kind: 'OPERATIONAL',
        OR: [
          {
            users: {
              club_role_assignments: {
                some: {
                  club_section_id: 10,
                  ecclesiastical_year_id: 2026,
                  active: true,
                  status: 'active',
                },
              },
            },
          },
          {
            cross_type_enrollment: true,
            users: {
              club_role_assignments: {
                some: {
                  ecclesiastical_year_id: 2026,
                  active: true,
                  status: 'active',
                  club_sections: { main_club_id: 99 },
                },
              },
            },
          },
        ],
      },
      select: {
        enrollment_id: true,
        user_id: true,
        class_id: true,
        ecclesiastical_year_id: true,
        investiture_status: true,
        cross_type_enrollment: true,
        users: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
          },
        },
      },
      orderBy: [{ users: { name: 'asc' } }, { user_id: 'asc' }],
    });
  });

  describe('cross-type members in getClassMembersProgress', () => {
    const sectionWideSetup = () => {
      // Admin actor → section-wide access
      mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
        (_userId: string, roles: string[]) =>
          Promise.resolve(roles.includes('admin')),
      );
      mockPrisma.classes.findMany.mockResolvedValue([
        { class_id: 7, name: 'Ruta 1', club_type_id: 2, active: true },
      ]);
      mockEligibility.calculateForEnrollments.mockResolvedValue(
        new Map([
          [
            201,
            {
              investiture_progress: { completed: 0, total: 4 },
              overall_progress: 0,
            },
          ],
        ]),
      );
    };

    it('includes a cross-type GM from another section of the same club', async () => {
      sectionWideSetup();
      mockPrisma.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 201,
          user_id: 'gm-user',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'IN_PROGRESS',
          cross_type_enrollment: true,
          users: {
            user_id: 'gm-user',
            name: 'Carlos',
            paternal_last_name: 'Ruiz',
            maternal_last_name: null,
          },
        },
      ]);

      const result = await service.getClassMembersProgress({
        actorUserId: 'admin-1',
        clubId: 99,
        sectionId: 10,
        classId: 7,
        ecclesiasticalYearId: 2026,
      });

      expect(result.members).toHaveLength(1);
      expect(result.members[0]).toMatchObject({
        user_id: 'gm-user',
        cross_type_enrollment: true,
      });
      expect(mockPrisma.club_role_assignments.create).not.toHaveBeenCalled();

      // The OR branch for cross-type must use main_club_id: 99 (params.clubId)
      expect(mockPrisma.enrollments.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([
              expect.objectContaining({
                cross_type_enrollment: true,
                users: {
                  club_role_assignments: {
                    some: expect.objectContaining({
                      club_sections: { main_club_id: 99 },
                    }),
                  },
                },
              }),
            ]),
          }),
        }),
      );
    });

    it('excludes a cross-type enrollment whose assignment belongs to another club', async () => {
      sectionWideSetup();
      // The DB enforces the main_club_id filter; returning empty from the mock
      // simulates that no matching row passes the filter.
      mockPrisma.enrollments.findMany.mockResolvedValue([]);

      const result = await service.getClassMembersProgress({
        actorUserId: 'admin-1',
        clubId: 99,
        sectionId: 10,
        classId: 7,
        ecclesiasticalYearId: 2026,
      });

      expect(result.members).toHaveLength(0);
      // Confirm the cross-type branch scopes to clubId 99, not another club
      const call = mockPrisma.enrollments.findMany.mock.calls[0][0];
      const crossTypeBranch = call.where.OR[1];
      expect(
        crossTypeBranch.users.club_role_assignments.some.club_sections,
      ).toEqual({ main_club_id: 99 });
    });

    it('DTO includes cross_type_enrollment on every member', async () => {
      sectionWideSetup();
      mockPrisma.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 301,
          user_id: 'regular-user',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'IN_PROGRESS',
          cross_type_enrollment: false,
          users: {
            user_id: 'regular-user',
            name: 'Dora',
            paternal_last_name: 'Villa',
            maternal_last_name: null,
          },
        },
      ]);

      const result = await service.getClassMembersProgress({
        actorUserId: 'admin-1',
        clubId: 99,
        sectionId: 10,
        classId: 7,
        ecclesiasticalYearId: 2026,
      });

      expect(result.members[0]).toHaveProperty('cross_type_enrollment', false);
    });
  });
  describe('role scope edge cases', () => {
    const rolesAsked = () =>
      mockAuthorizationContext.hasAnyGlobalRole.mock.calls.map(
        ([, roles]: [string, string[]]) => [...roles].sort(),
      );

    it('asks for the whole admin alias family (super-admin, admin, assistant-admin) as global access', async () => {
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);

      await service.getProgressScope({
        actorUserId: 'a',
        clubId: 99,
        sectionId: 10,
      });

      expect(rolesAsked()).toContainEqual([
        'admin',
        'assistant-admin',
        'super-admin',
      ]);
    });

    it.each(['super-admin', 'admin', 'assistant-admin'])(
      'gives %s section-wide access without touching assignments',
      async (role) => {
        mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
          (_userId: string, roles: string[]) =>
            Promise.resolve(roles.includes(role)),
        );
        mockPrisma.classes.findMany.mockResolvedValue([]);

        await expect(
          service.getProgressScope({
            actorUserId: 'a',
            clubId: 99,
            sectionId: 10,
          }),
        ).resolves.toMatchObject({ access_level: 'section' });
        expect(
          mockPrisma.club_role_assignments.findFirst,
        ).not.toHaveBeenCalled();
      },
    );

    it('limits admin / assistant-admin to clubs inside their territory', async () => {
      mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
        (_userId: string, roles: string[]) =>
          Promise.resolve(roles.includes('admin')),
      );
      mockAuthorizationContext.canManageClub.mockResolvedValue(false);
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
        }),
      ).resolves.toMatchObject({ access_level: 'assigned', classes: [] });
      expect(mockAuthorizationContext.canManageClub).toHaveBeenCalledWith(
        'a',
        99,
      );
    });

    it('keeps super-admin national without a territory check', async () => {
      mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
        (_userId: string, roles: string[]) =>
          Promise.resolve(roles.includes('super-admin')),
      );
      mockAuthorizationContext.canManageClub.mockResolvedValue(false);
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
        }),
      ).resolves.toMatchObject({ access_level: 'section' });
      expect(mockAuthorizationContext.canManageClub).not.toHaveBeenCalled();
    });

    it('asks for the three coordinator roles', async () => {
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);

      await service.getProgressScope({
        actorUserId: 'a',
        clubId: 99,
        sectionId: 10,
      });

      expect(rolesAsked()).toContainEqual([
        'coordinator',
        'general-coordinator',
        'zone-coordinator',
      ]);
    });

    it('does not expand coordinator sections for an actor without coordinator role', async () => {
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);
      mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
        [10],
      );

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
        }),
      ).resolves.toMatchObject({ access_level: 'assigned', classes: [] });
      expect(
        mockCoordinationService.getEffectiveCoordinatorSectionIds,
      ).not.toHaveBeenCalled();
    });

    it('falls back to assigned access for a coordinator whose sections do not include the requested one', async () => {
      mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
        (_userId: string, roles: string[]) =>
          Promise.resolve(roles.includes('coordinator')),
      );
      mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
        [11, 12],
      );
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
        }),
      ).resolves.toMatchObject({ access_level: 'assigned' });
    });

    it('treats a coordinator with no effective sections (not yet active, expired or designated) as non-coordinator for the section', async () => {
      mockAuthorizationContext.hasAnyGlobalRole.mockImplementation(
        (_userId: string, roles: string[]) =>
          Promise.resolve(roles.includes('zone-coordinator')),
      );
      mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
        [],
      );
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue(null);
      mockPrisma.class_counselor_assignments.findMany.mockResolvedValue([]);

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
        }),
      ).resolves.toMatchObject({ access_level: 'assigned' });
    });

    it('lets a coordinator who is also a global admin keep section-wide access', async () => {
      mockAuthorizationContext.hasAnyGlobalRole.mockResolvedValue(true);
      mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
        [],
      );
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
        }),
      ).resolves.toMatchObject({ access_level: 'section' });
    });

    it('decides club section-wide access by the section roles of the requested year', async () => {
      mockPrisma.club_role_assignments.findFirst.mockResolvedValue({
        assignment_id: 'x',
      });
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await expect(
        service.getProgressScope({
          actorUserId: 'a',
          clubId: 99,
          sectionId: 10,
          ecclesiasticalYearId: 2025,
        }),
      ).resolves.toMatchObject({ access_level: 'section' });

      const { where } = mockPrisma.club_role_assignments.findFirst.mock
        .calls[0][0] as any;
      expect(where).toMatchObject({
        user_id: 'a',
        club_section_id: 10,
        ecclesiastical_year_id: 2025,
        active: true,
      });
      expect([...where.roles.role_name.in].sort()).toEqual([
        'deputy-director',
        'director',
        'secretary',
        'secretary-treasurer',
      ]);
    });
  });
});
