import { useEffect, useState } from "react";

/**
 * True once `isOpening` has been so for that long. Counts the seconds rather than look at the
 * clock, as a phone stops the app in the background, and a browser a page.
 */
export function useIsLate(isOpening: boolean, afterSeconds: number): boolean {
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    if (!isOpening) return;
    let seconds = 0;
    const timer = setInterval(() => ++seconds === afterSeconds && setIsLate(true), 1000);
    return () => {
      clearInterval(timer);
      setIsLate(false);
    };
  }, [isOpening, afterSeconds]);
  return isOpening && isLate;
}
