import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router";

/**
 * The shell is a fixed two-column layout on desktop, but a 256px sidebar leaves almost nothing
 * of a 390-412px phone viewport for the page. Below the `md` breakpoint the sidebar becomes an
 * off-canvas drawer instead, and the topbar owns the button that opens it.
 *
 * The hook works without the provider (returns a closed drawer) so a component can be rendered
 * inside a test without the whole shell.
 */
const MOBILE_MAX_WIDTH = 767;

interface MobileNavState {
  isMobile: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}

const MobileNavContext = createContext<MobileNavState | null>(null);

export function MobileNavProvider({ children }: { children: ReactNode }) {
  const [isMobile, setIsMobile] = useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth <= MOBILE_MAX_WIDTH,
  );
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    const query = window.matchMedia(`(max-width: ${MOBILE_MAX_WIDTH}px)`);
    const onChange = () => setIsMobile(query.matches);
    query.addEventListener("change", onChange);
    onChange();
    return () => query.removeEventListener("change", onChange);
  }, []);

  // A route change means the drawer did its job; leaving it open would cover the page it opened.
  useEffect(() => { setOpen(false); }, [location.pathname]);

  // Widening past the breakpoint brings the docked sidebar back, so the drawer state is moot.
  useEffect(() => { if (!isMobile) setOpen(false); }, [isMobile]);


  // Escape closes the drawer. A full focus trap is out of scope; this is the one
  // keyboard affordance a cover-the-page drawer must have.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const value = useMemo(() => ({ isMobile, open, setOpen }), [isMobile, open]);

  return <MobileNavContext.Provider value={value}>{children}</MobileNavContext.Provider>;
}

export function useMobileNav(): MobileNavState {
  const context = useContext(MobileNavContext);
  const noop = useCallback(() => undefined, []);
  return context ?? { isMobile: false, open: false, setOpen: noop };
}
