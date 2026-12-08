import 'dotenv/config';
import { execFileSync } from 'node:child_process';

/**
 * P2-09: Read-only schema parity check between live DB (DATABASE_URL or DATABASE_URL_TEST)
 * and prisma/schema.prisma using `prisma migrate diff --exit-code`.
 * Usage:
 *   npx ts-node scripts/check-schema-parity.ts           # checks DATABASE_URL_TEST (safe default)
 *   npx ts-node scripts/check-schema-parity.ts --prod    # checks DATABASE_URL
 */
const useProd = process.argv.includes('--prod');
const envKey = useProd ? 'DATABASE_URL' : 'DATABASE_URL_TEST';
const url = process.env[envKey];
if (!url) {
  console.error(`[ERROR] ${envKey} is not set`);
  process.exit(1);
}

try {
  const out = execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'prisma',
      'migrate',
      'diff',
      '--from-url',
      url,
      '--to-schema-datamodel',
      'prisma/schema.prisma',
      '--exit-code',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  console.log(`SCHEMA_PARITY (${envKey}): OK — zero drift`);
  if (out.trim()) console.log(out.trim());
} catch (err: any) {
  const code = err?.status ?? 1;
  if (code === 2) {
    console.error(`SCHEMA_PARITY (${envKey}): DRIFT DETECTED`);
    if (err?.stdout) console.error(String(err.stdout).trim());
  } else {
    console.error(`SCHEMA_PARITY (${envKey}): ERROR (exit ${code})`);
    if (err?.stderr) console.error(String(err.stderr).trim());
  }
  process.exit(code);
}
