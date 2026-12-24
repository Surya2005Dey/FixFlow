import { UserError } from "@/lib/errors";

/** Server-side rule for a new password. bcrypt ignores everything after 72 bytes. */
export function checkNewPassword(password: string) {
  if (password.length < 8 || Buffer.byteLength(password) > 72)
    throw new UserError("Use a password of 8 to 72 characters.");
}
