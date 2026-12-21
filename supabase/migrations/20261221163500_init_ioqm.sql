-- Adaptive IOQM Coach schema and curated seed data

create extension if not exists pgcrypto;

create table if not exists public.student_profiles (
  id uuid primary key default gen_random_uuid(),
  student_name text not null,
  age int not null,
  school_board text not null check (school_board in ('CBSE', 'ICSE', 'IB', 'IGCSE', 'State Board')),
  grade int not null check (grade between 6 and 12),
  current_level int not null default 1 check (current_level between 1 and 5),
  weakest_topic text default 'Number Theory',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

alter table public.student_profiles enable row level security;

drop policy if exists "student_profiles_public_select" on public.student_profiles;
create policy "student_profiles_public_select"
  on public.student_profiles for select
  using (true);

drop policy if exists "student_profiles_public_insert" on public.student_profiles;
create policy "student_profiles_public_insert"
  on public.student_profiles for insert
  with check (true);

drop policy if exists "student_profiles_public_update" on public.student_profiles;
create policy "student_profiles_public_update"
  on public.student_profiles for update
  using (true)
  with check (true);

create table if not exists public.practice_problems (
  id uuid primary key default gen_random_uuid(),
  topic text not null check (topic in ('Algebra', 'Number Theory', 'Combinatorics')),
  difficulty_level int not null check (difficulty_level between 1 and 5),
  recommended_grade_min int not null default 6,
  title text not null,
  statement_latex text not null,
  correct_answer int not null check (correct_answer between 0 and 99),
  is_published boolean not null default true,
  created_at timestamptz default now()
);

alter table public.practice_problems enable row level security;

drop policy if exists "practice_problems_public_select_published" on public.practice_problems;
create policy "practice_problems_public_select_published"
  on public.practice_problems for select
  using (is_published = true);

create table if not exists public.assessment_history (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references public.student_profiles(id) on delete cascade,
  assessment_type text not null check (assessment_type in ('baseline', 'checkpoint')),
  score_pct int not null,
  previous_level int not null,
  new_level int not null,
  recommended_focus text not null,
  created_at timestamptz default now()
);

alter table public.assessment_history enable row level security;

drop policy if exists "assessment_history_public_select" on public.assessment_history;
create policy "assessment_history_public_select"
  on public.assessment_history for select
  using (true);

drop policy if exists "assessment_history_public_insert" on public.assessment_history;
create policy "assessment_history_public_insert"
  on public.assessment_history for insert
  with check (true);

-- Seed 9 published IOQM-style 2-digit integer (00–99) problems across Levels 1–4
-- plus 1 unpublished draft row (is_published = false).
insert into public.practice_problems (
  topic,
  difficulty_level,
  recommended_grade_min,
  title,
  statement_latex,
  correct_answer,
  is_published
)
values
  -- Algebra (Levels 1, 2, 4)
  (
    'Algebra',
    1,
    6,
    'Linear System Sum',
    'Let $x$ and $y$ be real numbers satisfying $3x + 2y = 58$ and $2x + 3y = 52$. What is the value of $x + y$?',
    22,
    true
  ),
  (
    'Algebra',
    2,
    7,
    'Quadratic Vieta Value',
    'If $r$ and $s$ are the roots of the quadratic equation $x^2 - 9x + 14 = 0$, compute the value of $r^2 + s^2$.',
    53,
    true
  ),
  (
    'Algebra',
    4,
    9,
    'Symmetric Reciprocal Cubes',
    'Let $a$ be a positive real number such that $a + \frac{1}{a} = 4$. Find the value of $a^3 + \frac{1}{a^3}$.',
    52,
    true
  ),
  -- Number Theory (Levels 1, 2, 3)
  (
    'Number Theory',
    1,
    6,
    'Trailing Zeroes of a Factorial',
    'How many trailing zeroes appear at the end of the decimal representation of $100!$?',
    24,
    true
  ),
  (
    'Number Theory',
    2,
    7,
    'Positive Divisors of 720',
    'Find the total number of positive integer divisors of $720$.',
    30,
    true
  ),
  (
    'Number Theory',
    3,
    8,
    'Last Two Digits of a Power',
    'What is the remainder when $2^{100}$ is divided by $100$?',
    76,
    true
  ),
  -- Combinatorics (Levels 1, 3, 4)
  (
    'Combinatorics',
    1,
    6,
    'Diagonals of a Decagon',
    'How many diagonals does a convex $10$-sided polygon (decagon) have?',
    35,
    true
  ),
  (
    'Combinatorics',
    3,
    8,
    'Grid Shortest Paths',
    'An ant starts at $(0, 0)$ and takes steps of either $(+1, 0)$ or $(0, +1)$ to reach $(5, 3)$. How many distinct shortest paths are possible?',
    56,
    true
  ),
  (
    'Combinatorics',
    4,
    9,
    'Stars and Bars Distribution',
    'In how many ways can $10$ identical IOQM badges be distributed among $4$ students such that each student receives at least $1$ badge?',
    84,
    true
  ),
  -- Unpublished draft row (hidden by RLS for public SELECT)
  (
    'Number Theory',
    5,
    10,
    'DRAFT: Unpublished Totient Check',
    'Compute $\varphi(100) + 17$. (Internal draft row — must not appear to students.)',
    57,
    false
  );
