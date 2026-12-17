import {
  makeCredential,
  newFakeDb,
  newFakePrisma,
} from '../service-credentials/service-credentials.testing';
import { RoleRequirementService } from './role-requirement.service';

const USER = '00000001-0000-4000-8000-000000000001';
const TODAY = new Date('2026-11-10T00:00:00.000Z');

function setup() {
  const fake = newFakeDb();
  const prisma = newFakePrisma(fake);
  const db = {
    service_credentials: prisma.service_credentials,
    role_requirements: {
      findMany: jest.fn(async () => [
        {
          requirement_type: 'COUNSELOR_TRAINING',
          mode: 'INFO',
          effective_from: null,
          equivalent_certification_id: null,
          roles: { role_name: 'director' },
        },
      ]),
    },
    users_certifications: { findMany: jest.fn(async () => []) },
  };
  const evaluate = async () =>
    (
      await new RoleRequirementService().evaluate(db as never, {
        userIds: [USER],
        roleNames: ['director'],
        clubTypeId: 1,
        today: TODAY,
      })
    ).get(USER)?.[0].status;
  return { fake, db, evaluate };
}

describe('RoleRequirementService service credentials', () => {
  it('a credential without a confirmed file is not «in review» (D7)', async () => {
    const { fake, evaluate } = setup();
    fake.credentials.push(
      makeCredential({
        user_id: USER,
        upload_status: 'PENDING_UPLOAD',
        status: 'PENDING_REVIEW',
        object_key: null,
      }),
    );
    expect(await evaluate()).toBe('MISSING');
  });

  it('a confirmed credential awaiting review is PENDING_REVIEW', async () => {
    const { fake, evaluate } = setup();
    fake.credentials.push(makeCredential({ user_id: USER }));
    expect(await evaluate()).toBe('PENDING_REVIEW');
  });

  it('an unconfirmed draft does not hide a confirmed approval', async () => {
    const { fake, evaluate } = setup();
    fake.credentials.push(
      makeCredential({ user_id: USER, upload_status: 'PENDING_UPLOAD' }),
      makeCredential({
        user_id: USER,
        status: 'APPROVED',
        expires_at: new Date('2026-11-10T00:00:00.000Z'),
      }),
    );
    expect(await evaluate()).toBe('MET');
  });

  it('an approval that expired yesterday is MISSING, even next to an unconfirmed draft', async () => {
    const { fake, evaluate } = setup();
    fake.credentials.push(
      makeCredential({ user_id: USER, upload_status: 'PENDING_UPLOAD' }),
      makeCredential({
        user_id: USER,
        status: 'APPROVED',
        expires_at: new Date('2026-11-09T00:00:00.000Z'),
      }),
    );
    expect(await evaluate()).toBe('MISSING');
  });

  it('only asks the database for confirmed, active credentials', async () => {
    const { db, evaluate } = setup();
    const spy = jest.spyOn(db.service_credentials, 'findMany');
    await evaluate();
    expect(spy.mock.calls[0][0]).toMatchObject({
      where: { active: true, upload_status: 'CONFIRMED' },
    });
  });
});
