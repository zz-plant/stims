/**
 * The hosted connector's playing tools: nine `screen_*` tools that perform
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
  type ShowReport,
  type StageRefusal,
  type StageReport,
} from '../src/js/core/stage-link/protocol.ts';
import {
  DRUM_INSTRUMENTS,
  INSTRUMENTS,
  NOTE_INSTRUMENTS,
  SCORE_LIMITS,
} from '../src/js/core/stage-link/score.ts';
import { SHOW_ENDINGS, SHOW_LIMITS } from '../src/js/core/stage-link/show.ts';
import { WORDS_LIMITS, WORDS_STYLES } from '../src/js/core/stage-link/words.ts';
import type { createMcpServer } from './mcp-shared.ts';
import type { LinkFailure, LinkResult } from './stage-link-room.ts';

type McpServer = ReturnType<typeof createMcpServer>;

export interface PresetFacts {
  title: string;
  playsOnScreen: boolean;
}

export interface ScreenToolDeps {
  /** Reaches the link's private routes; null when they are not deployed. */
  call: (
    path: '/connect' | '/perform',
    body: Record<string, unknown>,
  ) => Promise<LinkResult | null>;
  /** A catalog preset; null when there is none by that id, undefined when the
   * catalog could not be read. */
  presetFacts: (id: string) => Promise<PresetFacts | null | undefined>;
  /** Whose request this is, for the limit on trying codes. */
  visitor: string;
}

export const SCREEN_LINK_URL = 'https://toil.fyi/?ai=1';

export const SCREEN_INSTRUCTIONS = [
  "You can perform live on somebody's open Stims page with the screen_ tools: a whole show with music, pictures, words and questions, or one thing at a time.",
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
  'bad-request':
    'Their page could not read that request, so nothing changed. If Stims has been open there since before an update, ask them to reload it and give you a new code.',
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
  'kept-preset':
    'They have pressed "Keep this preset", so the picture stays as it is. Nothing changed. You can still move it, play music and put up words.',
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
  const what = `Music: ${music.instruments.join(', ')} at ${music.tempo} beats a minute`;
  if (music.blocked) {
    return `${what}, but their browser is holding the sound back. Ask them to tap the Stims page once.`;
  }
  return music.level > 0.004
    ? `${what}, sounding now (loudness ${round(music.level)}).`
    : `${what}, silent at this moment.`;
}

function describeSound({ music, sound }: StageReport): string {
  if (music.playing && sound !== 'theirs') return describeMusic(music);
  if (sound === null) return 'Music: none of yours is playing.';
  return sound === 'theirs'
    ? 'Sound: their own is playing, and the picture is moving to it. You cannot hear it. To keep it on, send no music.'
    : 'Sound: nothing is playing, so the picture will hardly move.';
}

const minutes = (seconds: number) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

function describeShow(show: ShowReport): string[] {
  const lines = [
    {
      playing: `Your show is on: section ${show.section} of ${show.sections}, about ${minutes(show.secondsLeft)} left.`,
      held: `They have paused your show at section ${show.section} of ${show.sections}. It goes on from there when they let you.`,
      finished: 'Your show has finished.',
      stopped: `Your show was stopped at section ${show.section} of ${show.sections}.`,
    }[show.state],
  ];
  if (show.another) lines.push('Your next show follows it.');
  if (show.picks.length > 0) {
    lines.push(
      `Answers so far: ${show.picks
        .map(({ section, choice }) =>
          choice === 0
            ? `section ${section}, nobody pressed, so choice 1`
            : `section ${section}, choice ${choice}`,
        )
        .join('; ')}.`,
    );
  }
  if (show.state === 'stopped') return lines;
  if (show.handsOff.includes('picture')) {
    lines.push(
      'They chose the picture themselves, so the show is leaving it alone.',
    );
  }
  if (show.handsOff.includes('music')) {
    lines.push(
      "They put on their own sound, so the show's music has stopped and the rest goes on.",
    );
  }
  return lines;
}

async function describeReport(
  report: StageReport,
  deps: ScreenToolDeps,
): Promise<string> {
  const name = report.presetId
    ? (await deps.presetFacts(report.presetId))?.title
    : null;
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
  if (report.show) lines.push(...describeShow(report.show));
  lines.push(describeSound(report));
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

const PATTERN_HELP = [
  'A pattern is bars separated by |. Every bar lasts four beats, shared evenly by its steps, which are separated by spaces: 16 steps are 16ths, 12 are triplets.',
  `For ${NOTE_INSTRUMENTS.join(', ')} a step is a note (c3, eb4, f#2), a chord (c3,eb3,g3), - for a rest, or _ to hold what came before. End a step with ! to play it louder (c3!).`,
  `For ${DRUM_INSTRUMENTS.join(', ')} a step is x for a hit, X for a loud one, o for a soft one, - or _; hits need no spaces (X---x---X---x-o-).`,
  'Each part loops by itself, so a one-bar beat can run under an eight-bar tune.',
].join(' ');

const SCORE_HELP = [
  `Tempo in beats a minute (${SCORE_LIMITS.minTempo}-${SCORE_LIMITS.maxTempo}) and up to ${SCORE_LIMITS.parts} parts that play together.`,
  PATTERN_HELP,
  'Example, slow and calm: tempo 64, parts [{"instrument":"pad","pattern":"d3,a3,f4 | bb2,f3,d4 | f3,c4,a4 | c3,g3,e4","brightness":0.3,"reverb":0.7},{"instrument":"bass","pattern":"d2 _ _ _ | bb1 _ _ _ | f2 _ _ _ | c2 _ _ _"},{"instrument":"bell","pattern":"- a5 - - | - - f5 - | - c5 - - | - - - g5","volume":0.35,"reverb":0.8},{"instrument":"waves","pattern":"x _ _ _ | _ _ _ _","volume":0.3}].',
].join(' ');

const INSTRUMENT_HELP =
  'bass: low and round. sub: deep, felt more than heard. acid: squelching synth line, made for 16ths. pad: slow swelling chords. strings: a section, held chords. choir: voices singing "ah". keys: soft electric piano. organ: steady, holds as long as you do. marimba: woody and round. pluck: short and bright. bell: long ringing. brass: stabs and fanfares. lead: a singing line. waves: soft noise like surf, held with _. tom: brightness is the size of the drum.';

const partFields = {
  instrument: z.enum(INSTRUMENTS).describe(INSTRUMENT_HELP),
  pattern: z.string().describe('Bars of steps separated by |.'),
  volume: z.number().optional().describe('0 to 1, default 0.7.'),
  brightness: z
    .number()
    .optional()
    .describe('0 dark and muffled, 1 bright. Default 0.5.'),
  reverb: z
    .number()
    .optional()
    .describe('0 dry, 1 far away. Default 0.3, drums 0.05.'),
};

const swayField = z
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
  );

const HOW_TO_PERFORM = [
  'How to put on something people enjoy:',
  '- For anything longer than one mood, write the whole of it with screen_show. It then runs by itself, in time, for minutes. You only get to act when the person writes to you, so whatever you leave for later will not happen.',
  '- Find out who is watching and what for, if they have not said: one question at most, then begin.',
  '- Give it a shape. Open small, build, let go, breathe, build higher, end on purpose. Contrast is what people feel: a quiet section makes the next loud one.',
  '- Change something every 8 bars or so: a part joins, a filter opens, a new preset. Never everything at once, except on a drop.',
  '- Write the tune before the beat. Two or four chords, a bass that follows them and one short melody that comes back is a song; a loop with more loops on top is not.',
  '- Words are for a voice: a name for the show, a joke, a story told a line at a time, a countdown. Leave long stretches with none.',
  '- Ask them something. A question whose answers lead to different sections makes it theirs.',
  '- If they want their own music, or have it on, send a show with no parts: pictures, movement and words over it.',
  '- Afterwards tell them in a line what you put on, and stop. They can pause or disconnect you at any moment.',
].join('\n');

/** Also what `tests/unit/mcp-screen-tools.test.ts` plays, so the example an
 * AI copies from is one that works. */
export const EXAMPLE_SHOW = {
  title: 'Last Train Home',
  tempo: 112,
  pump: 0.5,
  parts: [
    {
      name: 'chords',
      instrument: 'pad',
      pattern: 'a2,e3,c4 | f2,c3,a3 | c3,g3,e4 | g2,d3,b3',
      brightness: 0.35,
      reverb: 0.6,
    },
    {
      name: 'bass',
      instrument: 'bass',
      pattern:
        'a1 - a1 a1 - a1 - a1 | f1 - f1 f1 - f1 - f1 | c2 - c2 c2 - c2 - c2 | g1 - g1 g1 - g1 - g1',
    },
    { name: 'kick', instrument: 'kick', pattern: 'x---x---x---x---' },
    { name: 'clap', instrument: 'clap', pattern: '----x-------x---' },
    { name: 'hats', instrument: 'hat', pattern: 'o-x-o-x-o-x-o-xo' },
    {
      name: 'tune',
      instrument: 'pluck',
      pattern:
        'e4 - c4 e4 - a4 - g4 | e4 - c4 e4 - c5 - - | g4 - e4 g4 - c5 - b4 | d5 - b4 - g4 - - -',
      volume: 0.55,
      reverb: 0.5,
    },
  ],
  sections: [
    {
      bars: 8,
      play: ['chords'],
      filter: [0.35, 0.7],
      preset: '<id>',
      move: { to: { zoom: 1.03 } },
      words: [
        { at: 2, bars: 3, style: 'title', text: 'Last Train Home' },
        { at: 6, text: 'Everybody aboard?' },
      ],
    },
    {
      bars: 8,
      play: ['chords', 'bass', 'hats'],
      filter: [0.5, 1],
      ending: 'rise',
      words: [{ at: 8, count: 4 }],
    },
    {
      bars: 16,
      play: ['chords', 'bass', 'kick', 'clap', 'hats', 'tune'],
      preset: '<id>',
      ending: 'break',
      ask: {
        question: 'Where does this train go?',
        choices: [
          { label: 'Into the sea', go_to: 'sea' },
          { label: 'Up to the stars', go_to: 'stars' },
        ],
      },
    },
    {
      name: 'sea',
      bars: 8,
      play: ['chords', 'bass'],
      volume: [1, 0],
      preset: '<id>',
      words: [{ at: 1, bars: 4, text: 'Mind the gap. And the whales.' }],
      go_to: 'end',
    },
    {
      name: 'stars',
      bars: 8,
      play: ['chords', 'tune'],
      volume: [1, 0],
      preset: '<id>',
      words: [{ at: 1, bars: 4, text: 'Next stop: Orion.' }],
    },
  ],
};

const SHOW_HELP = [
  'Perform a whole show on their Stims page: music, pictures, movement, words and questions, planned ahead and played in time without you. This is the tool for "put on a show", "entertain us" and anything that should last. It returns as soon as the show begins.',
  `A show is a list of named parts and up to ${SHOW_LIMITS.sections} sections, ${SHOW_LIMITS.seconds / 60} minutes at most. A section lasts whole bars of four beats and says which parts play. Its other fields are all optional.`,
  PATTERN_HELP,
  'play: names of the parts in this section, up to 8. Leave it out to keep the same ones; [] is silence. Parts start again from their first bar with every section.',
  'filter and volume: one number, or [start, end] to sweep over the section. filter 0 is muffled, 1 is open; opening it is a build, closing it goes under water. volume [1, 0] fades out.',
  'ending: how it leads into the next section. fill: a drum fill over the last two beats. rise: a riser and a snare roll over the last four bars, a held breath, and the next section lands with a boom. break: everything stops for the last beat.',
  `preset: an id from search_presets that it marks playsOnScreen. It changes on the bar. Such a section lasts at least ${SHOW_LIMITS.minPresetSeconds} seconds. move: as in screen_glide, over the length of the section unless you give seconds.`,
  `words: text over the picture. at is the bar they come up on (1 is the first, 2.5 is the middle of the second), bars how long they stay (default 2). style title is large in the middle, up to ${WORDS_LIMITS.title} characters; line is below, up to ${WORDS_LIMITS.line}. {"at":7,"count":8} counts down on the beat. Words must be up long enough to read, and web addresses, emails and phone numbers are refused.`,
  `ask: a question with 2 to ${SHOW_LIMITS.choices} answers, on screen until about three seconds before the section ends. go_to names the section an answer leads to; without one it only counts. Nobody pressing means the first answer. A section needs ${SHOW_LIMITS.minAskSeconds} seconds for this, and 15 is better.`,
  'go_to on a section skips to another, or to "end". Without it the next in the list follows, so end each branch with a go_to.',
  'For their own music, send no parts: sections then last bars at the tempo you give.',
  'pump 0 to 1 makes everything duck under the kick, 0.4-0.7 for dance music. swing 0 to 1 delays every second 16th.',
  `Example (put real ids in place of <id>): ${JSON.stringify(EXAMPLE_SHOW)}`,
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
    'screen_show',
    {
      title: 'Put on a show',
      description: SHOW_HELP,
      inputSchema: z.object({
        screen: screenArg,
        show: z.object({
          title: z
            .string()
            .optional()
            .describe('Its name, for the people watching.'),
          tempo: z.number().describe('Beats a minute.'),
          pump: z.number().optional().describe('0 to 1, default 0.'),
          swing: z.number().optional().describe('0 to 1, default 0.'),
          parts: z
            .array(
              z.object({
                name: z.string().describe('What the sections call it.'),
                ...partFields,
              }),
            )
            .optional()
            .describe(`Up to ${SHOW_LIMITS.parts}. Leave out for no music.`),
          sections: z.array(
            z.object({
              name: z.string().optional().describe('Only for go_to.'),
              bars: z
                .number()
                .describe(`Whole bars, 1 to ${SHOW_LIMITS.barsPerSection}.`),
              tempo: z
                .number()
                .optional()
                .describe('Only where it differs from the rest.'),
              play: z.array(z.string()).optional(),
              filter: z.union([z.number(), z.array(z.number())]).optional(),
              volume: z.union([z.number(), z.array(z.number())]).optional(),
              ending: z.enum(SHOW_ENDINGS).optional(),
              preset: z.string().optional(),
              move: z
                .object({
                  to: z.record(z.string(), z.number()),
                  seconds: z.number().optional(),
                  sway: swayField,
                })
                .optional(),
              words: z
                .array(
                  z.object({
                    at: z.number().optional(),
                    bars: z.number().optional(),
                    text: z.string().optional(),
                    style: z.enum(WORDS_STYLES).optional(),
                    count: z.number().optional(),
                  }),
                )
                .optional(),
              ask: z
                .object({
                  question: z.string(),
                  choices: z.array(
                    z.object({
                      label: z
                        .string()
                        .describe(`Up to ${WORDS_LIMITS.label} characters.`),
                      go_to: z.string().optional(),
                    }),
                  ),
                })
                .optional(),
              go_to: z.string().optional(),
            }),
          ),
        }),
        when: z
          .enum(['now', 'after'])
          .optional()
          .describe(
            'now (default) replaces whatever is on at the next bar. after waits for the show that is on to end, and follows without a gap.',
          ),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    async ({ screen, show, when }) => {
      const wrong: string[] = [];
      const ids = new Set(
        show.sections.flatMap(({ preset }) => (preset ? [preset] : [])),
      );
      for (const id of ids) {
        const facts = await deps.presetFacts(id);
        if (facts === null) wrong.push(`There is no preset "${id}".`);
        else if (facts && !facts.playsOnScreen) {
          wrong.push(
            `${facts.title} (${id}) flashes too much, or was never measured.`,
          );
        }
      }
      if (wrong.length > 0) {
        return sorry(
          `${wrong.join(' ')} Take ids from search_presets that it marks playsOnScreen. Nothing changed.`,
        );
      }
      const checked = parseStageCommand({ action: 'show', show, when });
      return perform(screen, { action: 'show', show, when }, async (reply) => {
        const plan =
          checked.ok && checked.command.action === 'show'
            ? checked.command.show
            : null;
        let at = 0;
        const outline = (plan?.sections ?? []).map((section, index) => {
          const line = `${index + 1}. ${minutes(at)}${section.name ? ` ${section.name}` : ''}${section.ask ? ' (asks a question)' : ''}`;
          at += section.seconds;
          return line;
        });
        const waits = reply.startsIn === undefined;
        const lines = [
          waits
            ? 'Your show is lined up and follows the one that is on.'
            : 'Your show has begun. It runs by itself from here.',
          `Sections as written, ${minutes(at)} in all:`,
          ...outline,
        ];
        if (plan && !plan.music && reply.report.sound === 'none') {
          lines.push(
            'No sound is playing on their page and the show brings none, so the picture will hardly move. Ask them to start their music or microphone in Stims.',
          );
        }
        if (reply.report.music.blocked && plan?.music) {
          lines.push(
            'Their browser is holding the sound back, and the show waits for it. Ask them to tap the Stims page once.',
          );
        }
        if (!reply.report.visible) {
          lines.push('Their page is in the background. Tell them to look.');
        }
        lines.push(
          'Tell them in a line what is on and let them watch. When they write again, screen_check says how far it got and what they chose.',
        );
        return lines.join('\n');
      });
    },
  );

  server.registerTool(
    'screen_say',
    {
      title: 'Put words on their screen',
      description: `Show a line of text over the picture for a few seconds: an answer, a joke, a name, the title of what comes next. Works with or without a show. Text only; web addresses, emails and phone numbers are refused.`,
      inputSchema: z.object({
        screen: screenArg,
        text: z
          .string()
          .describe(
            `Up to ${WORDS_LIMITS.line} characters, or ${WORDS_LIMITS.title} for a title.`,
          ),
        style: z
          .enum(WORDS_STYLES)
          .optional()
          .describe('line (default) is below the picture, title large in it.'),
        seconds: z
          .number()
          .optional()
          .describe(
            `How long, up to ${WORDS_LIMITS.maxSeconds}. Default: long enough to read twice.`,
          ),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ screen, text, style, seconds }) =>
      perform(screen, { action: 'say', text, style, seconds }, (reply) =>
        reply.report.visible
          ? 'It is on their screen.'
          : 'It is on their screen, but their page is in the background, so they may miss it.',
      ),
  );

  server.registerTool(
    'screen_play_music',
    {
      title: 'Play music on their screen',
      description: `Play a piece of music you write on their Stims page, in a loop, until you change it. The visuals react to it. It replaces whatever you were playing at the next bar, or starts at once. For music that builds and changes, use screen_show. ${SCORE_HELP}`,
      inputSchema: z.object({
        screen: screenArg,
        tempo: z.number().describe('Beats a minute.'),
        parts: z
          .array(z.object(partFields))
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
        sway: swayField,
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
        'Read what is on their Stims page now: the preset, how far your show is and what they answered, whether your music is sounding and how loud, where the controls are, and whether the page is in view. Changes nothing. It cannot see or hear the room, their microphone or their own music.',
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
        'Stop what you started on their Stims page. "music" ends your show if one is on, takes your words down and fades your music out. "movement" ends every glide and sway and lets the controls settle back to the preset\'s own values. "everything" does both. The picture stays, and you stay connected.',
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
