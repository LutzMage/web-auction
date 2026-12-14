"use client";

import { useState } from "react";
import { secondaryButtonCompact } from "@/components/button-styles";

export function CopyCodeButton({ code }: { code: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    setTimeout(() => setStatus("idle"), 2000);
  }

  return (
    <>
      <button type="button" onClick={copy} className={secondaryButtonCompact}>
        {status === "copied" ? "Copied" : "Copy code"}
      </button>
      {/* Always mounted so screen readers announce the text change; the button label alone isn't a live region. */}
      <span role="status" className="sr-only">
        {status === "copied" ? "Room code copied" : status === "failed" ? "Couldn't copy the code" : ""}
      </span>
    </>
  );
}
