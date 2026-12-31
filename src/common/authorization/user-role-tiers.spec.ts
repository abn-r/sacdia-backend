import { GlobalRole } from './roles';
import {
  accountManageableRoles,
  resolveAllowedTargetRoles,
} from './user-role-tiers';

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

describe('resolveAllowedTargetRoles', () => {
  it('lets assistant-admin create what admin creates (decision 2026-11-05), never admin', () => {
    const fromAssistant = resolveAllowedTargetRoles(['assistant-admin']);

    expect(fromAssistant).toEqual(resolveAllowedTargetRoles(['admin']));
    expect(fromAssistant).toContain('director-dia');
    expect(fromAssistant).not.toContain('admin');
    expect(fromAssistant).not.toContain('assistant-admin');
  });
});
