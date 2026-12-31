// ============================================================================
// FN 内置特殊任务系统
// ============================================================================

import type {
  TaskItem,
  InputOption,
  SwitchOption,
  SelectOption,
  OptionDefinition,
} from '@/types/interface';

/**
 * FN 特殊任务定义接口
 * 用于注册 FN 内置的特殊任务（通过 custom_action 实现）
 */
export interface FncoreSpecialTaskDefinition {
  /** 任务唯一标识符，如 '__FN_SLEEP__' */
  taskName: string;
  /** MaaFramework 任务入口名，如 'FN_SLEEP' */
  entry: string;
  /** 虚拟 TaskItem 定义 */
  taskDef: TaskItem;
  /** 相关选项定义（键为选项 key） */
  optionDefs: Record<string, OptionDefinition>;
  /** 图标名称（对应 lucide-react 图标） */
  iconName:
    | 'Clock'
    | 'Zap'
    | 'Bell'
    | 'Timer'
    | 'Pause'
    | 'Play'
    | 'MessageSquare'
    | 'XCircle'
    | 'Power';
  /** 图标颜色 CSS 类 */
  iconColorClass: string;
}

// FN_SLEEP 特殊任务常量（保留向后兼容）
export const FN_SLEEP_TASK_NAME = '__FN_SLEEP__';
export const FN_SLEEP_ENTRY = 'FN_SLEEP';
export const FN_SLEEP_ACTION = 'FN_SLEEP_ACTION';

// FN_WAITUNTIL 特殊任务常量
export const FN_WAITUNTIL_TASK_NAME = '__FN_WAITUNTIL__';
export const FN_WAITUNTIL_ENTRY = 'FN_WAITUNTIL';
export const FN_WAITUNTIL_ACTION = 'FN_WAITUNTIL_ACTION';

// FN_LAUNCH 特殊任务常量
export const FN_LAUNCH_TASK_NAME = '__FN_LAUNCH__';
export const FN_LAUNCH_ENTRY = 'FN_LAUNCH';
export const FN_LAUNCH_ACTION = 'FN_LAUNCH_ACTION';

// FN_WEBHOOK 特殊任务常量
export const FN_WEBHOOK_TASK_NAME = '__FN_WEBHOOK__';
export const FN_WEBHOOK_ENTRY = 'FN_WEBHOOK';
export const FN_WEBHOOK_ACTION = 'FN_WEBHOOK_ACTION';

// FN_NOTIFY 特殊任务常量
export const FN_NOTIFY_TASK_NAME = '__FN_NOTIFY__';
export const FN_NOTIFY_ENTRY = 'FN_NOTIFY';
export const FN_NOTIFY_ACTION = 'FN_NOTIFY_ACTION';

// FN_KILLPROC 特殊任务常量
export const FN_KILLPROC_TASK_NAME = '__FN_KILLPROC__';
export const FN_KILLPROC_ENTRY = 'FN_KILLPROC';
export const FN_KILLPROC_ACTION = 'FN_KILLPROC_ACTION';

// FN_POWER 特殊任务常量
export const FN_POWER_TASK_NAME = '__FN_POWER__';
export const FN_POWER_ENTRY = 'FN_POWER';
export const FN_POWER_ACTION = 'FN_POWER_ACTION';

// 这类特殊任务不依赖游戏画面，固定 target 可避免在窗口消失后被空识别框拦截。
const FN_NON_VISUAL_CUSTOM_TARGET: [number, number, number, number] = [0, 0, 1, 1];

// FN_SLEEP 任务定义
const FN_SLEEP_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_SLEEP_TASK_NAME,
  label: 'specialTask.sleep.label',
  entry: FN_SLEEP_ENTRY,
  option: ['__FN_SLEEP_OPTION__'],
  pipeline_override: {
    [FN_SLEEP_ENTRY]: {
      action: 'Custom',
      custom_action: FN_SLEEP_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_SLEEP 选项定义
const FN_SLEEP_OPTION_DEF_INTERNAL: InputOption = {
  type: 'input',
  label: 'specialTask.sleep.optionLabel',
  inputs: [
    {
      name: 'sleep_time',
      label: 'specialTask.sleep.inputLabel',
      default: '5',
      pipeline_type: 'int',
      verify: '^[1-9]\\d*$',
      pattern_msg: 'specialTask.sleep.inputError',
    },
  ],
  pipeline_override: {
    [FN_SLEEP_ENTRY]: {
      custom_action_param: {
        sleep_time: '{sleep_time}',
      },
    },
  },
};

// FN_WAITUNTIL 任务定义
const FN_WAITUNTIL_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_WAITUNTIL_TASK_NAME,
  label: 'specialTask.waitUntil.label',
  entry: FN_WAITUNTIL_ENTRY,
  option: ['__FN_WAITUNTIL_OPTION__'],
  pipeline_override: {
    [FN_WAITUNTIL_ENTRY]: {
      action: 'Custom',
      custom_action: FN_WAITUNTIL_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_WAITUNTIL 选项定义（目标时间）
const FN_WAITUNTIL_OPTION_DEF_INTERNAL: InputOption = {
  type: 'input',
  label: 'specialTask.waitUntil.optionLabel',
  description: 'specialTask.waitUntil.optionDescription',
  inputs: [
    {
      name: 'target_time',
      label: 'specialTask.waitUntil.inputLabel',
      default: '08:00',
      pipeline_type: 'string',
      input_type: 'time',
    },
  ],
  pipeline_override: {
    [FN_WAITUNTIL_ENTRY]: {
      custom_action_param: {
        target_time: '{target_time}',
      },
    },
  },
};

// FN_LAUNCH 任务定义
const FN_LAUNCH_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_LAUNCH_TASK_NAME,
  label: 'specialTask.launch.label',
  entry: FN_LAUNCH_ENTRY,
  option: [
    '__FN_LAUNCH_OPTION__',
    '__FN_LAUNCH_WAIT_OPTION__',
    '__FN_LAUNCH_SKIP_OPTION__',
    '__FN_LAUNCH_CMD_OPTION__',
  ],
  pipeline_override: {
    [FN_LAUNCH_ENTRY]: {
      action: 'Custom',
      custom_action: FN_LAUNCH_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_LAUNCH 输入选项定义（程序路径和参数）
const FN_LAUNCH_INPUT_OPTION_DEF_INTERNAL: InputOption = {
  type: 'input',
  label: 'specialTask.launch.optionLabel',
  inputs: [
    {
      name: 'program',
      label: 'specialTask.launch.programLabel',
      default: '',
      pipeline_type: 'string',
      input_type: 'file',
      placeholder: 'specialTask.launch.programPlaceholder',
    },
    {
      name: 'args',
      label: 'specialTask.launch.argsLabel',
      default: '',
      pipeline_type: 'string',
      placeholder: 'specialTask.launch.argsPlaceholder',
    },
  ],
  pipeline_override: {
    [FN_LAUNCH_ENTRY]: {
      custom_action_param: {
        program: '{program}',
        args: '{args}',
      },
    },
  },
};

// FN_LAUNCH 等待选项定义（是否等待进程退出）
const FN_LAUNCH_WAIT_OPTION_DEF_INTERNAL: SwitchOption = {
  type: 'switch',
  label: 'specialTask.launch.waitLabel',
  description: 'specialTask.launch.waitDescription',
  cases: [
    {
      name: 'Yes',
      label: 'specialTask.launch.waitYes',
      pipeline_override: {
        [FN_LAUNCH_ENTRY]: {
          custom_action_param: {
            wait_for_exit: true,
          },
        },
      },
    },
    {
      name: 'No',
      label: 'specialTask.launch.waitNo',
      pipeline_override: {
        [FN_LAUNCH_ENTRY]: {
          custom_action_param: {
            wait_for_exit: false,
          },
        },
      },
    },
  ],
  default_case: 'No',
};

// FN_LAUNCH 使用 cmd /c 启动选项定义（仅 Windows 生效）
const FN_LAUNCH_CMD_OPTION_DEF_INTERNAL: SwitchOption = {
  type: 'switch',
  label: 'specialTask.launch.cmdLabel',
  description: 'specialTask.launch.cmdDescription',
  cases: [
    {
      name: 'Yes',
      label: 'specialTask.launch.cmdYes',
      pipeline_override: {
        [FN_LAUNCH_ENTRY]: {
          custom_action_param: {
            use_cmd: true,
          },
        },
      },
    },
    {
      name: 'No',
      label: 'specialTask.launch.cmdNo',
      pipeline_override: {
        [FN_LAUNCH_ENTRY]: {
          custom_action_param: {
            use_cmd: false,
          },
        },
      },
    },
  ],
  default_case: 'No',
};

// FN_LAUNCH 跳过已运行选项定义
const FN_LAUNCH_SKIP_OPTION_DEF_INTERNAL: SwitchOption = {
  type: 'switch',
  label: 'specialTask.launch.skipLabel',
  description: 'specialTask.launch.skipDescription',
  cases: [
    {
      name: 'Yes',
      label: 'specialTask.launch.skipYes',
      pipeline_override: {
        [FN_LAUNCH_ENTRY]: {
          custom_action_param: {
            skip_if_running: true,
          },
        },
      },
    },
    {
      name: 'No',
      label: 'specialTask.launch.skipNo',
      pipeline_override: {
        [FN_LAUNCH_ENTRY]: {
          custom_action_param: {
            skip_if_running: false,
          },
        },
      },
    },
  ],
  default_case: 'No',
};

// FN_WEBHOOK 任务定义
const FN_WEBHOOK_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_WEBHOOK_TASK_NAME,
  label: 'specialTask.webhook.label',
  entry: FN_WEBHOOK_ENTRY,
  option: ['__FN_WEBHOOK_OPTION__'],
  pipeline_override: {
    [FN_WEBHOOK_ENTRY]: {
      action: 'Custom',
      custom_action: FN_WEBHOOK_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_WEBHOOK 输入选项定义（URL）
const FN_WEBHOOK_OPTION_DEF_INTERNAL: InputOption = {
  type: 'input',
  label: 'specialTask.webhook.optionLabel',
  inputs: [
    {
      name: 'url',
      label: 'specialTask.webhook.urlLabel',
      default: '',
      pipeline_type: 'string',
      placeholder: 'specialTask.webhook.urlPlaceholder',
    },
  ],
  pipeline_override: {
    [FN_WEBHOOK_ENTRY]: {
      custom_action_param: {
        url: '{url}',
      },
    },
  },
};

// FN_NOTIFY 任务定义
const FN_NOTIFY_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_NOTIFY_TASK_NAME,
  label: 'specialTask.notify.label',
  entry: FN_NOTIFY_ENTRY,
  option: ['__FN_NOTIFY_OPTION__'],
  pipeline_override: {
    [FN_NOTIFY_ENTRY]: {
      action: 'Custom',
      custom_action: FN_NOTIFY_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_NOTIFY 输入选项定义（通知标题和内容）
const FN_NOTIFY_OPTION_DEF_INTERNAL: InputOption = {
  type: 'input',
  label: 'specialTask.notify.optionLabel',
  inputs: [
    {
      name: 'title',
      label: 'specialTask.notify.titleLabel',
      default: 'FN',
      pipeline_type: 'string',
      placeholder: 'specialTask.notify.titlePlaceholder',
    },
    {
      name: 'body',
      label: 'specialTask.notify.bodyLabel',
      default: '',
      pipeline_type: 'string',
      placeholder: 'specialTask.notify.bodyPlaceholder',
    },
  ],
  pipeline_override: {
    [FN_NOTIFY_ENTRY]: {
      custom_action_param: {
        title: '{title}',
        body: '{body}',
      },
    },
  },
};

// FN_KILLPROC 任务定义
const FN_KILLPROC_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_KILLPROC_TASK_NAME,
  label: 'specialTask.killProc.label',
  entry: FN_KILLPROC_ENTRY,
  option: ['__FN_KILLPROC_SELF_OPTION__'],
  pipeline_override: {
    [FN_KILLPROC_ENTRY]: {
      action: 'Custom',
      custom_action: FN_KILLPROC_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_KILLPROC 开关选项定义（是否结束自身）
const FN_KILLPROC_SELF_OPTION_DEF_INTERNAL: SwitchOption = {
  type: 'switch',
  label: 'specialTask.killProc.selfLabel',
  description: 'specialTask.killProc.selfDescription',
  cases: [
    {
      name: 'Yes',
      label: 'specialTask.killProc.selfYes',
      pipeline_override: {
        [FN_KILLPROC_ENTRY]: {
          custom_action_param: {
            kill_self: true,
          },
        },
      },
    },
    {
      name: 'No',
      label: 'specialTask.killProc.selfNo',
      option: ['__FN_KILLPROC_NAME_OPTION__'],
      pipeline_override: {
        [FN_KILLPROC_ENTRY]: {
          custom_action_param: {
            kill_self: false,
          },
        },
      },
    },
  ],
  default_case: 'Yes',
};

// FN_KILLPROC 输入选项定义（进程名称）
const FN_KILLPROC_NAME_OPTION_DEF_INTERNAL: InputOption = {
  type: 'input',
  label: 'specialTask.killProc.nameOptionLabel',
  inputs: [
    {
      name: 'process_name',
      label: 'specialTask.killProc.nameLabel',
      default: '',
      pipeline_type: 'string',
      placeholder: 'specialTask.killProc.namePlaceholder',
    },
  ],
  pipeline_override: {
    [FN_KILLPROC_ENTRY]: {
      custom_action_param: {
        process_name: '{process_name}',
      },
    },
  },
};

// FN_POWER 任务定义
const FN_POWER_TASK_DEF_INTERNAL: TaskItem = {
  name: FN_POWER_TASK_NAME,
  label: 'specialTask.power.label',
  entry: FN_POWER_ENTRY,
  option: ['__FN_POWER_OPTION__'],
  pipeline_override: {
    [FN_POWER_ENTRY]: {
      action: 'Custom',
      custom_action: FN_POWER_ACTION,
      target: FN_NON_VISUAL_CUSTOM_TARGET,
    },
  },
};

// FN_POWER 下拉选项定义（关机/重启/息屏/睡眠/静音/解除静音）
const FN_POWER_OPTION_DEF_INTERNAL: SelectOption = {
  type: 'select',
  label: 'specialTask.power.optionLabel',
  cases: [
    {
      name: 'shutdown',
      label: 'specialTask.power.shutdown',
      pipeline_override: {
        [FN_POWER_ENTRY]: {
          custom_action_param: {
            power_action: 'shutdown',
          },
        },
      },
    },
    {
      name: 'restart',
      label: 'specialTask.power.restart',
      pipeline_override: {
        [FN_POWER_ENTRY]: {
          custom_action_param: {
            power_action: 'restart',
          },
        },
      },
    },
    {
      name: 'screenoff',
      label: 'specialTask.power.screenoff',
      pipeline_override: {
        [FN_POWER_ENTRY]: {
          custom_action_param: {
            power_action: 'screenoff',
          },
        },
      },
    },
    {
      name: 'sleep',
      label: 'specialTask.power.sleep',
      pipeline_override: {
        [FN_POWER_ENTRY]: {
          custom_action_param: {
            power_action: 'sleep',
          },
        },
      },
    },
    {
      name: 'mute',
      label: 'specialTask.power.mute',
      pipeline_override: {
        [FN_POWER_ENTRY]: {
          custom_action_param: {
            power_action: 'mute',
          },
        },
      },
    },
    {
      name: 'unmute',
      label: 'specialTask.power.unmute',
      pipeline_override: {
        [FN_POWER_ENTRY]: {
          custom_action_param: {
            power_action: 'unmute',
          },
        },
      },
    },
  ],
  default_case: 'shutdown',
};

/**
 * FN 特殊任务注册表
 * 所有 FN 内置特殊任务都在这里注册
 * 添加新特殊任务只需在此注册表中添加新条目
 */
/**
 * FN 特殊任务注册表（按用户使用频率排序）
 * 所有 FN 内置特殊任务都在这里注册
 * 添加新特殊任务只需在此注册表中添加新条目
 *
 * 排序（不含"前置任务"，前置任务在 AddTaskPanel 中独立渲染）：
 */
export const FN_SPECIAL_TASKS: Record<string, FncoreSpecialTaskDefinition> = {
  [FN_SLEEP_TASK_NAME]: {
    taskName: FN_SLEEP_TASK_NAME,
    entry: FN_SLEEP_ENTRY,
    taskDef: FN_SLEEP_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_SLEEP_OPTION__: FN_SLEEP_OPTION_DEF_INTERNAL,
    },
    iconName: 'Timer',
    iconColorClass: 'text-warning/80',
  },
  [FN_WAITUNTIL_TASK_NAME]: {
    taskName: FN_WAITUNTIL_TASK_NAME,
    entry: FN_WAITUNTIL_ENTRY,
    taskDef: FN_WAITUNTIL_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_WAITUNTIL_OPTION__: FN_WAITUNTIL_OPTION_DEF_INTERNAL,
    },
    iconName: 'Clock',
    iconColorClass: 'text-accent/80',
  },
  [FN_NOTIFY_TASK_NAME]: {
    taskName: FN_NOTIFY_TASK_NAME,
    entry: FN_NOTIFY_ENTRY,
    taskDef: FN_NOTIFY_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_NOTIFY_OPTION__: FN_NOTIFY_OPTION_DEF_INTERNAL,
    },
    iconName: 'MessageSquare',
    iconColorClass: 'text-info/80',
  },
  [FN_LAUNCH_TASK_NAME]: {
    taskName: FN_LAUNCH_TASK_NAME,
    entry: FN_LAUNCH_ENTRY,
    taskDef: FN_LAUNCH_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_LAUNCH_OPTION__: FN_LAUNCH_INPUT_OPTION_DEF_INTERNAL,
      __FN_LAUNCH_WAIT_OPTION__: FN_LAUNCH_WAIT_OPTION_DEF_INTERNAL,
      __FN_LAUNCH_SKIP_OPTION__: FN_LAUNCH_SKIP_OPTION_DEF_INTERNAL,
      __FN_LAUNCH_CMD_OPTION__: FN_LAUNCH_CMD_OPTION_DEF_INTERNAL,
    },
    iconName: 'Play',
    iconColorClass: 'text-success/80',
  },
  [FN_KILLPROC_TASK_NAME]: {
    taskName: FN_KILLPROC_TASK_NAME,
    entry: FN_KILLPROC_ENTRY,
    taskDef: FN_KILLPROC_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_KILLPROC_SELF_OPTION__: FN_KILLPROC_SELF_OPTION_DEF_INTERNAL,
      __FN_KILLPROC_NAME_OPTION__: FN_KILLPROC_NAME_OPTION_DEF_INTERNAL,
    },
    iconName: 'XCircle',
    iconColorClass: 'text-error/80',
  },
  [FN_POWER_TASK_NAME]: {
    taskName: FN_POWER_TASK_NAME,
    entry: FN_POWER_ENTRY,
    taskDef: FN_POWER_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_POWER_OPTION__: FN_POWER_OPTION_DEF_INTERNAL,
    },
    iconName: 'Power',
    iconColorClass: 'text-warning/80',
  },
  [FN_WEBHOOK_TASK_NAME]: {
    taskName: FN_WEBHOOK_TASK_NAME,
    entry: FN_WEBHOOK_ENTRY,
    taskDef: FN_WEBHOOK_TASK_DEF_INTERNAL,
    optionDefs: {
      __FN_WEBHOOK_OPTION__: FN_WEBHOOK_OPTION_DEF_INTERNAL,
    },
    iconName: 'Bell',
    iconColorClass: 'text-accent/80',
  },
};

/**
 * 判断是否为 FN 内置特殊任务
 * @param taskName 任务名称
 * @returns 是否为特殊任务
 */
export function isFncoreSpecialTask(taskName: string): boolean {
  return taskName in FN_SPECIAL_TASKS;
}

/**
 * 获取 FN 特殊任务定义
 * @param taskName 任务名称
 * @returns 特殊任务定义，不存在则返回 undefined
 */
export function getFncoreSpecialTask(taskName: string): FncoreSpecialTaskDefinition | undefined {
  return FN_SPECIAL_TASKS[taskName];
}

/**
 * 通过选项键反查 FN 特殊任务的选项定义
 * 遍历所有注册的特殊任务，查找包含该 optionKey 的选项定义
 * @param optionKey 选项键，如 '__FN_LAUNCH_WAIT_OPTION__'
 * @returns 选项定义，不存在则返回 undefined
 */
export function findFncoreOptionByKey(optionKey: string): OptionDefinition | undefined {
  for (const specialTask of Object.values(FN_SPECIAL_TASKS)) {
    const optionDef = specialTask.optionDefs[optionKey];
    if (optionDef) return optionDef;
  }
  return undefined;
}

/**
 * 获取所有 FN 特殊任务定义列表
 * @returns 特殊任务定义数组
 */
export function getAllFncoreSpecialTasks(): FncoreSpecialTaskDefinition[] {
  return Object.values(FN_SPECIAL_TASKS);
}

/**
 * 获取所有 FN 特殊任务参数列表
 * @returns 特殊任务参数记录
 */
export function getAllFncoreSpecialTasksOptions(): Record<string, OptionDefinition> {
  let rec: Record<string, OptionDefinition> = {};
  getAllFncoreSpecialTasks().forEach((specialTask) => {
    Object.entries(specialTask.optionDefs).forEach((t) => {
      rec[t[0]] = t[1];
    });
  });
  return rec;
}
