export function remoteCircleDiameter(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 240;
  const available = Math.min(width - 80, height);
  return Math.max(132, Math.min(320, Math.floor(available) - 4));
}

export function isWidePad(width: number, height: number) {
  return width > height && width >= 760 && height >= 440;
}

// Wide landscape has enough height for the full Remote and keyboard bar.
export function keepsPadSurface(width: number, height: number, mode: string, picked: boolean) {
  return isWidePad(width, height) && (mode === 'remote' || picked);
}
