/**
 * 浏览器打开的注入版 WebUI 与本地桌面悬浮窗伴侣进程（`MaoDieHH.exe --overlay-companion`）之间的桥：
 * - 探测宿主是否提供 `/overlay-companion/*`（桌面注入宿主 + 同目录有桌面壳时支持）；
 * - 周期性刷新伴侣心跳；
 * - 把伴侣内拖动/收起/锁定产生的位置与交互状态回写本地 store，让浏览器主界面与悬浮窗状态保持一致。
 *
 * 只回写“悬浮窗自身能改动”的字段（几何、收起、锁定），不回写开关、透明度、语言等由浏览器设置驱动的字段，
 * 避免旧心跳把浏览器刚做的修改覆盖回去。
 */
import { useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { isTauri, isWindowsOS } from '@/utils/paths';
import {
  isOverlayCompanionEchoSuppressed,
  probeOverlayCompanion,
  startOverlayCompanionPolling,
  stopOverlayCompanionPolling,
  type CompanionFishingStatus,
  type CompanionMinimapStatus,
} from '@/services/overlayCompanion';
import { useOverlayCompanionState } from './useOverlayCompanionState';
import type { FishingOverlaySettings } from '@/types/config';
import type { MinimapSettings } from '@/types/minimap';

const COMPANION_POLL_INTERVAL_MS = 600;

function finiteNumber(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function diffMinimapGeometry(
  current: MinimapSettings,
  remote: CompanionMinimapStatus,
): Partial<MinimapSettings> | null {
  const diff: Partial<MinimapSettings> = {};
  const x = finiteNumber(remote.x);
  const y = finiteNumber(remote.y);
  const width = finiteNumber(remote.width);
  const height = finiteNumber(remote.height);
  if (x !== undefined && current.x !== x) diff.x = x;
  if (y !== undefined && current.y !== y) diff.y = y;
  if (width !== undefined && current.width !== width) diff.width = width;
  if (height !== undefined && current.height !== height) diff.height = height;
  return Object.keys(diff).length > 0 ? diff : null;
}

function diffFishingOverlayInteraction(
  current: FishingOverlaySettings,
  remote: CompanionFishingStatus,
): Partial<FishingOverlaySettings> | null {
  const patch: Partial<FishingOverlaySettings> = {};
  const numberKeys = ['customX', 'customY', 'desktopCustomX', 'desktopCustomY'] as const;
  for (const key of numberKeys) {
    const remoteValue = finiteNumber(remote[key]);
    if (remoteValue !== undefined && current[key] !== remoteValue) {
      patch[key] = remoteValue;
    }
  }
  if (typeof remote.collapsed === 'boolean' && current.collapsed !== remote.collapsed) {
    patch.collapsed = remote.collapsed;
  }
  if (
    typeof remote.clickThroughLocked === 'boolean' &&
    current.clickThroughLocked !== remote.clickThroughLocked
  ) {
    patch.clickThroughLocked = remote.clickThroughLocked;
  }
  if (typeof remote.position === 'string' && remote.position && current.position !== remote.position) {
    patch.position = remote.position as FishingOverlaySettings['position'];
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function useOverlayCompanionBridge({ ready }: { ready: boolean }) {
  const companion = useOverlayCompanionState();
  const backendOS = useAppStore((state) => state.backendOS);
  const eligible = ready && !isTauri() && isWindowsOS(backendOS);

  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    void probeOverlayCompanion().then((supported) => {
      if (cancelled || !supported) return;
      startOverlayCompanionPolling(COMPANION_POLL_INTERVAL_MS);
    });
    return () => {
      cancelled = true;
      stopOverlayCompanionPolling();
    };
  }, [eligible]);

  const status = companion.status;
  useEffect(() => {
    if (!eligible || !companion.supported) return;
    if (isOverlayCompanionEchoSuppressed()) return;
    const store = useAppStore.getState();

    if (status?.minimap) {
      const diff = diffMinimapGeometry(store.minimapSettings, status.minimap);
      if (diff) store.updateMinimapSettings(diff);
    }

    if (status?.fishing) {
      const patch = diffFishingOverlayInteraction(store.fishingOverlay, status.fishing);
      if (patch) store.setFishingOverlay(patch);
    }
  }, [eligible, companion.supported, status]);
}

/** 挂在主应用树里，只跑副作用，不渲染节点。 */
export function OverlayCompanionBridge({ ready }: { ready: boolean }) {
  useOverlayCompanionBridge({ ready });
  return null;
}
