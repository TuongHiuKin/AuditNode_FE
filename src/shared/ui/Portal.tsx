import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renders children into a container of its own inside `document.body`.
 *
 * The container belongs to this mount and is removed with it. Because the children hang off that
 * container and not off `document.body` directly, clearing the body's children while the portal is
 * still mounted (a test that resets the document between cases) leaves the portal's own children
 * attached, so React can still remove them when the tree unmounts.
 */
export function Portal({ children }: { children: ReactNode }) {
  const [host] = useState(() => document.createElement("div"));

  // The host joins the document before the first paint; the portal places the children into it in
  // the same commit.
  useLayoutEffect(() => {
    document.body.appendChild(host);
    return () => {
      host.parentNode?.removeChild(host);
    };
  }, [host]);

  return createPortal(children, host);
}
