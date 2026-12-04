/**
 * The app's one command system (registry, dispatcher, log). App registers the
 * palette's commands here and the agent API registers its verbs; every
 * surface dispatches through `appCommands.dispatch`. See command-registry.ts.
 */
import { createCommandSystem } from './command-registry.ts';

export const appCommands = createCommandSystem();

/** Group names, so a lookup scoped to one group cannot be misspelled. */
export const COMMAND_GROUPS = {
  /** The command palette's rows (palette-actions.ts). */
  palette: 'palette',
  /** The agent API's parameterized verbs (agent-state.ts). */
  agentVerbs: 'agent-verbs',
} as const;
