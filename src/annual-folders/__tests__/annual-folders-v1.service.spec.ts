import { Test, TestingModule } from '@nestjs/testing';
import { annual_folder_section_status_enum as S } from '@prisma/client';
import { AnnualFoldersService } from '../annual-folders.service';
import { AuthorizationContextService } from '../../common/services/authorization-context.service';
import { PrismaService } from '../../prisma/prisma.service';
import { FILE_STORAGE_SERVICE } from '../../common/services/file-storage.service';
import { ErrorCode } from '../../common/errors/error-codes';

/**
 * Carpetas de evidencias V1: closeFolder (rule D8) and the folder detail
 * (situation, closable, closing_date, minimum_points, per-apartado history).
 */
describe('AnnualFoldersService — evidence folders V1', () => {
  let service: AnnualFoldersService;
  const FOLDER_ID = '11111111-1111-4111-8111-111111111111';

  const tx = {
    annual_folders: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const mockPrismaService = {
    $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    annual_folders: { findUnique: jest.fn() },
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    mockPrismaService.$transaction.mockImplementation(
      (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    );
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnnualFoldersService,
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: FILE_STORAGE_SERVICE,
          useValue: {
            getSignedDownloadUrl: jest.fn().mockResolvedValue('url'),
          },
        },
        { provide: AuthorizationContextService, useValue: {} },
      ],
    }).compile();
    service = module.get(AnnualFoldersService);
  });

  describe('closeFolder (D8)', () => {
    const folderRow = (
      status: string,
      evaluations: Array<[S, boolean]>,
      closingDate: Date | null = null,
    ) => ({
      annual_folder_id: FOLDER_ID,
      hierarchy_context_id: 'ctx',
      status,
      folder_template: { closing_date: closingDate },
      evaluations: evaluations.map(([s, required]) => ({
        status: s,
        section: { required },
      })),
      club_enrollment: null,
    });

    it('closes a lista_para_cerrar folder', async () => {
      tx.annual_folders.findUnique
        .mockResolvedValueOnce(
          folderRow('under_evaluation', [
            [S.VALIDATED, true],
            [S.PENDING, false],
          ]),
        )
        .mockResolvedValueOnce({ status: 'closed' });
      tx.annual_folders.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.closeFolder(FOLDER_ID, 'actor')).resolves.toEqual({
        status: 'closed',
      });
      expect(tx.annual_folders.updateMany).toHaveBeenCalledWith({
        where: { annual_folder_id: FOLDER_ID, status: { not: 'closed' } },
        data: { status: 'closed', closed_at: expect.any(Date) },
      });
    });

    it('closes an open folder past its closing date; what was not sent stays at 0', async () => {
      tx.annual_folders.findUnique
        .mockResolvedValueOnce(
          folderRow(
            'open',
            [
              [S.PENDING, true],
              [S.REJECTED, true],
            ],
            new Date('2020-01-01T00:00:00Z'),
          ),
        )
        .mockResolvedValueOnce({ status: 'closed' });
      tx.annual_folders.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.closeFolder(FOLDER_ID, 'actor'),
      ).resolves.toBeDefined();
    });

    it.each([
      ['a SUBMITTED section', S.SUBMITTED],
      ['a PREAPPROVED_LF section', S.PREAPPROVED_LF],
    ])(
      '409 ANNUAL_FOLDER_NOT_CLOSABLE with %s, even past the closing date',
      async (_label, status) => {
        tx.annual_folders.findUnique.mockResolvedValueOnce(
          folderRow(
            'submitted',
            [
              [S.VALIDATED, true],
              [status, true],
            ],
            new Date('2020-01-01T00:00:00Z'),
          ),
        );

        await expect(
          service.closeFolder(FOLDER_ID, 'actor'),
        ).rejects.toMatchObject({
          code: ErrorCode.ANNUAL_FOLDER_NOT_CLOSABLE,
          status: 409,
        });
        expect(tx.annual_folders.updateMany).not.toHaveBeenCalled();
      },
    );

    it('409 ANNUAL_FOLDER_NOT_CLOSABLE while the club owes sections and the date has not passed', async () => {
      tx.annual_folders.findUnique.mockResolvedValueOnce(
        folderRow(
          'open',
          [[S.PENDING, true]],
          new Date('2999-01-01T00:00:00Z'),
        ),
      );

      await expect(
        service.closeFolder(FOLDER_ID, 'actor'),
      ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_FOLDER_NOT_CLOSABLE });
    });

    it('409 ANNUAL_FOLDER_NOT_CLOSABLE on an already closed folder', async () => {
      tx.annual_folders.findUnique.mockResolvedValueOnce(
        folderRow('closed', [[S.VALIDATED, true]]),
      );

      await expect(
        service.closeFolder(FOLDER_ID, 'actor'),
      ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_FOLDER_NOT_CLOSABLE });
    });

    it('a concurrent close surfaces ANNUAL_FOLDER_STATUS_CONFLICT', async () => {
      tx.annual_folders.findUnique.mockResolvedValueOnce(
        folderRow('under_evaluation', [[S.VALIDATED, true]]),
      );
      tx.annual_folders.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.closeFolder(FOLDER_ID, 'actor'),
      ).rejects.toMatchObject({
        code: ErrorCode.ANNUAL_FOLDER_STATUS_CONFLICT,
      });
    });
  });

  describe('getFolder', () => {
    const user = (name: string) => ({
      user_id: `u-${name}`,
      name,
      paternal_last_name: 'Pérez',
      maternal_last_name: null,
    });

    const folder = (withReviews: boolean) => ({
      annual_folder_id: FOLDER_ID,
      status: 'under_evaluation',
      total_earned_points: 80,
      total_max_points: 150,
      progress_percentage: 53.3,
      requires_union_confirmation: true,
      folder_template: {
        folder_template_id: 't1',
        name: 'Carpeta',
        closing_date: new Date('2999-01-01T00:00:00Z'),
        minimum_points: 100,
        club_type: { name: 'Conquistadores' },
        ecclesiastical_year: null,
        sections: [
          {
            section_id: 's1',
            name: 'A',
            order: 1,
            required: true,
            max_points: 100,
          },
          {
            section_id: 's2',
            name: 'B',
            order: 2,
            required: false,
            max_points: 50,
          },
        ],
      },
      club_enrollment: null,
      evidences: [],
      evaluations: [
        { evaluation_id: 'e1', section_id: 's1', status: S.PREAPPROVED_LF },
        { evaluation_id: 'e2', section_id: 's2', status: S.PENDING },
      ],
      section_submissions: [],
      ...(withReviews && {
        section_reviews: [
          {
            section_id: 's1',
            event: 'submitted',
            level: 'club',
            actor: user('Ana'),
            earned_points: null,
            reason: null,
            created_at: new Date('2026-06-01T10:00:00Z'),
          },
          {
            section_id: 's1',
            event: 'validated',
            level: 'local_field',
            actor: user('Luis'),
            earned_points: 80,
            reason: null,
            created_at: new Date('2026-06-02T10:00:00Z'),
          },
          {
            section_id: 's2',
            event: 'rejected',
            level: 'union',
            actor: null,
            earned_points: 0,
            reason: 'Motivo',
            created_at: new Date('2026-06-03T10:00:00Z'),
          },
        ],
      }),
    });

    beforeEach(() => {
      jest
        .spyOn(service as any, 'assertFolderReadAccess')
        .mockResolvedValue(undefined);
      mockPrismaService.annual_folders.findUnique.mockResolvedValueOnce({
        annual_folder_id: FOLDER_ID,
      });
    });

    it('adds situation, closable, closing_date, minimum_points and per-apartado history', async () => {
      mockPrismaService.annual_folders.findUnique.mockResolvedValueOnce(
        folder(true),
      );

      const result: any = await service.getFolder(FOLDER_ID, 'viewer');

      expect(result).toMatchObject({
        situation: 'en_union',
        closable: false,
        closing_date: '2999-01-01T00:00:00.000Z',
        minimum_points: 100,
        requires_union_confirmation: true,
        // fields the app already reads stay
        total_earned_points: 80,
        total_max_points: 150,
        status: 'under_evaluation',
      });
      expect(result.sections[0].history).toEqual([
        {
          event: 'submitted',
          level: 'club',
          actor: { user_id: 'u-Ana', name: 'Ana Pérez' },
          earned_points: null,
          reason: null,
          created_at: new Date('2026-06-01T10:00:00Z'),
        },
        {
          event: 'validated',
          level: 'local_field',
          actor: { user_id: 'u-Luis', name: 'Luis Pérez' },
          earned_points: 80,
          reason: null,
          created_at: new Date('2026-06-02T10:00:00Z'),
        },
      ]);
      expect(result.sections[1].history[0]).toMatchObject({
        event: 'rejected',
        level: 'union',
        actor: null,
        reason: 'Motivo',
      });
    });

    it('asks the database for the history ordered oldest first', async () => {
      mockPrismaService.annual_folders.findUnique.mockResolvedValueOnce(
        folder(true),
      );

      await service.getFolder(FOLDER_ID, 'viewer');

      const include =
        mockPrismaService.annual_folders.findUnique.mock.calls[1][0].include;
      expect(include.section_reviews.orderBy).toEqual({ created_at: 'asc' });
    });

    it('a folder ready to close reports lista_para_cerrar and closable', async () => {
      const row = folder(true);
      row.evaluations = [
        { evaluation_id: 'e1', section_id: 's1', status: S.VALIDATED },
        { evaluation_id: 'e2', section_id: 's2', status: S.PENDING },
      ];
      mockPrismaService.annual_folders.findUnique.mockResolvedValueOnce(row);

      const result: any = await service.getFolder(FOLDER_ID, 'viewer');

      expect(result.situation).toBe('lista_para_cerrar');
      expect(result.closable).toBe(true);
    });
  });
});
