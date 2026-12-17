import { hash, verify } from '@node-rs/argon2';

// Algorithm.Argon2id; the package exports it as an ambient const enum, which
// verbatimModuleSyntax cannot import.
const ARGON2ID = 2;

/**
 * Argon2id with OWASP's minimum recommended parameters (19 MiB, t=2, p=1).
 * Chosen to stay affordable on a 2 GB VPS under concurrent logins while
 * remaining a strong memory-hard hash. Revisit when hardware allows.
 */
const OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burn the same time as a real verification when the account does not exist,
 * so login response time does not reveal which emails are registered.
 */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHash ??= hashPassword('mailora-timing-equaliser');
  await verifyPassword(await dummyHash, password);
  return false;
}
