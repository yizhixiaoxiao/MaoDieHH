import { useSyncExternalStore } from 'react';
import {
  getOverlayCompanionState,
  subscribeOverlayCompanionState,
  type OverlayCompanionState,
} from '@/services/overlayCompanion';

/** 订阅浏览器端悬浮窗伴侣（注入版 → 桌面壳 `--overlay-companion`）的状态快照。 */
export function useOverlayCompanionState(): OverlayCompanionState {
  return useSyncExternalStore(
    subscribeOverlayCompanionState,
    getOverlayCompanionState,
    getOverlayCompanionState,
  );
}
