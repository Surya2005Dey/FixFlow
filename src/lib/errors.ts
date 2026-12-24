/** An error whose message is safe to show to the user. */
export class UserError extends Error {}

export type ActionState = { error?: string; ok?: string };

/** Turns UserError into form state; anything else is rethrown (keeps Next redirects working). */
export async function guard(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const ok = await fn();
    return { ok: ok || undefined };
  } catch (e) {
    if (e instanceof UserError) return { error: e.message };
    throw e;
  }
}
