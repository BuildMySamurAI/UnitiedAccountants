"use client";

import { useEffect, useState } from "react";
import { INTAKE_THANKS_RETURN_SECONDS } from "@/lib/intake";

// Navigates the top window (not just the iframe this page usually sits in)
// back to /intake. If the top window is on another origin the browser refuses
// that, so fall back to navigating this frame.
function returnToIntake() {
  const target = new URL("/intake", window.location.origin).href;
  try {
    (window.top ?? window).location.href = target;
  } catch {
    window.location.href = target;
  }
}

export function ReturnToIntake() {
  const [secondsLeft, setSecondsLeft] = useState(INTAKE_THANKS_RETURN_SECONDS);

  useEffect(() => {
    const tick = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    const go = setTimeout(returnToIntake, INTAKE_THANKS_RETURN_SECONDS * 1000);
    return () => {
      clearInterval(tick);
      clearTimeout(go);
    };
  }, []);

  return (
    <p className="mt-6 text-xs text-slate-500">
      Returning to the form in {secondsLeft} second{secondsLeft === 1 ? "" : "s"}.{" "}
      <a href="/intake" target="_top" className="underline">
        Go now
      </a>
    </p>
  );
}
