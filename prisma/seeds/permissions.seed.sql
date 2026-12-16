-- ============================================================================
-- SACDIA Permissions Seed
-- ============================================================================
-- Idempotent: uses INSERT ... ON CONFLICT DO UPDATE (upsert).
-- Run with: psql "$DATABASE_URL" -f prisma/seeds/permissions.seed.sql
--
-- Format: resource:action
-- Every permission here is referenced by @RequirePermissions() or
-- @SensitiveUserSubresource() decorators in the NestJS controllers.
-- ============================================================================

BEGIN;

-- ============================
-- Clubs
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('clubs:read', 'Read club information', true),
  ('clubs:create', 'Create new clubs', true),
  ('clubs:update', 'Update club information', true),
  ('clubs:delete', 'Delete clubs', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Club Sections
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('club_sections:read', 'Read club sections', true),
  ('club_sections:create', 'Create club sections', true),
  ('club_sections:update', 'Update club sections', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Club Roles
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('club_roles:read', 'Read club role assignments', true),
  ('club_roles:assign', 'Assign club roles to members', true),
  ('club_roles:revoke', 'Revoke club roles from members', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Coordination
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('coordination:manage', 'Manage coordination zones and coordinator assignments', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Users
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('users:read', 'Read basic user list', true),
  ('users:read_detail', 'Read detailed user information', true),
  ('users:update', 'Update user information', true),
  ('users:update_profile', 'Update own profile and picture', true),
  ('users:update_admin', 'Admin user management operations', true),
  ('users:create', 'Create new users (manual single creation with email invite)', true),
  ('users:bulk_create', 'Bulk create users from uploaded Excel/CSV file', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Classes
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('classes:read', 'Read class information', true),
  ('classes:update', 'Update class information and progress', true),
  ('classes:submit_progress', 'Enroll, progress, submit class evidence', true),
  ('classes:validate', 'DEPRECATED — superseded by validation:review (2026-04-22)', false)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Activities
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('activities:read', 'Read activities', true),
  ('activities:create', 'Create new activities', true),
  ('activities:update', 'Update activities', true),
  ('activities:delete', 'Delete activities', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Attendance
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('attendance:read', 'Read attendance records', true),
  ('attendance:manage', 'Manage attendance (mark, update)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- QR / Virtual Credentials
-- ============================
-- Deprecated 2026-04-28: `/qr/me*` no longer enforce a domain permission —
-- self-service routes only require JWT auth (Option A). The permission row is
-- kept but deactivated so existing role_permissions FK rows remain valid until
-- the next seed run purges them via role-permissions.seed.sql.
INSERT INTO permissions (permission_name, description, active) VALUES
  ('qr:issue_self', 'Issue and view the authenticated user QR credential', false),
  ('qr:validate', 'Validate QR credentials during scanning flows', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Finances
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('finances:read', 'Read financial records', true),
  ('finances:create', 'Create financial records', true),
  ('finances:update', 'Update financial records', true),
  ('finances:delete', 'Delete financial records', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Inventory
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('inventory:read', 'Read inventory items', true),
  ('inventory:create', 'Create inventory items', true),
  ('inventory:update', 'Update inventory items', true),
  ('inventory:delete', 'Delete inventory items', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Notifications
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('notifications:send', 'Send notifications to specific users', true),
  ('notifications:broadcast', 'Broadcast notifications to all users', true),
  ('notifications:club', 'Send notifications to club members', true),
  ('notifications:read_history', 'Read notification history', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Units
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('units:read', 'Read units', true),
  ('units:create', 'Create new units', true),
  ('units:update', 'Update units and membership', true),
  ('units:delete', 'Delete units', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- RBAC (Permissions & Roles management)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('permissions:read', 'Read permissions list', true),
  ('permissions:assign', 'Assign or revoke permissions to roles/users', true),
  ('roles:read', 'Read roles list', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Catalogs (Reference data)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('catalogs:read', 'Read catalog reference data', true),
  ('catalogs:create', 'Create catalog entries', true),
  ('catalogs:update', 'Update catalog entries', true),
  ('catalogs:delete', 'Delete catalog entries', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Honor Categories
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('honor_categories:read', 'Read honor categories', true),
  ('honor_categories:create', 'Create honor categories', true),
  ('honor_categories:update', 'Update honor categories', true),
  ('honor_categories:delete', 'Delete honor categories', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Honors (admin CRUD on honor definitions)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('honors:read', 'Read honor definitions (admin)', true),
  ('honors:create', 'Create honor definitions (admin)', true),
  ('honors:update', 'Update honor definitions (admin)', true),
  ('honors:delete', 'Delete honor definitions (admin)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Ecclesiastical Years
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('ecclesiastical_years:read', 'Read ecclesiastical years', true),
  ('ecclesiastical_years:create', 'Create ecclesiastical years', true),
  ('ecclesiastical_years:update', 'Update ecclesiastical years', true),
  ('ecclesiastical_years:delete', 'Delete ecclesiastical years', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Geography: Countries
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('countries:read', 'Read countries', true),
  ('countries:create', 'Create countries', true),
  ('countries:update', 'Update countries', true),
  ('countries:delete', 'Delete countries', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Geography: Unions
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('unions:read', 'Read unions', true),
  ('unions:create', 'Create unions', true),
  ('unions:update', 'Update unions', true),
  ('unions:delete', 'Delete unions', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Geography: Local Fields
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('local_fields:read', 'Read local fields (conferences/missions)', true),
  ('local_fields:create', 'Create local fields', true),
  ('local_fields:update', 'Update local fields and districts', true),
  ('local_fields:delete', 'Delete local fields and districts', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Geography: Churches
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('churches:read', 'Read churches', true),
  ('churches:create', 'Create churches', true),
  ('churches:update', 'Update churches', true),
  ('churches:delete', 'Delete churches', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Insurance
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('insurance:read', 'Read insurance records', true),
  ('insurance:create', 'Create insurance records', true),
  ('insurance:update', 'Update insurance records', true),
  ('insurance:review', 'Confirm, reject, or reverse insurance purchases in the effective Local Field', true),
  ('insurance:configure', 'Configure insurance products and cycles for a Local Field', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Evidence Folders
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('evidence_folders:read', 'Read evidence folders and files', true),
  ('evidence_folders:update', 'Upload/delete evidence files', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Annual Folder Templates
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('annual_folder_templates:create', 'Create annual folder templates', true),
  ('annual_folder_templates:read', 'Read annual folder templates', true),
  ('annual_folder_templates:update', 'Update annual folder templates', true),
  ('annual_folder_templates:delete', 'Delete annual folder templates', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Annual Folders Evaluation & Submission
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('annual_folders:evaluate', 'Evaluate annual folder sections (assign points)', true),
  ('annual_folders:read', 'Consult the annual folder review queue and folders (read-only)', true),
  ('annual_folders:submit', 'Submit entire annual folder for review (club director/secretariat only)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Award Categories
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('award_categories:create', 'Create award categories', true),
  ('award_categories:read', 'Read award categories', true),
  ('award_categories:update', 'Update award categories', true),
  ('award_categories:delete', 'Delete award categories', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Rankings (folder/club level — original)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('rankings:read', 'View club rankings and leaderboards', true),
  ('rankings:recalculate', 'Trigger rankings recalculate', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Member Rankings (8.4-A — enrollment ranking per member)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('member_rankings:read_self',    'Read own member ranking', true),
  ('member_rankings:read_section', 'Read section member rankings', true),
  ('member_rankings:read_club',    'Read club member rankings', true),
  ('member_rankings:read_lf',      'Read local field member rankings', true),
  ('member_rankings:read_union',   'Read union member rankings', true),
  ('member_rankings:read_division','Read division member rankings', true),
  ('member_rankings:read_global',  'Read all member rankings', true),
  ('member_ranking_weights:read',  'Read member ranking weights', true),
  ('member_ranking_weights:write', 'Write/CRUD member ranking weights', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Section Rankings (8.4-A — ranking per club section)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('section_rankings:read_club',   'Read club section rankings', true),
  ('section_rankings:read_lf',     'Read local field section rankings', true),
  ('section_rankings:read_union',  'Read union section rankings', true),
  ('section_rankings:read_division','Read division section rankings', true),
  ('section_rankings:read_global', 'Read all section rankings', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Investiture
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('investiture:read', 'Read investiture history and pending', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Certifications (catalog browse — broad read grant, original semantics)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('certifications:read', 'Browse certifications catalog', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Certifications (configurable engine — definition authoring and review)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('certifications:configure', 'Create/edit certification definitions, versions, eligibility rules and requirement trees (DRAFT only)', true),
  ('certifications:publish', 'Publish or retire a certification version', true),
  ('certifications:review', 'Review submitted certification requirements/closeouts', true),
  ('certifications:certify', 'Approve final certification review and mark member as certified', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Folders legacy permissions
-- ============================
-- Legacy /folders runtime and user-folder progression were retired before
-- production in favor of the canonical annual-folders flow. Rows remain only
-- for FK/history compatibility; active=false keeps them out of new grants.
INSERT INTO permissions (permission_name, description, active) VALUES
  ('folders:read', 'DEPRECATED — legacy folders catalog browse retired in favor of annual-folders', false),
  ('folders:manage', 'DEPRECATED — legacy folders catalog manage retired in favor of annual-folders', false)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- Corrective migration (Sprint C collision fix)
UPDATE permissions SET active = false, modified_at = now()
WHERE permission_name IN ('certifications:manage', 'folders:manage');

-- ============================
-- User Certifications (own domain, admin-level operations on user progression)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('user_certifications:read',   'Read any user certification progress (admin-level)', true),
  ('user_certifications:manage', 'Enroll user, update/delete certification progress (admin-level)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- User Folders legacy permissions
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('user_folders:read',   'DEPRECATED — legacy user folder enrollment/progress retired in favor of annual-folders', false),
  ('user_folders:manage', 'DEPRECATED — legacy user folder enrollment/progress retired in favor of annual-folders', false)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Geography: Districts
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('districts:read', 'Read districts', true),
  ('districts:create', 'Create districts', true),
  ('districts:update', 'Update districts', true),
  ('districts:delete', 'Delete districts', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- User Honors
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('user_honors:read', 'Read user honor records', true),
  ('user_honors:create', 'Create user honor records', true),
  ('user_honors:update', 'Update user honor records', true),
  ('user_honors:delete', 'Delete user honor records', true),
  ('user_honors:submit', 'Update honor progress and evidence', true),
  ('user_honors:validate', 'Approve/reject honor submissions', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Achievements
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('achievements:read', 'View achievements catalog and user progress', true),
  ('achievements:manage', 'Create, update, delete, and manage achievements', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Member of the Month
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('mom:read',      'Read member-of-month winners and history per section', true),
  ('mom:supervise', 'List member-of-month multi-section (admin/coordinator)', true),
  ('mom:evaluate',  'Trigger manual member-of-month evaluation (director)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Scoring Categories
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('scoring_categories:read',   'Read scoring categories for divisions, unions, and local fields', true),
  ('scoring_categories:manage', 'Create/update/delete scoring categories for unions and local fields', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Requests (own domain, migrated from clubs:*/club_roles:*)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('requests:read',   'Read transfer and role assignment requests', true),
  ('requests:review', 'Review (approve/reject) transfer and role assignment requests', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Dashboard
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('dashboard:read', 'Read dashboard summary', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Sensitive User Subresources (fine-grained)
-- Generated by @SensitiveUserSubresource(family, mode) decorator.
-- These also fall back to users:read_detail / users:update in the guard.
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('health:read', 'Read user health information', true),
  ('health:update', 'Update user health information', true),
  ('emergency_contacts:read', 'Read user emergency contacts', true),
  ('emergency_contacts:update', 'Update user emergency contacts', true),
  ('guardianship:read', 'Read user guardianship (family) info', true),
  ('guardianship:update', 'Update user guardianship (family) access', true),
  ('post_registration:read', 'Read user post-registration data', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Registration Assistance (global, field-level)
-- ============================
-- Used exclusively on POST step-1/2/3 complete endpoints to allow
-- field-level staff (director_lf, assistant_lf, admin, super-admin) to
-- complete post-registration on behalf of a third-party user.
-- Does NOT fall back to users:update — intentionally more restrictive.
INSERT INTO permissions (permission_name, description, active) VALUES
  ('registration:complete', 'Complete post-registration steps on behalf of another user', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Reports
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('reports:read', 'View and preview monthly reports', true),
  ('reports:download', 'Download generated reports', true),
  ('reports:submit', 'Draft, edit, generate and submit monthly reports', true),
  ('reports:update', 'Edit, regenerate and finalize quarterly and annual club reports', true),
  ('reports:write', 'Re-render the stored PDF of a generated or submitted monthly report', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Club Instances
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('club_instances:create', 'Register new club instance each year', true),
  ('club_instances:read', 'View club instance information', true),
  ('club_instances:update', 'Update club instance information', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Club Members (Membership Approval)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('club_members:approve', 'Aprobar solicitudes de membresía', true),
  ('club_members:reject', 'Rechazar solicitudes de membresía', true),
  ('club_members:list_pending', 'Ver solicitudes de membresía pendientes', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Camporees
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('camporees:read', 'View camporees information', true),
  ('camporees:register', 'Register/enroll club to camporees', true),
  ('camporees:register_active_section', 'Register the director active club section in a camporee', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- Camporees management (Sprint D)
INSERT INTO permissions (permission_name, description, active) VALUES
  ('camporees:create', 'Create new camporees', true),
  ('camporees:update', 'Update camporee information', true),
  ('camporees:delete', 'Delete/deactivate camporees', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Validation (own domain — Sprint E)
-- Coexists with classes:* and users:read_detail which remain active for their
-- respective modules (classes controller, users controller). These new permissions
-- are used exclusively by the validation controller.
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('validation:submit', 'Submit class/honor progress for review', true),
  ('validation:review', 'Approve or reject submitted progress', true),
  ('validation:read',   'Read pending reviews, history, and check eligibility', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Camporee Late Enrollment
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('attendance:approve_late', 'Approve or reject late camporee enrollments', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Resources
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('resources:create', 'Create resources', true),
  ('resources:read', 'Read resources', true),
  ('resources:update', 'Update resources', true),
  ('resources:delete', 'Delete resources', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Resource Categories
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('resource_categories:create', 'Create resource categories', true),
  ('resource_categories:read', 'Read resource categories', true),
  ('resource_categories:update', 'Update resource categories', true),
  ('resource_categories:delete', 'Delete resource categories', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================================================================
-- LEGACY PERMISSION SOFT-DELETE (Phase 3 — permission-scope-cleanup-phase-3)
-- ============================================================================
-- Retire the three legacy strings (`users:update`, `classes:update`,
-- `user_honors:update`) by flipping `active` to false. The rows remain in
-- place to preserve audit-log FK integrity (`role_permissions.permission_id`
-- and `users_permissions.permission_id` use ON DELETE CASCADE — a hard delete
-- would silently nuke history). All controllers, sensitive-family policies,
-- and seed grants have been migrated to the new intent-specific equivalents
-- (`users:update_profile`, `classes:submit_progress` / `classes:validate`,
-- `user_honors:submit` / `user_honors:validate`).
-- Idempotent: re-running the UPDATE is a no-op once the rows are inactive.
UPDATE permissions
SET active = false, modified_at = now()
WHERE permission_name IN ('users:update', 'classes:update', 'user_honors:update')
  AND active = true;

-- ============================
-- Ranking Weights (8.4-C)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('ranking_weights:read',  'Read ranking weight configurations', true),
  ('ranking_weights:write', 'Create/update/delete ranking weight overrides', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Materiales (órdenes de insumos)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('materiales:read', 'Ver catálogo y órdenes de materiales', true),
  ('materiales:create', 'Crear órdenes de materiales', true),
  ('materiales:approve', 'Revisar líneas y aprobar/cancelar órdenes', true),
  ('materiales:upload-receipt', 'Subir comprobantes de pago', true),
  ('materiales:validate-receipt', 'Aprobar/rechazar comprobantes', true),
  ('materiales:deliver', 'Marcar órdenes como entregadas', true),
  ('materiales:manage-inventory', 'CRUD de productos e inventario de materiales', true),
  ('materiales:configure', 'Editar configuración bancaria y de entrega', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Audit (global viewer — super-admin only)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('audit:read', 'Read the global audit log viewer (super-admin only)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Field Payment Orders (órdenes de pago territoriales: seguros + camporees)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('field-payment-orders:read', 'Read field payment orders within own scope', true),
  ('field-payment-orders:create', 'Issue group field payment orders for own club section', true),
  ('field-payment-orders:upload-proof', 'Upload payment proof for own field payment orders', true),
  ('field-payment-orders:cancel', 'Cancel own field payment orders before approval', true),
  ('field-payment-orders:review', 'Approve or reject field payment order proofs in the effective Local Field', true),
  ('field-payment-orders:configure', 'Manage Local Field payment instructions (bank/cashier) for payment orders', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Camporee Orders (pedidos de mercancía por camporee; cobra el Campo Local)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('camporee-orders:read', 'Read camporee order catalog, offerings and orders within own scope', true),
  ('camporee-orders:catalog-manage', 'Create and update the territorial camporee-order product library within own scope', true),
  ('camporee-orders:offering-configure', 'Configure camporee order settings and offerings for an organized camporee', true),
  ('camporee-orders:create', 'Issue or cancel camporee merchandise orders for own club section', true),
  ('camporee-orders:upload-proof', 'Upload payment proof for own camporee merchandise orders', true),
  ('camporee-orders:review', 'Approve or reject camporee order proofs in the effective Local Field', true),
  ('camporee-orders:authorize-without-proof', 'Mark a camporee order paid without proof (Local Field caja exception)', true),
  ('camporee-orders:deliver', 'Mark a camporee order delivered from Local Field to the club section', true),
  ('camporee-orders:distribute', 'Record delivery of a camporee-order line to the beneficiary member', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Camporee Supplies (insumos diarios por sección y slot; cobra el Campo Local)
-- ============================
INSERT INTO permissions (permission_name, description, active) VALUES
  ('camporee-supplies:read', 'Read camporee supply catalog, plans and reports within own scope', true),
  ('camporee-supplies:plan', 'Draft, submit and adjust the enrolled section supply plan', true),
  ('camporee-supplies:configure', 'Configure supply cutoff, delivery slots and products for an organized camporee', true),
  ('camporee-supplies:review-pay', 'Mark camporee supply payment documents paid or refunded in the effective Local Field', true),
  ('camporee-supplies:deliver', 'Record partial supply delivery from Local Field to the club section', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Family (Phase 3c: director-created minors and independent consent verification)
-- ============================
-- Same rows as migration 20261022130000_seed_family_permissions.
INSERT INTO permissions (permission_name, description, active) VALUES
  ('dependents:create', 'Register a minor in a club section under club custody', true),
  ('consent:verify', 'Verify the signed consent form of a minor without approving membership', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Service credentials (constancia de consejería: revisión y requisitos por cargo)
-- ============================
-- Same rows as migration 20261110130000_service_credentials_permissions.
INSERT INTO permissions (permission_name, description, active) VALUES
  ('service_credentials:review', 'Review counselor credentials of people in own scope (Local Field, coordinators, district pastors)', true),
  ('role_requirements:manage', 'Change the mode, start date and equivalent certification of a club role requirement', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- ============================
-- Club enrollments (validación de la inscripción anual de sección)
-- ============================
-- Same row as migration 20261111130000_club_enrollments_validate_permission.
INSERT INTO permissions (permission_name, description, active) VALUES
  ('club_enrollments:validate', 'Approve or reject the annual enrollment of club sections inside own scope (Local Field, Union, Division, coordinators, district pastors, admins)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

COMMIT;

-- ============================================================================
-- Verification
-- ============================================================================
SELECT COUNT(*) AS total_permissions FROM permissions WHERE active = true;
