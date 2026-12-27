import { ErrorCode } from '../common/errors/error-codes';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { QrService } from './qr.service';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import { FILE_STORAGE_SERVICE } from '../common/services/file-storage.service';
import { StorageBucketAlias } from '../common/services/file-storage.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';

describe('QrService', () => {
  let service: QrService;

  const mockJwtService = {
    sign: jest.fn(),
    verify: jest.fn(),
  };

  const mockAuthorizationContextService = {
    resolveUserAuthorization: jest.fn(),
    hasAnyGlobalRole: jest.fn(),
    canManageClub: jest.fn(),
  };
  const mockCoordinationService = {
    getEffectiveCoordinatorSectionIds: jest.fn(),
  };

  const mockFileStorageService = {
    getSignedDownloadUrl: jest.fn(),
  };

  const mockPrismaService = {
    users: {
      findUnique: jest.fn(),
    },
    activities: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    club_role_assignments: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    enrollments: {
      findFirst: jest.fn(),
    },
    emergency_contacts: {
      findFirst: jest.fn(),
    },
  };

  const mockAchievementsService = {
    emitEvent: jest.fn(),
  };

  const mockEcclesiasticalYearService = {
    getCurrentYear: jest.fn().mockResolvedValue({
      year_id: 1,
      start_date: new Date('2026-01-01T00:00:00.000Z'),
      end_date: new Date('2026-12-31T00:00:00.000Z'),
      active: true,
      modified_at: null,
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(false);
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [],
    );
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        QrService,
        { provide: JwtService, useValue: mockJwtService },
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: AchievementsService, useValue: mockAchievementsService },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContextService,
        },
        {
          provide: CoordinationService,
          useValue: mockCoordinationService,
        },
        {
          provide: FILE_STORAGE_SERVICE,
          useValue: mockFileStorageService,
        },
        {
          provide: EcclesiasticalYearService,
          useValue: mockEcclesiasticalYearService,
        },
      ],
    }).compile();

    service = moduleRef.get(QrService);
  });

  it('builds a self QR payload with signed avatar and no authorization graph', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Juan',
        paternal_last_name: 'Pérez',
        maternal_last_name: 'Gómez',
        user_image: 'user-profiles/avatar.png',
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: 'assignment-1' },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: {
          club_id: 7,
          club_name: 'Club Test',
          club_type: 'Pathfinders',
        },
        club_context: {
          active_assignment_id: 'assignment-1',
          active: {
            assignment_id: 'assignment-1',
            role_name: 'member',
            club_section_id: 22,
            club_id: 7,
            club_name: 'Club Test',
            club_type: 'Pathfinders',
          },
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: true,
    });
    mockFileStorageService.getSignedDownloadUrl.mockResolvedValue(
      'https://signed.example/avatar.png',
    );
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      {
        assignment_id: 'assignment-1',
        club_sections: {
          club_types: { name: 'Pathfinders' },
          clubs: { name: 'Club Test' },
        },
      },
    ]);

    const result = await service.getMyQr('user-1');

    expect(
      mockAuthorizationContextService.resolveUserAuthorization,
    ).toHaveBeenCalledWith('user-1');
    expect(mockFileStorageService.getSignedDownloadUrl).toHaveBeenCalledWith(
      StorageBucketAlias.USER_PROFILES,
      'user-profiles/avatar.png',
      expect.objectContaining({ expiresInSeconds: expect.any(Number) }),
    );
    expect(mockJwtService.sign).toHaveBeenCalledWith({
      sub: 'user-1',
      aud: 'sacdia:qr-member',
      ver: 1,
    });
    expect(result).toEqual({
      token: 'jwt-qr-token',
      expires_in: 86400,
      expires_at: expect.any(String),
      member: {
        user_id: 'user-1',
        full_name: 'Juan Pérez Gómez',
        avatar: 'https://signed.example/avatar.png',
        club_name: 'Club Test',
        section_name: 'Pathfinders',
        local_field_name: null,
        union_name: null,
        ecclesiastical_year: null,
        current_class: null,
        blood_type: null,
        emergency_contact: null,
      },
    });
    expect(result).not.toHaveProperty('authorization');
  });

  it('uses Guías Mayores on the card even if the active assignment is Aventureros', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Ana',
        paternal_last_name: null,
        maternal_last_name: null,
        user_image: null,
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: 'av' },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: {
          club_id: 7,
          club_name: 'Club Test',
          club_type: 'Aventureros',
        },
        club_context: {
          active_assignment_id: 'av',
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: true,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      {
        assignment_id: 'av',
        club_sections: {
          club_types: { name: 'Aventureros' },
          clubs: { name: 'Club Test' },
        },
      },
      {
        assignment_id: 'gm',
        club_sections: {
          club_types: { name: 'Guías Mayores' },
          clubs: {
            name: 'Club Test',
            local_fields: {
              name: 'Campo Centro',
              unions: { name: 'Unión Norte' },
            },
          },
        },
      },
    ]);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: null });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);

    const result = await service.getMyCard('user-1');

    expect(result.member.section_name).toBe('Guías Mayores');
    expect(result.member.local_field_name).toBe('Campo Centro');
    expect(result.member.union_name).toBe('Unión Norte');
    expect(result.member.ecclesiastical_year).toBe('2026');
    expect(result.visual.section_name).toBe('Guías Mayores');
  });

  it('builds a card payload with the QR token and visual data', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Juan',
        paternal_last_name: null,
        maternal_last_name: null,
        user_image: null,
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: false,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: 'O+' });
    mockPrismaService.enrollments.findFirst.mockResolvedValue({
      classes: { name: 'Conquistador' },
    });
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue({
      name: 'María García',
      phone: '+1234567890',
      relationship_types: { name: 'Madre' },
    });

    const result = await service.getMyCard('user-1');

    expect(result).toEqual({
      token: 'jwt-qr-token',
      expires_in: 86400,
      expires_at: expect.any(String),
      member: {
        user_id: 'user-1',
        full_name: 'Juan',
        avatar: null,
        club_name: null,
        section_name: null,
        local_field_name: null,
        union_name: null,
        ecclesiastical_year: '2026',
        current_class: 'Conquistador',
        blood_type: 'O+',
        emergency_contact: null,
      },
      visual: {
        title: 'SACDIA',
        subtitle: 'Credencial virtual',
        primary_line: 'Juan',
        secondary_line: 'member@sacdia.app',
        club_name: null,
        section_name: null,
      },
    });
  });

  it('never prints an email on the card when the user has none (dependent profile)', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'kid-1',
        email: null,
        name: 'Ana',
        paternal_last_name: 'Pérez',
        maternal_last_name: null,
        user_image: null,
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: false,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: null });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);

    const result = await service.getMyCard('kid-1');

    expect(result.visual.primary_line).toBe('Ana Pérez');
    expect(result.visual.secondary_line).toBe('Credencial virtual');
    expect(JSON.stringify(result)).not.toContain('@');
  });

  it('returns null for card extras when no enrollment or emergency contact exists', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-2',
        email: 'new@sacdia.app',
        name: 'Pedro',
        paternal_last_name: null,
        maternal_last_name: null,
        user_image: null,
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: false,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token-2');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: null });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);

    const result = await service.getMyCard('user-2');

    expect(result.member.current_class).toBeNull();
    expect(result.member.blood_type).toBeNull();
    expect(result.member.emergency_contact).toBeNull();
  });

  it('does not put emergency contact on the shareable card even when one exists', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Juan',
        paternal_last_name: null,
        maternal_last_name: null,
        user_image: null,
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: { permissions: [], scope: { global: {}, club: null } },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: [],
        roles: ['user'],
      },
      post_register_complete: true,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: 'A+' });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue({
      name: 'María García',
      phone: '+1234567890',
      relationship_types: { name: 'Madre' },
    });

    const result = await service.getMyCard('user-1');

    expect(result.member.blood_type).toBe('A+');
    expect(result.member.emergency_contact).toBeNull();
  });

  it('generates a PDF buffer for the card — no avatar, no fetch attempted', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Juan',
        paternal_last_name: null,
        maternal_last_name: null,
        user_image: null,
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: false,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: null });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);

    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const buffer = await service.generateMyCardPdf('user-1');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    // The whole card fits on one page (A6 overflowed onto 14 pages).
    const pdfText = buffer.toString('latin1');
    expect(pdfText.match(/\/Type \/Page\b/g)).toHaveLength(1);
    // avatar is null — fetch must never be called
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  // TODO(qr-pdf-test): pdfkit zlib decoder rejects the inline 1x1 PNG fixture
  // with "invalid stored block lengths" under modern Node + pdfkit current. The
  // companion test "generates a PDF buffer even when avatar fetch fails"
  // already exercises the failure path, and the no-avatar test covers the
  // happy path without PNG embedding. Skipped pending a valid embeddable
  // fixture (or replacing pdfkit's image embed in tests with a stub).
  it.skip('generates a PDF buffer for the card — avatar URL present, fetch mocked successfully', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Juan',
        paternal_last_name: 'Pérez',
        maternal_last_name: null,
        user_image: 'user-profiles/avatar.png',
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: false,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: null });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);
    mockFileStorageService.getSignedDownloadUrl.mockResolvedValue(
      'https://signed.example/avatar.png',
    );

    // Minimal 1x1 PNG (67 bytes — valid PNG header so pdfkit accepts it)
    const minimalPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
        '0000000a49444154789c6260000000020001e221bc330000000049454e44ae426082',
      'hex',
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => {
          if (name === 'content-type') return 'image/png';
          if (name === 'content-length') return String(minimalPng.length);
          return null;
        },
      },
      arrayBuffer: async () => minimalPng.buffer,
    });

    const buffer = await service.generateMyCardPdf('user-1');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://signed.example/avatar.png',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    fetchSpy.mockRestore();
  });

  it('generates a PDF buffer even when avatar fetch fails', async () => {
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: {
        user_id: 'user-1',
        email: 'member@sacdia.app',
        name: 'Juan',
        paternal_last_name: null,
        maternal_last_name: null,
        user_image: 'user-profiles/avatar.png',
      },
      authorization: {
        grants: { global_roles: [], club_assignments: [] },
        active_assignment: { assignment_id: null },
        effective: {
          permissions: ['qr:issue_self'],
          scope: { global: {}, club: null },
        },
      },
      legacy: {
        club: null,
        club_context: {
          active_assignment_id: null,
          active: null,
          available: [],
        },
        permissions: ['qr:issue_self'],
        roles: ['user'],
      },
      post_register_complete: false,
    });
    mockJwtService.sign.mockReturnValue('jwt-qr-token');
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({ blood: null });
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);
    mockFileStorageService.getSignedDownloadUrl.mockResolvedValue(
      'https://signed.example/avatar.png',
    );

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('network error'));

    // PDF must still resolve — fetch failure is non-fatal
    const buffer = await service.generateMyCardPdf('user-1');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);

    fetchSpy.mockRestore();
  });

  it('returns canonical validation results and keeps the legacy scan shape', async () => {
    mockJwtService.verify.mockReturnValue({
      sub: 'member-1',
      aud: 'sacdia:qr-member',
      ver: 1,
    });
    mockPrismaService.activities.findUnique.mockResolvedValue(null);
    mockPrismaService.enrollments.findFirst.mockResolvedValue({
      classes: { name: 'Guía Mayor' },
    });
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue({
      name: 'Luis Perez',
      phone: '+1987654321',
      relationship_types: { name: 'Padre' },
    });
    mockPrismaService.users.findUnique.mockImplementation(
      (args: { select?: { blood?: boolean } }) => {
        if (args?.select?.blood) {
          return Promise.resolve({ blood: 'O-' });
        }
        return Promise.resolve({
          user_id: 'member-1',
          name: 'Ana',
          paternal_last_name: 'Lopez',
          maternal_last_name: null,
          user_image: null,
          club_role_assignments: [
            {
              club_sections: {
                club_types: { name: 'Pathfinders' },
                clubs: { name: 'Club Norte' },
              },
            },
          ],
        });
      },
    );

    await expect(
      service.validateMemberQr('jwt-qr-token', 'validator-1'),
    ).resolves.toMatchObject({
      valid: true,
      member: {
        user_id: 'member-1',
        full_name: 'Ana Lopez',
        club_name: 'Club Norte',
        section_name: 'Pathfinders',
        current_class: 'Guía Mayor',
        blood_type: 'O-',
        emergency_contact: {
          name: 'Luis Perez',
          phone: '+1987654321',
          relationship: 'Padre',
        },
      },
      attendance: null,
      scanned_at: expect.any(String),
    });

    await expect(
      service.scanMemberToken('jwt-qr-token', 'validator-1'),
    ).resolves.toMatchObject({
      member: {
        user_id: 'member-1',
        full_name: 'Ana Lopez',
      },
      attendance: null,
      scanned_at: expect.any(String),
    });
  });

  it('does not register attendance by QR before the day of the activity', async () => {
    mockJwtService.verify.mockReturnValue({
      sub: 'member-1',
      aud: 'sacdia:qr-member',
      ver: 1,
    });
    mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
    mockPrismaService.enrollments.findFirst.mockResolvedValue(null);
    mockPrismaService.emergency_contacts.findFirst.mockResolvedValue(null);
    mockPrismaService.users.findUnique.mockResolvedValue({
      user_id: 'member-1',
      name: 'Ana',
      paternal_last_name: null,
      maternal_last_name: null,
      user_image: null,
      blood: null,
      club_role_assignments: [],
    });
    const activity = {
      activity_id: 9,
      platform: 0,
      attendees: [],
      activity_type_id: 1,
      is_joint: false,
      club_section_id: 5,
      club_sections: { club_section_id: 5, main_club_id: 3 },
      activity_instances: [],
    };
    mockPrismaService.activities.findUnique.mockResolvedValue({
      ...activity,
      activity_date: new Date(Date.now() + 4 * 24 * 60 * 60 * 1000),
    });

    await expect(
      service.scanMemberToken('jwt-qr-token', 'validator-1', 9),
    ).rejects.toMatchObject({ code: 'ACTIVITY_ATTENDANCE_NOT_OPEN' });
    expect(mockPrismaService.activities.update).not.toHaveBeenCalled();

    mockPrismaService.activities.findUnique.mockResolvedValue({
      ...activity,
      activity_date: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });
    await expect(
      service.scanMemberToken('jwt-qr-token', 'validator-1', 9),
    ).resolves.toMatchObject({ attendance: { registered: true } });
  });

  it('does not expose a raw avatar path when signing fails during validation', async () => {
    mockJwtService.verify.mockReturnValue({
      sub: 'member-1',
      aud: 'sacdia:qr-member',
      ver: 1,
    });
    mockPrismaService.users.findUnique.mockResolvedValue({
      user_id: 'member-1',
      name: 'Ana',
      paternal_last_name: 'Lopez',
      maternal_last_name: null,
      user_image: 'user-profiles/private.png',
      club_role_assignments: [],
    });
    mockFileStorageService.getSignedDownloadUrl.mockRejectedValue(
      new Error('storage unavailable'),
    );

    await expect(
      service.validateMemberQr('jwt-qr-token', 'validator-1'),
    ).resolves.toMatchObject({
      valid: true,
      member: {
        user_id: 'member-1',
        avatar: null,
      },
    });
  });
  describe('activity attendance scope for admin roles', () => {
    const activity = {
      is_joint: false,
      club_section_id: 10,
      club_sections: { club_section_id: 10, main_club_id: 99 },
      activity_instances: [],
    };
    const call = () =>
      (service as any).assertCallerCanManageActivity('caller', activity);
    const asRoles = (...held: string[]) =>
      mockAuthorizationContextService.hasAnyGlobalRole.mockImplementation(
        (_id: string, roles: string[]) =>
          Promise.resolve(roles.some((role) => held.includes(role))),
      );

    it('lets super-admin scan anywhere without a territory check', async () => {
      asRoles('super-admin');
      await expect(call()).resolves.toBeUndefined();
      expect(
        mockAuthorizationContextService.canManageClub,
      ).not.toHaveBeenCalled();
    });

    it('lets an admin scan inside its territory', async () => {
      asRoles('admin');
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      await expect(call()).resolves.toBeUndefined();
      expect(
        mockAuthorizationContextService.canManageClub,
      ).toHaveBeenCalledWith('caller', 99);
    });

    it('denies an admin outside its territory or without one', async () => {
      asRoles('assistant-admin');
      mockAuthorizationContextService.canManageClub.mockResolvedValue(false);
      await expect(call()).rejects.toMatchObject({
        code: ErrorCode.QR_ACCESS_DENIED,
      });
    });
  });
});
