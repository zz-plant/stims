import type { ReactNode } from 'react';
import { STIMS_REPO_URL } from './workspace-helpers.ts';

function CreditsSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="stims-credits-section">
      <h3 className="stims-credits-section-title">{title}</h3>
      <div className="stims-credits-body">{children}</div>
    </section>
  );
}

function CreditEntry({
  name,
  creditRole,
  url,
}: {
  name: string;
  creditRole: string;
  url?: string;
}) {
  const content = (
    <>
      <strong className="stims-credits-entry-name">{name}</strong> ·{' '}
      <span className="stims-credits-entry-role">{creditRole}</span>
    </>
  );

  if (url) {
    return (
      <div className="stims-credits-entry">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="stims-credits-entry-link"
          title={url}
        >
          {content}
        </a>
      </div>
    );
  }

  return <div className="stims-credits-entry">{content}</div>;
}

export function CreditsPanel() {
  return (
    <div className="stims-credits-panel">
      <CreditsSection title="What is Stims?">
        <p>
          Stims is a music visualizer that runs in the browser, descended from
          Ryan Geiss's MilkDrop. You can find, edit and share presets that react
          to sound. Its compatibility labels come from measurement.
        </p>
        <p className="stims-credits-disclaimer">
          Stims is not affiliated with or endorsed by MilkDrop, Winamp,
          projectM, or Butterchurn.
        </p>
      </CreditsSection>

      <CreditsSection title="Foundational works">
        <CreditEntry
          name="Ryan Geiss"
          creditRole="Creator, MilkDrop"
          url="http://www.geisswerks.com/milkdrop/"
        />
        <CreditEntry
          name="Winamp and Nullsoft"
          creditRole="Where MilkDrop first shipped"
        />
        <p className="stims-credits-disclaimer">
          MilkDrop defined the preset language and the rendering model that
          every preset in this catalog is written for.
        </p>
      </CreditsSection>

      <CreditsSection title="Active ecosystem">
        <CreditEntry
          name="projectM"
          creditRole="Open-source successor and reference implementation"
          url="https://github.com/projectM-visualizer/projectm"
        />
        <CreditEntry
          name="Butterchurn"
          creditRole="Web-based MilkDrop player"
          url="https://butterchurnviz.com/"
        />
        <p className="stims-credits-disclaimer">
          projectM and Butterchurn keep the format and its preset collections in
          use. Stims' compatibility tests compare against projectM captures and
          code.
        </p>
      </CreditsSection>

      <CreditsSection title="Preset authors and curators">
        <p>
          The 1,787 presets in Stims' catalog were made by roughly 140 authors.
          Counting every appearance in a credit chain rather than only solo
          bylines, the most-credited are Geiss, Flexi, Martin, Rovastar, Eo.S.,
          Stahlregen, Unchained, fiShbRaiN, Phat, and Aderrasi.
        </p>
        <CreditEntry
          name="Rovastar"
          creditRole="Classic-era author; researched the cross-vendor texel-alignment fix credited in Geiss's MilkDrop changelog"
        />
        <CreditEntry
          name="Krash"
          creditRole="Classic-era author; the beat-detection routine credited inline in many preset titles"
        />
        <p>Two people compiled the collections that ship with projectM:</p>
        <CreditEntry
          name="djdafreund"
          creditRole="Compiled Better Living Through Chemicals (BLTC), which ships inside projectM as bltc201"
        />
        <CreditEntry
          name="Jason Fletcher / ISOSCELES"
          creditRole="Compiled Cream of the Crop, the default projectM preset pack since 2022"
          url="https://github.com/projectM-visualizer/presets-cream-of-the-crop"
        />
        <p className="stims-credits-disclaimer">
          People who remix a MilkDrop preset add their name to the ones already
          there, so a title like "Stahlregen &amp; Geiss + Rovastar + Illusion +
          Krash + Rozzor — Cyclopean Shift (Eyeless Mix)" credits six authors
          for one preset. Stims shows every name in the list.
        </p>
      </CreditsSection>

      <CreditsSection title="This implementation">
        <p>
          Stims is an independent project. The preset-format research, demoscene
          work and open-source visualization code it builds on are credited on
          this page, in code comments and in test fixtures.
        </p>
        <p className="stims-credits-disclaimer">
          The full source is at{' '}
          <a
            href={STIMS_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="stims-credits-link"
          >
            github.com/zz-plant/stims
          </a>
          .
        </p>
        <p className="stims-credits-disclaimer">
          See{' '}
          <a
            href={`${STIMS_REPO_URL}/blob/main/docs/LINEAGE_AND_CREDITS.md`}
            target="_blank"
            rel="noopener noreferrer"
            className="stims-credits-link"
          >
            LINEAGE_AND_CREDITS.md
          </a>{' '}
          in the repository for detailed attribution guidance and contributor
          rules.
        </p>
      </CreditsSection>

      <CreditsSection title="License">
        <p>
          Stims is released under the Unlicense (public domain). Presets retain
          their original licenses. When you use, share, or remix presets, please
          credit the original authors; you'll see their names and links
          throughout the app.
        </p>
      </CreditsSection>
    </div>
  );
}
