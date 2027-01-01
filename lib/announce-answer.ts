import { announce } from "@/lib/announce";

/** Says how the user did, which the screen shows by colour or beside the field they type in. */
export function announceAnswer(
  isRight: boolean,
  answer: string,
  /** Where the answer comes up with more than was asked for. */
  isToldIfRight = false,
) {
  const praise = isToldIfRight ? `Right. ${answer}.` : "Right";
  return announce(isRight ? praise : `Wrong. The answer is ${answer}.`);
}
