/** The key that signs sessions and hashes one-time codes. A live site refuses a weak one. */
export function sessionSecret() {
  const secret = process.env.SESSION_SECRET ?? "";
  if (!secret) throw new Error("SESSION_SECRET is not set. Copy .env.example to .env.");
  if (process.env.NODE_ENV === "production" && (secret.length < 32 || secret.startsWith("change-me")))
    throw new Error("Set SESSION_SECRET to a long random value (32+ characters) before running in production.");
  return secret;
}
