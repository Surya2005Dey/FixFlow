// Kept separate from auth.ts so scripts can use it outside Next.js.
import bcrypt from "bcryptjs";

export const hashPassword = (password: string) => bcrypt.hash(password, 10);
