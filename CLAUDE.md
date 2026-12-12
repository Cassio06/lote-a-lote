@AGENTS.md

Comece toda sessão por [docs/HANDOFF.md](docs/HANDOFF.md). Ignore `docs/ESTADO_ATUAL.md`. Atualize o HANDOFF ao fim de cada entrega, com no máximo 40 linhas.

## Divisão de papéis

- **Fase atual (Codex sem limite, até Cássio avisar):** Claude assume coordenação, execução e revisão. Cássio decide produto e aceita a entrega. Antigravity fica fora.
- **Fase normal (quando Cássio avisar que o Codex voltou):** Claude continua coordenando e executando. O Codex entra só como revisor independente do diff antes de cada integração e como executor de tarefas isoladas em worktree próprio.

## Modelos dentro do Claude Code

- **Opus (sessão principal):** planeja, quebra em tarefas, revisa diffs e decide. Não escreve implementação longa nem lê arquivos grandes por inteiro.
- **Sonnet (subagente `executor`, em `.claude/agents/executor.md`):** implementa uma tarefa por vez, a partir de um contrato fechado com os arquivos envolvidos, o critério de pronto e os testes a rodar.
- **Haiku (subagente Explore):** localiza código, migrations, RPCs e provas existentes. Devolve caminhos e trechos, não arquivos inteiros.
- **Escalonamento:** Haiku → Sonnet → Opus só quando a tentativa anterior falhar duas vezes.

## Nível de esforço por modelo

- **Opus (orquestrador):** high por padrão para planejar, escrever contratos e revisar diffs. Suba para xhigh só em decisões difíceis: idempotência, concorrência entre sessões, RLS entre empresas e cálculos financeiros (centavos, competência × caixa, posição líquida). Não use max.
- **Sonnet (executor):** medium por padrão para componentes React, telas, testes unitários e ajustes de UI. Use high em migrations SQL, RPCs atômicas, políticas RLS, lógica de dinheiro e testes E2E de conflito ou reconexão.
- **Haiku (Explore):** low.
- **Regra:** se uma tarefa falhar duas vezes, suba um nível de esforço antes de trocar de modelo.

## Regras de economia de tokens

1. Não leia `DOCUMENTO_MESTRE.md` nem `docs/DECISOES.md` por inteiro. Use grep pelo código da decisão (D-11, D-13, D-18, D-23) ou do marco (MVP-01, MIG-05) e leia só a seção.
2. A fonte de estado é `docs/HANDOFF.md`: branch integrada, último SHA, testes, CI, frente ativa e próximos passos.
3. Durante o trabalho, rode só os testes afetados (vitest filtrado, um spec E2E). A suíte completa, com lint, typecheck e build, roda uma vez antes de cada commit final.
4. Filtre a saída de comandos com tail, grep ou flags quiet. Nunca despeje logs inteiros de CI, Playwright ou testes no contexto. Para CI, use `gh run view --log-failed`.
5. Todo subagente responde em até 10 linhas: arquivos alterados, testes rodados com resultado, limitações e SHA.
6. Um contrato por vez. Termine, registre no HANDOFF, faça commit e só então abra a próxima tarefa. Use /compact entre tarefas grandes.

## Processo por tarefa

1. Opus escolhe a menor jornada sem cobertura e escreve o contrato em `docs/tarefas/`.
2. O executor Sonnet implementa em branch isolada.
3. Opus revisa o diff, roda a suíte completa e registra SHA, testes e limitações no HANDOFF.

## Limites que não mudam

Trabalhe em branch isolada, com dados sintéticos e Supabase descartável. Preserve a autoria. Decisões técnicas rotineiras podem ser tomadas diretamente. Uso do acervo real, alterações em `main`, deploy e decisões de produto em aberto (D-11, D-13, D-18, D-23) exigem autorização de Cássio. Quando uma tarefa depender delas, pare, descreva a decisão em 3 linhas e siga para a próxima tarefa.

No frontend, use as entradas em `.claude/skills/` conforme o trabalho. Preserve os contratos de serviço, a direção visual D-21 e as jornadas que já funcionam.
