/**
 * QQ/微信机器人指令的跨模式桥接。
 *
 * 桌面端继续使用 Tauri 命令/事件；浏览器（无头 Web）通过受保护的 HTTP
 * 端点和 WebSocket 事件完成同一套请求/回执流程。
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/utils/paths';
import { apiPost } from '@/utils/backendApi';

export async function qqStartCheck(requestId: string): Promise<boolean> {
  if (isTauri()) {
    return invoke<boolean>('qq_start_check', { requestId }).catch(() => false);
  }
  try {
    return (await apiPost<boolean>('/qq/start/check', { requestId })) === true;
  } catch {
    return false;
  }
}

export async function qqStartClaim(requestId: string): Promise<boolean> {
  if (isTauri()) {
    return invoke<boolean>('qq_start_claim', { requestId }).catch(() => false);
  }
  try {
    return (await apiPost<boolean>('/qq/start/claim', { requestId })) === true;
  } catch {
    return false;
  }
}

export async function qqStartResult(
  requestId: string,
  status: string,
  reason?: string,
): Promise<void> {
  if (isTauri()) {
    await invoke('qq_start_result', { requestId, status, reason });
    return;
  }
  await apiPost<void>('/qq/start/result', { requestId, status, reason });
}

export async function qqStatsReply(
  requestId: string,
  plain: string,
  markdown?: string,
): Promise<void> {
  if (isTauri()) {
    await invoke('qq_stats_reply', { requestId, plain, markdown });
    return;
  }
  await apiPost<void>('/qq/stats/reply', { requestId, plain, markdown });
}

export async function qqResolveBotStatsAccount<T>(selectedAccountKey?: string | null): Promise<T> {
  if (isTauri()) {
    return invoke<T>('resolve_bot_stats_account', { selectedAccountKey });
  }
  return apiPost<T>('/qq/stats/account', { selectedAccountKey });
}

export async function qqGetFishingStatsReadonly<T>(
  accountKey: string,
  botAccount: unknown,
): Promise<T> {
  if (isTauri()) {
    return invoke<T>('get_fishing_stats_readonly', { accountKey, botAccount });
  }
  return apiPost<T>('/qq/stats/readonly', { accountKey, botAccount });
}
