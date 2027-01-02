/** Runs while the game is in view. Its times mean something only beside each other. */
export interface GameClock {
  now: () => number;
  /** Stops it until `comeBack()` with the same reason. */
  leave: (reason: AwayReason) => void;
  comeBack: (reason: AwayReason) => void;
}

/** Another app or browser tab is in front, or another page of this one. */
type AwayReason = "app" | "page";

export function startGameClock(): GameClock {
  const awayFor = new Set<AwayReason>();
  let awaySince = 0;
  let awayMs = 0;
  return {
    now: () => (awayFor.size > 0 ? awaySince : Date.now()) - awayMs,
    leave(reason) {
      if (awayFor.size === 0) awaySince = Date.now();
      awayFor.add(reason);
    },
    comeBack(reason) {
      if (awayFor.delete(reason) && awayFor.size === 0) awayMs += Date.now() - awaySince;
    },
  };
}

/** Less what an answer had to wait to be taken. Below zero the device's clock was set back. */
export const answerTime = (ms: number, waited: number) => (ms < 0 ? ms : Math.max(0, ms - waited));
