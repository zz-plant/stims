/**
 * Plays an experience configuration (#1790) on a running autonomous session.
 *
 * The engine session owns one of these. A configuration arrives from a link
 * or from the viewer's saved list and waits (`pending`) until its scene is
 * the one on stage. It then checks the scene's source against the revision
 * the configuration was made with and either becomes `active` or reports why
 * it can't (`error`), so a configuration never silently runs on different
 * code. While active, each advance of the session clock evaluates every
 * declared control at that simulation time and writes it into the running
 * VM; nothing runs between advances, so a paused or stopped session does no
 * modulation work at all.
 *
 * Moving to another preset drops an active configuration: it belongs to the
 * scene it was made for. Ceilings are the viewer's comfort settings,
 * tightened (never relaxed) by the configuration's own constraints.
 */
import {
  checkManifestSource,
  decodeExperienceManifest,
  type ExperienceManifest,
} from '../../milkdrop/experience-manifest.ts';
import {
  type ExperienceCeilings,
  evaluateExperience,
  tightenCeilings,
} from '../../milkdrop/experience-modulation.ts';
import {
  findReferenceExperience,
  type ReferenceExperience,
} from '../../milkdrop/reference-experiences.ts';

export type ExperienceConfigurationStatus =
  | { state: 'pending'; id: string; title: string; sceneTitle: string }
  | {
      state: 'active';
      id: string;
      title: string;
      sceneTitle: string;
      /** Ceilings the scene can't reach, said plainly to the viewer. */
      unmetCeilings: string[];
    }
  | { state: 'error'; message: string };

/**
 * The preset on stage and its bundled source text (`raw` is null when it
 * has none). The bundled text, not the editor's draft, is what a
 * configuration's revision is checked against. `getActiveSource` returns
 * null while either is still being read, and a pending configuration waits.
 */
export interface ActiveSceneSource {
  id: string;
  raw: string | null;
}

export interface ExperienceConfigurationPlayer {
  /** Queue a configuration; it activates once its scene is on stage. */
  load(manifest: ExperienceManifest): ExperienceConfigurationStatus;
  /** Decode a link token and queue it, or report why it can't be used. */
  loadToken(token: string): ExperienceConfigurationStatus;
  /**
   * Re-check against the scene on stage. Returns true when a configuration
   * became active, so the caller can redraw a held frame with its values.
   */
  sync(): boolean;
  /** Write every declared control's value at this simulation time. */
  advance(timeSeconds: number): void;
  /** The viewer's comfort settings changed. */
  refreshCeilings(): void;
  clear(): void;
  getStatus(): ExperienceConfigurationStatus | null;
  /** The configuration playing now, if any. */
  getActive(): ExperienceManifest | null;
}

function titleOf(manifest: ExperienceManifest): string {
  return manifest.title ?? manifest.id;
}

export function createExperienceConfigurationPlayer({
  getActiveSource,
  setField,
  getPersonalCeilings,
  onStatusChange,
}: {
  getActiveSource: () => ActiveSceneSource | null;
  setField: (variable: string, value: number) => void;
  getPersonalCeilings: () => ExperienceCeilings;
  onStatusChange?: () => void;
}): ExperienceConfigurationPlayer {
  let pending: ExperienceManifest | null = null;
  let active: {
    manifest: ExperienceManifest;
    experience: ReferenceExperience;
    ceilings: ExperienceCeilings;
  } | null = null;
  let status: ExperienceConfigurationStatus | null = null;

  const setStatus = (next: ExperienceConfigurationStatus | null) => {
    status = next;
    onStatusChange?.();
    return next;
  };

  const sceneTitle = (manifest: ExperienceManifest) =>
    findReferenceExperience(manifest.source.id)?.title ?? manifest.source.id;

  const unmetFor = (
    experience: ReferenceExperience,
    manifest: ExperienceManifest,
    ceilings: ExperienceCeilings,
  ) => evaluateExperience(experience, manifest, 0, ceilings).unmetCeilings;

  const player: ExperienceConfigurationPlayer = {
    load(manifest) {
      pending = manifest;
      active = null;
      setStatus({
        state: 'pending',
        id: manifest.id,
        title: titleOf(manifest),
        sceneTitle: sceneTitle(manifest),
      });
      player.sync();
      return status as ExperienceConfigurationStatus;
    },

    loadToken(token) {
      const decoded = decodeExperienceManifest(token);
      if (!decoded.ok) {
        pending = null;
        active = null;
        return setStatus({
          state: 'error',
          message:
            decoded.errors[0] ?? "This link's configuration can't be used.",
        }) as ExperienceConfigurationStatus;
      }
      return player.load(decoded.manifest);
    },

    sync() {
      const source = getActiveSource();
      if (active && source?.id !== active.manifest.source.id) {
        // The viewer moved to another preset: this configuration was for
        // the scene it was made with, so it stops here.
        active = null;
        setStatus(null);
        return false;
      }
      if (!pending || !source || source.id !== pending.source.id) {
        return false;
      }
      const manifest = pending;
      pending = null;
      const check = checkManifestSource(manifest, source.raw);
      const experience = findReferenceExperience(manifest.source.id);
      if (!check.ok || !experience) {
        setStatus({
          state: 'error',
          message: check.ok
            ? `${sceneTitle(manifest)} isn't available here.`
            : check.message,
        });
        return false;
      }
      const ceilings = tightenCeilings(
        getPersonalCeilings(),
        manifest.constraints,
      );
      active = { manifest, experience, ceilings };
      setStatus({
        state: 'active',
        id: manifest.id,
        title: titleOf(manifest),
        sceneTitle: experience.title,
        unmetCeilings: unmetFor(experience, manifest, ceilings),
      });
      return true;
    },

    advance(timeSeconds) {
      if (!active) return;
      const { values } = evaluateExperience(
        active.experience,
        active.manifest,
        timeSeconds,
        active.ceilings,
      );
      for (const [variable, value] of Object.entries(values)) {
        setField(variable, value);
      }
    },

    refreshCeilings() {
      if (!active) return;
      active.ceilings = tightenCeilings(
        getPersonalCeilings(),
        active.manifest.constraints,
      );
      const unmetCeilings = unmetFor(
        active.experience,
        active.manifest,
        active.ceilings,
      );
      if (
        status?.state === 'active' &&
        unmetCeilings.join('\n') !== status.unmetCeilings.join('\n')
      ) {
        setStatus({ ...status, unmetCeilings });
      }
    },

    clear() {
      pending = null;
      active = null;
      if (status !== null) setStatus(null);
    },

    getStatus: () => status,
    getActive: () => active?.manifest ?? null,
  };
  return player;
}
