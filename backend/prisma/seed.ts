/**
 * Seeds the RBAC matrix: the permission catalogue and the five system roles.
 *
 * Idempotent, and deliberately conservative about the matrix. Permissions and
 * roles are upserted, because their definitions live in code. Role→permission
 * GRANTS are only created when absent — never updated — because once the system
 * is live a superadmin edits the matrix through the API, and a redeploy must not
 * silently revert a deliberate change (schema §5).
 *
 * Run with:  npm run db:seed
 */

import { PrismaClient, type AccessCondition, type Prisma } from '@prisma/client';
import { DEFAULT_ROLE_GRANTS, PERMISSION_CATALOGUE } from '../src/auth/permission.catalogue';

const prisma = new PrismaClient();

interface SystemRoleSeed {
  key: string;
  name: string;
  description: string;
  baseRole: 'SUPERADMIN' | 'ADMIN' | 'TEACHER' | 'STUDENT' | 'PARENT';
  /** CHECK in the database: admin-type roles must require MFA. */
  requiresMfa: boolean;
  allowedScopeTypes: Array<'INSTITUTION' | 'LEVEL' | 'FACULTY' | 'DEPARTMENT' | 'CLASS_GROUP'>;
}

const SYSTEM_ROLES: SystemRoleSeed[] = [
  {
    key: 'SUPERADMIN',
    name: 'Super Administrator',
    description: 'Unrestricted access to every module, level and record, plus system configuration.',
    baseRole: 'SUPERADMIN',
    requiresMfa: true,
    allowedScopeTypes: ['INSTITUTION'],
  },
  {
    key: 'ADMIN',
    name: 'Administrator',
    description:
      'Manages a level or department: enrollment, teachers, timetables, reports and attendance for their scope.',
    baseRole: 'ADMIN',
    requiresMfa: true,
    allowedScopeTypes: ['INSTITUTION', 'LEVEL', 'FACULTY', 'DEPARTMENT'],
  },
  {
    key: 'TEACHER',
    name: 'Teacher',
    description: 'Teaches assigned courses: attendance, marks entry, parent communication.',
    baseRole: 'TEACHER',
    requiresMfa: false,
    allowedScopeTypes: ['INSTITUTION'],
  },
  {
    key: 'STUDENT',
    name: 'Student',
    description: 'Views their own timetable, attendance, results and fee status.',
    baseRole: 'STUDENT',
    requiresMfa: false,
    allowedScopeTypes: ['INSTITUTION'],
  },
  {
    key: 'PARENT',
    name: 'Parent / Guardian',
    description: 'Views linked children’s records, communicates with staff and pays fees.',
    baseRole: 'PARENT',
    requiresMfa: false,
    allowedScopeTypes: ['INSTITUTION'],
  },
];

async function seedPermissions(): Promise<Map<string, string>> {
  const byCode = new Map<string, string>();

  for (const definition of PERMISSION_CATALOGUE) {
    const permission = await prisma.permission.upsert({
      where: { code: definition.code },
      create: {
        code: definition.code,
        module: definition.module,
        description: definition.description,
        allowedBaseRoles: [...definition.allowedBaseRoles],
        isFinancial: 'isFinancial' in definition ? definition.isFinancial : false,
        requiresStepUp: 'requiresStepUp' in definition ? definition.requiresStepUp : false,
      },
      update: {
        module: definition.module,
        description: definition.description,
        allowedBaseRoles: [...definition.allowedBaseRoles],
        isFinancial: 'isFinancial' in definition ? definition.isFinancial : false,
        requiresStepUp: 'requiresStepUp' in definition ? definition.requiresStepUp : false,
      },
    });
    byCode.set(permission.code, permission.id);
  }

  return byCode;
}

async function seedRoles(): Promise<Map<string, string>> {
  const byKey = new Map<string, string>();

  for (const role of SYSTEM_ROLES) {
    const created = await prisma.role.upsert({
      where: { key: role.key },
      create: {
        key: role.key,
        name: role.name,
        description: role.description,
        baseRole: role.baseRole,
        isSystem: true,
        requiresMfa: role.requiresMfa,
        allowedScopeTypes: role.allowedScopeTypes,
      },
      // baseRole and isSystem are intentionally NOT updated: a system role's
      // identity must not drift underneath existing assignments.
      update: {
        name: role.name,
        description: role.description,
        allowedScopeTypes: role.allowedScopeTypes,
      },
    });
    byKey.set(created.key, created.id);
  }

  return byKey;
}

/**
 * Creates grants only where none exists. An existing grant is left exactly as
 * the superadmin last set it.
 */
async function grant(
  roleId: string,
  permissionId: string,
  accessCondition: AccessCondition,
): Promise<boolean> {
  const existing = await prisma.rolePermission.findUnique({
    where: { roleId_permissionId: { roleId, permissionId } },
  });

  if (existing) return false;

  await prisma.rolePermission.create({
    data: { roleId, permissionId, accessCondition },
  });
  return true;
}

async function main(): Promise<void> {
  console.log('Seeding RBAC matrix…');

  const permissionIds = await seedPermissions();
  console.log(`  permissions: ${permissionIds.size} upserted`);

  const roleIds = await seedRoles();
  console.log(`  roles:       ${roleIds.size} upserted`);

  let created = 0;
  let preserved = 0;

  // SUPERADMIN holds every permission the guard rails allow it to hold —
  // which is not quite "every permission".
  //
  // A few codes are PARENT-only by nature: feedback.submit means "a parent
  // files a complaint about their child", and appointments.book means "a
  // parent asks a teacher for a meeting". A superadmin has no child in the
  // system, so those are meaningless for them, and the allowed_base_roles
  // guard rail on each permission says so. Granting them anyway is refused by
  // a trigger, correctly.
  const superadminId = roleIds.get('SUPERADMIN');
  if (!superadminId) throw new Error('SUPERADMIN role missing after seeding');

  let superadminSkipped = 0;

  for (const definition of PERMISSION_CATALOGUE) {
    // Widened deliberately: the catalogue is `as const`, so an entry declared
    // ['PARENT'] has type readonly ["PARENT"] and .includes('SUPERADMIN') is a
    // compile error rather than simply false.
    const allowedBaseRoles: readonly string[] = definition.allowedBaseRoles;

    if (!allowedBaseRoles.includes('SUPERADMIN')) {
      superadminSkipped++;
      continue;
    }

    const permissionId = permissionIds.get(definition.code);
    if (!permissionId) throw new Error(`Permission ${definition.code} is not in the catalogue`);

    (await grant(superadminId, permissionId, 'ANY_IN_SCOPE')) ? created++ : preserved++;
  }

  if (superadminSkipped > 0) {
    console.log(`  superadmin:  ${superadminSkipped} permission(s) not applicable to the role`);
  }

  for (const [roleKey, grants] of Object.entries(DEFAULT_ROLE_GRANTS)) {
    const roleId = roleIds.get(roleKey);
    if (!roleId) throw new Error(`Role ${roleKey} missing after seeding`);

    for (const [code, condition] of grants) {
      const permissionId = permissionIds.get(code);
      if (!permissionId) throw new Error(`Permission ${code} is not in the catalogue`);

      (await grant(roleId, permissionId, condition)) ? created++ : preserved++;
    }
  }

  console.log(`  grants:      ${created} created, ${preserved} left untouched`);
  console.log('Done.');
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });

// Keeps the Prisma namespace import meaningful for future typed seed data.
export type SeedPrisma = Prisma.TransactionClient;
