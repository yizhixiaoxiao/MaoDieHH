import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { toast } from 'sonner';
import { PageFrame, PageHeader } from '@/components/ui/PageFrame';
import { Button } from '@/components/ui/Button';
import { isTauri } from '@/utils/paths';
import { command, query } from '@/utils/hostClient';
import './resourceMap.css';

/** Settings shared between the desktop host and the embedded radar map page. */
interface RadarAppSettings {
  theme?: string;
  hotkeyCapture?: string;
  hotkeyToggleAuto?: string;
  accentPreset?: string;
  accentCustom?: string;
  accentColor?: string;
  autoCheckUpdate?: boolean;
  version?: string;
}

/** Status snapshot returned by the Rust host commands. */
interface RadarStatus {
  running: boolean;
  starting: boolean;
  busy: boolean;
  capturing: boolean;
  manualBusy: boolean;
  autoOn: boolean;
  mode: 'single' | 'auto';
  extent: 'main' | 'plan';
  status: string;
  statusKind: 'ok' | 'info' | 'error' | 'muted';
  lastError: string;
  url: string;
  autoInterval: number;
  version: string;
  appSettings: RadarAppSettings;
  ui: Record<string, unknown> | null;
  hotkeyMessage: string;
  captureSeq?: number;
}

interface HostState {
  running: boolean;
  capturing: boolean;
  autoOn: boolean;
  mode: string;
  extent: string;
  manualBusy: boolean;
  busy: boolean;
  starting: boolean;
  status: string;
}

function errorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

export default function ResourceMapPage({ open }: { open: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: 'resourceMap' });
  const [status, setStatus] = useState<RadarStatus | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const startedRef = useRef(false);
  const statusRef = useRef<RadarStatus | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frameReadyRef = useRef(false);
  const captureSeqRef = useRef<number | null>(null);

  const postToFrame = useCallback((message: Record<string, unknown>) => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ __maodiehh: 'radar-map', direction: 'to-page', message }, '*');
  }, []);

  const syncFrame = useCallback(
    (current: RadarStatus | null) => {
      if (!current) return;
      postToFrame({
        type: 'hostState',
        state: {
          running: current.running,
          capturing: current.capturing,
          autoOn: current.autoOn,
          mode: current.mode,
          extent: current.extent,
          manualBusy: current.manualBusy,
          busy: current.busy,
          starting: current.starting,
          status: current.status,
        } satisfies HostState,
      });
      if (current.appSettings) postToFrame({ type: 'appSettings', settings: current.appSettings });
      if (current.ui) postToFrame({ type: 'uiSettings', settings: current.ui });
    },
    [postToFrame],
  );

  const startServer = useCallback(async () => {
    setStarting(true);
    setFatalError(null);
    try {
      const next = await command<RadarStatus>('radar_map_start', '/radar-map/start');
      statusRef.current = next;
      captureSeqRef.current = typeof next.captureSeq === 'number' ? next.captureSeq : null;
      setStatus(next);
    } catch (err) {
      setFatalError(errorText(err));
    } finally {
      setStarting(false);
    }
  }, []);

  // Start the local radar map service the first time the page opens.
  useEffect(() => {
    if (!open || startedRef.current) return;
    startedRef.current = true;
    void startServer();
  }, [open, startServer]);

  // Poll the host status while the page is visible.
  useEffect(() => {
    if (!open || !startedRef.current) return;
    let cancelled = false;
    let timer = 0;
    const tick = async () => {
      if (cancelled) return;
      try {
        const next = await query<RadarStatus>('radar_map_status', '/radar-map/status');
        if (!cancelled) {
          const previousSeq = captureSeqRef.current;
          const nextSeq = typeof next.captureSeq === 'number' ? next.captureSeq : null;
          if (previousSeq !== null && nextSeq !== null && nextSeq !== previousSeq) {
            postToFrame({ type: 'refresh' });
          }
          captureSeqRef.current = nextSeq;
          statusRef.current = next;
          setStatus(next);
          if (next.running) setFatalError(null);
        }
      } catch (err) {
        if (!cancelled) setFatalError(errorText(err));
      }
      if (!cancelled) timer = window.setTimeout(tick, 1200);
    };
    timer = window.setTimeout(tick, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, postToFrame]);

  // Push every host state change to the embedded page.
  const hostState = useMemo<HostState | null>(() => {
    if (!status) return null;
    return {
      running: status.running,
      capturing: status.capturing,
      autoOn: status.autoOn,
      mode: status.mode,
      extent: status.extent,
      manualBusy: status.manualBusy,
      busy: status.busy,
      starting: status.starting,
      status: status.status,
    };
  }, [status]);

  const settingsSignature = status?.appSettings ? JSON.stringify(status.appSettings) : '';
  const uiSignature = status?.ui ? JSON.stringify(status.ui) : '';

  useEffect(() => {
    if (!status || !hostState) return;
    postToFrame({ type: 'hostState', state: hostState });
    // The iframe document may not be listening yet; pageReady re-syncs below.
  }, [status, hostState, postToFrame]);

  useEffect(() => {
    if (!settingsSignature || !statusRef.current) return;
    const current = statusRef.current;
    postToFrame({ type: 'appSettings', settings: current.appSettings });
  }, [settingsSignature, postToFrame]);

  useEffect(() => {
    if (!uiSignature || !statusRef.current) return;
    const current = statusRef.current;
    if (current.ui) postToFrame({ type: 'uiSettings', settings: current.ui });
  }, [uiSignature, postToFrame]);

  // The radar page emits this after a capture finishes so the view reloads the latest snapshot.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    void listen('radar-map-refresh', () => postToFrame({ type: 'refresh' })).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [postToFrame]);

  const saveExportedFile = useCallback(
    async (kind: 'map' | 'json', data: string, filename: string) => {
      const fallbackName = kind === 'map' ? 'MaoDieHH-map.png' : 'MaoDieHH-data.json';
      const usedName = filename || fallbackName;
      if (!isTauri()) {
        try {
          let url = data;
          let revoke = false;
          if (kind === 'json') {
            url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
            revoke = true;
          } else if (!data.startsWith('data:') && !data.startsWith('blob:')) {
            url = `data:image/png;base64,${data}`;
          }
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = usedName;
          anchor.style.display = 'none';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          if (revoke) window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          postToFrame({
            type: 'exportResult',
            result: {
              ok: true,
              message: kind === 'map' ? t('exportMapDone', { name: usedName }) : t('exportJsonDone', { name: usedName }),
            },
          });
        } catch (err) {
          postToFrame({ type: 'exportResult', result: { ok: false, error: errorText(err) } });
        }
        return;
      }
      const chosen = await save({
        title: kind === 'map' ? t('saveMapTitle') : t('saveJsonTitle'),
        defaultPath: usedName,
        filters:
          kind === 'map'
            ? [{ name: 'PNG', extensions: ['png'] }]
            : [{ name: 'JSON', extensions: ['json'] }],
      });
      if (!chosen) {
        postToFrame({ type: 'exportResult', result: { ok: false, cancelled: true, message: t('exportCancelled') } });
        return;
      }
      try {
        const res = await invoke<{ fileName: string }>('radar_map_write_export', { path: chosen, kind, data });
        postToFrame({
          type: 'exportResult',
          result: {
            ok: true,
            message: kind === 'map' ? t('exportMapDone', { name: res.fileName }) : t('exportJsonDone', { name: res.fileName }),
          },
        });
      } catch (err) {
        postToFrame({ type: 'exportResult', result: { ok: false, error: errorText(err) } });
      }
    },
    [postToFrame, t],
  );

  const handleHostMessage = useCallback(
    (msg: Record<string, unknown>) => {
      const type = typeof msg.type === 'string' ? msg.type : '';
      switch (type) {
        case 'pageReady': {
          frameReadyRef.current = true;
          syncFrame(statusRef.current);
          break;
        }
        case 'requestHostState':
        case 'requestAppSettings': {
          syncFrame(statusRef.current);
          break;
        }
        case 'uiSettings': {
          const settings = msg.settings;
          if (settings && typeof settings === 'object') {
            void command<RadarStatus>('radar_map_save_ui_settings', '/radar-map/ui-settings', { settings })
              .then((next) => {
                statusRef.current = next;
                setStatus(next);
              })
              .catch((err) => toast.error(t('saveUiFailed', { message: errorText(err) })));
          }
          break;
        }
        case 'saveAppSettings': {
          const settings = msg.settings;
          if (settings && typeof settings === 'object') {
            void command<RadarStatus>('radar_map_save_settings', '/radar-map/settings', { settings })
              .then((next) => {
                statusRef.current = next;
                setStatus(next);
              })
              .catch((err) => toast.error(t('saveSettingsFailed', { message: errorText(err) })));
          }
          break;
        }
        case 'captureAction': {
          void command<RadarStatus>('radar_map_capture', '/radar-map/capture', { trigger: 'manual' })
            .then((next) => {
              statusRef.current = next;
              setStatus(next);
            })
            .catch((err) => toast.error(t('captureFailed', { message: errorText(err) })));
          break;
        }
        case 'setCaptureMode': {
          const mode = msg.value === 'auto' ? 'auto' : 'single';
          void command<RadarStatus>('radar_map_set_capture_mode', '/radar-map/capture-mode', { mode })
            .then((next) => {
              statusRef.current = next;
              setStatus(next);
            })
            .catch((err) => toast.error(t('modeFailed', { message: errorText(err) })));
          break;
        }
        case 'extent': {
          const extent = msg.value === 'plan' ? 'plan' : 'main';
          void command<RadarStatus>('radar_map_set_extent', '/radar-map/extent', { extent })
            .then((next) => {
              statusRef.current = next;
              setStatus(next);
            })
            .catch((err) => toast.error(t('extentFailed', { message: errorText(err) })));
          break;
        }
        case 'exportMap': {
          if (typeof msg.dataUrl === 'string') {
            void saveExportedFile('map', msg.dataUrl, typeof msg.filename === 'string' ? msg.filename : '');
          }
          break;
        }
        case 'exportJson': {
          if (typeof msg.content === 'string') {
            void saveExportedFile('json', msg.content, typeof msg.filename === 'string' ? msg.filename : '');
          }
          break;
        }
        default:
          break;
      }
    },
    [saveExportedFile, syncFrame, t],
  );

  // Receive messages posted by the embedded radar map page.
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== frameRef.current?.contentWindow) return;
      const data = ev.data as Record<string, unknown> | undefined;
      if (!data || data.__maodiehh !== 'radar-map' || data.direction !== 'to-host') return;
      const msg = data.message;
      if (msg && typeof msg === 'object') handleHostMessage(msg as Record<string, unknown>);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [handleHostMessage]);

  const loading = !status && !fatalError;
  const failed = Boolean(fatalError) || (status !== null && !status.running && !starting);
  const ready = Boolean(status?.running && status.url);
  const statusTone = fatalError ? 'error' : (status?.statusKind ?? 'muted');
  const statusLabel = starting ? t('starting') : fatalError ? t('statusError') : (status?.status || t('loading'));
  const statusTitle = status?.hotkeyMessage ? `${statusLabel} · ${status.hotkeyMessage}` : statusLabel;

  return (
    <PageFrame className="resource-map-page">
      <PageHeader
        title={t('title')}
        context={
          <span className="resource-map-pill" data-kind={statusTone} title={statusTitle}>
            <span className="resource-map-dot" data-kind={statusTone} />
            <span className="resource-map-pill-text">{statusLabel}</span>
          </span>
        }
      />
      <div className="resource-map-body">
        {loading ? (
          <div className="resource-map-state">
            <p>{t('loading')}</p>
          </div>
        ) : failed && !ready ? (
          <div className="resource-map-state">
            <p className="resource-map-error-title">{t('startFailed')}</p>
            <p className="resource-map-error-detail">{fatalError || status?.lastError || status?.status}</p>
            <Button onClick={() => void startServer()} disabled={starting}>
              {starting ? t('starting') : t('retry')}
            </Button>
          </div>
        ) : null}
        {ready && status?.url ? (
          <div className="resource-map-frame-wrap" hidden={failed && !status?.running}>
            <iframe
              ref={frameRef}
              className="resource-map-frame"
              src={status.url}
              title={t('iframeTitle')}
              allow="clipboard-read; clipboard-write"
            />
          </div>
        ) : null}
      </div>
    </PageFrame>
  );
}
