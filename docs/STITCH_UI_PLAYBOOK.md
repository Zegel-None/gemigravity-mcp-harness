# Stitch UI Playbook (On-Demand Zero-Schema UI Workflow)

> **On-Demand Loading Rule**: Read this playbook (`read_lines` L1-L160) **ONLY** when a task involves UI/UX design, page prototyping, visual redesign, `DESIGN.md` design systems, or layout variants. **Skip completely** on pure backend, API, CLI, database, or non-visual bugfix tasks.

## 1. Trigger Conditions & Guardrails

- **When to Trigger**:
  1. **0→1 New UI / Page Prototype**: Creating new web apps, SaaS dashboards, landing pages, mobile views, or multi-screen flows.
  2. **Legacy UI Redesign**: Overhauling visual hierarchy, layout density, color/typography system, or component ergonomics.
  3. **Design System (`DESIGN.md`) & Visual Variants**: Extracting/freezing design tokens or comparing layout alternatives before writing React/Tailwind/Vue production code.
- **Zero-Schema Local Entrypoint** (callable from **any** repo/cwd via `ctx_execute`):
  ```powershell
  node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs <command> [options]
  ```
- **Routing & Secret Red Lines**:
  - Defaults to **Stitch V2** (`https://stitch.googleapis.com/mcp/v2`, 32 Canvas V2 tools, `DESIGN_V2` projects). Pass `--api v1` (`https://stitch.googleapis.com/mcp`, 18 tools) only for legacy `PROJECT_DESIGN` projects.
  - Auth auto-resolves (`--api-key-env <VAR>` → `STITCH_API_KEY` → read-only `~/.gemini/config/mcp_config.json`) with automatic `[REDACTED]` scrubbing. **Never print, hardcode, commit, or mutate API keys or `mcp_config.json`.**

---

## 2. Four-Step Closed-Loop UI Workflow

### Step 1 — Inspect/Create Project & Freeze `DESIGN.md` Visual Tokens First
1. List recent Stitch projects (`projects --limit 10`) to reuse an active project, or create a clean Canvas V2 project (`project-create --title "<App Name>"`).
2. **Separate Visual Tokens from Screen Structure**:
   - Put **all visual tokens** in `DESIGN.md` using the 3 required `StitchDesignPipeline` sections (so `validateDesignMd` passes automatically):
     ```markdown
     # <App Name> Design System

     ## 1. Color & Typography Tokens
     - Surfaces: bg-canvas `#0B0F17`, bg-panel `#111827`, border-subtle `rgba(255,255,255,0.08)`
     - Accents & Status: primary `#3B82F6`, success `#10B981`, warning `#F59E0B`, danger `#EF4444`
     - Typography: Display/Heading (`Inter` / `Plus Jakarta Sans`, 600), Body (14px/20px), Tabular Mono (`JetBrains Mono`)

     ## 2. Layout Skeleton
     - Viewport & Grid: Desktop 1440px (12-col, 24px gap) + Mobile 390px single-column collapse
     - Regions: Top 56px command bar, 240px left navigation rail, scrollable main workspace, 360px right inspector

     ## 3. Component Constraints
     - Cards & Controls: 8px radius, 1px hairline border, zero gratuitous gradients or pill badge spam
     - Interactive States: explicit hover/focus-visible rings, empty state action, loading skeleton, error banner
     ```
   - Sync `DESIGN.md` into the Stitch project (`call file_save` in V2 or `--context DESIGN.md` on `send`; `upload_design_md` in V1).
   - Keep per-screen prompts focused on **layout architecture, user tasks, and component hierarchy**—do NOT repeat raw hex codes or font-family lists in every screen prompt.

| `projects` `projectType` | Active API Flag | Generation & Inspection Commands | Disk Export Command |
|---|---|---|---|
| `DESIGN_V2` (Canvas V2, **default**) | *(default `--api v2`)* | `send`, `conversations`, `messages`, `canvas`, `files` | `pull --project <ID> --out-dir <DIR> [--render-width 1280]` |
| `PROJECT_DESIGN` (Legacy V1) | `--api v1` | `--api v1 send`, `screens` | `--api v1 pull --project <ID> --out-dir <DIR>` |

### Step 2 — Enhance the Screen Prompt (Platform + Layout Zones + Concrete UI Terms)
Before calling `send`, upgrade vague requests into a structured UI brief:
- **Platform & Viewport**: Explicitly state form factor (e.g., `Desktop web workspace, 1440px wide, high-density dark mode` or `Mobile web view, 390x844`).
- **Spatial Zones**: Partition the screen clearly (e.g., `Top 56px command bar` + `Left 240px collapsible nav rail` + `Main bento/table canvas` + `Right 360px detail drawer`).
- **Concrete UI Vocabulary**: Name exact components & states (`KPI metric strip with delta badges`, `segmented filter tabs`, `sticky sortable data table`, `empty/loading skeleton`, realistic domain labels—no `Lorem ipsum`).

### Step 3 — Drive `stitch-cli.mjs` via `ctx_execute`

```powershell
# 1) Health probe (checks auth presence + V2 32-tool & V1 18-tool reachability)
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs doctor

# 2) List or create a Stitch V2 project
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs projects --limit 10
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs project-create --title "Fintech Ops Console" --json

# 3) Optional: sync local DESIGN.md into the V2 project workspace
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs call file_save --json-file ./stitch-save-design.json

# 4) Send enhanced UI prompt to Stitch V2 hosted agent (30-180s generation window)
# - On AI Studio Build (:3006 supergateway 90s hard ceiling): use --no-wait and poll messages/canvas
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs send --project <PROJECT_ID> --prompt "<Enhanced UI Brief>" --context DESIGN.md --no-wait
# - On Gemini Web (:3008 Streamable Hub, default 60s): pass timeoutMs: 210000 to ctx_execute if waiting synchronously
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs send --project <PROJECT_ID> --prompt "<Enhanced UI Brief>" --context DESIGN.md --timeout-ms 180000

# 5) Inspect canvas nodes, workspace files, or conversation progress
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs canvas --project <PROJECT_ID>
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs files --project <PROJECT_ID>
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs conversations --project <PROJECT_ID>
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs messages --project <PROJECT_ID> --conversation <CONV_ID>

# 6) Pull HTML/CSS/DESIGN.md + rendered WebP/PNG screenshots directly to disk (0 stdout token bloat)
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs pull --project <PROJECT_ID> --out-dir ./.stitch-cache/ui --render-width 1280

# 7) Universal MCP escape hatch for any of the 32 V2 tools (or 18 V1 tools with --api v1)
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs tools --filter canvas_
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs schema canvas_add
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs call project_get --json '{"name":"projects/<PROJECT_ID>"}'

# 8) Legacy V1 project fallback (--api v1)
node D:\Agent-Studio\gemigravity-mcp-harness\local-runtime\stitch-cli.mjs --api v1 pull --project <LEGACY_ID> --out-dir ./.stitch-cache/v1
```

> **CRITICAL GATEWAY TIMEOUT & NON-RETRY RED LINE**:
> Stitch UI generation (`send` / `conversation_send_message` / V1 `generate_screen_from_text`) typically takes **30–180s** and is **never auto-retried** (`retried: false`).
> - **Gateway Transport Ceilings**: `:3006` (`gateway-edge3006.json`) enforces a hard `90s` request cap and `:3008` (`streamable-mcp-hub.mjs`) defaults to `60s` unless `ctx_execute` sets `timeoutMs: 210000`. Always prefer `send ... --no-wait` on `:3006` (or pass `timeoutMs: 210000` to `ctx_execute` on `:3008`) so the outer MCP gateway never kills `ctx_execute` mid-generation.
> - **Zero Blind Retries**: If `send` or `ctx_execute` hits a timeout, **DO NOT blindly re-run `send`**—the Stitch server turn continues in the background and re-sending duplicates screens and wastes quota.
> - Instead, inspect `conversations` → `messages --conversation <CONV_ID>` → `canvas` / `files` until the turn finishes.

### Step 4 — Pull to Disk (`--out-dir`) & Port into Production Components
1. **Always Save via `--out-dir`**: Never dump raw 40KB+ HTML or 1.5MB Base64 screenshots into `ctx_execute` stdout (`stitch-cli` writes UTF-8 without BOM + binary images to `--out-dir` and prints a `<1.5KB` manifest).
2. **Translate, Do Not Copy-Paste Monoliths**:
   - Read pulled `DESIGN.md` and `screens/*/index.html` slices via `read_lines`.
   - Map design tokens into the target repo's real styling layer (Tailwind `@theme` / CSS custom properties / theme tokens).
   - Decompose static Stitch HTML into clean, typed React/TSX/Vue components with real props, interactive state, keyboard/ARIA accessibility, responsive breakpoints, and live application data (strip all static Stitch mock placeholders and external dummy scripts).
   - Keep `.stitch-cache/` untracked (or remove temporary scratch downloads before finishing) while preserving project `DESIGN.md` when requested.
