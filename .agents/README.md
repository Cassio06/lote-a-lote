# Agent Skills do Hardware Manager

Abra a raiz do repositório no agente escolhido. Codex e Antigravity descobrem as skills em `.agents/skills/`. O Claude Code encontra as entradas de frontend em `.claude/skills/`, que apontam para o conteúdo compartilhado. As entradas funcionam em checkouts Windows com `core.symlinks=false`. Use somente as skills pertinentes à tarefa. Para invocação explícita, use `$nome-da-skill` no Codex ou `/nome-da-skill` no Antigravity e no Claude Code.

## Quando usar

| Skill | Uso |
| --- | --- |
| `supabase` | Auth, RLS, API, CLI e diagnóstico de Supabase. |
| `supabase-postgres-best-practices` | Schema, migrations, consultas, constraints e desempenho PostgreSQL. |
| `vercel-react-best-practices` | Desempenho React, estado, renderização, consultas e tamanho do bundle. Use as recomendações aplicáveis a Vite. |
| `vercel-composition-patterns` | Composição de componentes, estado e desenho de APIs de UI no React 19. |
| `web-design-guidelines` | Revisão de interface, acessibilidade, foco, formulários e responsividade. |
| `frontend-design` | Proposta visual ou reformulação de uma interface. |
| `playwright-cli` | Verificação de jornadas e estados em navegador de desenvolvimento ou testes. |
| `hardware-manager-design-system` | Tokens, temas, tipografia, componentes e identidade visual do Hardware Manager. |
| `dashboard-design` | Métricas verificáveis, filtros, gráficos, rankings, exportações e origem dos valores. |
| `responsive-design` | Uso no Galaxy S25 Ultra, no PC e no notebook, com práticas de toque e teclado. |
| `frontend-integration` | Consumo de contratos, estados de erro, sessão e reconciliação de gravações. |
| `visual-quality-review` | Evidências visuais, ergonomia, acabamento e acessibilidade. |
| `efficient-orchestration` | Planejamento, delegação e devolutivas agrupadas. |
| `code-review` | Revisão independente de uma entrega por diff e SHA. |
| `financial-integrity` | Cálculos, competência, caixa, trocas, importação e reconciliação. |
| `project-checkpoint` | Checkpoint Git, evidências e atualização de marcos. |
| `project-context` | Retomada do projeto, troca de responsável ou fechamento de marco. |

## Restaurar em outro clone

Execute a partir da raiz, com Node.js 20 ou superior. As dez skills próprias e as entradas do Claude acompanham o Git. O instalador restaura as sete oficiais em `.agents/skills/` a partir dos repositórios, commits e hashes em [skills-lock.json](../skills-lock.json). As entradas de frontend do Claude já chegam pelo Git. Mantenha as revisões fixadas e inspecione instruções e arquivos antes de atualizar.

```powershell
npx --yes skills@1.10.1 install --frozen-lockfile --agent codex antigravity
npm ci --ignore-scripts --no-audit --no-fund --prefix .agents/tools/playwright
npm --prefix .agents/tools/playwright run cli -- install-browser chromium
```

Use o binário fixado no projeto com `npm --prefix .agents/tools/playwright run cli -- <comando>`. Ao abrir o navegador, passe `open --browser=chromium <url>` para usar o Chromium do cache do Playwright. Use um perfil isolado, dados sintéticos e um alvo de desenvolvimento autorizado. Em uma sessão que já estava aberta, recarregue a lista de skills ou inicie uma nova conversa.

[Agent Skills](https://agentskills.io/specification) · [Codex](https://learn.chatgpt.com/docs/build-skills) · [Antigravity](https://antigravity.google/docs/skills/) · [Claude Code](https://code.claude.com/docs/en/skills) · [Playwright CLI](https://github.com/microsoft/playwright-cli)
