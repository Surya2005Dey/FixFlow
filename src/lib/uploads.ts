import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { head, put } from "@vercel/blob";
import { db } from "./db";
import { UserError } from "./errors";
import { CLOUD_PREFIX, CLOUD_STORED_NAME, MAX_FILES, MAX_SIZE, MAX_TOTAL, TYPES } from "./upload-rules";

export const UPLOAD_DIR = path.join(process.cwd(), "uploads");

/**
 * Vercel has no lasting disk and limits a request to 4.5 MB, so there the browser sends files
 * straight to private cloud storage. Elsewhere they are saved in ./uploads.
 * UPLOADS=blob tries the cloud path on your own computer.
 */
export const cloudUploads = () =>
  !!process.env.BLOB_READ_WRITE_TOKEN && (!!process.env.VERCEL || process.env.UPLOADS === "blob");

/** A file either came with the form, or the browser already put it in cloud storage. */
export type Upload = { name: string; type: string; size: number; file?: File; stored?: string };

/** Entries added by the browser after a direct upload. What storage says about them is what counts. */
async function alreadyStored(form: FormData): Promise<Upload[]> {
  if (!cloudUploads()) return [];
  const entries = form.getAll("uploaded");
  if (entries.length > MAX_FILES) throw new UserError(`Upload at most ${MAX_FILES} files.`);
  const failed = "A file did not finish uploading. Please choose it again.";
  const found: Upload[] = [];
  for (const entry of entries) {
    let sent: { pathname?: unknown; name?: unknown };
    try {
      sent = JSON.parse(String(entry));
    } catch {
      throw new UserError(failed);
    }
    const stored = String(sent?.pathname ?? "");
    if (!CLOUD_STORED_NAME.test(stored) || found.some((f) => f.stored === stored)) throw new UserError(failed);
    const info = await head(stored).catch(() => null);
    // A file belongs to one request only.
    if (!info || (await db.attachment.findFirst({ where: { fileName: stored }, select: { id: true } })))
      throw new UserError(failed);
    found.push({ name: String(sent.name ?? "file"), type: info.contentType, size: info.size, stored });
  }
  return found;
}

/** Picks the real files out of a form and validates them. Call before creating records. */
export async function readFiles(form: FormData, field = "files"): Promise<Upload[]> {
  const posted = form
    .getAll(field)
    .filter((f): f is File => f instanceof File && f.size > 0)
    .map((file) => ({ name: file.name, type: file.type, size: file.size, file }));
  const files: Upload[] = [...posted, ...(await alreadyStored(form))];
  if (files.length > MAX_FILES) throw new UserError(`Upload at most ${MAX_FILES} files.`);
  for (const f of files) {
    if (!TYPES[f.type]) throw new UserError(`${f.name}: only JPG, PNG, WebP, MP4, WebM or MOV files are allowed.`);
    if (f.size > MAX_SIZE) throw new UserError(`${f.name} is larger than 25 MB.`);
  }
  if (files.reduce((s, f) => s + f.size, 0) > MAX_TOTAL) throw new UserError("Files are larger than 50 MB in total.");
  return files;
}

/** Stores a file that came with the form and returns the name to remember it by. */
async function store(file: File) {
  const name = randomUUID() + TYPES[file.type];
  if (cloudUploads()) {
    const blob = await put(CLOUD_PREFIX + name, file, {
      access: "private",
      addRandomSuffix: true,
      contentType: file.type,
    });
    return blob.pathname;
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  await writeFile(path.join(UPLOAD_DIR, name), Buffer.from(await file.arrayBuffer()));
  return name;
}

export async function saveFiles(jobId: string, files: Upload[], kind: "PROBLEM" | "AFTER") {
  for (const f of files) {
    const fileName = f.stored ?? (await store(f.file!));
    await db.attachment.create({
      data: { jobId, fileName, originalName: f.name.slice(0, 120), mime: f.type, size: f.size, kind },
    });
  }
}
