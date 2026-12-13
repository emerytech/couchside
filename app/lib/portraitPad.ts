export const COMPACT_PAD_HEIGHT = 48 + 40 + 8 + 3 * 44 + 88 + 32;

/** Portrait controls share the usable row width, never a fixed device size. */
export function portraitPadMetrics(contentWidth: number, surfaceHeight = Infinity) {
  const width = Math.max(0, contentWidth);
  const margins = surfaceHeight < COMPACT_PAD_HEIGHT ? 0 : 32;
  const room = surfaceHeight - 48 - 40 - 8 - margins;
  const button = Math.max(44, Math.min(58, Math.floor((width - 24) / 6), Math.floor((room - 88) / 3)));
  // Each stick group also contains a 44-point click button and an 8-point gap.
  const stick = Math.max(88, Math.min(132, Math.floor((width - 8) / 2 - 52), Math.floor(room - 3 * button)));
  return { button, stick, clusterHeight: button * 3 + 8 };
}
