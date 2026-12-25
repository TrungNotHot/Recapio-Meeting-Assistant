---
name: kb-health
description: Audits the vault (broken links, orphans, stale or conflicting notes, metadata gaps, code-doc drift) and records findings in the wiki TODO list and the log. Use for maintenance, not for answering questions.
---

# /kb-health Skill

Runs linting checks across the knowledge vault and codebase, identifies gaps, inconsistencies, and creates actionable TODO notes.

## Purpose
Maintains high integrity and low chaos across living documentation. Ensures source code across primary codebase directories (e.g. `src/`, `app/`, `lib/`, `dags/`) never drifts out of sync with documentation in `docs/wiki/`.

> Follow vault integrity rules, directory conventions, and auditing standards defined in `.claude/references/wiki-guidelines.md`.

## Workflow Steps:

1. **Layer 1 — Script Scan (deterministic)**:
   - Run the bundled standalone health check script via terminal:
     ```bash
     python3 .claude/scripts/check_health.py docs
     ```
     *(Add `--json` for machine-readable output).*
   - **Evaluate Output**:
     - Check reported broken `[[...]]` links.
     - Review "links resolving only to `docs/raw/`": a `[[link]]` whose only match is a raw source usually means the same-named wiki note was deleted or renamed (a raw/ copy would otherwise mask it). Intentional links to raw specs are fine.
     - Check orphan notes in `docs/wiki/` (0 inbound links).
     - Check notes flagged with `contested: true` or `confidence: low`, and `confidence: high` notes with fewer than 2 `sources:` (rule in `docs/SCHEMA.md`: never `high` without 2+ sources).
     - **Code drift candidates** (optional, only when `graphify-out/graph.json` exists; otherwise the script prints "skipped"): AST classes with no page in `docs/wiki/entities/local/`, hubs first. Each is a candidate, not a verdict: confirm in Layer 2.
     - **Index completeness**: "Not in index.md" lists wiki pages missing from `docs/index.md`.
     - **Frontmatter and taxonomy**: "Missing frontmatter fields" (required: `title, created, updated, type, tags`) and "Tags outside SCHEMA.md taxonomy".
     - **Source drift**: "Source drift" lists `docs/raw/` files whose body no longer matches the stored `sha256` (raw/ is immutable) (text sources only; binary conversions with `original_type:` are skipped, their `sha256` is the hash of the original binary).
     - Check "Outdated vs cited source" (page `updated` is >90 days older than a raw source it cites: likely stale) and "Aging candidates" (>90 days since update). Age alone is not staleness: report an aging note as stale only if a newer source or note on the same entities exists. Check oversized pages (above the `docs/SCHEMA.md` split threshold, `docs/wiki/` notes only; `docs/raw/` and `docs/reports/` are not split).
   - The script is fast but blind to semantic issues — it NEVER replaces Layer 2 below.
   - **Clipper author-link policy**: Obsidian Web Clipper writes `author: "[[name]]"` wikilinks in `docs/raw/` frontmatter. These are never real links — normalize to plain text (`author: "name"`) on sight without asking. The script already excludes frontmatter from link scanning, so this is a silent normalization, not a broken-link fix.

2. **Layer 2 — Agent Sweep (mandatory, covers what the script cannot: semantic checks)**:
   - **Contradiction review** (needs reading, script regex cannot do this): the candidates come from the script, deterministically, so no area is silently skipped: its "Contradiction-review clusters" (specific tags with 2-8 notes) and "Contradiction-review pairs" (linked notes sharing 2+ topic tags, document-type tags excluded). **Incremental by default**: review only the clusters and pairs that include a note created or updated (`updated:` in frontmatter) after the date of the previous `Health` entry in `docs/log.md`; do a **full sweep** when the user asks for it or when there is no previous `Health` entry. For each reviewed candidate (use `python3 .claude/scripts/outline.py docs --seeds <notes> --hops 1` for a quick look at titles and headings when a cluster is large) judge only whether the claims genuinely conflict, per the `docs/SCHEMA.md` contradiction policy. Do not replace the script's candidate list with your own picks; apart from the incremental rule, if you skip any candidate, state which and why in `docs/log.md`.
   - **Code vs doc drift**: compare active codebase components, modules, services, or data contracts (e.g. `src/`, `app/`, `lib/`, `dags/`) against `docs/wiki/entities/`; flag modules with no matching entity page. When the script listed "Code drift candidates", start from that list: skip classes that are trivial or internal (helpers, DTOs, tests) and keep the components that carry real behavior; do not create the pages, only log them. Without a graph, do this comparison by reading the code directories, and suggest `graphify extract <src> --code-only --out .` once.
   - **Gaps & suggestions** (optional, brief): concepts or terms mentioned in several notes that have no page of their own, and topics where a new source or a web search would fill a gap. List them as suggestions in `TODO.md`; do not create pages or search the web on your own.
   - **Log rotation**: if `docs/log.md` exceeds 500 entries, rotate to `docs/log-YYYY.md` and start fresh.
   - If any check is skipped, state which one and why in `docs/log.md` — silent skipping is not allowed.

3. **Generate or Update `docs/wiki/TODO.md`**:
   - Synthesize findings from BOTH layers into an actionable checklist grouped by severity:
     ```markdown
     # Knowledge Base Health TODOs
     Last checked: YYYY-MM-DD

     ## 🔴 High Severity: Broken Links & Critical Code Drift
     - [ ] Note `path/to/note.md` links to non-existent `[[MissingNote]]`
     - [ ] Module/Service `module_name` in codebase has no corresponding entity note in `docs/wiki/entities/` (include the confirmed "Code drift candidates" from Graphify here)

     ## 🟡 Medium Severity: Contested Pages & Stale Notes
     - [ ] Note `[[NoteName]]` is marked `contested: true` with conflicting claims
     - [ ] Note `[[OldNote]]` is older than a newer source on the same entities (update it, or archive it per the `docs/SCHEMA.md` Archiving Workflow if superseded)

     ## 🟢 Low Severity: Orphan Pages & Taxonomy Cleanup
     - [ ] Note `[[OrphanNote]]` has 0 inbound links; link it from `docs/index.md` or a concept note

     ## 💡 Suggestions (optional)
     - Concept `X` is mentioned in several notes but has no page of its own
     ```

4. **Log the Health Check**:
   - Append to `docs/log.md`:
     ```markdown
     ## [YYYY-MM-DD] Health | Vault Health Check
     - Layer 1 (script): <N broken links, M orphans, ...; K code drift candidates, or "graph not built">.
     - Layer 2 (agent): <index/frontmatter/drift/contradiction findings or "skipped: <check> because <reason>">.
     - Actionable items logged to `docs/wiki/TODO.md`.
     ```
