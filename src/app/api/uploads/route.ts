// Gives a signed-in or phone-verified visitor a short-lived permit to upload one file to storage.
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { currentUser } from "@/lib/auth";
import { clientIp } from "@/lib/client-ip";
import { UserError } from "@/lib/errors";
import { verifiedContacts } from "@/lib/phone-session";
import { rateLimit } from "@/lib/rate-limit";
import { CLOUD_UPLOAD_NAME, MAX_SIZE, TYPES } from "@/lib/upload-rules";
import { cloudUploads } from "@/lib/uploads";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!cloudUploads()) return new Response("Not found", { status: 404 });
  try {
    const result = await handleUpload({
      request,
      body: (await request.json()) as HandleUploadBody,
      onBeforeGenerateToken: async (pathname) => {
        if (!(await currentUser()) && !(await verifiedContacts()).length)
          throw new UserError("Verify your phone number or email, or sign in first.");
        if (!CLOUD_UPLOAD_NAME.test(pathname)) throw new UserError("That file cannot be uploaded.");
        await rateLimit(`upload:${await clientIp()}`, 40, 60 * 60_000);
        return { allowedContentTypes: Object.keys(TYPES), maximumSizeInBytes: MAX_SIZE, addRandomSuffix: true };
      },
    });
    return Response.json(result);
  } catch (e) {
    if (!(e instanceof UserError)) console.error("Upload permit failed:", e);
    return Response.json({ error: e instanceof UserError ? e.message : "The upload failed." }, { status: 400 });
  }
}
