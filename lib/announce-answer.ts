import { announce } from "@/lib/announce";

/** Says how the user did, which the screen shows by colour or beside the field they type in. */
export function announceAnswer(isRight: boolean, answer: string) {
  announce(isRight ? "Right" : `Wrong. The answer is ${answer}.`);
}
