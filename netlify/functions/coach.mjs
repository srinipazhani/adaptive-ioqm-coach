import {
  maskProgressiveHints,
  sanitizeLatex,
  VALID_TOPICS,
} from "../../src/adaptiveEngine.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const FALLBACK_PROBLEMS = [
  {
    title: "Modular Squares Count",
    statement_latex:
      "How many integers $k$ with $1 \\le k \\le 50$ satisfy $k^2 \\equiv 1 \\pmod{8}$?",
    topic: "Number Theory",
    difficulty_level: 2,
    correct_answer: 25,
  },
  {
    title: "Arithmetic Progression Middle Term",
    statement_latex:
      "In an arithmetic progression of $9$ terms, the sum of all terms is $216$. What is the $5$-th term?",
    topic: "Algebra",
    difficulty_level: 1,
    correct_answer: 24,
  },
  {
    title: "Binary Strings Without Adjacent Ones",
    statement_latex:
      "How many binary strings of length $7$ contain no two consecutive $1$s?",
    topic: "Combinatorics",
    difficulty_level: 3,
    correct_answer: 34,
  },
  {
    title: "Sum of Divisors of 48",
    statement_latex:
      "Find the sum of all positive integer divisors of $36$.",
    topic: "Number Theory",
    difficulty_level: 2,
    correct_answer: 91,
  },
];

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS,
    },
  });
}

function getGeminiEndpoint(apiKey) {
  const encodedKey = encodeURIComponent(apiKey);
  if (apiKey.startsWith("AQ.")) {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodedKey}`;
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodedKey}`;
}

function extractJsonObject(rawText) {
  const trimmed = String(rawText || "").trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1));
    }
    throw new Error("Gemini response did not contain valid JSON");
  }
}

async function callGeminiJson(prompt) {
  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const endpoint = getGeminiEndpoint(apiKey);
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("\n");
  if (!text) {
    throw new Error("Gemini returned an empty response");
  }

  return extractJsonObject(text);
}

function buildFallbackHints(topic, studentAttempt) {
  const attemptNote = studentAttempt
    ? "Good start documenting your scratchwork — double-check each algebraic step and edge case."
    : "Begin by listing the known quantities and testing a small concrete case.";
  return {
    nudge: `${attemptNote} Identify the core invariant or symmetry governing this ${topic} problem.`,
    key_lemma:
      topic === "Number Theory"
        ? "Apply prime factorization or modular arithmetic (e.g., $\\bmod$ a small base) to reduce the expression."
        : topic === "Combinatorics"
          ? "Count via a clean bijection, complement counting, or binomial coefficients $\\binom{n}{k}$."
          : "Rewrite the expression in terms of symmetric sums or factor out a common polynomial term.",
    full_walkthrough:
      "Translate the constraints into a single equation or counting formula, simplify carefully, and verify that the final value is an integer between $00$ and $99$.",
    socratic_question:
      "Which constraint in the problem statement haven't you used yet?",
  };
}

async function handleHint(body) {
  const problemText = String(body.problemText || "").trim();
  if (!problemText) {
    return jsonResponse({ error: "problemText is required" }, 400);
  }

  const topic = VALID_TOPICS.includes(body.topic) ? body.topic : "Number Theory";
  const hintLevel = Math.max(1, Math.min(3, Math.round(Number(body.hintLevel) || 1)));
  const studentAttempt = String(body.studentAttempt || "").trim().slice(0, 1500);
  const profile = body.studentProfile || {};
  const grade = Number(profile.grade) || 8;
  const board = String(profile.school_board || profile.schoolBoard || "CBSE");
  const currentLevel = Math.max(1, Math.min(5, Number(profile.current_level || profile.currentLevel) || 2));

  const prompt = [
    "You are an expert Indian Olympiad Qualifier in Mathematics (IOQM) Socratic coach.",
    `Student context: Grade ${grade}, ${board} board, Mastery Level ${currentLevel}/5, Topic: ${topic}.`,
    `Problem: ${problemText}`,
    studentAttempt
      ? `Student's attempt so far: ${studentAttempt}`
      : "Student has not written an attempt yet.",
    "Return ONLY valid JSON with these exact four string keys:",
    '- "nudge": A gentle first-step direction calibrated to the student. NEVER reveal the final 2-digit integer answer.',
    '- "key_lemma": The exact theorem, identity, or counting technique needed (use clean LaTeX with $...$). NEVER reveal the final 2-digit integer answer.',
    '- "full_walkthrough": A concise, rigorous step-by-step solution ending with the 2-digit integer answer (clean LaTeX with $...$).',
    '- "socratic_question": One targeted question guiding the student to discover the next step themselves. NEVER reveal the final answer.',
    "Use valid JSON string escaping for LaTeX backslashes (e.g., \\\\frac, \\\\binom, \\\\pmod).",
  ].join("\n");

  try {
    const raw = await callGeminiJson(prompt);
    const sanitizedTiers = {
      nudge: sanitizeLatex(raw.nudge || ""),
      key_lemma: sanitizeLatex(raw.key_lemma || ""),
      full_walkthrough: sanitizeLatex(raw.full_walkthrough || ""),
      socratic_question: sanitizeLatex(raw.socratic_question || ""),
    };
    const masked = maskProgressiveHints(sanitizedTiers, hintLevel);
    return jsonResponse({
      ...masked,
      hintLevel,
      source: "gemini",
    });
  } catch (err) {
    const fallback = maskProgressiveHints(
      buildFallbackHints(topic, studentAttempt),
      hintLevel
    );
    return jsonResponse({
      ...fallback,
      hintLevel,
      source: "fallback",
      warning: err.message,
    });
  }
}

async function handleGenerateProblem(body) {
  const profile = body.studentProfile || {};
  const grade = Number(profile.grade) || 8;
  const board = String(profile.school_board || profile.schoolBoard || "CBSE");
  const targetLevel = Math.max(
    1,
    Math.min(5, Math.round(Number(body.targetLevel || profile.current_level) || 2))
  );
  const focusTopic = VALID_TOPICS.includes(body.focusTopic)
    ? body.focusTopic
    : VALID_TOPICS.includes(profile.weakest_topic)
      ? profile.weakest_topic
      : "Number Theory";

  const prompt = [
    "You are an IOQM (Indian Olympiad Qualifier in Mathematics) problem setter.",
    `Create ONE fresh, original, mathematically rigorous IOQM-style problem.`,
    `Target student: Grade ${grade}, ${board} board, Mastery Level ${targetLevel}/5.`,
    `Topic: ${focusTopic} (must be exact string "${focusTopic}").`,
    "The answer MUST be an exact integer between 0 and 99 inclusive.",
    "Double-check your arithmetic so the correct_answer is 100% mathematically right.",
    "Return ONLY valid JSON with these exact keys:",
    '- "title": short 3-6 word title',
    '- "statement_latex": clear problem statement using $...$ for inline LaTeX',
    `- "topic": "${focusTopic}"`,
    `- "difficulty_level": ${targetLevel}`,
    '- "correct_answer": integer from 0 to 99',
    "Escape LaTeX backslashes properly in JSON (e.g., \\\\frac, \\\\binom, \\\\pmod).",
  ].join("\n");

  try {
    const raw = await callGeminiJson(prompt);
    const topic = VALID_TOPICS.includes(raw.topic) ? raw.topic : focusTopic;
    const difficulty = Math.max(
      1,
      Math.min(5, Math.round(Number(raw.difficulty_level) || targetLevel))
    );
    const answerNum = Number(raw.correct_answer);
    if (!Number.isInteger(answerNum) || answerNum < 0 || answerNum > 99) {
      throw new Error("Generated correct_answer was not an integer in 0..99");
    }
    const statement = sanitizeLatex(raw.statement_latex || "");
    const title = sanitizeLatex(raw.title || `${topic} Challenge`);
    if (!statement) {
      throw new Error("Generated statement_latex was empty");
    }

    return jsonResponse({
      problem: {
        id: `gen-${Date.now()}`,
        title,
        statement_latex: statement,
        topic,
        difficulty_level: difficulty,
        correct_answer: answerNum,
        is_generated: true,
      },
      source: "gemini",
    });
  } catch (err) {
    const candidates = FALLBACK_PROBLEMS.filter((p) => p.topic === focusTopic);
    const pool = candidates.length > 0 ? candidates : FALLBACK_PROBLEMS;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return jsonResponse({
      problem: {
        ...pick,
        id: `fallback-${Date.now()}`,
        is_generated: false,
      },
      source: "fallback",
      warning: err.message,
    });
  }
}

export default async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed; use POST" }, 405);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON request body" }, 400);
  }

  if (body?.action === "hint") {
    return handleHint(body);
  }
  if (body?.action === "generate_problem") {
    return handleGenerateProblem(body);
  }

  return jsonResponse(
    { error: 'Unknown action; expected "hint" or "generate_problem"' },
    400
  );
};
