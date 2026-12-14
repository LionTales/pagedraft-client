# Code Review Report - client test suite: honest results and one string-table spec

## Scope reviewed
- Plans: `../.cursor/plans/_todo/client-test-suite-honest-2026-12-14.plan.md` (workspace, gitignored); kit rule A from `test-suite-cost-2026-12-10.plan.md` `## Kit rule text` (ai-knowledge-kit origin/master).
- Pending files: 21 modified + 1 untracked, all `*.spec.ts`, in `pagedraft-client` only (branch `client-test-suite-honest`, uncommitted, base origin/master ea22ef9). 63 insertions, 424 deletions plus the new 149-line `string-tables.spec.ts`. No production file, no server file.
- Feature purpose: P2, the nine specs Karma flagged with no expectations now carry a counted assertion; P6, the he/en string-table invariants move into one table-driven spec over the 15 exported `*_HE`/`*_EN` pairs, and 42 map-level duplicates are removed under rule A case 3.
- Lenses: loaded `ai-llm` (forced by the overlay row on `**/core/i18n/*-strings*.ts`, `**/shared/product-chat/**`), `crud-billing-concurrency` (matched), `fe-rendered-output` (matched); loaded, not applicable: all three (the diff is spec files only: no prompt, no model path, no persisted write, no rendered change). Skipped: `android-compose`, `be-heuristic-classifier`, `build-release-packaging`, `catalog-config`, `fe-optimistic-async`, `tooling-cli`. Overlay lenses: `pagedraft-client` overlay applied (lens 6 page conventions and lens 4 seed space were the live ones); force row `ai-llm` selected.
- Knowledge: areas `llm, billing, bidi` (kit); repo areas none. Read by INDEX line: the `review` checklist (L-0001, L-0002, L-0006, L-0009, L-0035, L-0036, L-0038, L-0042, L-0044, L-0114, L-0117 to L-0125); opened for evidence: L-0038 (a comment asserting an invariant), L-0006 (revert-verify). Inbox candidates: not scanned by tool; no candidate title names a spec-suite surface this diff touches.
- Verification run by this review: all 22 changed specs, `TOTAL: 747 SUCCESS`, 0 `has no expectations`; full suite `npm run test:ci` once, `TOTAL: 3164 SUCCESS`, 0 `has no expectations` (matches the plan's ledger, 3197 - 42 + 9). `kit-comments.py check --base origin/master`: `0 history, 0 length`. Line endings: index is LF for every changed file, every working file is uniformly LF or uniformly CRLF, and `git diff --ignore-cr-at-eol --stat` equals `git diff --stat`; no BOM on the new file.
- Hebrew-script lines: 0

## Removed-test audit (the focus of this review)

Each of the 42 removed `it`s was read against the shared spec. None loses coverage: every one read an exported map directly (none read through a component accessor), and the shared check is the same predicate or wider on the same table.

| Removed | Same table in `TABLES`? | Shared check vs the removed one | Verdict |
|---|---|---|---|
| key-set parity, 13 tables | yes | both directions, every table | equal or wider |
| no blank value (`trim`) | yes | `trim` everywhere; `character-register` and `first-run-orientation` used `.length > 0` | wider |
| no em-dash | yes | em-dash AND en-dash, every table (old: em-dash only except show-pointer and orientation) | wider |
| placeholder parity (proofread, run, character-register) | yes | same `\{\w+\}` regex, sorted join, every table | wider (now every table) |
| `coverageCounts` witness | yes | same witness, same value | equal |
| Hebrew is Hebrew (chat chrome, dock, feedback, guides, history, proofread `DOCX`, run) | yes | same Latin test after stripping placeholders and the row's allowance, plus "has a Hebrew letter"; now also on `GUIDE_TITLES` and `SHOW_POINTER_STRINGS` | wider |
| floors (feedback > 40, guides > 10, history > 20, orientation > 0) | yes | `minKeys` 41, 11, 21, 1 | equal |
| show-pointer "not the same literal twice" | yes | every table | wider |

The case-3 proof in the plan mutated every table at once in one temporary spec rather than once per removed test; because each shared invariant is a single predicate (the blank check fires only on a blank, and so on) and each named all 15 tables, the combined run does prove each removal. Rule A also asks the pull request to list each removed test with its case; that list lives only in the gitignored plan (see Plan deviations).

## P0 - Bugs that ship broken behavior

None.

## P1 - Code-quality issues

None.

## P2 - Design / structural concerns

1. **The plural sweep cannot fail for the "N minutes and 1 second" bucket** ([run-strings.spec.ts:129](../../src/app/core/i18n/run-strings.spec.ts#L129), regex at [:135](../../src/app/core/i18n/run-strings.spec.ts#L135))
   OBSERVED (mutation run by this review): with the `rem === 1` branch at [run-strings.ts:282](../../src/app/core/i18n/run-strings.ts#L282) deleted, 121 s renders the plural seconds noun after a bare `1` (the `durationMinutesSeconds` template with `{seconds}` = 1), and `run-strings.spec.ts` stays `TOTAL: 29 SUCCESS`. The sweep anchors its pattern at the start of the label (`^1 `), so it sees a bare `1` only as the minutes part; the title promises "no bucket renders a plural noun immediately after a bare 1". No other spec pins the `durationMinutesSecond` bucket (grep of every spec for the key, `2m 1s` and the singular-second conjunction form: none). The P2 rewrite made the assertion counted but kept the anchor, so the counted assertion is still blind to one of the four singular buckets it names. The gap predates this change; the change is the moment the assertion was claimed honest.

2. **Eight production docblocks still name the old spec as the pin of the moved invariants** ([chat-strings.ts:12](../../src/app/core/i18n/chat-strings.ts#L12), [dock-strings.ts:21](../../src/app/core/i18n/dock-strings.ts#L21), [feedback-strings.ts:18](../../src/app/core/i18n/feedback-strings.ts#L18), [guides-strings.ts:18](../../src/app/core/i18n/guides-strings.ts#L18), [history-strings.ts:26](../../src/app/core/i18n/history-strings.ts#L26), [proofread-strings.ts:11](../../src/app/core/i18n/proofread-strings.ts#L11), [run-strings.ts:33](../../src/app/core/i18n/run-strings.ts#L33), [show-pointer-strings.ts:36](../../src/app/core/i18n/show-pointer-strings.ts#L36))
   Each says the no-em-dash rule (and, in `proofread-strings.ts`, parity, no blank, placeholder parity and Hebrew-is-Hebrew) is "pinned by `<x>-strings.spec.ts`". After this change that file holds none of those checks; `string-tables.spec.ts` does. The code-comments rule says a change deletes or corrects the comments it makes false, and the plan swept only spec comments (its "spec files only" constraint). The two that stay true and need no edit: [guides-strings.ts:30](../../src/app/core/i18n/guides-strings.ts#L30) (the private stage-label map is still checked only through `stageLabel` in `guides-strings.spec.ts`) and [analysis-run-dialog.component.ts:35](../../src/app/shared/analysis-run-dialog/analysis-run-dialog.component.ts#L35) / [activity-center.component.ts:27](../../src/app/shared/activity-center/activity-center.component.ts#L27) (they name no file). Several of the stale lines sit next to, or on, a `DRAFT` marker line, which must stay as it is.

3. **`ANALYSIS_TYPE_LABELS` is an exported he/en string table with no row** ([analysis.ts:109](../../src/app/core/models/analysis.ts#L109), [string-tables.spec.ts:42](../../src/app/core/i18n/string-tables.spec.ts#L42))
   It is `{ he: Record<string, string>; en: Record<string, string> }`, the same two-map shape every row takes, just not named `*_HE`/`*_EN`, so the plan's grep (`export const [A-Z_]*_(HE|EN)`) missed it. Its own spec ([analysis-labels.spec.ts:159](../../src/app/core/models/analysis-labels.spec.ts#L159)) checks key parity and non-empty values only; no spec checks it for an em-dash, Latin in Hebrew, Hebrew in English or an identical he/en value, and its labels are spliced into run titles and history rows. The answer to "does the table list every exported he/en string table": every `*_HE`/`*_EN` pair, yes (15 of 15, confirmed by grep; the two module-private pairs in `guides-strings.ts` and `import-page.component.ts` are read through accessors and correctly stay out); every he/en table, no. The per-key `Bi` tables (`stage-spine.copy.ts`, `export-kinds.ts`, `unreliable-export.ts`, `job-registry.model.ts` `DEFAULT_TITLES`) are a different shape and are recorded under Deferred.

4. **A table added later is missed silently** ([string-tables.spec.ts:4](../../src/app/core/i18n/string-tables.spec.ts#L4), [:42](../../src/app/core/i18n/string-tables.spec.ts#L42))
   `TABLES` is a hand-kept list and the header's "A new exported he/en table gets a row here" is a convention no test enforces. Before this change a new strings file was written by copying a sibling spec's parity block, so the checks travelled with the copy; now the sibling specs hold no such block, and a new `*_HE`/`*_EN` export with no row gets no em-dash, parity or blank check at all and nothing goes red. INFERRED from the code (there is no enumeration of exports anywhere in the spec).

## P3 - Nit / polish

5. **`chat-strings.spec.ts` keeps its old header** ([chat-strings.spec.ts:1](../../src/app/core/i18n/chat-strings.spec.ts#L1))
   It still opens "chat-strings invariants ... Map-level assertions" with a todo id, and has no pointer to `string-tables.spec.ts`, while the seven sibling i18n specs were rewritten to say where the invariants went. Its describe was renamed to "the vocabulary", so the file now holds vocabulary, accessor and guide-title checks, not the map invariants.

6. **The `GUIDE_TITLES` exemption's reason is gone** ([string-tables.spec.ts:38](../../src/app/core/i18n/string-tables.spec.ts#L38), [:44](../../src/app/core/i18n/string-tables.spec.ts#L44))
   The removed chat test exempted `GUIDE_TITLES_HE` from the Latin check because a guide title quotes the guide's own H1 verbatim. The shared spec now applies the check with a `/PageDraft/g` allowance. A future guide H1 holding any other Latin (a file format, a product) fails the shared spec and pushes the author to paraphrase the title, which the removed comment said must not happen. Today the row passes; the rule that justified the row's shape is no longer written anywhere.

7. **The header misstates the offender format** ([string-tables.spec.ts:5](../../src/app/core/i18n/string-tables.spec.ts#L5))
   It says each check collects `TABLE.key`; the value checks collect `TABLE.lang.key`, the key-set check `TABLE: key has no English value`, and only the same-text check `TABLE.key`.

8. **The dash check's context names only the em-dash** ([string-tables.spec.ts:113](../../src/app/core/i18n/string-tables.spec.ts#L113))
   The predicate forbids the en-dash too, so a failure on an en-dash reports a reason that does not match it.

9. **`latinAllowed`'s doc names a title as the only product-name use** ([string-tables.spec.ts:38](../../src/app/core/i18n/string-tables.spec.ts#L38))
   `SHOW_POINTER_STRINGS`'s allowance covers an aria label ([show-pointer-strings.ts:70](../../src/app/core/i18n/show-pointer-strings.ts#L70)), not a title.

10. **The sweep's comment contradicts the code it describes** ([run-strings.spec.ts:130](../../src/app/core/i18n/run-strings.spec.ts#L130))
    "a Hebrew label that starts with a bare `1 ` must go on with a singular key": a singular key renders no digit at all, so a label that starts with `1 ` is already the defect. Fixed with finding 1.

## Cross-stack contract check

| Aspect | Backend | Frontend | OK? |
|---|---|---|---|
| API contract | untouched | spec files only; the P2 matchers name the same URLs the production services call (`/api/conversations`, `/api/feedback/availability`, `/api/product-chat`, `/api/books/{id}/summary`), each shown red by the plan's production break | ✓ |

## Shared-set enrollment

| New member | Set it joined | Passes over that set | Enrolled? |
|---|---|---|---|
| 15 rows in `TABLES` | exported he/en string tables in `src/app` | the nine shared invariants | ⚠ `ANALYSIS_TYPE_LABELS` has no row (finding 3); no pass enrols a future table (finding 4) |
| `string-tables.spec.ts` | Karma's spec set (`**/*.spec.ts`) | CI `Frontend tests` (`ng test`), `npm run test:ci` | ✓ picked up by glob, 9 specs counted in the full run |
| eight `http.match(...).length` assertions | the `afterEach(() => http.verify())` fence in the same file | `verify()` sees only unmatched requests; `match` removes what it counts | ✓ each count asserts the request it removes, so nothing escapes the fence; the wider availability matcher (`url !== '/api/feedback/availability'`) widens coverage |
| run-strings `offenders` array | the four singular duration buckets | the 0-150 s sweep | ⚠ blind to `durationMinutesSecond` (finding 1) |
| moved invariants | production docblocks that name their pin | comment truth | ⚠ eight stale pointers (finding 2) |

## CI-only exposure

| New test class or committed CI input | What differs on the CI host | Driven through it locally? | Verdict |
|---|---|---|---|
| `string-tables.spec.ts` | nothing: pure data checks, no font, locale, clock or render | `npm run test:ci`, `TOTAL: 3164 SUCCESS` | ✓ |

## Plan deviations / outstanding manual work
- Rule A says the pull request lists each removed test with its case. The `## Removed tests` table exists only in the gitignored workspace plan; feature-ship must copy it into the PR body.
- The plan's "git diff names spec files only" constraint is why the production docblocks of finding 2 were left stale; fixing them adds production `.ts` comment edits to this branch (no behaviour change).
- The plan's "15 exported he/en tables" scoped "he/en table" to `*_HE`/`*_EN` names; `ANALYSIS_TYPE_LABELS` (finding 3) fell outside that grep.
- No browser render check: spec-only change, no user-visible output (Phase 4f n/a).

## Recommended fix order
**Must-fix (P0):** none.
**Should-fix (P1):** none.
**Worth scheduling (P2):** 1 (unanchor the plural sweep and pin the bucket), 2 (re-point the eight docblocks), 3 (add the `ANALYSIS_TYPE_LABELS` row), 4 (a completeness guard on `TABLES`).
**Nit (P3):** 5 to 10.
