import { POLICY } from '@/constants';
import { everyElement, painted } from '@/lib/capture-dom';

/**
 * Waits for what is not yet on screen as it will be, once a full-page screenshot has scrolled the
 * page. Inside the page (src/capture-script.ts).
 */

/** Points of the window, as shares of it: what is there tells whether the content still moves. */
const POINTS = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((y) => [0.25, 0.5, 0.75].map((x) => ({ x, y })));
/** Looks in a row at which nothing has moved: it stands still. */
const LOOKS = 2;

function inView(element: Element): boolean {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
}

function atPoints(): Element[] {
  const found = POINTS.map(({ x, y }) =>
    document.elementFromPoint(window.innerWidth * x, window.innerHeight * y),
  );
  return Array.from(new Set(found)).filter((element) => element !== null);
}

/**
 * Pictures that are still on their way, then what is fading in, then what a script still moves to
 * its place: `POLICY.capture.lateMs` for all of it. Chrome does not tell which pictures of a style
 * sheet are still loading, so those are not waited for. `behindShield` looks at what is at a point
 * while the mouse pointer is kept off the page (capture-styles.ts).
 */
export function createSettle(behindShield: <T>(look: () => T) => T): () => Promise<void> {
  /** Waited for in vain: one that never comes, or never rests, must not hold up every screen. */
  const givenUp = new WeakSet<Element>();

  return async () => {
    const until = performance.now() + POLICY.capture.lateMs;
    const atMostUntilThen = async (all: Promise<unknown>[]): Promise<void> => {
      await Promise.race([
        Promise.allSettled(all),
        new Promise((resolve) => {
          setTimeout(resolve, Math.max(0, until - performance.now()));
        }),
      ]);
      await painted();
    };

    const pictures = everyElement().filter(
      (element): element is HTMLImageElement =>
        element instanceof HTMLImageElement &&
        !element.complete &&
        !givenUp.has(element) &&
        inView(element),
    );
    if (pictures.length > 0) {
      for (const picture of pictures) {
        givenUp.add(picture);
      }
      await atMostUntilThen(pictures.map((picture) => picture.decode()));
    }

    const fading = document.getAnimations().filter((animation) => {
      const { effect, currentTime, playbackRate, playState } = animation;
      if (playState !== 'running' || !(effect instanceof KeyframeEffect)) {
        return false;
      }
      // One that goes on for longer, or for ever, is no fade.
      const left =
        (Number(effect.getComputedTiming().endTime) - Number(currentTime)) / playbackRate;
      return (
        left > 0 && left <= POLICY.capture.lateMs && effect.target !== null && inView(effect.target)
      );
    });
    if (fading.length > 0) {
      await atMostUntilThen(fading.map((animation) => animation.finished));
    }

    const topOf = (element: Element): number => Math.round(element.getBoundingClientRect().top);
    const tops = new Map(
      behindShield(atPoints)
        .filter((element) => !givenUp.has(element))
        .map((element) => [element, topOf(element)]),
    );
    for (let still = 0; still < LOOKS;) {
      await painted();
      const moving = Array.from(tops.keys()).filter(
        (element) => topOf(element) !== tops.get(element),
      );
      still = moving.length > 0 ? 0 : still + 1;
      for (const element of moving) {
        tops.set(element, topOf(element));
        if (performance.now() >= until) {
          givenUp.add(element);
        }
      }
      if (performance.now() >= until) {
        break;
      }
    }
  };
}
