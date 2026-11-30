import type { Metadata } from "next";
import { ReturnToIntake } from "./return-to-intake";

export const metadata: Metadata = {
  title: "Thank you - United Accountants",
};

// Where the GHL intake form redirects after a submission. Public (see
// middleware.ts); it usually loads inside the /intake iframe, so the client
// component below navigates the TOP window back to /intake.
export default function IntakeThanksPage() {
  return (
    <main className="flex min-h-dvh w-full items-center justify-center px-4">
      <div className="max-w-md text-center">
        <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-slate-900 text-lg font-semibold text-white">
          UA
        </span>
        <h1 className="text-xl font-semibold text-slate-900">Thank you</h1>
        <p className="mt-2 text-sm text-slate-600">We&apos;ve received your information. Our team will be in touch soon.</p>
        <ReturnToIntake />
      </div>
    </main>
  );
}
