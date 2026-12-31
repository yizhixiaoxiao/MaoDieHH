/**
 * What a task of the queue is, whichever it is. All of this works from what it is handed: the store, the pages and whoever starts a run ask it alike.
 *
 * - Which tasks there are besides those of `interface.json`, and where one can run: `specialTasks` to `taskRunFilter`.
 * - Its options: what they hold, what they begin with, whether what was typed in will do, and what is kept secret: `optionValues` to `passwordOptionValues`.
 * - What an older version saved, turned into what there is now: `autoCookMigration`, `spotFishingMigration`.
 * - What a run is given in the end: `pipelineOverride`, and of that what one node gets: `nodeParams`.
 *
 * Which tasks are on the queue, and what the player chose for them, is in `stores/`. How a run starts and ends is in `runs/`. What belongs to the player and is only
 * named by an option, such as the plan of Auto-Cook, is in `records/`.
 */
export { FN_KILLPROC_TASK_NAME, FN_LAUNCH_ENTRY, FN_LAUNCH_TASK_NAME, FN_NOTIFY_ENTRY, FN_SPECIAL_TASKS, FN_WEBHOOK_ENTRY, FN_WEBHOOK_TASK_NAME, findFncoreOptionByKey, getAllFncoreSpecialTasks, getAllFncoreSpecialTasksOptions, getFncoreSpecialTask, isFncoreSpecialTask, type FncoreSpecialTaskDefinition } from './specialTasks';
export { buildPretaskArgs, buildPretaskDef, getPretaskItem, getPretaskItems, isPretaskName, pretaskItemId, pretaskName, resolveCompatTaskDef } from './pretasks';
export { START_GAME_TASK_NAME, buildStartGameLaunchCommand, isStartGameTaskName, normalizeLegacyTaskName } from './startGameTask';
export { isDeveloperTask, isTaskAvailable } from './developerTasks';
export { getCurrentControllerAndResource, isControllerAllowed, isResourceAllowed, isTaskCompatible } from './scope';
export { isBackgroundModeEnabled, isTaskBackgroundAllowed } from './backgroundMode';
export { cacheTaskEnabledForController } from './taskControllerCache';
export { filterTasksForRun, isTaskSelectedForRun, type TaskRunFilterOptions } from './taskRunFilter';
export { convertPresetOptionValue, createDefaultOptionValue, initializeAllOptionValues, initializeNestedOptionsForChange, sanitizeOptionValue, sanitizeOptionValues } from './optionValues';
export { findSwitchCase, isOptionModifiedFromDefault, splitPrimaryAndAdvancedOptions } from './optionHelpers';
export { countFilledInputs, formatInputOptionViolation, getInputFieldPatternError, getInputMinFilled, normalizeInputFieldValue, validateInstanceInputOptions } from './inputOptionValidation';
export { formatCheckboxCountViolation, getCheckboxMaxCount, getCheckboxMinCount, validateInstanceCheckboxCounts } from './checkboxOptionValidation';
export { directions, movementStepsSummary, parseSteps, validStep, type Direction, type MovementStep } from './movementSteps';
export { collectPasswordPlaintextsFromRunnableTasks, decryptPasswordOptionValues, isPasswordInput, preparePasswordOptionValues, redactSecretsInText } from './passwordOptionValues';
export { migrateAutoCookTask } from './autoCookMigration';
export { migrateSpotFlow } from './spotFishingMigration';
export { generateTaskPipelineOverride } from './pipelineOverride';
export { nodeParams } from './nodeParams';
