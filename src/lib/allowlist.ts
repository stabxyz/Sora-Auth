import { prisma } from '@/lib/db';

const SEED_ADMINS = ['566968627488620582', '679574739370770456'];
const SEED_MEMBERS = ['258113762903457793', '522363712414416896', '329150543794536449'];

export type AllowedUserRow = {
  id: string;
  note: string | null;
  addedBy: string | null;
  role: 'admin' | 'member';
  addedAt: Date;
};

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
      // Retry on next call if seeding failed (don't cache the failure).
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

export async function listAllowedUsers(): Promise<AllowedUserRow[]> {
  await ensureSeeded();
  const rows = await prisma.allowedDiscordUser.findMany({
    orderBy: [{ role: 'asc' }, { addedAt: 'asc' }],
  });
  return rows.map(normalizeRow);
}

export async function isAllowedUser(id: string): Promise<boolean> {
  if (!isValidDiscordId(id)) return false;
  await ensureSeeded();
  const row = await prisma.allowedDiscordUser.findUnique({ where: { id } });
  return Boolean(row);
}

export async function isAdmin(id: string | null | undefined): Promise<boolean> {
  if (!id || !isValidDiscordId(id)) return false;
  await ensureSeeded();
  const row = await prisma.allowedDiscordUser.findUnique({ where: { id } });
  return row?.role === 'admin';
}

export async function addAllowedUser(
  id: string,
  addedBy: string,
  note: string | null,
  role: 'admin' | 'member',
): Promise<AllowedUserRow> {
  await ensureSeeded();
  const row = await prisma.allowedDiscordUser.upsert({
    where: { id },
    create: { id, addedBy, note, role },
    update: { note: note ?? undefined, role },
  });
  return normalizeRow(row);
}

export async function setUserRole(
  id: string,
  role: 'admin' | 'member',
): Promise<AllowedUserRow | null> {
  await ensureSeeded();
  const existing = await prisma.allowedDiscordUser.findUnique({ where: { id } });
  if (!existing) return null;
  const row = await prisma.allowedDiscordUser.update({ where: { id }, data: { role } });
  return normalizeRow(row);
}

export async function removeAllowedUser(id: string): Promise<boolean> {
  await ensureSeeded();
  try {
    await prisma.allowedDiscordUser.delete({ where: { id } });
    return true;
  } catch {
    return false;
  }
}

export async function adminCount(): Promise<number> {
  await ensureSeeded();
  return prisma.allowedDiscordUser.count({ where: { role: 'admin' } });
}
