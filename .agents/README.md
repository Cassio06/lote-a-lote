# Agent Skills do Hardware Manager

Abra a raiz do repositório no Codex ou no Antigravity. Os dois descobrem as skills em `.agents/skills/` e consultam o corpo de cada skill quando ela se aplica à tarefa. Para invocação explícita, use `$nome-da-skill` no Codex ou `/nome-da-skill` no Antigravity.

## Quando usar

| Skill | Uso |
| --- | --- |
| `supabase` | Auth, RLS, API, CLI e diagnóstico de Supabase. |
| `supabase-postgres-best-practices` | Schema, migrations, consultas, constraints e desempenho PostgreSQL. |
| `vercel-react-best-practices` | Desempenho React, estado, renderização, consultas e tamanho do bundle. Use as recomendações aplicáveis a Vite. |
| `web-design-guidelines` | Revisão de interface, acessibilidade, foco, formulários e responsividade. |
| `frontend-design` | Proposta visual ou reformulação de uma interface. |
| `playwright-cli` | Verificação de jornadas e estados em navegador de desenvolvimento ou testes. |
| `efficient-orchestration` | Planejamento, delegação e devolutivas agrupadas. |
| `code-review` | Revisão independente de uma entrega por diff e SHA. |
| `financial-integrity` | Cálculos, competência, caixa, trocas, importação e reconciliação. |
| `project-checkpoint` | Checkpoint Git, evidências e atualização de marcos. |
| `project-context` | Retomada do projeto, troca de responsável ou fechamento de marco. |

## Restaurar em outro clone

Execute a partir da raiz, com Node.js 20 ou superior. As cinco skills próprias acompanham o Git. As seis oficiais são restauradas localmente a partir dos repositórios, commits e hashes em [skills-lock.json](../skills-lock.json). Mantenha revisões oficiais fixadas e inspecione instruções e arquivos antes de atualizar.

```powershell
npx --yes skills@1.10.1 install --frozen-lockfile --agent codex antigravity
npm ci --ignore-scripts --no-audit --no-fund --prefix .agents/tools/playwright
npm --prefix .agents/tools/playwright run cli -- install-browser chromium
```

Use o binário fixado no projeto com `npm --prefix .agents/tools/playwright run cli -- <comando>`. Ao abrir o navegador, passe `open --browser=chromium <url>` para usar o Chromium do cache do Playwright. Use um perfil isolado, dados sintéticos e um alvo de desenvolvimento autorizado. Em uma sessão que já estava aberta, recarregue a lista de skills ou inicie uma nova conversa.

[Agent Skills](https://agentskills.io/specification) · [Codex](https://learn.chatgpt.com/docs/build-skills) · [Antigravity](https://antigravity.google/docs/skills/) · [Playwright CLI](https://github.com/microsoft/playwright-cli)
