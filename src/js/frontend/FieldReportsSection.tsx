/**
 * Settings → Visuals and display → Field reports: the switch for opt-in field reports
 * (core/services/field-reports.ts), and the last report word for word, so
 * what leaves the device is never a description of itself.
 */
import { useEffect, useState } from 'react';
import type { TelemetryEvent } from '../core/edge-contracts.ts';
import {
  getLastFieldReport,
  isFieldReportsEnabled,
  setFieldReportsEnabled,
  subscribeFieldReports,
  subscribeLastFieldReport,
} from '../core/services/field-reports.ts';

const PRIVACY_NOTE_URL =
  'https://github.com/zz-plant/stims/blob/main/docs/FIELD_REPORTS.md';

export const FIELD_REPORTS_SWITCH_ID = 'setting-field-reports';

export function FieldReportsSection() {
  const [enabled, setEnabled] = useState(() => isFieldReportsEnabled());
  const [lastReport, setLastReport] = useState<TelemetryEvent | null>(() =>
    getLastFieldReport(),
  );
  useEffect(() => subscribeFieldReports(setEnabled), []);
  useEffect(() => subscribeLastFieldReport(setLastReport), []);

  return (
    <section className="ctl-section" aria-labelledby="field-reports-title">
      <div className="ctl-section__head">
        <h3 className="ctl-section__title" id="field-reports-title">
          Field reports
        </h3>
      </div>
      <label className="ctl-row">
        <span className="ctl-row__text">
          <span className="ctl-row__label">Share field reports</span>
          <span className="ctl-row__hint">
            Off unless you turn it on. After each preset, sends its frame rate,
            memory use and flash count from this device, so slow or flashing
            presets can be fixed for real hardware. No audio, no account and
            nothing that identifies you.
          </span>
        </span>
        <input
          id={FIELD_REPORTS_SWITCH_ID}
          type="checkbox"
          role="switch"
          aria-checked={enabled}
          className="ctl-switch"
          checked={enabled}
          onChange={(event) => setFieldReportsEnabled(event.target.checked)}
        />
      </label>
      {enabled ? (
        <details className="ctl-row" data-testid="field-report-last">
          <summary className="ctl-row__label">
            {lastReport ? 'The last report sent' : 'Nothing sent yet'}
          </summary>
          {lastReport ? (
            <pre className="ctl-readout ctl-readout--block">
              {JSON.stringify(lastReport, null, 2)}
            </pre>
          ) : (
            <p className="ctl-row__hint">
              A report goes when you move on from a preset that played for at
              least 5 seconds, or close the page.
            </p>
          )}
        </details>
      ) : null}
      <a
        className="ctl-row__hint"
        href={PRIVACY_NOTE_URL}
        target="_blank"
        rel="noreferrer"
      >
        What a field report holds
      </a>
    </section>
  );
}
