/**
 * Adding and removing an account's extra WhatsApp numbers, shared by the page (/pair/numbers) and the agent's tools.
 * One number per account unless an extension allows more (see extension.ts), which also gets a say in each add.
 */
import { accountStub, numberStub, unlockedNumber, type AuthEnv } from './auth.js';
import { ext, maxNumbers } from './extension.js';

type Who = { userId: string; dek: string | Buffer };
const dekOf = (who: Who) => (typeof who.dek === 'string' ? who.dek : who.dek.toString('base64'));

/** A new, not yet linked number. */
export async function addNumber(env: AuthEnv, who: Who, label: string): Promise<{ slot: number } | { error: string; status: number }> {
  const max = maxNumbers();
  if (max <= 1) return { error: 'This server is for one number.', status: 400 };
  const main = accountStub(env, who.userId);
  if ((await main.numbers()).length >= max) return { error: `You can link up to ${max} numbers.`, status: 400 };
  const refused = await ext().addingNumber?.(env, who.userId);
  if (refused) return { error: refused, status: 503 };
  const slot = await main.addNumber(label, max);
  if (!slot) { await ext().numberRemoved?.(env, who.userId, true); return { error: `You can link up to ${max} numbers.`, status: 400 }; }
  const { record } = await main.account();
  if (record) await numberStub(env, who.userId, slot).createAccount(record, await main.timezone());
  await ext().numberAdded?.(env, who.userId, slot);
  return { slot };
}

/** Unlink an extra number on WhatsApp's side and delete everything stored for it. The main number can't be removed. */
export async function removeNumber(env: AuthEnv, who: Who, slot: number): Promise<{ ok: true } | { error: string }> {
  const main = accountStub(env, who.userId);
  if (slot === 1 || !(await main.numbers()).some((n) => n.slot === slot)) return { error: 'No such extra number. The first number stays; to remove it, delete the whole account.' };
  await (await unlockedNumber(env, { userId: who.userId, dek: dekOf(who) }, slot)).destroy(); // unlocked, so it also unlinks on WhatsApp's side
  await main.dropNumber(slot);
  await ext().numberRemoved?.(env, who.userId, false);
  return { ok: true };
}
