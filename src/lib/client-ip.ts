import { headers } from "next/headers";

/** The visitor's address. server.mjs overwrites this header, so a visitor cannot fake it. */
export async function clientIp() {
  return (await headers()).get("x-forwarded-for") || "local";
}
