"use client";

import { useFormStatus } from "react-dom";

// A submit button that disables itself while its form's action runs, so a double click can't send twice.
export function SubmitButton({ className, children }: { className: string; children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button className={className} disabled={pending}>
      {children}
    </button>
  );
}
