/** By the school grades of KANJIDIC: 1 to 6, 8 for what comes after them, 9 and 10 for names only. */
export function schoolLabel(grade: number): string {
  if (grade <= 6) return `Grade ${grade}`;
  return grade === 8 ? "Secondary school" : "Used in names";
}

/** "1st most used", "328th most used". */
export function frequencyLabel(rank: number): string {
  const isTeen = rank % 100 >= 11 && rank % 100 <= 13;
  const ending = (!isTeen && ["th", "st", "nd", "rd"][rank % 10]) || "th";
  return `${rank}${ending} most used`;
}
