"use client";

import { useState } from "react";
import { sendIntakeForm } from "./send-intake-actions";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";

export function SendIntakeForm() {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function handleSubmit(formData: FormData) {
    setSubmitting(true);
    setError(null);
    setSentTo(null);

    const result = await sendIntakeForm({
      firstName: String(formData.get("firstName") || ""),
      lastName: String(formData.get("lastName") || ""),
      email: String(formData.get("email") || ""),
    });

    setSubmitting(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSentTo(result.email);
  }

  function close() {
    setOpen(false);
    setError(null);
    setSentTo(null);
  }

  if (!open) {
    return (
      <button className="cbtn ghost" onClick={() => setOpen(true)}>
        Send intake form
      </button>
    );
  }

  return (
    <div className="ccard" style={{ marginBottom: 16 }}>
      <header>
        <h3>Send intake form</h3>
        <span className="hint">emails the intake form link</span>
      </header>
      {sentTo ? (
        <div style={{ padding: 15, display: "flex", gap: 12, alignItems: "center" }}>
          <p className="text-sm text-emerald-700">Intake form sent to {sentTo}.</p>
          <button type="button" className="cbtn ghost" onClick={close}>
            Close
          </button>
        </div>
      ) : (
        <form action={handleSubmit} className="space-y-4" style={{ padding: 15 }}>
          <div className="grid grid-cols-2 gap-4">
            <Field name="firstName" label="First Name" required />
            <Field name="lastName" label="Last Name" />
            <Field name="email" label="Email" type="email" required />
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Sending..." : "Send intake form"}
            </Button>
            <button type="button" className="cbtn ghost" onClick={close} disabled={submitting}>
              Cancel
            </button>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </form>
      )}
    </div>
  );
}
