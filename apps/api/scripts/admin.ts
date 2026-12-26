/**
 * Platform administrators (ADR-0017). The only way to grant or revoke the
 * role: no web path can create an administrator.
 *
 *   npm run admin -w @mailora/api -- list
 *   npm run admin -w @mailora/api -- grant someone@example.com --note "Founder"
 *   npm run admin -w @mailora/api -- reset-totp someone@example.com
 *   npm run admin -w @mailora/api -- revoke someone@example.com
 *
 * `grant` and `reset-totp` print a new authenticator secret once, on this
 * terminal only. Add it to an authenticator app, then sign in to Mailora
 * and open /admin. Each change is written to the audit log.
 *
 * Needs DATABASE_MIGRATION_URL: the administrator tables are closed to the
 * application role. The secret is stored for the owner role only, and codes
 * are checked inside the database, so no encryption key is involved.
 */
import pg from 'pg';
import { base32Decode, newTotpSecret, totpUri } from '../src/lib/totp.js';

const say = (line: string) => process.stdout.write(`${line}\n`);

const [command, emailArg] = process.argv.slice(2);
const noteIndex = process.argv.indexOf('--note');
const note = noteIndex > 0 ? (process.argv[noteIndex + 1] ?? null) : null;

const url = process.env.DATABASE_MIGRATION_URL;
if (!url) throw new Error('Set DATABASE_MIGRATION_URL');

const usage = () => {
  say('Usage: admin <list | grant EMAIL [--note TEXT] | reset-totp EMAIL | revoke EMAIL>');
  process.exitCode = 2;
};

const client = new pg.Client({ connectionString: url });
await client.connect();

async function findUser(email: string) {
  const { rows } = await client.query<{
    id: string;
    email: string;
    verified: boolean;
    locked: boolean;
  }>(
    `select id, email, email_verified_at is not null as verified, locked_at is not null as locked
     from users where email = lower(trim($1))`,
    [email],
  );
  const user = rows[0];
  if (!user) throw new Error('No Mailora account has that email address.');
  return user;
}

async function audit(action: string, userId: string, metadata: Record<string, unknown>) {
  await client.query(
    `insert into audit_logs (organisation_id, actor_user_id, action, target_type, target_id, metadata, is_platform_action)
     values (null, null, $1, 'user', $2, $3, true)`,
    [action, userId, JSON.stringify({ via: 'cli', ...metadata })],
  );
}

function printSecret(email: string, secret: string) {
  say('');
  say('Add this to an authenticator app (shown once):');
  say(`  Secret: ${secret.replace(/(.{4})/g, '$1 ').trim()}`);
  say(`  URI:    ${totpUri(secret, email)}`);
  say('');
  say('Then sign in to Mailora and open /admin.');
}

try {
  switch (command) {
    case 'list': {
      const { rows } = await client.query<{
        email: string;
        granted_at: Date;
        revoked_at: Date | null;
        note: string | null;
      }>(
        `select u.email, p.granted_at, p.revoked_at, p.note
         from platform_admins p join users u on u.id = p.user_id order by p.granted_at`,
      );
      if (rows.length === 0) say('No platform administrators.');
      for (const r of rows) {
        const state = r.revoked_at ? `revoked ${r.revoked_at.toISOString()}` : 'active';
        say(
          `${r.email}  ${state}  granted ${r.granted_at.toISOString()}${r.note ? `  (${r.note})` : ''}`,
        );
      }
      break;
    }
    case 'grant':
    case 'reset-totp': {
      if (!emailArg) {
        usage();
        break;
      }
      const user = await findUser(emailArg);
      if (!user.verified) throw new Error('Verify the account’s email address first.');
      if (user.locked) throw new Error('The account is locked.');
      const secret = newTotpSecret();
      const raw = base32Decode(secret);
      await client.query('begin');
      if (command === 'grant') {
        await client.query(
          `insert into platform_admins (user_id, totp_secret, note) values ($1, $2, $3)
           on conflict (user_id) do update set totp_secret = excluded.totp_secret,
             last_totp_step = null, code_failures = 0, code_failures_since = null,
             revoked_at = null, granted_at = now(), note = excluded.note`,
          [user.id, raw, note],
        );
      } else {
        const { rowCount } = await client.query(
          `update platform_admins set totp_secret = $2, last_totp_step = null,
             code_failures = 0, code_failures_since = null
           where user_id = $1 and revoked_at is null`,
          [user.id, raw],
        );
        if (rowCount === 0) throw new Error('That account is not an active administrator.');
      }
      // A new secret ends the admin sessions opened with the old one.
      await client.query('delete from admin_sessions where user_id = $1', [user.id]);
      await audit(command === 'grant' ? 'admin.granted' : 'admin.totp_reset', user.id, {
        note,
      });
      await client.query('commit');
      say(
        command === 'grant' ? `${user.email} is now a platform administrator.` : 'New secret set.',
      );
      printSecret(user.email, secret);
      break;
    }
    case 'revoke': {
      if (!emailArg) {
        usage();
        break;
      }
      const user = await findUser(emailArg);
      await client.query('begin');
      const { rowCount } = await client.query(
        'update platform_admins set revoked_at = now() where user_id = $1 and revoked_at is null',
        [user.id],
      );
      await client.query('delete from admin_sessions where user_id = $1', [user.id]);
      if (rowCount) await audit('admin.revoked', user.id, {});
      await client.query('commit');
      say(
        rowCount ? `${user.email} is no longer an administrator.` : 'Not an active administrator.',
      );
      break;
    }
    default:
      usage();
  }
} catch (err) {
  await client.query('rollback').catch(() => {});
  say(`Error: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
