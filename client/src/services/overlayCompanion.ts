/**
 * 注入版 WebUI（浏览器）→ 桌面悬浮窗伴侣进程（`MaoDieHH.exe --overlay-companion`）的桥接。
 *
 * 注入版页面跑在浏览器里，没法直接创建置顶透明悬浮窗。后端（fnagent-web 的 `overlay_companion`）
 * 提供一组 HTTP 接口：查询/拉起/停止伴侣进程，并把同步命令写入伴侣轮询的收件箱。
 * 本模块封装这些接口、维护伴侣状态快照（供 React 订阅），并负责定时轮询心跳。
 */
import { apiGet, apiPost } from '@/utils/backendApi';
import type { MinimapSettings } from '@/types/minimap';

export type OverlayCompanionCommand =
  | 'sync_minimap_settings'
  | 'open_minimap_window'
  | 'close_minimap_window'
  | 'set_minimap_edit_mode'
  | 'set_minimap_window_mode'
  | 'sync_fishing_overlay'
  | 'sync_star_order_reminder';

export interface CompanionMinimapStatus {
  visible?: boolean;
  pinnedOpen?: boolean;
  editMode?: boolean;
  autoShow?: boolean;
  x?: number | null;
  y?: number | null;
  width?: number | null;
  height?: number | null;
  opacity?: number;
  viewMode?: string;
  zoom?: number;
  language?: string | null;
  windowMode?: string;
  allowCapture?: boolean;
}

export interface CompanionFishingStatus {
  enabled?: boolean;
  visible?: boolean;
  position?: string;
  placementMode?: string;
  customX?: number | null;
  customY?: number | null;
  desktopCustomX?: number | null;
  desktopCustomY?: number | null;
  collapsed?: boolean;
  clickThroughLocked?: boolean;
  uiMode?: string;
}

export interface OverlayCompanionStatus {
  running: boolean;
  pid?: number;
  updatedAt?: number;
  minimap?: CompanionMinimapStatus | null;
  fishing?: CompanionFishingStatus | null;
}

export interface OverlayCompanionState {
  /** 当前后端是否提供悬浮窗伴侣接口（旧版宿主 / 非 Windows 宿主可能没有） */
  supported: boolean;
  running: boolean;
  status: OverlayCompanionStatus | null;
  lastError: string | null;
}

/** 与 Rust `MinimapSyncedSettings` 对齐的设置同步负载。 */
export interface CompanionMinimapSyncSettings {
  autoShow: boolean;
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  opacity: number;
  viewMode: string;
  zoom: number;
  language: string;
  windowMode: string;
  allowCapture: boolean;
}

const INITIAL_STATE: OverlayCompanionState = {
  supported: false,
  running: false,
  status: null,
  lastError: null,
};

let companionState: OverlayCompanionState = INITIAL_STATE;
const listeners = new Set<() => void>();

function publish(patch: Partial<OverlayCompanionState>) {
  companionState = { ...companionState, ...patch };
  for (const listener of listeners) listener();
}

export function getOverlayCompanionState(): OverlayCompanionState {
  return companionState;
}

export function subscribeOverlayCompanionState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return String(err);
}

export function describeOverlayCompanionError(err: unknown): string {
  return errorMessage(err);
}

let lastStatusSignature = '';

/** 心跳时间戳每次都变，比较状态是否真有变化时忽略它，避免每次轮询都触发订阅者重渲染。 */
function statusSignature(status: OverlayCompanionStatus | null): string {
  if (!status) return '';
  const { updatedAt: _ignored, ...rest } = status;
  return JSON.stringify(rest);
}

function applyStatus(status: OverlayCompanionStatus | null) {
  const signature = statusSignature(status);
  if (signature === lastStatusSignature && companionState.supported) {
    if (companionState.lastError) publish({ lastError: null });
    return;
  }
  lastStatusSignature = signature;
  publish({
    supported: true,
    running: Boolean(status?.running),
    status: status ?? null,
  });
}

/** 首次探测：后端有 `/overlay-companion/status` 这个接口即认为支持伴侣。 */
export async function probeOverlayCompanion(): Promise<boolean> {
  try {
    const res = await apiGet<OverlayCompanionStatus>('/overlay-companion/status');
    if (!companionState.supported) publish({ supported: true, lastError: null });
    applyStatus(res ?? { running: false });
    return true;
  } catch (err) {
    publish({ supported: false, running: false, status: null, lastError: null });
    // 只在首次探测失败时保留错误信息，供界面提示
    if (!companionState.supported) {
      publish({ lastError: errorMessage(err) });
    }
    return false;
  }
}

export async function refreshOverlayCompanionStatus(): Promise<OverlayCompanionStatus | null> {
  try {
    const res = await apiGet<OverlayCompanionStatus>('/overlay-companion/status');
    applyStatus(res ?? { running: false });
    publish({ lastError: null });
    return res;
  } catch (err) {
    // 已确认支持后偶发的请求失败：保留 supported，标记未运行避免界面停留在旧心跳
    if (companionState.supported) {
      publish({ running: false, lastError: errorMessage(err) });
    }
    return null;
  }
}

/** 拉起伴侣进程并等待心跳就绪。 */
export async function ensureOverlayCompanionRunning(): Promise<OverlayCompanionStatus | null> {
  const res = await apiPost<{ ok?: boolean; result?: OverlayCompanionStatus }>('/overlay-companion/start');
  const status = res?.result ?? null;
  if (status) {
    applyStatus(status);
  }
  return status;
}

/** 通知伴侣进程退出（不影响注入版宿主本体）。 */
export async function stopOverlayCompanion(): Promise<boolean> {
  try {
    const res = await apiPost<{ ok?: boolean; result?: { running?: boolean } }>('/overlay-companion/stop');
    publish({ running: Boolean(res?.result?.running) });
    return !res?.result?.running;
  } catch (err) {
    publish({ lastError: errorMessage(err) });
    return false;
  }
}

/** 把同步命令经后端收件箱交给伴侣。首次调用会自动拉起伴侣进程。 */
export async function invokeOverlayCompanion<T = unknown>(
  command: OverlayCompanionCommand,
  args: Record<string, unknown> = {},
): Promise<T> {
  const res = await apiPost<{ ok?: boolean; result?: T }>('/overlay-companion/invoke', { command, args });
  return res?.result as T;
}

export function buildCompanionMinimapSettings(
  settings: MinimapSettings,
  language: string,
): CompanionMinimapSyncSettings {
  return {
    autoShow: Boolean(settings.autoShow),
    x: settings.x ?? null,
    y: settings.y ?? null,
    width: settings.width,
    height: settings.height,
    opacity: settings.opacity,
    viewMode: settings.viewMode,
    zoom: settings.zoom,
    language,
    windowMode: settings.windowMode ?? 'overlay',
    allowCapture: settings.allowCapture ?? false,
  };
}

/** 浏览器刚向伴侣推送过状态后，忽略一段时间内轮询到的旧心跳回显，避免设置被旧快照覆盖。 */
const ECHO_SUPPRESS_MS = 1500;
let lastPushAt = 0;

/** 在向伴侣发送 `sync_minimap_settings` / `sync_fishing_overlay` 前调用。 */
export function markOverlayCompanionPush() {
  lastPushAt = Date.now();
}

export function isOverlayCompanionEchoSuppressed(): boolean {
  return Date.now() - lastPushAt < ECHO_SUPPRESS_MS;
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollInFlight = false;
let pollIntervalMs = 1000;

async function pollOnce() {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    await refreshOverlayCompanionStatus();
  } finally {
    pollInFlight = false;
  }
}

/** 开始定时轮询伴侣心跳（幂等）。*/
export function startOverlayCompanionPolling(intervalMs = 1000) {
  pollIntervalMs = intervalMs;
  if (pollTimer !== null) return;
  const tick = () => {
    pollTimer = null;
    void pollOnce().finally(() => {
      if (pollTimer === null && companionState.supported) {
        pollTimer = setTimeout(tick, pollIntervalMs);
      }
    });
  };
  void pollOnce().finally(() => {
    if (pollTimer === null) pollTimer = setTimeout(tick, pollIntervalMs);
  });
}

export function stopOverlayCompanionPolling() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

/** 仅测试使用：重置模块内部状态。 */
export function resetOverlayCompanionForTests() {
  stopOverlayCompanionPolling();
  lastPushAt = 0;
  lastStatusSignature = '';
  companionState = INITIAL_STATE;
  for (const listener of listeners) listener();
}
