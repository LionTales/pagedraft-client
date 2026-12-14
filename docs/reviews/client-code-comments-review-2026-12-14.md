# Code Review Report - client code-comments sweep

## Scope reviewed
- Plans: workspace `.cursor/plans/_archive/client-code-comments-2026-12-13.plan.md` (kit plan `code-comments-2026-12-10`, todo c05) and its `.findings.md`.
- Pending files: 58 modified, 0 untracked, 0 commits ahead of `origin/master` 5613b9a; pagedraft-client only.
- Feature purpose: bring the 54 most comment-heavy files (plus 4 pointer fixes) to `.claude/rules/code-comments.md`: comments state the rule, not the history. Comments only.
- Lenses: matched by path, loaded, not applicable (no code line changed): `ai-llm` (forced by the overlay), `crud-billing-concurrency`, `fe-optimistic-async`, `fe-rendered-output`. Skipped: `android-compose`, `be-heuristic-classifier`, `build-release-packaging`, `catalog-config`, `tooling-cli`. Overlay lenses applied: pagedraft-client (items 1-9 have no surface in a comment-only diff).
- Knowledge: areas llm, billing, frontend-async, bidi; notes applied: L-0038 (a comment asserting an invariant is a defect marker), L-0141 (unchecked claims), L-0001 (rendered-output proof, here the build bytes).
- Hebrew-script lines: 0.

### How the diff was proved
- `kit-comments verify --base origin/master`: 56 comment-only, 0 code-changed; the 2 `.html` files compared with comments stripped: 0 differing lines.
- `kit-comments check --base origin/master`: 0 history, 0 length.
- Native-review markers, `origin/master` vs working tree: `DRAFT he - needs native review` 132/132, `DRAFT he` 153/153, `DRAFT Hebrew` 28/28, `DRAFT (Hebrew)` 5/5. The only 2 diff lines holding `DRAFT` are not markers (a history sentence in an issue-panel spec header; the word "draft" meaning an unsaved note in feedback-widget).
- `npm run test:ci`: 3197 of 3197 passed.
- Optimized development build: byte-identical to master except one inert Sass `@charset` line (see the sweep plan's Findings).
- Encoding: no BOM added, no mojibake; the index stays LF for all 58 files.
- Independent sample read: two reviewers with no prior context read every added comment in 12 files (6 production, 6 spec; 167 production blocks, 257 spec runs) against the code they name.

## P0 - Bugs that ship broken behavior
None. No code line changed.

## P1 - Code-quality issues
None.

## P2 - Design / structural concerns
1. **Seven false claims survived the full second read** (found by the sample; all fixed in this review, comments only):
   - [job-registry.service.ts:293](../../src/app/core/services/job-registry.service.ts#L293) and [book-dashboard.component.ts:1383](../../src/app/features/book-dashboard/book-dashboard.component.ts#L1383): said the editor's "review running" affordance reads `anyRunningForBook$`; nothing in production calls it.
   - [book-summary-status-row.component.ts:456](../../src/app/features/book-dashboard/book-summary-status-row.component.ts#L456): said the latch is lowered here only for `skipped`; the subscriber lowers it on every outcome.
   - [book-summary-status-row.component.ts:697](../../src/app/features/book-dashboard/book-summary-status-row.component.ts#L697): "both counts get a singular form"; English minutes are always "min".
   - [product-chat.component.ts:1043](../../src/app/shared/product-chat/product-chat.component.ts#L1043): "deferred a frame"; it is a `setTimeout(0)`.
   - [tier-toggle.component.spec.ts:227](../../src/app/shared/tier-toggle/tier-toggle.component.spec.ts#L227): "the two the picker can reach"; Custom is not startable.
   - [stage-spine.model.spec.ts:567](../../src/app/shared/stage-spine/stage-spine.model.spec.ts#L567): "the other fixtures never do"; five other seeds do.
   - [analysis-run-dialog.component.spec.ts:1065](../../src/app/shared/analysis-run-dialog/analysis-run-dialog.component.spec.ts#L1065): read as if Escape minimizes the card; the test asserts it stays open.

   The sample's rate (7 in about 424 blocks) suggests about 1-2% of the sweep's rewritten blocks still carry a wrong claim; the full second read did not reach zero.

## P3 - Nit / polish
1. **Over-budget comment blocks** (shrunk by the sweep, still over the rule's budget; `check` does not flag them because they did not grow). Trimmed in this PR after CodeRabbit's first review raised the same class; the trimming passes corrected 5 more false claims on the way:
   - product-chat.component.ts: class header 72-93 (20 lines); `startNewConversation` 633-643, `chooseChapter` 769-780, `historyForServer` 981-991.
   - issue-panel.component.ts: `canDetect` 358-371 (one line about 170 chars), `emptyStateLine` 522-537, `isExpectedAbsence` 492-502.
   - stage-spine.model.ts: `deriveExport` 576-600, `buildInputsFor` 280-301, `deriveReview` 457-477, `deriveImport` 349-366.
   - job-registry.service.ts: inline 124-128 and 161-165, `jobById$` 308-318. book-summary-status-row.component.ts: `bookSummaryConsentEstimate` 696-706.
   - book-dashboard.component.spec.ts 2054-2073 and 2230-2248; tier-toggle.component.spec.ts header 1-18 and 1022-1032; analysis-run-dialog.component.spec.ts header 1-24; three-surface-parity.spec.ts 339-358 and 96-106; export-page.component.spec.ts 729-741.
2. **History ids left on frozen marker lines**: book-summary-status-row.component.ts 656, 663, 665 carry `Q4-A`, `final-r02`, `c04` on lines that also hold `DRAFT Hebrew`; the marker freeze keeps them. Owner decision, listed in the follow-up plan's Deferred.
3. Fixed in this review: a repeated clause in [analysis-run-dialog.component.spec.ts:1968](../../src/app/shared/analysis-run-dialog/analysis-run-dialog.component.spec.ts#L1968) and a section banner ("Scope label.") that repeated its describe.
4. Some rewrapped lines run to 140-170 characters (tier-toggle spec 157, 228; stage-spine.model.spec 334; analysis-run-dialog spec 114, 2053).

## Code defects found by the readers (out of scope here: comments only)
Planned in the workspace plan `.cursor/plans/_todo/client-code-problems-from-comment-sweep-2026-12-14.plan.md` (17 todos):
- the production `ng build` fails on master (product-chat scss 136 bytes over the error budget) and CI runs only `ng test`;
- editor-page: `addChapter` skips the spine rebuild; `onSplitScenes` leaves a deleted scene selected; `chapterDeleted$` is never subscribed; the leave guard proceeds after a failed save; a throw from `open(sfdt)` leaves the excerpt phrase armed;
- export page spine hardcodes `running: false`; style-baseline row ignores the first `focusToken`;
- `anyRunningForBook$` is dead in production; the run dialog's state (a) hint may under-promise;
- two absence checks and two tab-trap checks that cannot fail the way their titles say; `resolveCardLang` and chat `setTimeout(0)` deferrals to confirm.

## Cross-stack contract check
| Aspect | Backend | Frontend | OK? |
|---|---|---|---|
| Any endpoint, DTO, enum or SignalR event | unchanged | unchanged (comments only) | ✓ |

## Shared-set enrollment
| New member | Set it joined | Passes over that set | Enrolled? |
|---|---|---|---|
| none: no field, row, branch, emit site or call site was added | - | - | ✓ |

## CI-only exposure
Not required: no render-asserting test and no CI-only input added.

## Plan deviations / outstanding manual work
- The comments inside inline `template:` / `styles:` literals were left (code to `verify`); owner decision.
- Frozen `DRAFT` lines that are now false were left (marker rule); owner decision.
- The 7 false claims above were fixed by the reviewing session directly, not by a dispatched fixes plan: each was a one-sentence comment edit with no design question.

## Recommended fix order
**Must-fix (P0):** none.
**Should-fix (P1):** none.
**Worth scheduling (P2):** done in this review.
**Nit (P3):** over-budget blocks trimmed in this PR; marker-line ids wait on the owner.

## CodeRabbit round 1
27 review-body items: 12 false or overstated claims fixed (run-error origin predicates, the language getter's consumers, the job registry's terminal suppression while retained, linguistic parse source, focus-settle ceiling, status-read failure, the throw that leaves the excerpt phrase armed, the feedback widget's `pending` rule, the dock icon's hit-test purpose, row folding for a live child, start-new conversation loss); 4 history items fixed; 10 length items trimmed; 3 declined: the `DRAFT` lines in `stage-spine.copy.ts` and `export-kinds.ts` (frozen marker lines) and the issue-panel spec's known-gap labels (they tell a fixer which matrix rows must flip).
