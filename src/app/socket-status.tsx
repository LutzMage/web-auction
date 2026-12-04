"use client";

import { useEffect, useSyncExternalStore } from "react";
import { socket } from "@/lib/socket";

function subscribe(onChange: () => void) {
  socket.on("connect", onChange).on("disconnect", onChange);
  return () => {
    socket.off("connect", onChange).off("disconnect", onChange);
  };
}

export function SocketStatus() {
  const connected = useSyncExternalStore(subscribe, () => socket.connected, () => false);

  useEffect(() => {
    socket.connect();
  }, []);

  return <p className="text-sm text-ink-soft">Real-time server: {connected ? "connected" : "disconnected"}</p>;
}
