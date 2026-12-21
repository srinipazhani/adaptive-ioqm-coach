import {
  computeInitialLevel,
  calibrateStudentProgress,
  sanitizeLatex,
} from "./src/adaptiveEngine.js";

const PROFILE_STORAGE_KEY = "ioqm_profile_id";
const SOLVED_KEY_PREFIX = "ioqm_solved_since_cp_";
const CHECKPOINT_TARGET = 5;

const state = {
  supabase: null,
  profile: null,
  problems: [],
  history: [],
  assessmentType: "baseline",
  assessmentItems: [],
  assessmentHintsUsed: new Map(),
  activeProblem: null,
  solvedIds: new Set(),
  solvedSinceCheckpoint: 0,
  hintTierUnlocked: 0,
  toastTimer: null,
};

function $(id) {
  return document.getElementById(id);
}

function showToast(message, variant = "info") {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast ${variant}`;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.classList.add("hidden");
  }, 4500);
}

function renderMath(container) {
  if (!container || typeof window.renderMathInElement !== "function") return;
  window.renderMathInElement(container, {
    delimiters: [
      { left: "$$", right: "$$", display: true },
      { left: "$", right: "$", display: false },
    ],
    throwOnError: false,
  });
}

function setSafeLatexText(el, rawText) {
  el.textContent = sanitizeLatex(rawText);
  renderMath(el);
}

function formatTwoDigit(value) {
  return String(value).padStart(2, "0");
}

function initSupabase() {
  const cfg = window.APP_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    showToast(
      "Missing config.js Supabase settings. Run npm run build.",
      "error"
    );
    return null;
  }
  return window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
}

function setStep(stepNum) {
  const target = Number(stepNum);
  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.step) === target);
  });
  [1, 2, 3].forEach((n) => {
    const panel = $(`step-${n}`);
    panel.classList.toggle("hidden", n !== target);
  });
  if (target === 2 && state.assessmentItems.length === 0 && state.problems.length) {
    prepareAssessment();
  }
  if (target === 3 && !state.activeProblem && state.problems.length) {
    pickMatchedProblem();
  }
}

function updateHeaderAndStudioStatus() {
  const badge = $("student-badge");
  if (!state.profile) {
    badge.classList.add("hidden");
    return;
  }
  badge.classList.remove("hidden");
  $("badge-name").textContent = state.profile.student_name;
  $("badge-meta").textContent = `Grade ${state.profile.grade} · ${state.profile.school_board}`;
  $("badge-level").textContent = `Level ${state.profile.current_level}`;
  $("badge-focus").textContent = `Focus: ${state.profile.weakest_topic || "Number Theory"}`;

  $("studio-level").textContent = `Level ${state.profile.current_level} / 5`;
  $("studio-focus").textContent = state.profile.weakest_topic || "Number Theory";

  const count = state.solvedSinceCheckpoint;
  const pct = Math.min(100, Math.round((count / CHECKPOINT_TARGET) * 100));
  $("checkpoint-count").textContent = `${count} / ${CHECKPOINT_TARGET} toward next Checkpoint`;
  $("checkpoint-bar").style.width = `${pct}%`;
  $("checkpoint-banner").classList.toggle("hidden", count < CHECKPOINT_TARGET);
  $("new-profile-btn").classList.remove("hidden");
}

function loadCheckpointProgress() {
  if (!state.profile) return;
  const raw = localStorage.getItem(`${SOLVED_KEY_PREFIX}${state.profile.id}`);
  state.solvedSinceCheckpoint = Math.max(0, Number(raw) || 0);
}

function saveCheckpointProgress() {
  if (!state.profile) return;
  localStorage.setItem(
    `${SOLVED_KEY_PREFIX}${state.profile.id}`,
    String(state.solvedSinceCheckpoint)
  );
}

function updateInitialLevelPreview() {
  const level = computeInitialLevel({
    age: $("student-age").value,
    schoolBoard: $("school-board").value,
    grade: $("student-grade").value,
  });
  $("initial-level-preview").textContent = `Level ${level}`;
}

async function fetchPublishedProblems() {
  const { data, error } = await state.supabase
    .from("practice_problems")
    .select("*")
    .eq("is_published", true)
    .order("difficulty_level", { ascending: true })
    .order("title", { ascending: true });
  if (error) throw error;
  state.problems = data || [];
  populateProblemSelector();
}

async function fetchAssessmentHistory() {
  if (!state.profile) return;
  const { data, error } = await state.supabase
    .from("assessment_history")
    .select("*")
    .eq("profile_id", state.profile.id)
    .order("created_at", { ascending: false });
  if (error) throw error;
  state.history = data || [];
  renderHistoryTable();
}

function renderHistoryTable() {
  const tbody = $("history-tbody");
  tbody.innerHTML = "";
  if (state.history.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "muted center";
    td.textContent = "No assessments logged yet.";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const row of state.history) {
    const tr = document.createElement("tr");
    const dateStr = new Date(row.created_at).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const cells = [
      dateStr,
      row.assessment_type === "baseline" ? "Baseline" : "Checkpoint",
      `${row.score_pct}%`,
      `L${row.previous_level} → L${row.new_level}`,
      row.recommended_focus,
    ];
    cells.forEach((value) => {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }
}

async function callCoachApi(payload) {
  const res = await fetch("/.netlify/functions/coach", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Coach API error (${res.status}): ${text}`);
  }
  return res.json();
}

async function handleProfileSubmit(event) {
  event.preventDefault();
  const btn = $("save-profile-btn");
  btn.disabled = true;

  try {
    const studentName = $("student-name").value.trim();
    const age = Number($("student-age").value);
    const schoolBoard = $("school-board").value;
    const grade = Number($("student-grade").value);
    const initialLevel = computeInitialLevel({ age, schoolBoard, grade });

    const payload = {
      student_name: studentName,
      age,
      school_board: schoolBoard,
      grade,
      current_level: initialLevel,
      weakest_topic: state.profile?.weakest_topic || "Number Theory",
      updated_at: new Date().toISOString(),
    };

    let saved;
    if (state.profile?.id) {
      const { data, error } = await state.supabase
        .from("student_profiles")
        .update(payload)
        .eq("id", state.profile.id)
        .select()
        .single();
      if (error) throw error;
      saved = data;
    } else {
      const { data, error } = await state.supabase
        .from("student_profiles")
        .insert(payload)
        .select()
        .single();
      if (error) throw error;
      saved = data;
    }

    state.profile = saved;
    localStorage.setItem(PROFILE_STORAGE_KEY, saved.id);
    loadCheckpointProgress();
    updateHeaderAndStudioStatus();
    await Promise.all([fetchPublishedProblems(), fetchAssessmentHistory()]);
    state.assessmentType = state.history.length > 0 ? "checkpoint" : "baseline";
    prepareAssessment();
    setStep(2);
    showToast(`Welcome, ${saved.student_name}! Starting at Level ${saved.current_level}.`, "success");
  } catch (err) {
    showToast(err.message || "Failed to save profile.", "error");
  } finally {
    btn.disabled = false;
  }
}

function handleSwitchStudent() {
  localStorage.removeItem(PROFILE_STORAGE_KEY);
  state.profile = null;
  state.history = [];
  state.assessmentItems = [];
  state.solvedIds.clear();
  state.solvedSinceCheckpoint = 0;
  $("profile-form").reset();
  $("student-age").value = "14";
  $("student-grade").value = "8";
  $("new-profile-btn").classList.add("hidden");
  updateInitialLevelPreview();
  updateHeaderAndStudioStatus();
  renderHistoryTable();
  setStep(1);
}

function pickFiveAssessmentProblems() {
  const target = state.profile?.current_level || 2;
  const focus = state.profile?.weakest_topic || "Number Theory";
  const ranked = [...state.problems].sort((a, b) => {
    const distA = Math.abs(a.difficulty_level - target);
    const distB = Math.abs(b.difficulty_level - target);
    if (distA !== distB) return distA - distB;
    const focusA = a.topic === focus ? 0 : 1;
    const focusB = b.topic === focus ? 0 : 1;
    return focusA - focusB;
  });

  // Ensure broad topic coverage across the 5 selected questions.
  const picked = [];
  const usedIds = new Set();
  for (const topic of ["Algebra", "Number Theory", "Combinatorics"]) {
    const match = ranked.find((p) => p.topic === topic && !usedIds.has(p.id));
    if (match) {
      picked.push(match);
      usedIds.add(match.id);
    }
  }
  for (const p of ranked) {
    if (picked.length >= 5) break;
    if (!usedIds.has(p.id)) {
      picked.push(p);
      usedIds.add(p.id);
    }
  }
  return picked.slice(0, 5);
}

function prepareAssessment(forceType = null) {
  if (forceType) {
    state.assessmentType = forceType;
  } else {
    state.assessmentType = state.history.length > 0 ? "checkpoint" : "baseline";
  }

  const isBaseline = state.assessmentType === "baseline";
  $("assessment-eyebrow").textContent = isBaseline
    ? "Step 2 · Baseline Diagnostic"
    : "Step 2 · Checkpoint Calibration";
  $("assessment-title").textContent = isBaseline
    ? "5-Question Baseline Assessment"
    : "5-Question Checkpoint Assessment";

  state.assessmentItems = pickFiveAssessmentProblems();
  state.assessmentHintsUsed.clear();
  $("assessment-result").classList.add("hidden");

  const form = $("assessment-form");
  form.innerHTML = "";

  state.assessmentItems.forEach((problem, index) => {
    const wrapper = document.createElement("div");
    wrapper.className = "quiz-item";

    const head = document.createElement("div");
    head.className = "quiz-item-head";

    const title = document.createElement("strong");
    title.textContent = `Q${index + 1}. ${sanitizeLatex(problem.title)}`;

    const badges = document.createElement("div");
    badges.className = "badge-row";
    badges.style.marginBottom = "0";
    const topicPill = document.createElement("span");
    topicPill.className = "pill pill-primary";
    topicPill.textContent = problem.topic;
    const lvlPill = document.createElement("span");
    lvlPill.className = "pill pill-muted";
    lvlPill.textContent = `Level ${problem.difficulty_level}`;
    badges.append(topicPill, lvlPill);
    head.append(title, badges);

    const stmt = document.createElement("div");
    stmt.className = "quiz-statement";
    setSafeLatexText(stmt, problem.statement_latex);

    const controls = document.createElement("div");
    controls.className = "quiz-controls";

    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.max = "99";
    input.placeholder = "00–99";
    input.id = `quiz-ans-${index}`;
    input.setAttribute("aria-label", `Answer for question ${index + 1}`);

    const hintBtn = document.createElement("button");
    hintBtn.type = "button";
    hintBtn.className = "btn btn-secondary btn-sm";
    hintBtn.textContent = "Need a Nudge? (1 hint)";

    const hintBox = document.createElement("div");
    hintBox.className = "quiz-hint-box hidden";

    hintBtn.addEventListener("click", async () => {
      hintBtn.disabled = true;
      hintBtn.textContent = "Loading hint…";
      try {
        const res = await callCoachApi({
          action: "hint",
          problemText: problem.statement_latex,
          topic: problem.topic,
          hintLevel: 1,
          studentAttempt: "",
          studentProfile: state.profile,
        });
        state.assessmentHintsUsed.set(problem.id, 1);
        setSafeLatexText(hintBox, `Nudge: ${res.nudge || "Check small cases and invariants."}`);
        hintBox.classList.remove("hidden");
        hintBtn.textContent = "Hint Used";
      } catch {
        hintBtn.disabled = false;
        hintBtn.textContent = "Need a Nudge? (1 hint)";
        showToast("Could not fetch hint right now.", "error");
      }
    });

    controls.append(input, hintBtn);
    wrapper.append(head, stmt, controls, hintBox);
    form.appendChild(wrapper);
  });
}

async function handleSubmitAssessment() {
  if (!state.profile) {
    showToast("Please save your student profile first.", "error");
    setStep(1);
    return;
  }

  const btn = $("submit-assessment-btn");
  btn.disabled = true;

  try {
    const results = state.assessmentItems.map((problem, index) => {
      const raw = $(`quiz-ans-${index}`).value.trim();
      const parsed = raw === "" ? null : Number(raw);
      const isCorrect =
        parsed !== null && Number.isInteger(parsed) && parsed === problem.correct_answer;
      return {
        topic: problem.topic,
        isCorrect,
        hintsUsed: state.assessmentHintsUsed.get(problem.id) || 0,
        submitted: parsed,
        expected: problem.correct_answer,
        title: problem.title,
      };
    });

    const calibration = calibrateStudentProgress({
      currentLevel: state.profile.current_level,
      results,
    });

    const { data: updatedProfile, error: profErr } = await state.supabase
      .from("student_profiles")
      .update({
        current_level: calibration.newLevel,
        weakest_topic: calibration.weakestTopic,
        updated_at: new Date().toISOString(),
      })
      .eq("id", state.profile.id)
      .select()
      .single();
    if (profErr) throw profErr;

    const { error: histErr } = await state.supabase
      .from("assessment_history")
      .insert({
        profile_id: state.profile.id,
        assessment_type: state.assessmentType,
        score_pct: calibration.scorePct,
        previous_level: calibration.previousLevel,
        new_level: calibration.newLevel,
        recommended_focus: calibration.weakestTopic,
      });
    if (histErr) throw histErr;

    state.profile = updatedProfile;
    if (state.assessmentType === "checkpoint") {
      state.solvedSinceCheckpoint = 0;
      saveCheckpointProgress();
    }
    updateHeaderAndStudioStatus();
    await fetchAssessmentHistory();

    renderAssessmentResult(calibration, results);
    showToast(
      `Calibration complete: Level ${calibration.previousLevel} → Level ${calibration.newLevel}.`,
      "success"
    );
  } catch (err) {
    showToast(err.message || "Failed to submit assessment.", "error");
  } finally {
    btn.disabled = false;
  }
}

function renderAssessmentResult(calibration, results) {
  const container = $("assessment-result");
  container.innerHTML = "";
  container.classList.remove("hidden");

  const heading = document.createElement("h3");
  heading.textContent = "Diagnostic Calibration Summary";

  const metrics = document.createElement("div");
  metrics.className = "result-metrics";
  const metricData = [
    ["Score", `${calibration.scorePct}%`],
    ["Avg Hints", `${calibration.avgHints}`],
    ["Level Shift", `L${calibration.previousLevel} → L${calibration.newLevel}`],
    ["Weakest Topic", calibration.weakestTopic],
  ];
  metricData.forEach(([label, val]) => {
    const box = document.createElement("div");
    box.className = "metric-box";
    const sp = document.createElement("span");
    sp.textContent = label;
    const st = document.createElement("strong");
    st.textContent = val;
    box.append(sp, st);
    metrics.appendChild(box);
  });

  const plan = document.createElement("p");
  plan.textContent = calibration.trainingPlan;

  const breakdown = document.createElement("ul");
  breakdown.style.paddingLeft = "20px";
  results.forEach((r, idx) => {
    const li = document.createElement("li");
    const status = r.isCorrect ? "Correct" : `Incorrect (expected ${formatTwoDigit(r.expected)})`;
    li.textContent = `Q${idx + 1} (${r.topic}): ${status}`;
    breakdown.appendChild(li);
  });

  const cta = document.createElement("button");
  cta.type = "button";
  cta.className = "btn btn-primary";
  cta.textContent = "Enter Socratic Hint Studio →";
  cta.addEventListener("click", () => {
    pickMatchedProblem();
    setStep(3);
  });

  container.append(heading, metrics, plan, breakdown, cta);
}

function populateProblemSelector() {
  const sel = $("problem-selector");
  sel.innerHTML = "";
  state.problems.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `[L${p.difficulty_level}] ${p.topic} — ${sanitizeLatex(p.title)}`;
    sel.appendChild(opt);
  });
}

function resetHintBoxes() {
  state.hintTierUnlocked = 0;
  $("hint-source-pill").classList.add("hidden");
  document.querySelectorAll(".btn-hint").forEach((b) => b.classList.remove("active"));

  const nudge = $("tier-nudge");
  nudge.className = "tier-box";
  nudge.querySelector(".tier-body").className = "tier-body muted";
  nudge.querySelector(".tier-body").textContent = 'Click "1. Nudge" to get a gentle first step.';

  const lemma = $("tier-lemma");
  lemma.className = "tier-box locked";
  lemma.querySelector(".tier-body").className = "tier-body muted";
  lemma.querySelector(".tier-body").textContent =
    "Locked — unlock Tier 2 when you need the core theorem.";

  const walk = $("tier-walkthrough");
  walk.className = "tier-box locked";
  walk.querySelector(".tier-body").className = "tier-body muted";
  walk.querySelector(".tier-body").textContent =
    "Locked — unlock Tier 3 for the complete derivation.";

  $("tier-socratic").classList.add("hidden");
}

function displayProblem(problem) {
  state.activeProblem = problem;
  $("training-answer-input").value = "";
  $("student-attempt").value = "";
  $("training-feedback").classList.add("hidden");
  resetHintBoxes();

  const badges = $("problem-badges");
  badges.innerHTML = "";
  const topicPill = document.createElement("span");
  topicPill.className = "pill pill-primary";
  topicPill.textContent = problem.topic;
  const lvlPill = document.createElement("span");
  lvlPill.className = "pill pill-muted";
  lvlPill.textContent = `Level ${problem.difficulty_level}`;
  const srcPill = document.createElement("span");
  srcPill.className = problem.is_generated ? "pill pill-accent" : "pill pill-success";
  srcPill.textContent = problem.is_generated ? "Gemini AI Generated" : "Curated IOQM";
  badges.append(topicPill, lvlPill, srcPill);

  setSafeLatexText($("problem-title"), problem.title);
  setSafeLatexText($("problem-statement"), problem.statement_latex);

  if (state.problems.some((p) => p.id === problem.id)) {
    $("problem-selector").value = problem.id;
  }
}

function pickMatchedProblem() {
  if (state.problems.length === 0) return;
  const targetLevel = state.profile?.current_level || 2;
  const focus = state.profile?.weakest_topic || "Number Theory";
  const ranked = [...state.problems].sort((a, b) => {
    const scoreA = (a.topic === focus ? 0 : 2) + Math.abs(a.difficulty_level - targetLevel);
    const scoreB = (b.topic === focus ? 0 : 2) + Math.abs(b.difficulty_level - targetLevel);
    return scoreA - scoreB;
  });

  const currentIdx = state.activeProblem
    ? ranked.findIndex((p) => p.id === state.activeProblem.id)
    : -1;
  const next = ranked[(currentIdx + 1) % ranked.length];
  displayProblem(next);
}

function handleCheckAnswer() {
  if (!state.activeProblem) return;
  const raw = $("training-answer-input").value.trim();
  const feedback = $("training-feedback");
  if (raw === "") {
    feedback.textContent = "Enter a 2-digit integer between 00 and 99.";
    feedback.className = "feedback error";
    return;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > 99) {
    feedback.textContent = "IOQM answers must be integers between 00 and 99.";
    feedback.className = "feedback error";
    return;
  }

  if (num === state.activeProblem.correct_answer) {
    feedback.textContent = `Correct! (${formatTwoDigit(num)}) Great work!`;
    feedback.className = "feedback success";
    if (!state.solvedIds.has(state.activeProblem.id)) {
      state.solvedIds.add(state.activeProblem.id);
      state.solvedSinceCheckpoint = Math.min(
        CHECKPOINT_TARGET,
        state.solvedSinceCheckpoint + 1
      );
      saveCheckpointProgress();
      updateHeaderAndStudioStatus();
      if (state.solvedSinceCheckpoint >= CHECKPOINT_TARGET) {
        showToast(
          "5 problems solved! Your next Checkpoint Assessment is ready.",
          "success"
        );
      }
    }
  } else {
    feedback.textContent =
      "Not quite yet. Try writing your approach below and unlocking the next Socratic hint tier.";
    feedback.className = "feedback error";
  }
}

async function handleRequestHint(level) {
  if (!state.activeProblem) return;
  const loading = $("hint-loading");
  loading.classList.remove("hidden");
  document.querySelectorAll(".btn-hint").forEach((b) => (b.disabled = true));

  try {
    const res = await callCoachApi({
      action: "hint",
      problemText: state.activeProblem.statement_latex,
      topic: state.activeProblem.topic,
      hintLevel: level,
      studentAttempt: $("student-attempt").value.trim(),
      studentProfile: state.profile,
    });

    state.hintTierUnlocked = Math.max(state.hintTierUnlocked, level);
    document.querySelectorAll(".btn-hint").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.hintLevel) <= level);
    });

    const sourcePill = $("hint-source-pill");
    sourcePill.classList.remove("hidden");
    sourcePill.textContent = res.source === "gemini" ? "Gemini 2.5 Flash" : "Fallback Coach";
    sourcePill.className = res.source === "gemini" ? "pill pill-accent" : "pill pill-muted";

    if (res.nudge) {
      const box = $("tier-nudge");
      box.className = "tier-box unlocked";
      const body = box.querySelector(".tier-body");
      body.className = "tier-body";
      setSafeLatexText(body, res.nudge);
    }

    if (level >= 2 && res.key_lemma) {
      const box = $("tier-lemma");
      box.className = "tier-box unlocked";
      const body = box.querySelector(".tier-body");
      body.className = "tier-body";
      setSafeLatexText(body, res.key_lemma);
    }

    if (level >= 3 && res.full_walkthrough) {
      const box = $("tier-walkthrough");
      box.className = "tier-box unlocked";
      const body = box.querySelector(".tier-body");
      body.className = "tier-body";
      setSafeLatexText(body, res.full_walkthrough);
    }

    if (res.socratic_question) {
      const sBox = $("tier-socratic");
      sBox.classList.remove("hidden");
      setSafeLatexText($("socratic-body"), res.socratic_question);
    }
  } catch (err) {
    showToast(err.message || "Failed to fetch Socratic hint.", "error");
  } finally {
    loading.classList.add("hidden");
    document.querySelectorAll(".btn-hint").forEach((b) => (b.disabled = false));
  }
}

async function handleGenerateProblem() {
  const btn = $("generate-problem-btn");
  btn.disabled = true;
  btn.textContent = "Generating…";
  try {
    const res = await callCoachApi({
      action: "generate_problem",
      studentProfile: state.profile,
      targetLevel: state.profile?.current_level || 2,
      focusTopic: state.profile?.weakest_topic || "Number Theory",
    });
    if (res.problem) {
      displayProblem(res.problem);
      showToast(
        res.source === "gemini"
          ? "Fresh calibrated IOQM problem generated by Gemini!"
          : "Loaded curated fallback problem (AI offline).",
        "success"
      );
    }
  } catch (err) {
    showToast(err.message || "Could not generate problem.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "✦ Generate Calibrated Problem";
  }
}

async function restoreSession() {
  const savedId = localStorage.getItem(PROFILE_STORAGE_KEY);
  if (!savedId) return;
  try {
    const { data, error } = await state.supabase
      .from("student_profiles")
      .select("*")
      .eq("id", savedId)
      .maybeSingle();
    if (error || !data) return;

    state.profile = data;
    $("student-name").value = data.student_name;
    $("student-age").value = String(data.age);
    $("school-board").value = data.school_board;
    $("student-grade").value = String(data.grade);
    loadCheckpointProgress();
    updateInitialLevelPreview();
    updateHeaderAndStudioStatus();
    await fetchAssessmentHistory();
    if (state.history.length > 0) {
      pickMatchedProblem();
      setStep(3);
    } else {
      prepareAssessment("baseline");
      setStep(2);
    }
  } catch (err) {
    console.warn("Could not restore session:", err);
  }
}

function wireEvents() {
  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (Number(btn.dataset.step) > 1 && !state.profile) {
        showToast("Please complete Student Profile Setup first.", "error");
        return;
      }
      setStep(Number(btn.dataset.step));
    });
  });

  ["student-age", "school-board", "student-grade"].forEach((id) => {
    $(id).addEventListener("change", updateInitialLevelPreview);
    $(id).addEventListener("input", updateInitialLevelPreview);
  });

  $("profile-form").addEventListener("submit", handleProfileSubmit);
  $("new-profile-btn").addEventListener("click", handleSwitchStudent);
  $("retake-assessment-btn").addEventListener("click", () => prepareAssessment());
  $("submit-assessment-btn").addEventListener("click", handleSubmitAssessment);
  $("banner-checkpoint-btn").addEventListener("click", () => {
    prepareAssessment("checkpoint");
    setStep(2);
  });
  $("next-problem-btn").addEventListener("click", pickMatchedProblem);
  $("problem-selector").addEventListener("change", (e) => {
    const found = state.problems.find((p) => p.id === e.target.value);
    if (found) displayProblem(found);
  });
  $("generate-problem-btn").addEventListener("click", handleGenerateProblem);
  $("check-answer-btn").addEventListener("click", handleCheckAnswer);
  document.querySelectorAll(".btn-hint").forEach((btn) => {
    btn.addEventListener("click", () =>
      handleRequestHint(Number(btn.dataset.hintLevel))
    );
  });
}

async function boot() {
  updateInitialLevelPreview();
  wireEvents();
  state.supabase = initSupabase();
  if (!state.supabase) return;

  try {
    await fetchPublishedProblems();
    await restoreSession();
  } catch (err) {
    showToast(err.message || "Failed to connect to Supabase.", "error");
  }
}

document.addEventListener("DOMContentLoaded", boot);
