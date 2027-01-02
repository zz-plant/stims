/**
 * Minimal runtime polyfills for older Smart TV browser engines (e.g. Samsung
 * Tizen 6.0 / Chromium 76 and Tizen 6.5 / Chromium 85) that lack ES2022
 * `Object.hasOwn`.
 */

type HasOwnTarget = {
  hasOwn?: (obj: object, prop: PropertyKey) => boolean;
};

export function installLegacyBrowserPolyfills(
  targetObject: HasOwnTarget = Object,
): void {
  if (typeof targetObject.hasOwn !== 'function') {
    Object.defineProperty(targetObject, 'hasOwn', {
      value(obj: object, prop: PropertyKey): boolean {
        // biome-ignore lint/suspicious/noPrototypeBuiltins: polyfill implementing Object.hasOwn for older TV browsers
        return Object.prototype.hasOwnProperty.call(obj, prop);
      },
      configurable: true,
      writable: true,
    });
  }
}
