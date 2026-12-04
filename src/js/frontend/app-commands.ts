/**
 * The app's one command system (registry, dispatcher, log). App registers the
 * palette's commands here and the agent API registers its verbs; every
 * surface dispatches through `appCommands.dispatch`. See command-registry.ts.
 */
import {
  type CommandSource,
  type CommandSystem,
  createCommandSystem,
} from './command-registry.ts';

export const appCommands = createCommandSystem();

/** Group names, so a lookup scoped to one group cannot be misspelled. */
export const COMMAND_GROUPS = {
  /** The command palette's rows (palette-actions.ts). */
  palette: 'palette',
  /** The agent API's parameterized verbs (agent-state.ts). */
  agentVerbs: 'agent-verbs',
} as const;

/**
 * Run a palette command from a surface that keeps its own copy of the
 * handler (the stage dock). It goes through the dispatcher, and so into the
 * log, whenever the palette is registered; a dock rendered without App, as
 * in its own tests, runs `fallback` instead.
 */
export function runPaletteCommand(
  id: string,
  source: CommandSource,
  fallback: () => void,
  commands: CommandSystem = appCommands,
): void {
  if (!commands.registry.get(id, COMMAND_GROUPS.palette)) {
    fallback();
    return;
  }
  commands.dispatch(id, undefined, { source, group: COMMAND_GROUPS.palette });
}
