import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { H264DecoderView, type H264Msg } from '@/components/H264DecoderView';
import { useScreenStream } from '@/hooks/useScreenStream';
import { resolveEffectiveHost, type BoxCaps, type ConnSettings } from '@/lib/api';
import type { Rect } from '@/lib/padLayout';
import {
  advancePreview, padPreviewFormat, previewStalled, previewWithoutDecoder, type PreviewFormat, type PreviewState,
} from '@/lib/padStreamPreview';
import { showToast } from '@/lib/toast';
import { useTheme } from '@/lib/theme';

/** The frame state lives here so MJPEG never rerenders the Pad input surface.
 * Unmounting this layer releases its decoder/socket and discards the last frame. */
function PreviewVideo({ settings, host, format, onFailure, onNoDecoder }: {
  settings: ConnSettings; host: string; format: PreviewFormat; onFailure: () => void; onNoDecoder: () => void;
}) {
  const hostChanged = resolveEffectiveHost(settings) !== host;
  const jpeg = useScreenStream(settings, !hostChanged && format === 'MJPEG', '720p20');
  const [waiting, setWaiting] = useState(true);
  const lastPaint = useRef<number | null>(null);
  const frames = useRef(0);
  const loadedJpeg = useRef<string | null>(null);
  const painted = useCallback(() => {
    if (lastPaint.current == null) setWaiting(false);
    lastPaint.current = Date.now();
  }, []);
  const onVideo = useCallback((m: H264Msg) => {
    if (m.t === 'stats' && m.framesPainted > frames.current) {
      frames.current = m.framesPainted;
      painted();
    } else if (m.t === 'env' && !m.hasVideoDecoder) {
      onNoDecoder();
    } else if (m.t === 'cfgerror' ||
      m.t === 'wsclose' || m.t === 'wserror' || m.t === 'decerror' || m.t === 'chunkerror') {
      onFailure();
    }
  }, [onFailure, onNoDecoder, painted]);
  useEffect(() => { if (hostChanged || jpeg.failed) onFailure(); }, [hostChanged, jpeg.failed, onFailure]);
  // A static desktop may send byte-identical JPEGs. React does not reload an
  // unchanged image URI, but each received copy still proves the stream lives.
  useEffect(() => {
    if (jpeg.frame && jpeg.frame === loadedJpeg.current && jpeg.lastGood) lastPaint.current = jpeg.lastGood;
  }, [jpeg.frame, jpeg.lastGood]);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (previewStalled(start, lastPaint.current, Date.now())) onFailure();
    }, 1000);
    return () => clearInterval(timer);
  }, [onFailure]);
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]}>
      {format === 'H.264'
        ? <H264DecoderView host={host} port={settings.port} token={settings.token} profile="720p60"
            onMessage={onVideo} style={{ flex: 1 }} />
        : jpeg.frame && <Image source={{ uri: jpeg.frame }} resizeMode="contain" fadeDuration={0}
            style={StyleSheet.absoluteFill} onLoad={() => { loadedJpeg.current = jpeg.frame; painted(); }}
            onError={onFailure} />}
      {waiting && <View style={[StyleSheet.absoluteFill, styles.center]}>
        <Text style={styles.wait}>Approve screen sharing on your PC if prompted.</Text>
      </View>}
    </View>
  );
}

type Options = {
  settings: ConnSettings;
  caps?: BoxCaps;
  anchor: Rect | null;
  pairing: string;
  surface: object;
  releaseControls: () => void;
};

/** The video is a drop-in backdrop. Its launcher is a sibling above the
 * controller, with no input client, gesture responder or saved preference. */
export function usePadStreamPreview({ settings, caps, anchor, pairing, surface, releaseControls }: Options) {
  const t = useTheme();
  const host = resolveEffectiveHost(settings);
  const preferred = anchor && (Platform.OS === 'ios' || Platform.OS === 'android')
    ? padPreviewFormat(settings, host, caps) : null;
  const scope = useMemo(() => ({}), [pairing, host, preferred, surface, settings.secure, settings.tlsPort, settings.pinModulus, settings.token, settings.port]);
  const [state, setState] = useState<PreviewState>(null);
  const stop = useCallback(() => setState(null), []);
  const attempt = state?.scope === scope ? state : null;
  const format = preferred === 'H.264' && attempt?.useJpeg ? 'MJPEG' : preferred;
  const onNoDecoder = useCallback(() => {
    if (attempt && format === 'H.264') setState(current => previewWithoutDecoder(current, attempt));
  }, [attempt, format]);
  const advance = useCallback(() => {
    if (attempt) setState(current => advancePreview(current, attempt));
  }, [attempt]);

  useEffect(() => {
    if (attempt?.phase === 'failed') {
      showToast('Screen preview stopped. Check screen sharing on your PC.');
      stop();
    }
  }, [attempt, stop]);

  if (!format || !anchor) return { stop, backdrop: null, button: null };
  const active = attempt?.phase === 'watching';
  const button = (
    <>
      <Pressable accessibilityRole="button"
        accessibilityLabel={active ? 'Stop screen preview' : 'Show PC screen behind controller'}
        onPress={() => {
          if (active) { stop(); return; }
          // The dialog can swallow a held finger's release. Retire that
          // gesture before presenting it, using the normal Pad chrome path.
          releaseControls();
          setState({ scope, phase: 'confirm' });
        }}
        style={[styles.launcher, { top: anchor.y, left: anchor.x, width: anchor.w, height: anchor.h,
          borderColor: active ? t.blue : t.cardBorder, backgroundColor: t.card }]}>
        {active
          ? <Text maxFontSizeMultiplier={1.25} style={{ color: t.blue, fontSize: 11, fontWeight: '700' }}>{format}</Text>
          : <Ionicons name="desktop-outline" size={19} color={t.text} />}
        <Text maxFontSizeMultiplier={1.25} style={{ color: t.text, fontSize: 10, fontWeight: '700' }}>{active ? 'STOP' : 'SCREEN'}</Text>
      </Pressable>
      {attempt?.phase === 'confirm' && (
        <Modal transparent supportedOrientations={['landscape']} onRequestClose={stop}>
          <View style={[styles.center, { flex: 1, backgroundColor: '#0009' }]}>
            <ScrollView style={[styles.prompt, { backgroundColor: t.card }]}
              contentContainerStyle={styles.promptContent}>
              <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>
                Show PC screen behind controls?
              </Text>
              <Text style={{ color: t.textDim, lineHeight: 20 }}>
                Experimental · {format === 'H.264' ? 'H.264 or MJPEG' : format} video only. {settings.secure
                  ? 'Uses your encrypted connection.'
                  : 'This pairing is unencrypted. Only use it on a trusted network.'} Approve sharing on your PC if prompted. Stop disconnects this phone. The PC may keep capturing for 15 minutes.
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12 }}>
                <Pressable accessibilityRole="button" onPress={stop} style={styles.action}>
                  <Text style={{ color: t.text }}>Cancel</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => {
                  if (AppState.currentState === 'active') advance();
                  else stop();
                }} style={styles.action}>
                  <Text style={{ color: t.blue, fontWeight: '700' }}>Show screen</Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  );
  const backdrop = active
    ? <PreviewVideo settings={settings} host={host} key={format} format={format} onFailure={advance} onNoDecoder={onNoDecoder} /> : null;
  return { stop, backdrop, button };
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  launcher: { position: 'absolute', zIndex: 19, alignItems: 'center', justifyContent: 'center',
    gap: 2, borderRadius: 14, borderWidth: 1 },
  prompt: { width: 360, maxWidth: '92%', maxHeight: '94%', flexGrow: 0, borderRadius: 18 },
  promptContent: { paddingHorizontal: 18, paddingTop: 18, paddingBottom: 6, gap: 12 },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  wait: { color: '#fff', backgroundColor: '#000C', padding: 12, borderRadius: 12, maxWidth: '55%',
    textAlign: 'center' },
});
