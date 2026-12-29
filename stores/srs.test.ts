/** The days that FSRS counts between two reviews are the learner's study days. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNewCard, previewIntervals, Rating, reviewCard } from "./srs";

const HOUR = 3_600_000;
const RATINGS = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy] as const;

const inZone = (zone: string) => vi.stubEnv("TZ", zone);
afterEach(() => vi.unstubAllEnvs());

const cardOf = (last: string | Date, stability = 1, state = 2) => ({
  ...createNewCard(),
  ...{ state, stability, difficulty: 5, reps: 5, scheduled_days: 1 },
  last_review: new Date(last),
  due: new Date(new Date(last).getTime() + 24 * HOUR),
});
const daysBetween = (last: string | Date, now: string | Date, resetHour = 3) =>
  reviewCard(cardOf(last), Rating.Good, resetHour, new Date(now)).elapsed_days;

describe("the days since the last review", () => {
  it.each([
    ["Asia/Tokyo", "2026-05-11T10:00", "2026-05-12T08:30", 1], // One day in Greenwich.
    ["Asia/Tokyo", "2026-05-11T08:30", "2026-05-12T10:00", 1], // Three.
    ["America/Los_Angeles", "2026-05-11T18:00", "2026-05-12T16:00", 1],
    ["America/Los_Angeles", "2026-05-11T16:55", "2026-05-11T17:05", 0],
    ["Europe/Berlin", "2026-05-11T23:00", "2026-05-12T02:30", 0], // Before the day ends.
    ["Europe/Berlin", "2026-05-12T02:30", "2026-05-12T09:00", 1],
    ["Europe/Berlin", "2026-01-10T20:00", "2026-07-10T08:00", 181],
  ])("are study days in %s, from %s to %s", (zone, last, now, days) => {
    inZone(zone);
    expect(daysBetween(last, now)).toBe(days);
  });

  it("go by the hour that is set", () => {
    inZone("Europe/Berlin");
    const byHour = [0, 1, 2, 5].map((hour) =>
      daysBetween("2026-05-11T23:00", "2026-05-12T01:30", hour),
    );
    expect(byHour).toEqual([1, 1, 0, 0]);
  });

  // The nights in which the clocks go forward and back: days of 23, 25, 23.5 and 24.5 hours.
  it.each([
    ["America/Los_Angeles", "2026-03-07", "2026-03-08", "2026-03-09"],
    ["America/Los_Angeles", "2026-10-31", "2026-11-01", "2026-11-02"],
    ["Europe/Berlin", "2026-03-28", "2026-03-29", "2026-03-30"],
    ["Europe/Berlin", "2026-10-24", "2026-10-25", "2026-10-26"],
    ["Australia/Lord_Howe", "2026-10-03", "2026-10-04", "2026-10-05"],
    ["Australia/Lord_Howe", "2026-04-04", "2026-04-05", "2026-04-06"],
  ])("are as many when the clocks change (%s, %s)", (zone, before, change, after) => {
    inZone(zone);
    for (const hour of [0, 3, 4, 6]) {
      const [first, second, third] = [before, change, after].map(
        (day) => new Date(`${day}T0${hour}:00`),
      );
      const justBefore = (start: Date) => new Date(start.getTime() - 60_000);
      expect(daysBetween(first, justBefore(second), hour)).toBe(0);
      expect(daysBetween(first, second, hour)).toBe(1);
      expect(daysBetween(justBefore(second), second, hour)).toBe(1);
      expect(daysBetween(second, justBefore(third), hour)).toBe(0);
      expect(daysBetween(first, third, hour)).toBe(2);
    }
  });

  it("are those of the device that asks now, wherever the last review was", () => {
    inZone("Asia/Tokyo");
    const { last_review } = reviewCard(
      createNewCard(),
      Rating.Easy,
      3,
      new Date("2026-05-12T09:00"),
    );
    inZone("America/Los_Angeles"); // where that was on the 11th at 17:00
    const card = { ...cardOf("2026-05-11T17:00"), last_review };
    const days = (now: string) => reviewCard(card, Rating.Good, 3, new Date(now)).elapsed_days;
    expect([days("2026-05-11T20:00"), days("2026-05-12T08:00")]).toEqual([0, 1]);
  });

  it("are none if a clock that was ahead dated the last review in the future", () => {
    inZone("Europe/Berlin");
    const now = new Date("2026-05-12T10:00");
    for (const state of [1, 2, 3])
      for (const stability of [0.5, 1, 10])
        for (const rating of RATINGS) {
          const card = reviewCard(cardOf("2026-06-20T10:00", stability, state), rating, 3, now);
          expect(card.elapsed_days).toBe(0);
          expect(card.stability).toBeGreaterThan(0);
          expect(card.due.getTime()).toBeGreaterThan(now.getTime());
        }
  });
});

describe("an answer", () => {
  it("gives a card the interval of a day, not of a second look on the same one", () => {
    inZone("Asia/Tokyo");
    const next = (last: string) =>
      reviewCard(cardOf(last), Rating.Good, 3, new Date("2026-05-12T08:30")).scheduled_days;
    expect([next("2026-05-11T10:00"), next("2026-05-11T08:30")]).toEqual([4, 4]);
    expect(next("2026-05-12T07:00")).toBe(2);
  });

  it("keeps real times: the review now, whole days, and steps to the minute", () => {
    inZone("Europe/Berlin");
    // Ten minutes before the clocks go back, and in the hour before the study day ends.
    for (const at of ["2026-10-25T00:50:12.345Z", "2026-05-12T00:10:12.345Z"]) {
      const now = new Date(at);
      const minutes = (state: number, rating: (typeof RATINGS)[number]) => {
        const card = reviewCard(cardOf("2026-10-20T10:00", 3, state), rating, 3, now);
        expect(card.last_review).toEqual(now);
        return (card.due.getTime() - now.getTime()) / 60_000;
      };
      expect([minutes(1, Rating.Again), minutes(2, Rating.Again)]).toEqual([1, 10]);
      expect(minutes(2, Rating.Good) % (24 * 60)).toBe(0);
    }
  });

  it("comes due when its button said", () => {
    inZone("Asia/Tokyo");
    const now = new Date("2026-05-12T08:30");
    for (const state of [0, 1, 2, 3])
      for (const last of ["2026-05-12T08:20", "2026-05-11T10:00", "2026-05-01T08:00"]) {
        const card = state === 0 ? createNewCard() : cardOf(last, 2, state);
        const said = previewIntervals(card, 3, now);
        for (const rating of RATINGS)
          expect(reviewCard(card, rating, 3, now).due).toEqual(said[rating]);
      }
  });
});
