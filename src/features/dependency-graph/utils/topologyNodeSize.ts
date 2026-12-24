/**
 * Box sizes of the topology server card. The map layout and the card itself both read them from
 * here, so a laid-out box and a drawn box can never drift apart.
 */
export const COLLAPSED_SERVER_WIDTH = 280;
export const COLLAPSED_SERVER_HEIGHT = 80;
export const EXPANDED_SERVER_WIDTH = 400;
export const EXPANDED_SERVER_MIN_HEIGHT = 200;

export interface NodeBox {
  width: number;
  height: number;
}

/**
 * A folded server is the compact header card. An open one is the header plus the two-column
 * application grid: one row of cards per two applications, with the fixed header and padding.
 */
export function serverNodeBox(appCount: number, expanded: boolean): NodeBox {
  if (!expanded) {
    return { width: COLLAPSED_SERVER_WIDTH, height: COLLAPSED_SERVER_HEIGHT };
  }
  const rows = Math.ceil(appCount / 2);
  return {
    width: EXPANDED_SERVER_WIDTH,
    height: Math.max(EXPANDED_SERVER_MIN_HEIGHT, 100 + rows * 72 + 16),
  };
}
