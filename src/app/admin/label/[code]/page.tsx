import Link from "next/link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { appUrl } from "@/lib/notify";
import { PrintButton } from "./print-button";

export const dynamic = "force-dynamic";

export default async function LabelPage({ params }: { params: Promise<{ code: string }> }) {
  await requireRole("ADMIN");
  const { code } = await params;
  const device = await db.device.findUnique({
    where: { code },
    select: {
      code: true,
      category: true,
      brand: true,
      model: true,
      jobs: { select: { id: true }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!device) notFound();

  const qr = await QRCode.toDataURL(`${appUrl()}/d/${device.code}`, { margin: 1, width: 480 });
  const [lastJob] = device.jobs;

  return (
    <div className="container-page flex flex-col items-center gap-5">
      <div className="w-64 rounded-2xl border-2 border-dashed border-stone-400 bg-white p-4 text-center">
        <p className="text-lg font-extrabold break-words">{process.env.SHOP_NAME || "FixFlow Services"}</p>
        <p className="text-xs text-stone-500">{[device.category, device.brand, device.model].filter(Boolean).join(" · ")}</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qr} alt={`QR code for appliance ${device.code}`} className="mx-auto my-2 size-48" />
        <p className="font-mono text-base font-bold tracking-wider">{device.code}</p>
        <p className="text-sm">Scan for service history</p>
      </div>
      <div className="no-print flex flex-wrap justify-center gap-3">
        <PrintButton />
        <Link href={lastJob ? `/admin/jobs/${lastJob.id}` : "/admin"} className="btn-secondary">
          Back
        </Link>
      </div>
    </div>
  );
}
