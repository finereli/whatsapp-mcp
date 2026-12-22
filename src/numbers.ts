/**
 * Adding and removing a person's extra WhatsApp numbers, shared by the page (/pair/numbers) and the agent's tools,
 * so both take a seat, copy the account record and give the seat back the same way.
 */
import { MAX_NUMBERS, accountStub, isSingleUser, numberStub, seatRegistry, signupLimitOf, unlockedNumber, type AuthEnv } from './auth.js';
import { isPaid, type Plan } from './limits.js';

type Who = { userId: string; dek: string | Buffer };
const dekOf = (who: Who) => (typeof who.dek === 'string' ? who.dek : who.dek.toString('base64'));

/** A new, not yet linked number. `seats` is the count of taken seats after this one, for the page's cache. */
export async function addNumber(env: AuthEnv, who: Who, label: string): Promise<{ slot: number; seats: number } | { error: string; status: number }> {
  if (isSingleUser(env)) return { error: 'This server is for one number.', status: 400 };
  const main = accountStub(env, who.userId);
  if ((await main.numbers()).length >= MAX_NUMBERS) return { error: `You can link up to ${MAX_NUMBERS} numbers.`, status: 400 };
  const seat = await seatRegistry(env).claim(signupLimitOf(env), who.userId); // a paid account always has room
  if (!seat.ok) return { error: 'This service is full right now, so there is no room for another number.', status: 503 };
  const slot = await main.addNumber(label, MAX_NUMBERS);
  if (!slot) { await seatRegistry(env).release(true, who.userId); return { error: `You can link up to ${MAX_NUMBERS} numbers.`, status: 400 }; }
  const { record } = await main.account();
  if (record) {
    const stub = numberStub(env, who.userId, slot);
    await stub.createAccount(record, await main.timezone());
    const plan = await main.plan();
    if (plan) await stub.setPlan(plan); // a paid account's new number is paid too
  }
  return { slot, seats: seat.count };
}

/**
 * The payment provider says an account's plan changed: record it on every one of its numbers, and move its seats
 * in or out of the paid count, so paid accounts don't take seats from SIGNUP_LIMIT.
 */
export async function applyPlan(env: AuthEnv, userId: string, plan: Plan | null): Promise<void> {
  const main = accountStub(env, userId);
  if (!(await main.account()).record) return;
  // a second subscription ending (bought twice, one cancelled) doesn't undo the one still paying
  const now = await main.plan();
  if (!isPaid(plan) && isPaid(now) && now?.ref && plan?.ref && now.ref !== plan.ref) return;
  const numbers = await main.numbers();
  for (const n of numbers) await numberStub(env, userId, n.slot).setPlan(plan);
  await seatRegistry(env).setPaid(userId, isPaid(plan) ? numbers.length : 0);
}

/** Unlink an extra number on WhatsApp's side and delete everything stored for it. The main number can't be removed. */
export async function removeNumber(env: AuthEnv, who: Who, slot: number): Promise<{ seats: number } | { error: string }> {
  const main = accountStub(env, who.userId);
  if (slot === 1 || !(await main.numbers()).some((n) => n.slot === slot)) return { error: 'No such extra number. The first number stays; to remove it, delete the whole account.' };
  await (await unlockedNumber(env, { userId: who.userId, dek: dekOf(who) }, slot)).destroy(); // unlocked, so it also unlinks on WhatsApp's side
  await main.dropNumber(slot);
  return { seats: await seatRegistry(env).release(false, who.userId) };
}
