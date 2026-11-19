import { describe, expect, it } from "vitest";

import { resolveFinalScores, validateReview } from "./reviews";

const AI = { wcpm: 120, accuracy: 95, fluency: 90 };
const VALID = {
  reviewerName: "Maria Lima",
  finalWcpm: 100,
  finalAccuracy: 94.25,
  finalFluency: "88",
  note: "  Slower than scored.\r\nSecond line.  ",
  expectedReviewCount: 0,
  turnstileToken: "token",
};

describe("resolveFinalScores (BR-RULE-07)", () => {
  const review = (
    id: number,
    createdAt: number,
    wcpm: number,
    revertedAt: number | null = null,
  ) => ({
    id,
    createdAt,
    revertedAt,
    newValues: { wcpm, accuracy: 90, fluency: 80 },
  });

  it("no reviews: the AI scores", () => {
    expect(resolveFinalScores(AI, [])).toEqual(AI);
  });

  it("two reviews: the latest, whatever the order given", () => {
    expect(resolveFinalScores(AI, [review(2, 200, 110), review(1, 100, 100)]).wcpm).toBe(110);
    expect(resolveFinalScores(AI, [review(1, 100, 100), review(2, 200, 110)]).wcpm).toBe(110);
    // Same time: the later id wins.
    expect(resolveFinalScores(AI, [review(4, 100, 70), review(3, 100, 60)]).wcpm).toBe(70);
  });

  it("latest reverted: the one before; all reverted: the AI scores", () => {
    expect(resolveFinalScores(AI, [review(1, 100, 100), review(2, 200, 110, 300)])).toEqual({
      wcpm: 100,
      accuracy: 90,
      fluency: 80,
    });
    expect(resolveFinalScores(AI, [review(1, 100, 100, 150)])).toEqual(AI);
  });
});

describe("validateReview", () => {
  it("accepts a valid review: public name form, one decimal, note trimmed with line breaks", () => {
    const result = validateReview(VALID);
    expect(result).toEqual({
      ok: true,
      review: {
        reviewerName: "Maria L.",
        scores: { wcpm: 100, accuracy: 94.3, fluency: 88 },
        note: "Slower than scored.\nSecond line.",
        expectedCount: 0,
        turnstileToken: "token",
      },
    });
  });

  it("an empty note is no note; HTML stays as plain text", () => {
    const empty = validateReview({ ...VALID, note: "   " });
    expect(empty.ok && empty.review.note).toBeNull();
    const html = validateReview({ ...VALID, note: "<img src=x onerror=alert(1)>" });
    expect(html.ok && html.review.note).toBe("<img src=x onerror=alert(1)>");
  });

  it("out-of-range or missing values give field errors", () => {
    const result = validateReview({
      reviewerName: "x",
      finalWcpm: 301,
      finalAccuracy: -1,
      finalFluency: "lots",
      note: "a".repeat(501),
      expectedReviewCount: 0,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.fields).sort()).toEqual([
      "finalAccuracy",
      "finalFluency",
      "finalWcpm",
      "note",
      "reviewerName",
    ]);
    expect(result.fields.finalWcpm).toBe("Enter a number from 0 to 300.");
  });

  it("the edges are allowed: 0 and 300 WCPM, 100 points, a 500-character note", () => {
    for (const body of [
      { ...VALID, finalWcpm: 0, finalAccuracy: 0, finalFluency: 0 },
      { ...VALID, finalWcpm: 300, finalAccuracy: 100, finalFluency: 100 },
      { ...VALID, note: "é".repeat(500) },
    ]) {
      expect(validateReview(body).ok).toBe(true);
    }
  });

  it("a name breaking the rules, or no review count, is refused", () => {
    expect(validateReview({ ...VALID, reviewerName: "Prof. <b>" }).ok).toBe(false);
    expect(validateReview({ ...VALID, expectedReviewCount: undefined }).ok).toBe(false);
    expect(validateReview({ ...VALID, expectedReviewCount: -1 }).ok).toBe(false);
    expect(validateReview(null).ok).toBe(false);
  });
});
