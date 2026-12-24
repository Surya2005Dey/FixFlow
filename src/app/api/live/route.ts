import { liveStamp } from "@/lib/live";

export const dynamic = "force-dynamic";

// Returns only a fingerprint: no job details travel here.
export async function GET(request: Request) {
  const stamp = await liveStamp(new URL(request.url).searchParams.get("t") ?? undefined);
  if (stamp === null) return new Response("Not found", { status: 404 });
  return Response.json({ v: stamp }, { headers: { "Cache-Control": "no-store" } });
}
