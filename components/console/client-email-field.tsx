"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { changeClientEmail } from "@/lib/client-email-actions";

// Not an auto-save field on purpose: this changes how the client signs in, so
// it takes an explicit button plus a confirmation step.
export function ClientEmailField({ profileId, initialValue }: { profileId: string; initialValue: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initialValue);
  const [savedValue, setSavedValue] = useState(initialValue);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const next = value.trim().toLowerCase();
  const changed = next !== "" && next !== savedValue.toLowerCase();

  async function handleConfirm() {
    setSaving(true);
    setError(null);
    const result = await changeClientEmail(profileId, next);
    setSaving(false);
    setConfirming(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setValue(result.email);
    setSavedValue(result.email);
    setMessage(`Email changed to ${result.email}.`);
    setWarning(result.warning ?? null);
    router.refresh();
  }

  return (
    <div style={{ padding: "12px 15px", borderBottom: "1px solid var(--rule-soft)" }}>
      <label className="fact" style={{ display: "block", padding: 0, border: "none" }} htmlFor="client-email">
        <span className="k">Email (portal login)</span>
      </label>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
        <input
          id="client-email"
          type="email"
          value={value}
          disabled={saving}
          onChange={(e) => {
            setValue(e.target.value);
            setConfirming(false);
            setError(null);
            setMessage(null);
            setWarning(null);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            padding: "8px 11px",
            border: `1px solid ${error ? "var(--red)" : "var(--rule)"}`,
            borderRadius: 7,
            font: "inherit",
            fontSize: 13,
            background: "#fff",
            color: "var(--ink)",
          }}
        />
        {changed && !confirming && (
          <button type="button" className="cbtn ghost" onClick={() => setConfirming(true)}>
            Change email
          </button>
        )}
      </div>
      {confirming && (
        <div style={{ marginTop: 8 }}>
          <p style={{ fontSize: 12, marginBottom: 8 }}>
            The client will sign in with <b>{next}</b> from now on, and <b>{savedValue}</b> will stop working. We&apos;ll email
            the new address a sign-in link.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="cbtn" onClick={handleConfirm} disabled={saving}>
              {saving ? "Changing..." : "Confirm change"}
            </button>
            <button type="button" className="cbtn ghost" onClick={() => setConfirming(false)} disabled={saving}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" style={{ fontSize: 11.5, color: "var(--red)", marginTop: 6 }}>
          {error}
        </p>
      )}
      {message && <p style={{ fontSize: 11.5, marginTop: 6 }}>{message}</p>}
      {warning && (
        <p role="alert" style={{ fontSize: 11.5, color: "var(--red)", marginTop: 6 }}>
          {warning}
        </p>
      )}
    </div>
  );
}
