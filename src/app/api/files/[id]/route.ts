import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { get } from "@vercel/blob";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { CLOUD_PREFIX } from "@/lib/upload-rules";
import { UPLOAD_DIR } from "@/lib/uploads";

export const dynamic = "force-dynamic";

const SERVABLE = ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "video/quicktime"];
const notFound = () => new Response("Not found", { status: 404 });

/** A single "bytes=a-b" range. null = serve the whole file, "invalid" = 416. */
function parseRange(header: string | null, size: number) {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : "invalid";
}

/** A file kept in private cloud storage is passed through, so the access check above always applies. */
async function fromCloud(request: Request, pathname: string, headers: Record<string, string>) {
  const range = request.headers.get("range");
  const wanted = range && /^bytes=(\d+-\d*|-\d+)$/.test(range) ? range : null;
  let found;
  try {
    found = await get(pathname, { access: "private", headers: wanted ? { range: wanted } : undefined });
  } catch (e) {
    if (wanted) return new Response(null, { status: 416, headers });
    throw e;
  }
  if (!found || found.statusCode !== 200) return notFound();
  const length = found.headers.get("content-length");
  if (length) headers["Content-Length"] = length;
  const part = found.headers.get("content-range");
  if (part) headers["Content-Range"] = part;
  if (request.method === "HEAD") await found.stream.cancel();
  return new Response(request.method === "HEAD" ? null : found.stream, { status: part ? 206 : 200, headers });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const file = await db.attachment.findUnique({
    where: { id },
    select: { fileName: true, mime: true, job: { select: { technicianId: true, trackToken: true } } },
  });
  if (!file) return notFound();

  if (new URL(request.url).searchParams.get("t") !== file.job.trackToken) {
    const user = await currentUser();
    const allowed =
      user?.role === "ADMIN" || (user?.role === "TECHNICIAN" && user.id === file.job.technicianId);
    if (!allowed) return notFound();
  }


  const headers: Record<string, string> = {
    "Content-Type": SERVABLE.includes(file.mime) ? file.mime : "application/octet-stream",
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=3600",
    "Accept-Ranges": "bytes",
  };

  if (file.fileName.startsWith(CLOUD_PREFIX)) return fromCloud(request, file.fileName, headers);

  const filePath = path.join(UPLOAD_DIR, path.basename(file.fileName));
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) return notFound();

  const range = parseRange(request.headers.get("range"), info.size);
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${info.size}` } });
  }
  const { start, end } = range ?? { start: 0, end: info.size - 1 };
  headers["Content-Length"] = String(end - start + 1);
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;

  const body =
    request.method === "HEAD" || info.size === 0
      ? null
      : (Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream<Uint8Array>);
  return new Response(body, { status: range ? 206 : 200, headers });
}
