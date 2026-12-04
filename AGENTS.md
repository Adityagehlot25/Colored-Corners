# AGENTS.md — Coloured Corners Engineering Guide

This repository uses a persistent knowledge base under `docs/`. All AI coding, planning, and review agents working in this repository **must** follow these instructions.

---

## 1. Pre-Implementation Reading

Before planning or implementing any substantial change:
1. Read `docs/PROJECT_CONTEXT.md` and `docs/CURRENT_STATE.md` to understand the domain, active branch state, and known issues.
2. Read `docs/ARCHITECTURE.md` and `docs/DECISIONS.md` to understand backend/frontend boundaries, database models, security invariants, and prior architectural decisions.
3. Read `docs/DESIGN_GUIDELINES.md` before creating or modifying any frontend UI.
4. Always verify details against the actual source files you plan to touch (`backend/src/...`, `frontend/src/...`) — **never** edit the stale root `/src/` directory.

---

## 2. Architecture & Code Conventions

- **Backend (`backend/`):**
  - CommonJS Express 5 API on port `8080` with Sequelize ORM + PostgreSQL (`UUID` primary keys, `DECIMAL(10, 2)` for money).
  - Follow the existing `routes/` → `controllers/` → `services/` + `models/` separation.
  - Enforce authentication via `protect`, RBAC via `authorizeRoles(...)`, and internal seller privileges via `requireInternalSeller` from `backend/src/middlewares/authMiddleware.js`.
  - Use explicit Sequelize transactions (`sequelize.transaction()` with `commit()`/`rollback()`) and `LOCK.UPDATE` for inventory, variant, deletion, and rating mutations, and preserve the `Order` status FSM in `backend/src/controllers/orderController.js`.
  - Schema changes must use additive versioned migrations under `backend/src/migrations/steps/` rather than `sequelize.sync({ alter: true })` or `force: true`.
- **Frontend (`frontend/`):**
  - React 19 + Vite 8 + Tailwind CSS v4 (`@theme` in `frontend/src/index.css`).
  - Use the Warm Boutique Cream (`#FFF9EE`, `#5C5140`, `#3A332B`, `#DBD0BC`) design system; do not replicate legacy `#0A0A0A` dark styles or `sharedStyles.js`.
  - Follow the approved **functional-first, designer-led visual refinement policy (`ADR-025`)**: during functional milestones, prioritize correctness, security, maintainability, and usability with responsive, brand-consistent rough UIs decoupled from business logic; defer pixel-perfect visual polish to Phase 6.
  - Use `CartContext` (`frontend/src/context/CartContext.jsx`) for basket state and `import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080'` for API base URLs.
- **Scope Discipline:**
  - Do **not** modify unrelated files, refactor working modules outside your task scope, or expose `.env` secrets/tokens.
- **Backlog Discipline (`docs/BACKLOG.md`):**
  - Consult `docs/BACKLOG.md` when its concerns intersect with your active task.
  - Preserve project-owner priorities: do **not** implement `Deferred` backlog items unless explicitly requested.
  - Raise `P0` release blockers when they directly affect the active task or release readiness, without making unapproved fixes.

---

## 3. Regression Prevention and Preservation of Approved Functionality

1. Before changing existing code, inspect the current implementation, dependencies, relevant consumers and approved design.
2. Preserve existing working functionality and visual behavior unless the task explicitly requests changes to them.
3. Prefer narrowly scoped changes over global changes and unrelated refactoring.
4. Before modifying shared components or global styles, identify their affected consumers.
5. Capture appropriate behavioral or visual baselines before significant changes.
6. Verify the requested change and relevant existing functionality after implementation.
7. For UI changes, verify representative responsive viewport widths.
8. Compare build and lint results against the pre-existing baseline where practical.
9. Report newly introduced regressions separately from pre-existing issues.
10. Never claim unexecuted verification.
11. If preserving an existing feature conflicts with a new requirement, communicate the conflict rather than silently removing or changing that feature.
12. All future security-sensitive and database-sensitive changes **must** include repeatable automated verification (using an isolated PostgreSQL test database for DB/constraint/transaction changes) and relevant authorization regression tests.

---

## 4. Documentation Maintenance

After any meaningful implementation, bug fix, or architectural change:
1. Update `docs/CURRENT_STATE.md` (feature status, resolved/new issues, build/lint/test status, git state if relevant).
2. Update `docs/ARCHITECTURE.md` if routes, models, associations, or data flows changed.
3. Record significant architectural or technical decisions and their rationale in `docs/DECISIONS.md` (as a new `ADR-NNN` entry).
4. Update `docs/DESIGN_GUIDELINES.md`, `docs/ROADMAP.md`, or affected `docs/BACKLOG.md` entries if design tokens, gaps, or backlog verification statuses changed.

---

## 5. Required Completion Report

Every agent completing an implementation task must report:
1. **Changed Files:** Exact paths of all created, modified, or deleted files.
2. **Completed Functionality:** What was implemented and how it integrates with existing code (referencing any resolved `CC-NNN` backlog IDs).
3. **Verification Results:** Exact commands run (e.g., `cd frontend && npm run build`, `cd frontend && npm run lint`, API/manual checks) and their observed outcomes.
4. **Remaining Issues:** Any known bugs, lint warnings/errors, or follow-up work.
5. **Deviations:** Any differences from the original requirement and why they were necessary.
