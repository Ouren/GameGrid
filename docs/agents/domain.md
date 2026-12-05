# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/agents/concepts.md`**: GameGrid's existing data model and domain concepts in agent terms (Payload collections, indexer/sync entities vs. user-authored records, and root-relative path rules).
- **`docs/decisions.md`** and **`docs/adr/`**: read GameGrid's dated decisions log (`docs/decisions.md`) alongside any ADRs under `docs/adr/` that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.

If `GLOSSARY.md`, `GLOSSARY-MAP.md`, or `docs/adr/` don't exist yet, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (GameGrid):

```
/
├── GLOSSARY.md                        ← lazy-created domain glossary
├── docs/
│   ├── decisions.md                   ← dated one-line decisions log
│   ├── adr/                           ← lazy-created long-form ADRs
│   └── agents/
│       └── concepts.md                ← GameGrid collection & entity model
└── src/
```

Multi-context repo (presence of `GLOSSARY-MAP.md` at the root):

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md` and `docs/agents/concepts.md`. Don't drift to synonyms they explicitly avoid.

If the concept you need isn't in `GLOSSARY.md` or `docs/agents/concepts.md` yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR and decision conflicts

If your output contradicts an existing entry in `docs/decisions.md` or an ADR in `docs/adr/`, surface it explicitly rather than silently overriding:

> _Contradicts `docs/decisions.md` (2026-12-05, offline sends queue and re-ask) / ADR-0007, but worth reopening because…_
