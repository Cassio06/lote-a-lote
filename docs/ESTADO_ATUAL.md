# Estado atual do Hardware Manager

Atualizado em 11/12/2026. A frente de trabalho é MIG-01, sobre a NEG-03 aprovada. O MVP tem 12 de 25 marcos obrigatórios com aceite técnico (48%). Fonte central: repositório privado `Cassio06/hardware-manager`. A `main` está no marco documental `273344c`. Consulte os [pareceres](REVISOES.md) e o [backlog](BACKLOG.md) conforme a tarefa.

| Entrega | Estado e referência |
| --- | --- |
| Fundação | FND-01, ambiente e navegação, parecer em `origin/feat/fnd-01` (`ce29df4`). FND-02, autenticação e isolamento por empresa, entrega `422759c`. FND-03, modelo fundamental e idempotência, base publicada em `origin/feat/fnd-03` (`9830d5e`). |
| UX-01 | Protótipo das jornadas aprovado tecnicamente em `79e8ed5`. Validação física continua pendente. |
| EST-01 a EST-03 | Aquisições e alocação (`263371e`), consulta e preços (`7df583b`), inspeção, avarias e custo direto (`0fe6675`) aprovados tecnicamente. Parecer EST-03 publicado em `1641728`. |
| FIN-01 | Aprovada tecnicamente em `origin/feat/fin-01` (`5bb28f5`), CI `48823240266`. Os dois achados do parecer foram corrigidos e reexecutados no App com Supabase real. Aceite físico pendente. |
| NEG-01 | Aprovada tecnicamente em `origin/feat/neg-01` (`31a8b3d`), com CI `48837978475` verde e revisão independente do diff de contingência. Aceite físico pendente. |
| NEG-02 | Aprovada tecnicamente em `origin/feat/neg-02` (`bd43660`), com CI `48851340301` verde e 74 testes focados reexecutados. Aceite físico pendente. [Escopo](tarefas/NEG-02.md) · [Parecer](REVISOES.md#reavaliação-da-neg-02--11122026). |
| NEG-03 | Aprovada tecnicamente em `origin/feat/neg-03` (`90f16bd`), CI `48889212605` verde. Trocas, linhagem e base visual integradas no App. Aceite físico pendente. [Parecer](REVISOES.md#aceite-técnico-da-neg-03). |
| MIG-01 | Parser aprovado para a prévia em `origin/feat/mig-01-preparacao` (`58f7b7f`), CI `48888508020` verde. O rascunho original em `feat/mig-01` sobre `577442a` foi preservado. |

## Quadro de trabalho

Acompanhe os passos e as condições de avanço em [Gestão das entregas](GESTAO_ENTREGAS.md). O objetivo do ciclo atual é validar a preparação local de planilhas no App.

| Coluna | Cartão | Responsável e próxima ação |
| --- | --- | --- |
| Em execução | MIG-01 · Preparação de planilhas | Claude conclui a prévia no checkout `mig-01-frontend`. Antigravity prepara o shell e o E2E em checkout separado sobre `90f16bd`. Codex revisa o resultado integrado. [Escopo](tarefas/MIG-01.md). |
| Aceite de Cássio | NEG-03 · Trocas e base visual | Aceite técnico em `90f16bd`. A base grafite/índigo `9a95f6d` foi incorporada via `91297e2` e revalidada no App. Validação física e integração estável pendentes. |
| Aceite de Cássio | NEG-02 · Venda e conversão de reserva | Aceite técnico em `bd43660`. Validação física e integração estável pendentes. |
| Aceite de Cássio | NEG-01 · Reservas, sinais e devoluções | Aceite técnico em `31a8b3d`. Validação física e integração estável pendentes. |
| Aceite de Cássio | FIN-01 · Financeiro de compras | Tecnicamente aprovada em `5bb28f5`. Validação física pendente no PC, notebook e Galaxy S25 Ultra. |
| Concluído | F0-01 · Repositório privado e documentação inicial | Concluído na `main`, SHA `273344c`. |

## Pendências e responsáveis

| Frentes | Antigravity | Claude Code | Codex |
| --- | --- | --- | --- |
| FIN-01, aceite físico | Entrega publicada em `5bb28f5`, com CI verde e validação em CI do App com Supabase. | Análise em Opus 5.5 High e implementação inicial em Sonnet 5.5 High (`935ce8d`, integrada). | Aprovou após 31 testes de componentes/serviço, oito integrações e E2E no App. Cássio valida nos três aparelhos. |
| MIG-01 a MIG-05 | Parser, proveniência, revalidação, idempotência, importação/exportação e conciliação. | Assistente de arquivos, mapeamento, prévia editável, conflitos, histórico e reversão. | Revisar limites, precisão, deduplicação e corte, com ensaio privado só quando autorizado. |
| NEG-01 a NEG-04 | Reserva, sinal, venda, recebíveis, trocas e estornos, com transações e testes. | Jornadas de negociação, revisão, detalhe e recuperação de falhas. | Registrar decisões aplicáveis antes de cada tarefa e verificar competência, unicidade e origem. |
| BI-01 a BI-04 | Dados, contratos de métrica, consultas e exportação. | Dashboard, gráficos, rankings, filtros, relatórios e acessibilidade. | Validar fórmulas, recortes, amostras e reconciliação entre telas, fontes e exportação. |
| ALT, GAR, EST-04 e MVP | Alertas, sincronização, sessão, backup e módulos opcionais conforme decisões do backlog. | Visibilidade de pendências, UX entre dispositivos e acabamento. | Revisar escopo e resultados. Cássio valida Galaxy S25 Ultra, PC e notebook e aprova o aceite final. |

Os 30% Codex, 40% Antigravity e 30% Claude orientam responsabilidades. A ordem acompanha dependências e cota. Fixe o contrato e os arquivos de cada lead antes de editar em paralelo. Codex coordena uma frente por vez.

## Decisões e retomada

- Preserve React, TypeScript, Vite, Tailwind, Supabase e PostgreSQL, a direção visual D-21 e o mês da venda para lucro. O caixa segue pagamentos efetivos. Confira as [decisões registradas](DECISOES.md) antes de tocar em trocas de várias unidades, estornos, migração ou métricas.
- Com o Antigravity bloqueado pela cota, Codex pode assumir a tarefa de backend em andamento. Em troca de sessão ou conta autorizada, reconfirme o checkpoint remoto, a branch e o diff local antes de operar. Código escrito pelo Codex requer revisão por outro agente antes do aceite.
- Retome a prévia pelo [escopo MIG-01](tarefas/MIG-01.md) e pelo [parecer do leitor](REVISOES.md#revisão-do-leitor-local-mig-01). Em cada marco, registre SHA, testes, aceite, pendências e o responsável seguinte.
