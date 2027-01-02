/**
 * Lets a screen reader say what changed away from its focus. Gives a function that takes it out of
 * the page again, for what is not to be found there later. It may have been said by then.
 */
export function announce(message: string): () => void;
