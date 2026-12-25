import type { BoxCaps, ConnSettings } from './api';
import type { GamepadStatus } from './gamepad';
import { connIsPinned } from './boxConn.ts';
import { isAllowedPairHost } from './pairLink.ts';
import { airMousePlacement } from './airMousePlacement.ts';
import type { PadLayout, Rect } from './padLayout';

export function canPreviewPad(pad: {
  mode: string; immersiveLive: boolean; landscape: boolean; controllerAvailable: boolean;
  status: GamepadStatus; stale: boolean; inputBlocked: string | null; controlReq: string | null;
  dev: string | null;
}): boolean {
  return pad.mode === 'gamepad' && pad.immersiveLive && pad.landscape && pad.controllerAvailable
    && pad.status === 'connected' && !pad.stale && pad.inputBlocked == null && pad.controlReq == null
    && !!pad.dev && pad.dev !== 'keyboard only' && pad.dev !== 'mock';
}

export type PreviewFormat = 'H.264' | 'MJPEG';

/** Use live /api/status caps only. WebCodecs opens a plain socket in the
 * WebView, so a secure pairing must use the pinned /ws/screen client. */
export function padPreviewFormat(
  settings: ConnSettings & { fp?: string },
  host: string,
  caps?: Partial<BoxCaps>,
): PreviewFormat | null {
  if (caps?.desktop !== true || caps.gamepad !== true || caps.screenstream !== true) return null;
  if (!settings.token.trim() || !Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535
    || (host !== settings.host && host !== settings.lastIp) || !isAllowedPairHost(host)) return null;
  if (connIsPinned(settings)) return 'MJPEG';
  // Never treat an incomplete TLS pairing as a legacy LAN connection.
  if (settings.secure || settings.pinModulus || settings.fp || settings.tlsPort != null) return null;
  return caps.screenstream_h264 === true ? 'H.264' : 'MJPEG';
}

/** Reuse AIR's safe gap search, reserving its launcher and every gameplay hit. */
export function padPreviewPlacement(layout: PadLayout, air: Rect | null): Rect | null {
  if (!layout.ok) return null;
  const occupied = layout.nodes.map(n => n.hit);
  if (air) occupied.push(air);
  return airMousePlacement(layout.play, occupied);
}

export type PreviewState = { scope: object; phase: 'confirm' | 'watching' | 'failed'; useJpeg?: boolean } | null;

/** An opt-in belongs to one continuous foreground controller session. A late
 * decoder error or confirmation from a previous attempt cannot affect a retry. */
export function advancePreview(state: PreviewState, attempt: NonNullable<PreviewState>): PreviewState {
  if (state !== attempt) return state;
  if (attempt.phase === 'failed') return null;
  return { scope: attempt.scope, phase: attempt.phase === 'confirm' ? 'watching' : 'failed' };
}

/** The decoder can report missing WebCodecs before a video connection.
 * Only that explicit signal allows a fallback. A denied request never retries. */
export function previewWithoutDecoder(state: PreviewState, attempt: NonNullable<PreviewState>): PreviewState {
  if (state !== attempt || state.phase !== 'watching' || state.useJpeg) return state;
  return { ...state, useJpeg: true };
}

export const PREVIEW_START_MS = 45_000; // allow time to approve the portal prompt on the PC
export const PREVIEW_STALL_MS = 6_000;

export function previewStalled(start: number, lastPaint: number | null, now: number) {
  return lastPaint == null ? now - start >= PREVIEW_START_MS : now - lastPaint >= PREVIEW_STALL_MS;
}
