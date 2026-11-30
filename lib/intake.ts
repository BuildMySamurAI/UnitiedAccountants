// Public client intake (GHL-hosted form embedded at /intake). The form ID
// and its host live only here.
export const GHL_INTAKE_FORM_ID = "seUrV2QYzMdndp6Yiswx";
export const GHL_INTAKE_FORM_NAME = "UA Intake Form (Tablet)";

// This location serves its forms from its white-label domain, not
// api.leadconnectorhq.com - copied from the form's own GHL embed code.
export const GHL_FORM_HOST = "https://links.buildmysamurai.com";
export const GHL_INTAKE_FORM_URL = `${GHL_FORM_HOST}/widget/form/${GHL_INTAKE_FORM_ID}`;
export const GHL_FORM_EMBED_SCRIPT_URL = `${GHL_FORM_HOST}/js/form_embed.js`;

// The only two intake paths that are public - matched exactly in
// middleware.ts, never by prefix.
export const INTAKE_PATHS = ["/intake", "/intake/thanks"] as const;

// Seconds /intake/thanks waits before sending the visitor back to /intake.
export const INTAKE_THANKS_RETURN_SECONDS = 10;

// Absolute link to the intake page on the client portal domain.
export function intakeUrl(): string {
  return `${process.env.NEXT_PUBLIC_SITE_URL}/intake`;
}

export const INTAKE_EMAIL_SUBJECT = "Your United Accountants intake form";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Email body for "Send intake form". Newlines become <br> in
// sendConversationMessage; the first name is the only user-typed value and
// is HTML-escaped.
export function buildIntakeEmailHtml(firstName: string): string {
  const url = intakeUrl();
  return [
    `Hi ${escapeHtml(firstName)},`,
    "",
    "Thank you for choosing United Accountants. To get started, please fill out our short intake form:",
    "",
    `<a href="${url}">Open the intake form</a>`,
    `(or copy this link: ${url})`,
    "",
    "It only takes a few minutes. If you have any questions, just reply to this email.",
    "",
    "Thank you,",
    "United Accountants",
  ].join("\n");
}
