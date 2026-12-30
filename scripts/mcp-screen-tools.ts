/**
 * The hosted connector's playing tools: seven `screen_*` tools that perform
 * in a Stims tab somebody has open, once they have handed over a code.
 *
 * Each call goes to the StageLink object in the stims-sync Worker
 * (scripts/stage-link-room.ts), from there to the tab, and back with what the
 * tab says happened. Nothing is assumed: "music is playing" is the tab's own
 * reading of its sound, not a sign that the message was sent.
 *
 * The tab's answer is rebuilt from known fields before it is put into words
 * (`parseStageReply`), so a doctored tab cannot talk to the AI through this.
 *
 * An AI knows only what these descriptions tell it, so they carry the
 * grammar, the ranges and what makes a performance work.
 */
import { z } from 'zod';
import {
  GLIDE_CONTROL_NAMES,
  GLIDE_CONTROLS,
  type GlideControl,
  LINK_LIMITS,
  parseStageCommand,
  parseStageReply,
  type StageRefusal,
  type StageReport,
} from '../src/js/core/stage-link/protocol.ts';
import {
  DRUM_INSTRUMENTS,
  INSTRUMENTS,
  NOTE_INSTRUMENTS,
  SCORE_LIMITS,
} from '../src/js/core/stage-link/score.ts';
import type { createMcpServer } from './mcp-shared.ts';
import type { LinkFailure, LinkResult } from './stage-link-room.ts';

type McpServer = ReturnType<typeof createMcpServer>;

export interface ScreenToolDeps {
  /** Reaches the link's private routes; null when they are not deployed. */
  call: (
    path: '/connect' | '/perform',
    body: Record<string, unknown>,
  ) => Promise<LinkResult | null>;
  /** Title and author of a catalog preset. */
  presetName: (id: string) => Promise<string | null>;
  /** Whose request this is, for the limit on trying codes. */
  visitor: string;
}

export const SCREEN_LINK_URL = 'https://toil.fyi/?ai=1';

export const SCREEN_INSTRUCTIONS = [
  "You can perform music and visuals live on somebody's open Stims page with the screen_ tools.",
  `They start it: they open ${SCREEN_LINK_URL}, press "Get a code" and give you the code. Call screen_connect with it, then follow what it says.`,
  'If they ask you to play something and have not given you a code, send them that link and ask for the code.',
].join(' ');

const FAILURES: Record<LinkFailure, string> = {
  gone: `This connection is not open. A code works once and for ten minutes, and a connection ends when the person disconnects or closes Stims. Ask them for a new code from ${SCREEN_LINK_URL}.`,
  'tab-away':
    'Their Stims page is out of reach right now, so nothing changed. On a phone this happens while another app is in front. Ask them to go back to Stims; it reconnects by itself in a few seconds. Then try again.',
  'no-answer':
    'Their Stims page did not answer in time, so this may not have happened. It is probably in the background or the phone is locked. Ask them to bring Stims to the front, then call screen_check.',
  busy: 'Three calls are already waiting for their page. Wait for those to finish.',
  'too-fast': 'Too many calls.',
  'too-large': 'That is too much for one call. Send fewer or shorter parts.',
};

const REFUSALS: Record<StageRefusal, string> = {
  'bad-request': 'Their page could not read that request, so nothing changed.',
  paused:
    'The person has paused you, so nothing changed. What was playing carries on. Wait until they say to go on; do not keep trying.',
  'too-fast': `Too soon after the last change. Presets can change every ${LINK_LIMITS.presetGapMs / 1000} seconds at most. Nothing changed.`,
  'not-ready':
    'Their page is still starting, so nothing changed. Try again in a few seconds.',
  'unknown-preset':
    'There is no preset with that id, so nothing changed. Take an id from search_presets.',
  'flashing-preset':
    "That preset flashes, or has not been measured for flashing, so it cannot be put on someone's screen from here. Nothing changed. Choose one that search_presets marks playsOnScreen.",
  'preset-did-not-load':
    'That preset did not come up in time. Call screen_check to see what is on their screen.',
  'unknown-scene': 'You have not saved a scene by that name in this session.',
  'too-many-scenes': `You already have ${LINK_LIMITS.scenes} scenes. Save over one of them by using its name.`,
  failed: 'Something went wrong on their page and this did not happen.',
};

type ToolText = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

const say = (text: string): ToolText => ({ content: [{ type: 'text', text }] });
const sorry = (text: string): ToolText => ({ ...say(text), isError: true });

const round = (value: number) => Number(value.toFixed(3));

function listControls(controls: Partial<Record<GlideControl, number>>): string {
  return Object.entries(controls)
    .map(([name, value]) => `${name} ${round(value)}`)
    .join(', ');
}

/** One line on the music, from what the page measures. */
function describeMusic(music: StageReport['music']): string {
  if (!music.playing) return 'Music: none of yours is playing.';
  const what = `Music: ${music.instruments.join(', ')} at ${music.tempo} beats a minute`;
  if (music.blocked) {
    return `${what}, but their browser is holding the sound back. Ask them to tap the Stims page once.`;
  }
  return music.level > 0.004
    ? `${what}, sounding now (loudness ${round(music.level)}).`
    : `${what}, silent at this moment.`;
}

async function describeReport(
  report: StageReport,
  deps: ScreenToolDeps,
): Promise<string> {
  const name = report.presetId ? await deps.presetName(report.presetId) : null;
  const lines = [
    name
      ? `Preset: ${name} (${report.presetId}).`
      : report.presetId
        ? 'Preset: one that search_presets does not list.'
        : 'Preset: one of their own.',
  ];
  if (report.stage !== 'live') {
    lines.push('The picture has not started moving yet.');
  }
  if (report.picturePaused) lines.push('They have paused the picture.');
  if (!report.visible) {
    lines.push(
      'Their page is in the background, so they may not be seeing or hearing this.',
    );
  }
  lines.push(describeMusic(report.music));
  const controls = listControls(report.controls);
  if (controls) lines.push(`Controls now: ${controls}.`);
  if (report.swaying.length > 0) {
    lines.push(`Swaying: ${report.swaying.join(', ')}.`);
  }
  if (report.scenes > 0) lines.push(`Scenes saved: ${report.scenes}.`);
  if (report.reduceFlashing) {
    lines.push(
      'Reduce flashing is on, so strong flashes are dimmed. Only they can change that.',
    );
  }
  return lines.join('\n');
}

const screenArg = z
  .string()
  .max(80)
  .describe('The screen key that screen_connect gave you.');

const SCORE_HELP = [
  `Tempo in beats a minute (${SCORE_LIMITS.minTempo}-${SCORE_LIMITS.maxTempo}) and up to ${SCORE_LIMITS.parts} parts that play together.`,
  'A pattern is bars separated by |. Every bar lasts four beats, shared evenly by its steps, which are separated by spaces.',
  `For ${NOTE_INSTRUMENTS.join(', ')} a step is a note (c3, eb4, f#2), a chord (c3,eb3,g3), - for a rest, or _ to hold what came before.`,
  `For ${DRUM_INSTRUMENTS.join(', ')} a step is x for a hit, - or _; hits need no spaces (x---x---x---x---).`,
  'Each part loops by itself, so a one-bar beat can run under an eight-bar tune.',
  'Example, slow and calm: tempo 64, parts [{"instrument":"pad","pattern":"d3,a3,f4 | bb2,f3,d4 | f3,c4,a4 | c3,g3,e4","brightness":0.3,"reverb":0.7},{"instrument":"bass","pattern":"d2 _ _ _ | bb1 _ _ _ | f2 _ _ _ | c2 _ _ _"},{"instrument":"bell","pattern":"- a5 - - | - - f5 - | - c5 - - | - - - g5","volume":0.35,"reverb":0.8},{"instrument":"waves","pattern":"x _ _ _ | _ _ _ _","volume":0.3}].',
].join(' ');

const HOW_TO_PERFORM = [
  'How to make it good:',
  '- Start with music and a preset that fit what they asked for, then tell them in a line what you put on.',
  '- Bass and drums move the picture most. Calm music needs a soft bass or waves, or the picture sits still.',
  '- Your replies are far slower than a beat. Do not try to hit beats by hand: patterns keep time, and glides and sway keep moving by themselves.',
  '- Make one change at a time and let it breathe for a few bars. A long glide (8-30 seconds) reads better than many short ones.',
  '- screen_play_music replaces all your music at the next bar. To build up, send the same parts again with one added.',
  '- If a control comes back as set by the preset itself, moving it shows little. The tint controls work over nearly every preset.',
  '- They can pause or disconnect you at any moment. If they do, stop.',
].join('\n');

/** Registers the playing tools on a hosted connector server. */
export function registerScreenTools(server: McpServer, deps: ScreenToolDeps) {
  const unavailable = () =>
    sorry('Playing on a screen is switched off at the moment.');

  /** Sends one command and puts the outcome into words. */
  async function perform(
    screen: string,
    command: Record<string, unknown>,
    phrase: (
      reply: Extract<
        NonNullable<ReturnType<typeof parseStageReply>>,
        { ok: true }
      >,
    ) => Promise<string> | string,
  ): Promise<ToolText> {
    // The page checks again. Checking here too means a mistake is explained
    // in full, and costs their page nothing.
    const checked = parseStageCommand(command);
    if (!checked.ok) return sorry(`${checked.error} Nothing changed.`);

    const result = await deps.call('/perform', { stage: screen, command });
    if (!result) return unavailable();
    if (!result.ok) {
      const wait = result.retryAfterSeconds
        ? ` Wait ${result.retryAfterSeconds} seconds.`
        : '';
      return sorry(`${FAILURES[result.failure] ?? FAILURES.gone}${wait}`);
    }
    const reply = 'reply' in result ? parseStageReply(result.reply) : null;
    if (!reply) return sorry(REFUSALS.failed);
    if (!reply.ok) return sorry(REFUSALS[reply.refusal]);
    return say(await phrase(reply));
  }

  server.registerTool(
    'screen_connect',
    {
      title: 'Connect to their screen',
      description: `Connect to a Stims page somebody has open, so you can play music and visuals on it for them. Needs the code shown on that page: they open ${SCREEN_LINK_URL} and press "Get a code". A code looks like K7QF-2MPA, works once and lasts ten minutes. Returns the key every other screen_ tool needs, what is on their screen, and how to perform. Only use a code the person gave you for their own page.`,
      inputSchema: z.object({
        code: z.string().max(40).describe('The code from their page.'),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    async ({ code }) => {
      const result = await deps.call('/connect', {
        code,
        visitor: deps.visitor,
      });
      if (!result) return unavailable();
      if (!result.ok) {
        return sorry(
          result.failure === 'too-fast'
            ? 'Too many codes tried. Wait a minute.'
            : (FAILURES[result.failure] ?? FAILURES.gone),
        );
      }
      if (!('stage' in result)) return sorry(REFUSALS.failed);
      const now = await perform(result.stage, { action: 'check' }, (reply) =>
        describeReport(reply.report, deps),
      );
      return say(
        [
          `Connected. Pass screen: "${result.stage}" to every screen_ tool. It is only for this conversation, so do not show it to them.`,
          '',
          now.content[0]?.text ?? '',
          '',
          HOW_TO_PERFORM,
        ].join('\n'),
      );
    },
  );

  server.registerTool(
    'screen_play_music',
    {
      title: 'Play music on their screen',
      description: `Play music you write on their Stims page. The visuals react to it. It replaces whatever you were playing at the next bar, or starts at once. ${SCORE_HELP}`,
      inputSchema: z.object({
        screen: screenArg,
        tempo: z.number().describe('Beats a minute.'),
        parts: z
          .array(
            z.object({
              instrument: z
                .enum(INSTRUMENTS)
                .describe(
                  'bass: low and round. pad: slow swelling chords. keys: soft electric piano. pluck: short and bright. bell: long ringing. lead: a singing line. waves: soft noise like surf, held with _.',
                ),
              pattern: z.string().describe('Bars of steps, see above.'),
              volume: z.number().optional().describe('0 to 1, default 0.7.'),
              brightness: z
                .number()
                .optional()
                .describe('0 dark and muffled, 1 bright. Default 0.5.'),
              reverb: z
                .number()
                .optional()
                .describe('0 dry, 1 far away. Default 0.3, drums 0.05.'),
            }),
          )
          .describe(`1 to ${SCORE_LIMITS.parts} parts.`),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ screen, tempo, parts }) =>
      perform(screen, { action: 'music', tempo, parts }, async (reply) =>
        [
          reply.startsIn && reply.startsIn > 0.2
            ? `Your music comes in at the next bar, in ${reply.startsIn.toFixed(1)} seconds.`
            : 'Your music has started.',
          await describeReport(reply.report, deps),
        ].join('\n'),
      ),
  );

  server.registerTool(
    'screen_change_preset',
    {
      title: 'Change the picture on their screen',
      description:
        'Put another preset (a complete moving picture) on their Stims page. Take the id from search_presets, which can look for colors and motion, for example "blue slow"; only presets it marks playsOnScreen are accepted, because the rest flash or are unmeasured. Controls you moved go back to the new preset\'s own values. Allow it at least four seconds before the next change.',
      inputSchema: z.object({
        screen: screenArg,
        presetId: z.string().describe('A preset id from search_presets.'),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ screen, presetId }) =>
      perform(screen, { action: 'preset', presetId }, async (reply) =>
        [
          'It is on their screen.',
          await describeReport(reply.report, deps),
        ].join('\n'),
      ),
  );

  server.registerTool(
    'screen_glide',
    {
      title: 'Move the picture on their screen',
      description: `Glide one or more controls of the picture to new values over some seconds, all together, and optionally keep them swaying afterwards. Returns as soon as the glide begins. Values outside a range are pulled in. Controls: ${GLIDE_CONTROL_NAMES.map(
        (name) =>
          `${name} (${GLIDE_CONTROLS[name].min} to ${GLIDE_CONTROLS[name].max}: ${GLIDE_CONTROLS[name].about})`,
      ).join(
        '; ',
      )}. To color the whole picture, glide the tint color and tint_amount together, for example {"tint_red":0.1,"tint_green":0.3,"tint_blue":1,"tint_amount":0.15}. Nothing here changes a saved preset.`,
      inputSchema: z.object({
        screen: screenArg,
        to: z
          .record(z.string(), z.number())
          .describe('Control names and where each should end up.'),
        seconds: z
          .number()
          .optional()
          .describe(
            `${LINK_LIMITS.minGlideSeconds} to ${LINK_LIMITS.maxGlideSeconds}, default 6.`,
          ),
        sway: z
          .object({
            amount: z
              .number()
              .describe(
                "How far to each side, as a share of the control's range. 0.05 is gentle, 0.3 is a lot, 0 stops it.",
              ),
            seconds: z
              .number()
              .optional()
              .describe(
                `One sway, there and back: ${LINK_LIMITS.minSwaySeconds} to ${LINK_LIMITS.maxSwaySeconds}, default 12.`,
              ),
          })
          .optional()
          .describe(
            'Keep these controls moving around the new values until you change them.',
          ),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ screen, to, seconds, sway }) =>
      perform(screen, { action: 'glide', to, seconds, sway }, (reply) => {
        const checked = parseStageCommand({ action: 'glide', to, seconds });
        const command =
          checked.ok && checked.command.action === 'glide'
            ? checked.command
            : null;
        const moves = Object.entries(command?.to ?? {}).map(([name, end]) => {
          const start = reply.from?.[name as GlideControl];
          return `${name} ${start === undefined ? '' : `from ${round(start)} `}to ${round(end)}`;
        });
        const lines = [
          `Gliding for ${command?.seconds ?? seconds} s: ${moves.join(', ')}.`,
        ];
        if (sway && sway.amount > 0) {
          lines.push('They will keep swaying until you change them.');
        }
        if (reply.overridden && reply.overridden.length > 0) {
          lines.push(
            `This preset sets ${reply.overridden.join(', ')} itself on every frame, so moving that shows little or nothing.`,
          );
        }
        if (!reply.report.visible) {
          lines.push(
            'Their page is in the background, so the movement may jump to the end instead of gliding.',
          );
        }
        return lines.join('\n');
      }),
  );

  server.registerTool(
    'screen_scene',
    {
      title: 'Save or bring back a scene',
      description: `Save what you have on their screen now (preset, control positions, sway and music) under a name, or bring one back. For returning to something after a change, such as a chorus. Scenes last only for this connection, up to ${LINK_LIMITS.scenes}, and are never written to the person's own saved presets.`,
      inputSchema: z.object({
        screen: screenArg,
        do: z.enum(['save', 'recall']),
        name: z.string().describe('Your name for it, such as "calm".'),
        seconds: z
          .number()
          .optional()
          .describe('Recall only: how long the controls take. Default 4.'),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ screen, do: what, name, seconds }) =>
      perform(
        screen,
        { action: 'scene', do: what, name, seconds },
        async (reply) =>
          what === 'save'
            ? `Saved. You have ${reply.report.scenes} ${reply.report.scenes === 1 ? 'scene' : 'scenes'}.`
            : [
                'The scene is coming back.',
                await describeReport(reply.report, deps),
              ].join('\n'),
      ),
  );

  server.registerTool(
    'screen_check',
    {
      title: 'See what is on their screen',
      description:
        'Read what is on their Stims page now: the preset, whether your music is sounding and how loud, where the controls are, and whether the page is in view. Changes nothing. It cannot see or hear the room, their microphone or their own music.',
      inputSchema: z.object({ screen: screenArg }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ screen }) =>
      perform(screen, { action: 'check' }, (reply) =>
        describeReport(reply.report, deps),
      ),
  );

  server.registerTool(
    'screen_stop',
    {
      title: 'Stop playing',
      description:
        'Stop what you started on their Stims page. "music" fades your music out. "movement" ends every glide and sway and lets the controls settle back to the preset\'s own values. "everything" does both. The picture stays, and you stay connected.',
      inputSchema: z.object({
        screen: screenArg,
        what: z.enum(['music', 'movement', 'everything']),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ screen, what }) =>
      perform(screen, { action: 'stop', what }, async (reply) =>
        [
          what === 'music'
            ? 'The music is fading out.'
            : what === 'movement'
              ? 'The picture is settling back.'
              : 'The music is fading out and the picture is settling back.',
          await describeReport(reply.report, deps),
        ].join('\n'),
      ),
  );
}
