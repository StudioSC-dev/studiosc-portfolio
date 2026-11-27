/**
 * The CV build check, run by `npm run build` before `next build`: a CV marked
 * ready in content/people.ts must exist under public/, so a ready CV never
 * links to a missing file.
 *
 *   npx tsx scripts/check-cv.ts
 */
import { statSync } from "node:fs";
import path from "node:path";
import { PEOPLE, type Person } from "../content/people";

/**
 * What is wrong with one ready CV under `root`/public, or null: its path must
 * resolve inside public/ and name a regular file, not a directory.
 */
function cvProblem(person: Person, root: string): string | null {
  const publicDir = path.resolve(root, "public");
  const file = path.resolve(publicDir, ...person.cv.path.split("/"));
  const where = `public${person.cv.path}`;
  if (!file.startsWith(publicDir + path.sep))
    return `${person.name}'s CV path ${person.cv.path} is outside public/`;
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat)
    return `${person.name}'s CV is marked ready, but ${where} is missing`;
  if (!stat.isFile())
    return `${person.name}'s CV is marked ready, but ${where} is not a file`;
  return null;
}

/** One line per ready CV whose file is missing, or is not a file, under `root`/public. */
export function missingCvs(people: readonly Person[], root: string): string[] {
  return people
    .filter((person) => person.cv.ready)
    .map((person) => cvProblem(person, root))
    .filter((problem): problem is string => problem !== null);
}

if (require.main === module) {
  const missing = missingCvs(PEOPLE, process.cwd());
  for (const line of missing) console.error(`CV check: ${line}`);
  process.exit(missing.length ? 1 : 0);
}
