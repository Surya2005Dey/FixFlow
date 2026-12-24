import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { UserError } from "./errors";

export const UPLOAD_DIR = path.join(process.cwd(), "uploads");

const TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};
const MAX_FILES = 5;
const MAX_SIZE = 25 * 1024 * 1024;
const MAX_TOTAL = 50 * 1024 * 1024;

/** Picks the real files out of a multi-file input and validates them. Call before creating records. */
export function readFiles(form: FormData, field = "files"): File[] {
  const files = form.getAll(field).filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length > MAX_FILES) throw new UserError(`Upload at most ${MAX_FILES} files.`);
  for (const f of files) {
    if (!TYPES[f.type]) throw new UserError(`${f.name}: only JPG, PNG, WebP, MP4, WebM or MOV files are allowed.`);
    if (f.size > MAX_SIZE) throw new UserError(`${f.name} is larger than 25 MB.`);
  }
  if (files.reduce((s, f) => s + f.size, 0) > MAX_TOTAL) throw new UserError("Files are larger than 50 MB in total.");
  return files;
}

export async function saveFiles(jobId: string, files: File[], kind: "PROBLEM" | "AFTER") {
  if (!files.length) return;
  await mkdir(UPLOAD_DIR, { recursive: true });
  for (const file of files) {
    const fileName = randomUUID() + TYPES[file.type];
    await writeFile(path.join(UPLOAD_DIR, fileName), Buffer.from(await file.arrayBuffer()));
    await db.attachment.create({
      data: { jobId, fileName, originalName: file.name.slice(0, 120), mime: file.type, size: file.size, kind },
    });
  }
}
