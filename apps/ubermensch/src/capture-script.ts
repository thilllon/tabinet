import { CAPTURE_STEP_KEY } from '@/constants';
import { runPageStep } from '@/lib/capture-page';

/**
 * Injected into the tab whose full page is captured, once per capture and only then
 * (src/lib/full-page-capture.ts). Built as a self-contained IIFE, like the content script. It
 * leaves its steps on the global object of the extension's isolated world, where the worker's
 * calls find them. Those of an earlier capture stay: they know what is still to be put back.
 */
if (Reflect.get(globalThis, CAPTURE_STEP_KEY) === undefined) {
  Reflect.set(globalThis, CAPTURE_STEP_KEY, runPageStep);
}
