/**
 * Adding and removing a person's extra WhatsApp numbers, shared by the page (/pair/numbers) and the agent's tools,
 * so both take a seat, copy the account record and give the seat back the same way.
 */
import { MAX_NUMBERS, accountStub, isSingleUser, numberStub, seatRegistry, signupLimitOf, unlockedNumber, type AuthEnv } from './auth.js';

type Who = { userId: string; dek: string | Buffer };
const dekOf = (who: Who) => (typeof who.dek === 'string' ? who.dek : who.dek.toString('base64'));

/** A new, not yet linked number. `seats` is the count of taken seats after this one, for the page's cache. */
export async function addNumber(env: AuthEnv, who: Who, label: string): Promise<{ slot: number; seats: number } | { error: string; status: number }> {
  if (isSingleUser(env)) return { error: 'This server is for one number.', status: 400 };
  const main = accountStub(env, who.userId);
  if ((await main.numbers()).length >= MAX_NUMBERS) return { error: `You can link up to ${MAX_NUMBERS} numbers.`, status: 400 };
  const seat = await seatRegistry(env).claim(signupLimitOf(env));
  if (!seat.ok) return { error: 'This service is full right now, so there is no room for another number.', status: 503 };
  const slot = await main.addNumber(label, MAX_NUMBERS);
  if (!slot) { await seatRegistry(env).release(true); return { error: `You can link up to ${MAX_NUMBERS} numbers.`, status: 400 }; }
  const { record } = await main.account();
  if (record) await numberStub(env, who.userId, slot).createAccount(record, await main.timezone());
  return { slot, seats: seat.count };
}

/** Unlink an extra number on WhatsApp's side and delete everything stored for it. The main number can't be removed. */
export async function removeNumber(env: AuthEnv, who: Who, slot: number): Promise<{ seats: number } | { error: string }> {
  const main = accountStub(env, who.userId);
  if (slot === 1 || !(await main.numbers()).some((n) => n.slot === slot)) return { error: 'No such extra number. The first number stays; to remove it, delete the whole account.' };
  await (await unlockedNumber(env, { userId: who.userId, dek: dekOf(who) }, slot)).destroy(); // unlocked, so it also unlinks on WhatsApp's side
  await main.dropNumber(slot);
  return { seats: await seatRegistry(env).release() };
}
