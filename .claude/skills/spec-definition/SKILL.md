---
name: spec-definition
description: Stablishes a replicable flow and structure to define specs.
---
# Spec Definition
When you define a new spec:
1. Create the spec document under `./docs/specs/XXX/spec.md`. Initial status is `Draft`
2. Make at most 5 questions to clarify the requirements. Do not leave open questions,
   unless they have to be solved during the development. Use these questions to define
   possible sections that can be added, that are not declared below.
3. Generate a table with Author, Spec ID, Status, Branch, and a Last Updated fields.
4. Add a summary for the spec. Only 3-4 lines explaining the main purpose of the spec.
5. Add a section explaining the implementation details (rules, technologies, UI behavior,
   data layer, security). Be descriptive, and justify the decisions. These sections are
   not mandatory. Decide what sections to use. Feel free to add diagrams, tables, and any other
   tool to help explaining the decisions.
6. Add a section for acceptance criteria. Add a code for each criterion (AC-XX). These must be
   able to be evaluated manually.
7. Add an out-of-scope section. If the scope changes (by a clarification), modify this section.
8. Do not add sections without asking. Ask for approval after the document is generated, the
   status should be `Ready for development`.

When you define a new plan and checklist:
1. Files must live under `./docs/specs/XXX/`, and they must be named `plan.md` and
   `checklist.md`.
2. Add a context section: explain what's going to be added. Be concise.
3. Divide the work in phases. Add a "Phase 0: Prerrequisites" if there's work needed to be done
   before starting the spec.
4. Add as much Phases as we need. Divide them thinking on pieces that make sense by
   themselves (it means, growing the product gradually).
5. Always add a Documentation phase (to edit README.md, the spec, or plan), a
   Quality Gates phase, and a Manual Acceptance phase. Documentation and Quality Gates can be
   performed all steps at time. Manual Acceptance should not be executed by any agent.
6. When the checklist is started, the status of the spec have to be updated to `In progress`.
   When the last item on the checklist is marked as done, and all the changes are commited,
   mark the spec as `Done`.

When you define a clarification:
1. Files must live under `./docs/specs/XXX/`, and they must be named `clarification_XX.md`.
2. Add a table to reference spec, plan and checklist. Add a status column. When created, status
   must be `draft`.
3. Add a changes list. This list should be translatable into checklist Items. You can divide
   the process in phases too.
4. Ask for approval after the document is drafted. When the document is approved, change the
   status to `In progress`, and update the checklist, adding the new Phases, and reference
   the clarification.
