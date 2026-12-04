// Removes what the integration tests leave in the local database: users with an @t.test address, the media
// projects only they belong to (deleted through the API, so files and rows go in the right order), and teams
// made by the tests. Dry run unless --apply is given.
// Run with: node --env-file=.env.local --import tsx scripts/clean-test-data.ts [--apply]
import { and, eq, inArray, like } from 'drizzle-orm';
import { buildApp } from '../src/server/app.js';
import { withDb } from '../src/db/client.js';
import { membership, project, team, teamMember, user } from '../src/db/schema.js';

const host = process.env.DB_HOST ?? '';
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) { console.error(`Refusing: DB_HOST is "${host}", not a local database.`); process.exit(1); }
const apply = process.argv.includes('--apply');
const admin = (process.env.ADMIN_EMAIL ?? '').toLowerCase();

const found = await withDb(async (db) => {
  const users = (await db.select({ id: user.id, email: user.email }).from(user).where(like(user.email, '%@t.test'))).filter((u) => u.email.toLowerCase() !== admin);
  const ids = users.map((u) => u.id);
  const members = ids.length ? await db.select({ projectId: membership.projectId, userId: membership.userId }).from(membership)
    .where(inArray(membership.projectId, db.select({ p: membership.projectId }).from(membership).where(inArray(membership.userId, ids)))) : [];
  const projectIds = [...new Set(members.map((m) => m.projectId))];
  // Only projects whose members are all test users (a real person's project is never touched).
  const mine = projectIds.filter((p) => members.filter((m) => m.projectId === p).every((m) => ids.includes(m.userId)));
  const projects = mine.length ? await db.select({ id: project.id, title: project.title }).from(project).where(inArray(project.id, mine)) : [];
  const tm = await db.select({ teamId: teamMember.teamId, userId: teamMember.userId }).from(teamMember);
  const teams = await db.select({ id: team.id, name: team.name }).from(team);
  const testTeams = teams.filter((t) => {
    const m = tm.filter((x) => x.teamId === t.id);
    return /^(T|Crew|Team) [0-9a-z]+$/.test(t.name) || (m.length > 0 && m.every((x) => ids.includes(x.userId)));
  });
  return { users, projects, testTeams };
});

console.log(`Test users: ${found.users.length}, their own projects: ${found.projects.length}, test teams: ${found.testTeams.length}${apply ? '' : '  (dry run: add --apply to delete)'}`);
if (!apply) process.exit(0);

const app = buildApp();
await app.ready();
for (const u of found.users) {
  const login = await app.inject({ method: 'POST', url: '/api/login', payload: { email: u.email, password: 'Test-password-123!' } });
  if (login.statusCode !== 200) continue; // not a test password: leave the account's projects to the cascade below
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const mineHere = await withDb((db) => db.select({ id: project.id, title: project.title }).from(project)
    .innerJoin(membership, and(eq(membership.projectId, project.id), eq(membership.userId, u.id))).where(inArray(project.id, found.projects.map((p) => p.id).concat('-'))));
  for (const p of mineHere) {
    const res = await app.inject({ method: 'DELETE', url: `/api/projects/${p.id}`, headers: { cookie }, payload: { confirmTitle: p.title, deleteFiles: true } });
    if (res.statusCode !== 200) console.warn(`Project "${p.title}" not deleted: ${res.statusCode} ${res.body}`);
  }
}
await withDb(async (db) => {
  if (found.testTeams.length) await db.delete(team).where(inArray(team.id, found.testTeams.map((t) => t.id)));
  if (found.users.length) await db.delete(user).where(inArray(user.id, found.users.map((u) => u.id)));
});
await app.close();
console.log('Done.');
