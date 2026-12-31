import { useEffect } from 'react';
import { useAppStore } from '@/stores/appStore';
import { listen } from '@tauri-apps/api/event';
import { taskStartService } from '@/services/taskStartService';
import { sendQqStats, type QqStatsKind } from '@/services/qqStatsReport';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/windowUtils';
import { onQqCommandStart, onQqStatsRequest } from '@/services/wsService';
import { qqStartCheck, qqStartResult } from '@/services/qqCommandBridge';

const log = loggers.app;

interface QqStatsEventPayload {
  kind?: QqStatsKind;
  requestId?: string;
}

interface QqStartEventPayload {
  instanceId?: string;
  requestId?: string;
}

export function useQqCommands() {
  // QQ 统计指令：用内置的钓鱼小结格式生成并回发
  useEffect(() => {
    const handleStatsRequest = (payload?: QqStatsEventPayload) => {
      const kind = payload?.kind;
      const requestId = payload?.requestId;
      if (!kind || !requestId) return;
      void sendQqStats(kind, requestId).catch((err) => log.error('统计指令处理失败', err));
    };
    if (isTauri()) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen<QqStatsEventPayload>('qq-stats-request', (event) => handleStatsRequest(event.payload)).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    }
    return onQqStatsRequest(handleStatsRequest);
  }, []);

  // QQ 指令：切换到指定自动流，并走和点击「开始任务」一样的启动流程
  useEffect(() => {
    const handleCommandStart = (payload?: QqStartEventPayload) => {
      const id = payload?.instanceId;
      const requestId = payload?.requestId;
      if (!id || !requestId) return;
      void (async () => {
        const state = useAppStore.getState();
        const target = state.instances.find((inst) => inst.id === id);
        if (!target) {
          await qqStartResult(requestId, 'failed', 'missing').catch(() => {});
          return;
        }
        // 执行前复核请求仍有效：未过期、开关打开、绑定未换、实例仍存在。
        const allowed = await qqStartCheck(requestId);
        if (!allowed) {
          log.warn('QQ 启动请求已过期或失效，已取消执行');
          return;
        }
        state.setActiveInstance(id);
        state.setCurrentPage('main');
        const stillAllowed = await qqStartCheck(requestId);
        if (!stillAllowed) {
          log.warn('QQ 启动请求在切换界面前后失效，已取消执行');
          return;
        }
        try {
          const outcome = await taskStartService.startWithPreflight(target, { requestId });
          log.info(`QQ 指令启动 ${target.name}: ${outcome.status}`);
          try {
            await qqStartResult(
              requestId,
              outcome.status,
              outcome.status === 'failed' ? outcome.reason : undefined,
            );
          } catch (receiptError) {
            log.warn(`QQ 指令启动回执发送失败 ${target.name}`, receiptError);
          }
        } catch (err) {
          log.error(`QQ 指令启动 ${target.name} 失败`, err);
          try {
            await qqStartResult(requestId, 'failed', 'start');
          } catch (receiptError) {
            log.warn(`QQ 指令失败回执发送失败 ${target.name}`, receiptError);
          }
        }
      })();
    };
    if (isTauri()) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listen<QqStartEventPayload>('qq-command-start', (event) => handleCommandStart(event.payload)).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    }
    return onQqCommandStart(handleCommandStart);
  }, []);
}
