import { useEffect } from "react";
import { useAuth } from "@/shared/auth/AuthContext";
import { startProbeStatusHub, type ProbeStatusHubSession } from "@/services/probeStatusHub";
import { resetProbeStatuses } from "@/services/probeStatusStore";

/**
 * Keeps the live status channel tied to the session: it opens once the user is signed in,
 * closes on sign-out, and clears the shared list so nothing of the previous session stays shown.
 */
export function ProbeStatusHubBridge() {
  const { status } = useAuth();

  useEffect(() => {
    if (status !== "authenticated") return undefined;

    let cancelled = false;
    let session: ProbeStatusHubSession | null = null;

    startProbeStatusHub()
      .then((started) => {
        if (cancelled) {
          void started.stop();
          return;
        }
        session = started;
      })
      .catch(() => {
        // The hub retries on its own; a failed first attempt must not break the shell.
      });

    return () => {
      cancelled = true;
      void session?.stop();
      resetProbeStatuses();
    };
  }, [status]);

  return null;
}
