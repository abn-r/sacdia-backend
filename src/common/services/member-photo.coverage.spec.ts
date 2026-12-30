import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * The photo bucket is private: a stored `users.user_image` never opens on its
 * own. Every source file that touches the column must sign it through
 * `member-photo`, or be listed here with the reason it does not need to.
 *
 * The scan is per file: it does not see a full `users` row returned without
 * naming the column, a second unsigned use in a file that already imports the
 * helper, nor a photo that another file returns under a different key.
 */
const SRC = join(__dirname, '../..');
const HELPER = 'common/services/member-photo.ts';

const ALLOWED: Record<string, string> = {
  'auth/account-deletion.service.ts':
    'Reads the stored value to delete the object, then clears the column.',
  'auth/social-sign-in/social-account.resolver.ts':
    'Seeds the column from the provider photo; never returns it.',
  'better-auth/better-auth.config.ts': 'Field name mapping, no data.',
  'better-auth/better-auth.service.ts':
    'Internal session user; no response forwards its image.',
  'camporee-scoring/dto/camporee-scoring.dto.ts': 'Response type only.',
  'camporee-staff/dto/camporee-staff.dto.ts': 'Response type only.',
  'certificate-bulk-imports/certificate-bulk-imports.service.ts':
    'Signs through InstructorsService.photoUrlsFor.',
  'certificate-bulk-imports/certificate-import-response.mapper.ts':
    'Mentions the column in a comment only.',
  'clubs/dto/leadership.dto.ts': 'Response type only.',
  'common/services/authorization-context.service.ts':
    'Cached raw on purpose; auth and QR sign it when they answer.',
  'coordination/coordination.controller.ts': 'Swagger example (null).',
  'data-export/data-export.service.ts':
    'Exports the stored value: a signed URL must not be written into the file.',
  'guardianships/dependent-profiles-purge-cron.service.ts':
    'Reads the stored value to delete the object, then clears the column.',
  'guardianships/guardianships.types.ts': 'Type only.',
  'instructors/instructor-view.ts':
    'Prisma select; the public view only carries photo_url signed by InstructorsService.',
  'post-registration/post-registration.service.ts':
    'Only checks whether a photo exists.',
  'service-credentials/service-credentials.testing.ts': 'Test fixture type.',
};

const IMPORTS_HELPER = /from\s+'[^']*\/member-photo'/;
const COLUMN = /\buser_image\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (path.endsWith('.ts') && !path.endsWith('.spec.ts')) out.push(path);
  }
  return out;
}

describe('member photo coverage', () => {
  const sources = new Map(
    walk(SRC).map((path) => [
      relative(SRC, path).split(sep).join('/'),
      readFileSync(path, 'utf8'),
    ]),
  );

  it('signs user_image in every file that touches it', () => {
    const unsigned = [...sources]
      .filter(
        ([file, source]) =>
          file !== HELPER &&
          !(file in ALLOWED) &&
          COLUMN.test(source) &&
          !IMPORTS_HELPER.test(source),
      )
      .map(([file]) => file)
      .sort();

    expect(unsigned).toEqual([]);
  });

  it('keeps no stale allowlist entry', () => {
    const stale = Object.keys(ALLOWED).filter(
      (file) => !COLUMN.test(sources.get(file) ?? ''),
    );

    expect(stale).toEqual([]);
  });
});
