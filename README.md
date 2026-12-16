# Lote a Lote

Hardware resale management, from purchasing a PC, kit, or lot to selling its individual parts and calculating the financial result.

**Status — local foundation reviewed.** FND-01 was implemented and passed technical review on the working branch. The visual direction follows the mockup Cássio approved. The master document (v0.3.1) and the open decisions remain the references for the work.

## MVP scope

| Area | Planned features |
|---|---|
| Purchasing and inventory | Item-level sourcing, cost allocation, damage tracking, maintenance, testing, pricing, and alerts |
| Deals and finance | Reservations and deposits, cash and installment sales, linked trade-ins, receivables, cash flow, and auditable reversals |
| Business analytics | Monthly profit, records, revenue, margins, ROI, inventory turnover, product and lot rankings, capital recovery, and changes in net worth |
| Migration and export | Selective XLSX and CSV imports, monthly history, reconciled opening balances, optional net worth snapshots, and exports |
| Experience and access | Portuguese-language interface for desktop and mobile, private sessions, synchronization, and calculation breakdowns |

Basic warranties and private photos are still awaiting prioritization. The initial release focuses on managing the business. The master document defines what is in scope for the MVP and what comes later.

## Documentation

| Document | Contents |
|---|---|
| [Master document](DOCUMENTO_MESTRE.md) | Requirements, acceptance criteria, and open decisions |
| [Proposed architecture](docs/ARQUITETURA.md) | Feasibility, relational design, invariants, and risks |
| [Database model (FND-03)](docs/MODELAGEM_BANCO.md) | Foundational schema, composite integrity constraints, RLS, idempotency, monetary precision and legacy data, and open decisions |
| [Decisions](docs/DECISOES.md) | Proposals awaiting approval, owners, and decision timing |
| [Backlog](docs/BACKLOG.md) | Tasks, dependencies, acceptance criteria, and expected evidence |
| [Work board](docs/ESTADO_ATUAL.md#quadro-de-trabalho) · [Delivery management](docs/GESTAO_ENTREGAS.md) | Workstream status, Kanban flow, and product milestones |
| [Reviews](docs/REVISOES.md) | Findings, verification, and checkpoints |
| [Operations guide](docs/GUIA_OPERACAO.md) | Migration preparation, reconciliation, operation, and recovery |
| [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | Workflow, review, and changes by milestone |

## Roadmap

1. Approve the architecture and financial core decisions.
2. Set up a reproducible local environment, private authentication, and a responsive foundation.
3. Deliver purchasing, inventory, inspections, and maintenance.
4. Deliver reservations, sales, trade-ins, payments received, expenses, and reversals.
5. Deliver reporting, alerts, and data migration with reconciliation.
6. Validate the end-to-end workflow, desktop and mobile synchronization, and restore procedures in a separate environment.

Cássio defines the product and approves integration. Codex defines the architecture and contracts and verifies deliverables independently. Antigravity leads backend and integration. Claude Code leads frontend development and user experience. See the [current status](docs/ESTADO_ATUAL.md) for checkpoints and owners.

## Run locally on Windows

The web foundation runs locally with React, TypeScript in strict mode, Vite, and Tailwind CSS. It does not require an external account, private keys, or real data.

### Prerequisites and verified versions

- **Node.js**: `^22.13.0 || ^24.0.0 || >=26.0.0`. Use a supported LTS release or the version verified here, **Node.js `26.13.1`**.
- **npm**: `>=10.0.0`, verified with **npm `11.20.0`**.
- **Verified environment**: Windows with PowerShell.

### Optional environment configuration

Without a valid Supabase configuration, the application shows an unavailable state and only the theme control remains usable. To connect to a disposable local instance, copy [`.env.example`](.env.example) to `.env`:

```powershell
Copy-Item .env.example .env
```

The frontend reads the following public variables:

| Variable | Default | Purpose |
|---|---|---|
| `VITE_APP_NAME` | `Lote a Lote` | Name shown in the sidebar, header, and main heading |
| `VITE_SUPABASE_URL` | *None* | Public Supabase API URL, e.g. `http://127.0.0.1:54321` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | *None* | Supabase public key (`publishable` or `anon`) |

> Keep administrative keys (`service_role` / `sb_secret_`), database credentials, and real data out of `VITE_*` variables and files tracked by Git. The client also rejects privileged keys if they are supplied accidentally.

### Install, run, check, and build

Run these commands in PowerShell from the repository root:

```powershell
# 1. Install dependencies reproducibly from package-lock.json
npm ci

# 2. Start the local development server
npm run dev
```

By default, Vite serves the application at `http://localhost:5173`.

The following checks and build commands run locally and noninteractively without Docker or credentials:

```powershell
# Static analysis (ESLint)
npm run lint

# Strict TypeScript type checking
npm run typecheck

# Frontend unit and behavior tests (Vitest + Testing Library)
npm test

# Production build (output in dist/)
npm run build

# Preview the production build locally
npm run preview
```

### Private authentication, provisioning, and Supabase integration tests

- **Public sign-up is disabled.** The frontend and `supabase/config.jsonc` (`enable_signup = false`) prevent browser-based account creation.
- **Administrator-controlled provisioning.** Create companies and owner memberships outside the browser with [scripts/provision-owner.mjs](scripts/provision-owner.mjs) and server-side variables only (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PROVISION_EMAIL`, `PROVISION_PASSWORD`, `PROVISION_COMPANY_NAME`). Use test data in tests.
- **Database isolation with RLS and minimal grants.** The [20261211000100_fnd02_companies_and_memberships.sql](supabase/migrations/20261211000100_fnd02_companies_and_memberships.sql) migration applies `ENABLE` and `FORCE ROW LEVEL SECURITY` to `public.companies` and `public.company_memberships`, revokes privileges from `public`, `anon`, and `authenticated`, and grants only `SELECT` access scoped to the authenticated identity (`auth.uid()`) with an active membership.
- **Foundational model (FND-03).** The additive migrations [20261211000200_fnd03_acquisitions_inventory_and_events.sql](supabase/migrations/20261211000200_fnd03_acquisitions_inventory_and_events.sql) and [20261211000300_fnd03_internal_command_idempotency.sql](supabase/migrations/20261211000300_fnd03_internal_command_idempotency.sql) create `public.acquisitions`, `public.inventory_items`, `public.inventory_item_events`, and the `internal` schema for idempotency and transactional concurrency. PostgREST does not expose this schema. See [the database model](docs/MODELAGEM_BANCO.md) for details.
- **Password recovery and browser requirements (PKCE).** The official flow uses PKCE (`flowType: 'pkce'`), restricts redirects to `/redefinir-senha` on the current origin, and returns the same response whether the account exists or not. Open the email link **in the same browser** used to request it. If the link is opened in another browser, has already been used, or has expired, request a new one.
- **Local sign-out.** The `Sair` button runs `signOut({ scope: 'local' })`, ending only the session on the current device and preserving the theme preference.
- **Integration tests in a disposable environment.** On Windows without Docker or WSL, the [GitHub Actions workflow](.github/workflows/ci-supabase.yml) runs `npm run test:integration` automatically on a standard Linux runner. It uses the Supabase CLI pinned to `3.6.0` in `devDependencies` and disposable Postgres, GoTrue, PostgREST, and Mailpit containers. It does not use a remote project, deploy anything, or print credentials to the logs.

### Local preferences

The application stores the theme preference in `localStorage` under `hm.themePreference`. The options are `Sistema`, `Claro`, and `Escuro` (System, Light, and Dark). The preference persists across reloads and sign-outs. If local storage is blocked or unavailable, the theme still works for the current session and the application displays a warning. The official Supabase SDK handles session persistence, and signing out ends the session locally.
