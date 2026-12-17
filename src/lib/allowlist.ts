import { prisma } from '@/lib/db';

const SEED_ADMINS = ['566968627488620582', '679574739370770456'];
const SEED_MEMBERS = ['258113762903457793', '522363712414416896', '329150543794536449'];

export type Role = 'admin' | 'member';

export type AllowedUserRow = {
  id: string;
  note: string | null;
  addedBy: string | null;
  role: Role;
  addedAt: Date;
};

export class AdminFloorError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

export function isValidDiscordId(id: string): boolean {
  return /^\d{17,20}$/.test(id);
}

let seedPromise: Promise<void> | null = null;
async function ensureSeeded(): Promise<void> {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    try {
      const count = await prisma.allowedDiscordUser.count();
      if (count > 0) return;
      const now = new Date();
      const rows = [
        ...SEED_ADMINS.map((id) => ({
          id,
          role: 'admin',
          addedBy: 'seed',
          note: null,
          addedAt: now,
        })),
        ...SEED_MEMBERS.map((id) => ({
          id,
          role: 'member',
          addedBy: 'seed',
          note: null,
          addedAt: now,
        })),
      ];
      await prisma.allowedDiscordUser.createMany({ data: rows, skipDuplicates: true });
    } catch (e) {
      seedPromise = null;
      throw e;
    }
  })();
  return seedPromise;
}

function normalizeRow(r: {
  id: string;
  note: string | null;
  addedBy: string | null;
  role: string;
  addedAt: Date;
}): AllowedUserRow {
  return {
    id: r.id,
    note: r.note,
    addedBy: r.addedBy,
    role: r.role === 'admin' ? 'admin' : 'member',
    addedAt: r.addedAt,
  };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function assertAdminFloor(tx: Tx): Promise<void> {
  const admins = await tx.allowedDiscordUser.count({ where: { role: 'admin' } });
  if (admins < 1) {
    throw new AdminFloorError('operation would leave zero admins');
  }
}

export async function listAllowedUsers(): Promise<AllowedUserRow[]> {
  await ensureSeeded();
  const rows = await prisma.allowedDiscordUser.findMany({
    orderBy: [{ role: 'asc' }, { addedAt: 'asc' }],
  });
  return rows.map(normalizeRow);
}

export async function getAllowedUser(id: string): Promise<AllowedUserRow | null> {
  if (!isValidDiscordId(id)) return null;
  await ensureSeeded();
  const row = await prisma.allowedDiscordUser.findUnique({ where: { id } });
  return row ? normalizeRow(row) : null;
}

export async function isAllowedUser(id: string): Promise<boolean> {
  return (await getAllowedUser(id)) !== null;
}

export async function isAdmin(id: string | null | undefined): Promise<boolean> {
  if (!id || !isValidDiscordId(id)) return false;
  const row = await getAllowedUser(id);
  return row?.role === 'admin';
}

/**
 * Create a new allowlist entry.
 * - If the id already exists, update ONLY the note; role is NOT changed by POST.
 *   (Role changes go through setUserRole / the PATCH endpoint.)
 * - Transactional admin-floor check prevents concurrent paths to zero admins.
 */
export async function addAllowedUser(
  id: string,
  addedBy: string,
  note: string | null,
  role: Role,
): Promise<{ row: AllowedUserRow; created: boolean }> {
  await ensureSeeded();
  return prisma.$transaction(async (tx) => {
    const existing = await tx.allowedDiscordUser.findUnique({ where: { id } });
    if (existing) {
      const updated = await tx.allowedDiscordUser.update({
        where: { id },
        data: { note: note ?? undefined },
      });
      await assertAdminFloor(tx);
      return { row: normalizeRow(updated), created: false };
    }
    const row = await tx.allowedDiscordUser.create({
      data: { id, addedBy, note, role },
    });
    await assertAdminFloor(tx);
    return { row: normalizeRow(row), created: true };
  });
}

/**
 * Change the role of an existing user.
 * - Returns null if the user does not exist.
 * - Throws AdminFloorError if the change would leave zero admins.
 */
export async function setUserRole(id: string, role: Role): Promise<AllowedUserRow | null> {
  await ensureSeeded();
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.allowedDiscordUser.findUnique({ where: { id } });
      if (!existing) return null;
      const row = await tx.allowedDiscordUser.update({
        where: { id },
        data: { role },
      });
      await assertAdminFloor(tx);
      return normalizeRow(row);
    });
  } catch (e) {
    if (e instanceof AdminFloorError) throw e;
    // Prisma P2025 can race if another writer deleted the row between
    // findUnique and update.
    const code = (e as { code?: string })?.code;
    if (code === 'P2025') return null;
    throw e;
  }
}

/**
 * Remove a user.
 * - Returns false if not found.
 * - Throws AdminFloorError if the removal would leave zero admins.
 */
export async function removeAllowedUser(id: string): Promise<boolean> {
  await ensureSeeded();
  try {
    await prisma.$transaction(async (tx) => {
      await tx.allowedDiscordUser.delete({ where: { id } });
      await assertAdminFloor(tx);
    });
    return true;
  } catch (e) {
    if (e instanceof AdminFloorError) throw e;
    const code = (e as { code?: string })?.code;
    if (code === 'P2025') return false;
    throw e;
  }
}

export async function adminCount(): Promise<number> {
  await ensureSeeded();
  return prisma.allowedDiscordUser.count({ where: { role: 'admin' } });
}
