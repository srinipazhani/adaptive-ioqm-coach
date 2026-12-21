import test from "node:test";
import assert from "node:assert/strict";
import {
  computeInitialLevel,
  calibrateStudentProgress,
  maskProgressiveHints,
  sanitizeLatex,
} from "../src/adaptiveEngine.js";

test("computeInitialLevel maps grades and school boards correctly", () => {
  assert.equal(
    computeInitialLevel({ age: 11, schoolBoard: "CBSE", grade: 6 }),
    1
  );
  assert.equal(
    computeInitialLevel({ age: 12, schoolBoard: "State Board", grade: 7 }),
    1
  );
  assert.equal(
    computeInitialLevel({ age: 13, schoolBoard: "CBSE", grade: 8 }),
    2
  );
  assert.equal(
    computeInitialLevel({ age: 15, schoolBoard: "CBSE", grade: 10 }),
    3
  );
  assert.equal(
    computeInitialLevel({ age: 17, schoolBoard: "State Board", grade: 12 }),
    3
  );

  // ICSE bonus applies only in Grade 8+
  assert.equal(
    computeInitialLevel({ age: 12, schoolBoard: "ICSE", grade: 7 }),
    1
  );
  assert.equal(
    computeInitialLevel({ age: 13, schoolBoard: "ICSE", grade: 8 }),
    3
  );
  assert.equal(
    computeInitialLevel({ age: 16, schoolBoard: "ICSE", grade: 11 }),
    4
  );

  // IB and IGCSE receive +1 capped at 4
  assert.equal(
    computeInitialLevel({ age: 12, schoolBoard: "IB", grade: 7 }),
    2
  );
  assert.equal(
    computeInitialLevel({ age: 14, schoolBoard: "IGCSE", grade: 9 }),
    3
  );
  assert.equal(
    computeInitialLevel({ age: 16, schoolBoard: "IB", grade: 11 }),
    4
  );
  assert.equal(
    computeInitialLevel({ age: 17, schoolBoard: "IGCSE", grade: 12 }),
    4
  );
});

test("calibrateStudentProgress promotes on high score with low hints", () => {
  const result = calibrateStudentProgress({
    currentLevel: 2,
    results: [
      { topic: "Algebra", isCorrect: true, hintsUsed: 0 },
      { topic: "Algebra", isCorrect: true, hintsUsed: 1 },
      { topic: "Number Theory", isCorrect: true, hintsUsed: 1 },
      { topic: "Number Theory", isCorrect: false, hintsUsed: 2 },
      { topic: "Combinatorics", isCorrect: true, hintsUsed: 0 },
    ],
  });

  assert.equal(result.scorePct, 80);
  assert.equal(result.avgHints, 0.8);
  assert.equal(result.previousLevel, 2);
  assert.equal(result.newLevel, 3);
  assert.equal(result.weakestTopic, "Number Theory");
  assert.match(result.trainingPlan, /Number Theory/);
});

test("calibrateStudentProgress holds level when hints exceed threshold or score is mid-range", () => {
  const highHints = calibrateStudentProgress({
    currentLevel: 3,
    results: [
      { topic: "Algebra", isCorrect: true, hintsUsed: 2 },
      { topic: "Algebra", isCorrect: true, hintsUsed: 2 },
      { topic: "Number Theory", isCorrect: true, hintsUsed: 1 },
      { topic: "Combinatorics", isCorrect: true, hintsUsed: 2 },
      { topic: "Combinatorics", isCorrect: false, hintsUsed: 2 },
    ],
  });
  assert.equal(highHints.scorePct, 80);
  assert.equal(highHints.avgHints, 1.8);
  assert.equal(highHints.newLevel, 3);
  assert.equal(highHints.weakestTopic, "Combinatorics");

  const midScore = calibrateStudentProgress({
    currentLevel: 3,
    results: [
      { topic: "Algebra", isCorrect: true, hintsUsed: 0 },
      { topic: "Number Theory", isCorrect: true, hintsUsed: 0 },
      { topic: "Number Theory", isCorrect: false, hintsUsed: 1 },
      { topic: "Combinatorics", isCorrect: false, hintsUsed: 0 },
      { topic: "Combinatorics", isCorrect: true, hintsUsed: 0 },
    ],
  });
  assert.equal(midScore.scorePct, 60);
  assert.equal(midScore.newLevel, 3);
});

test("calibrateStudentProgress steps down on low score and respects bounds", () => {
  const stepDown = calibrateStudentProgress({
    currentLevel: 3,
    results: [
      { topic: "Algebra", isCorrect: true, hintsUsed: 1 },
      { topic: "Algebra", isCorrect: false, hintsUsed: 2 },
      { topic: "Number Theory", isCorrect: false, hintsUsed: 1 },
      { topic: "Combinatorics", isCorrect: false, hintsUsed: 3 },
      { topic: "Combinatorics", isCorrect: false, hintsUsed: 2 },
    ],
  });
  assert.equal(stepDown.scorePct, 20);
  assert.equal(stepDown.previousLevel, 3);
  assert.equal(stepDown.newLevel, 2);
  assert.equal(stepDown.weakestTopic, "Combinatorics");

  const floorCheck = calibrateStudentProgress({
    currentLevel: 1,
    results: [{ topic: "Algebra", isCorrect: false, hintsUsed: 3 }],
  });
  assert.equal(floorCheck.newLevel, 1);

  const ceilingCheck = calibrateStudentProgress({
    currentLevel: 5,
    results: [{ topic: "Algebra", isCorrect: true, hintsUsed: 0 }],
  });
  assert.equal(ceilingCheck.newLevel, 5);
});

test("maskProgressiveHints enforces progressive disclosure across tiers", () => {
  const tiers = {
    nudge: "Consider factoring out the common term.",
    key_lemma: "Apply Vieta's formulas for roots r and s.",
    full_walkthrough: "Step 1: r+s=9, rs=14. Step 2: r^2+s^2 = 81 - 28 = 53.",
    socratic_question: "What algebraic identity relates r^2 + s^2 to r+s and rs?",
  };

  const level1 = maskProgressiveHints(tiers, 1);
  assert.equal(level1.nudge, tiers.nudge);
  assert.equal(level1.key_lemma, null);
  assert.equal(level1.full_walkthrough, null);
  assert.equal(level1.socratic_question, tiers.socratic_question);

  const level2 = maskProgressiveHints(tiers, 2);
  assert.equal(level2.nudge, tiers.nudge);
  assert.equal(level2.key_lemma, tiers.key_lemma);
  assert.equal(level2.full_walkthrough, null);
  assert.equal(level2.socratic_question, tiers.socratic_question);

  const level3 = maskProgressiveHints(tiers, 3);
  assert.deepEqual(level3, tiers);
});

test("sanitizeLatex strips HTML/script tags while preserving LaTeX math", () => {
  const dirty =
    'Find <script>alert("xss")</script><b>the value</b> of $$x^2 + 1 = 10$$ when $0 < x < 5$ and <img src=x onerror=alert(1)> $y \\le 9$.';
  const clean = sanitizeLatex(dirty);

  assert.equal(clean.includes("<script"), false);
  assert.equal(clean.includes("alert("), false);
  assert.equal(clean.includes("<b>"), false);
  assert.equal(clean.includes("<img"), false);
  assert.equal(clean.includes("onerror"), false);
  assert.equal(clean.includes("$$x^2 + 1 = 10$$"), true);
  assert.equal(clean.includes("$0 < x < 5$"), true);
  assert.equal(clean.includes("$y \\le 9$"), true);

  const strayAngle = sanitizeLatex("Compare value < unsafe <div id=1>done");
  assert.equal(strayAngle.includes("<"), false);
  assert.equal(strayAngle.includes("unsafe"), true);
});
