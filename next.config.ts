import type { NextConfig } from "next";
import { networkInterfaces } from "node:os";

// With HOST=0.0.0.0 you can open the dev server from a phone on the same Wi-Fi.
const lanAddresses =
  process.env.HOST === "0.0.0.0"
    ? Object.values(networkInterfaces())
        .flatMap((list) => list ?? [])
        .filter((i) => i.family === "IPv4" && !i.internal)
        .map((i) => i.address)
    : [];

const nextConfig: NextConfig = {
  allowedDevOrigins: lanAddresses,
  serverExternalPackages: ["@prisma/client", "nodemailer", "pdf-lib"],
  experimental: {
    serverActions: { bodySizeLimit: "60mb" },
  },
};

export default nextConfig;
