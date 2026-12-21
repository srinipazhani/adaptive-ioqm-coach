/**
 * Pure ES module for adaptive IOQM difficulty calibration, progressive hint
 * disclosure, and safe LaTeX sanitization.
 * Shared across frontend, Netlify Functions, and Node unit tests.
 */

export const VALID_BOARDS = ["CBSE", "ICSE", "IB", "IGCSE", "State Board"];
export const VALID_TOPICS = ["Algebra", "Number Theory", "Combinatorics"];

/**
 * Clamp a numeric value between min and max.
 */
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Maps starting baseline difficulty based on grade and school board:
 * - Grade 6–7  -> Level 1
 * - Grade 8–9  -> Level 2
 * - Grade 10–12 -> Level 3
 * - +1 bonus (capped at 4) for IB/IGCSE, or ICSE in Grade 8+
 * Final result is clamped between 1 and 5.
 */
export function computeInitialLevel({ age, schoolBoard, grade }) {
  const numericGrade = Number(grade);
  if (!Number.isFinite(numericGrade)) {
    return 1;
  }

  let level = 1;
  if (numericGrade >= 10) {
    level = 3;
  } else if (numericGrade >= 8) {
    level = 2;
  } else {
    level = 1;
  }

  const normalizedBoard = String(schoolBoard || "").trim();
  const hasRigorBonus =
    normalizedBoard === "IB" ||
    normalizedBoard === "IGCSE" ||
    (normalizedBoard === "ICSE" && numericGrade >= 8);

  if (hasRigorBonus) {
    level = Math.min(4, level + 1);
  }

  // Keep age validated as a harmless sanity check without altering grade rules.
  const _numericAge = Number(age);
  if (Number.isFinite(_numericAge) && _numericAge < 8) {
    return clamp(Math.min(level, 1), 1, 5);
  }

  return clamp(level, 1, 5);
}

/**
 * Calibrates mastery level and identifies weakest topic from a baseline or
 * checkpoint assessment array of `{ topic, isCorrect, hintsUsed }`.
 */
export function calibrateStudentProgress({ currentLevel, results }) {
  const previousLevel = clamp(Math.round(Number(currentLevel) || 1), 1, 5);
  const items = Array.isArray(results) ? results : [];

  if (items.length === 0) {
    return {
      scorePct: 0,
      avgHints: 0,
      previousLevel,
      newLevel: previousLevel,
      weakestTopic: "Number Theory",
      trainingPlan: `Complete a 5-question assessment to calibrate Level ${previousLevel} training on Number Theory.`,
    };
  }

  let correctCount = 0;
  let totalHints = 0;
  const topicStats = new Map();

  for (const item of items) {
    const topic = String(item?.topic || "Number Theory").trim();
    const isCorrect = Boolean(item?.isCorrect);
    const hintsUsed = Math.max(0, Number(item?.hintsUsed) || 0);

    if (isCorrect) correctCount += 1;
    totalHints += hintsUsed;

    const existing = topicStats.get(topic) || {
      topic,
      correct: 0,
      total: 0,
      hints: 0,
    };
    existing.total += 1;
    if (isCorrect) existing.correct += 1;
    existing.hints += hintsUsed;
    topicStats.set(topic, existing);
  }

  const scorePct = Math.round((correctCount / items.length) * 100);
  const avgHints = Number((totalHints / items.length).toFixed(2));

  // Rank topics by lowest accuracy, then highest avg hints, then alphabetical.
  const rankedTopics = [...topicStats.values()].sort((a, b) => {
    const accA = a.correct / a.total;
    const accB = b.correct / b.total;
    if (accA !== accB) return accA - accB;
    const hintA = a.hints / a.total;
    const hintB = b.hints / b.total;
    if (hintA !== hintB) return hintB - hintA;
    return a.topic.localeCompare(b.topic);
  });

  const weakestTopic = rankedTopics[0]?.topic || "Number Theory";

  let newLevel = previousLevel;
  if (scorePct >= 80 && avgHints <= 1) {
    newLevel = Math.min(5, previousLevel + 1);
  } else if (scorePct < 40) {
    newLevel = Math.max(1, previousLevel - 1);
  }

  let direction = `Hold at Level ${newLevel}`;
  if (newLevel > previousLevel) {
    direction = `Promoted from Level ${previousLevel} to Level ${newLevel}`;
  } else if (newLevel < previousLevel) {
    direction = `Stepped down from Level ${previousLevel} to Level ${newLevel} to reinforce fundamentals`;
  }

  const trainingPlan = `${direction}. Prioritize ${weakestTopic} drills (score ${scorePct}%, avg ${avgHints} hints/problem), solve 5 calibrated problems, then retake the checkpoint assessment.`;

  return {
    scorePct,
    avgHints,
    previousLevel,
    newLevel,
    weakestTopic,
    trainingPlan,
  };
}

/**
 * Enforces progressive hint disclosure:
 * - Level 1: nudge + socratic_question only (key_lemma, full_walkthrough -> null)
 * - Level 2: nudge + key_lemma + socratic_question (full_walkthrough -> null)
 * - Level 3: all tiers unlocked
 */
export function maskProgressiveHints(tiers, level) {
  const safeTiers = tiers && typeof tiers === "object" ? tiers : {};
  const tier = clamp(Math.round(Number(level) || 1), 1, 3);

  return {
    nudge: safeTiers.nudge ?? null,
    key_lemma: tier >= 2 ? (safeTiers.key_lemma ?? null) : null,
    full_walkthrough: tier >= 3 ? (safeTiers.full_walkthrough ?? null) : null,
    socratic_question: safeTiers.socratic_question ?? null,
  };
}

const DANGEROUS_BLOCK_RE =
  /<\s*(script|style|iframe|object|embed|noscript)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const DANGEROUS_SELF_CLOSING_RE =
  /<\s*(script|style|iframe|object|embed|img|svg|link|meta|input|button|form|video|audio)\b[^>]*\/?>/gi;
const HTML_TAG_RE = /<\/?[a-zA-Z!][a-zA-Z0-9:-]*(?:\s+[^>]*)?\/?>/g;
const EVENT_HANDLER_RE = /\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const MATH_SEGMENT_RE = /(\$\$[\s\S]*?\$\$|\$[^$]+\$)/g;

/**
 * Strips unsafe HTML tags (including <script> blocks and stray `<` tags in prose)
 * while safely preserving `$...$` and `$$...$$` LaTeX math expressions.
 */
export function sanitizeLatex(text) {
  if (text == null) return "";
  let input = String(text);

  // First remove high-risk container blocks and self-closing tags everywhere.
  input = input
    .replace(DANGEROUS_BLOCK_RE, "")
    .replace(DANGEROUS_SELF_CLOSING_RE, "")
    .replace(EVENT_HANDLER_RE, "");

  // Split into alternating prose and math segments so LaTeX inequalities stay intact.
  const segments = input.split(MATH_SEGMENT_RE);
  const cleaned = segments.map((segment, index) => {
    const isMath = index % 2 === 1;
    if (isMath) {
      // Remove any remaining HTML tag forms or javascript: URIs inside math.
      return segment
        .replace(DANGEROUS_BLOCK_RE, "")
        .replace(DANGEROUS_SELF_CLOSING_RE, "")
        .replace(/javascript\s*:/gi, "");
    }
    // In prose, strip all HTML tags and any remaining raw `<` characters.
    return segment
      .replace(HTML_TAG_RE, "")
      .replace(/javascript\s*:/gi, "")
      .replace(/</g, "");
  });

  return cleaned.join("").trim();
}
