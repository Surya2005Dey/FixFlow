"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { io } from "socket.io-client";

/** Refreshes the page data when the server says a job changed. Pass `token` on customer pages. */
export function LiveRefresh({ token }: { token?: string }) {
  const router = useRouter();
  useEffect(() => {
    const socket = io();
    socket.on("ready", () => token && socket.emit("watch", token));
    socket.on("changed", () => router.refresh());
    return () => {
      socket.disconnect();
    };
  }, [token, router]);
  return null;
}
