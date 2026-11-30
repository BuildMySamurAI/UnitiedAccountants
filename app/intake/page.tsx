import type { Metadata } from "next";
import Script from "next/script";
import { GHL_INTAKE_FORM_ID, GHL_INTAKE_FORM_NAME, GHL_INTAKE_FORM_URL, GHL_FORM_EMBED_SCRIPT_URL } from "@/lib/intake";

export const metadata: Metadata = {
  title: "Client Intake - United Accountants",
};

// Public, full-screen intake page (see middleware.ts) - no header or nav,
// just the GHL form. The iframe and script below are GHL's own embed code for
// this form, copied attribute for attribute. form_embed.js resizes the iframe
// to the form's full height, so the wrapper must scroll or the bottom of the
// form (and its Submit button) would be cut off on short screens.
export default function IntakePage() {
  return (
    <main style={{ position: "fixed", inset: 0, margin: 0, overflowY: "auto" }}>
      <iframe
        src={GHL_INTAKE_FORM_URL}
        style={{ width: "100%", height: "100%", border: "none", borderRadius: 8 }}
        id={`inline-${GHL_INTAKE_FORM_ID}`}
        data-layout="{'id':'INLINE'}"
        data-trigger-type="alwaysShow"
        data-activation-type="alwaysActivated"
        data-deactivation-type="neverDeactivate"
        data-form-name={GHL_INTAKE_FORM_NAME}
        data-form-id={GHL_INTAKE_FORM_ID}
        title={GHL_INTAKE_FORM_NAME}
      />
      <Script src={GHL_FORM_EMBED_SCRIPT_URL} strategy="afterInteractive" />
    </main>
  );
}
