import { GlobalRole } from './roles';
import { accountManageableRoles } from './user-role-tiers';

describe('accountManageableRoles', () => {
  it('lets admin manage everything below admin, never admin peers or super-admin', () => {
    const roles = accountManageableRoles([GlobalRole.ADMIN, GlobalRole.USER]);
    expect(roles.has(GlobalRole.DIRECTOR_DIA)).toBe(true);
    expect(roles.has(GlobalRole.USER)).toBe(true);
    expect(roles.has(GlobalRole.ADMIN)).toBe(false);
    expect(roles.has(GlobalRole.ASSISTANT_ADMIN)).toBe(false);
    expect(roles.has(GlobalRole.SUPER_ADMIN)).toBe(false);
  });

  it('treats assistant-admin as admin (alias), still without admin peers', () => {
    const roles = accountManageableRoles([GlobalRole.ASSISTANT_ADMIN]);
    expect(roles.has(GlobalRole.DIRECTOR_LF)).toBe(true);
    expect(roles.has(GlobalRole.ADMIN)).toBe(false);
    expect(roles.has(GlobalRole.ASSISTANT_ADMIN)).toBe(false);
  });

  it('lets super-admin manage admin and assistant-admin, but not super-admin', () => {
    const roles = accountManageableRoles([GlobalRole.SUPER_ADMIN]);
    expect(roles.has(GlobalRole.ADMIN)).toBe(true);
    expect(roles.has(GlobalRole.ASSISTANT_ADMIN)).toBe(true);
    expect(roles.has(GlobalRole.SUPER_ADMIN)).toBe(false);
  });

  it('keeps a tier out of its own role and anything above it', () => {
    const lf = accountManageableRoles([GlobalRole.DIRECTOR_LF]);
    expect(lf.has(GlobalRole.COORDINATOR)).toBe(true);
    expect(lf.has(GlobalRole.ASSISTANT_LF)).toBe(false);
    expect(lf.has(GlobalRole.DIRECTOR_UNION)).toBe(false);
    expect(accountManageableRoles([GlobalRole.COORDINATOR]).size).toBe(0);
  });
});
