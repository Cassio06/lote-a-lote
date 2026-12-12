# Estado atual do Hardware Manager

Atualizado em 12/12/2026. O Painel está integrado no recorte operacional, com prova de caixa para as novas aberturas. Os ensaios sintéticos de restauração do banco e de novo login no destino passaram. Ainda faltam o ensaio privado da MIG-05, a validação física, o consolidado e a posição patrimonial da BI-04 e as decisões de operação da restauração. O MVP tem 20 de 25 marcos obrigatórios com aceite técnico (80%). A `main` está em `273344c` no repositório privado `Cassio06/hardware-manager`. Consulte os [pareceres](REVISOES.md) e o [backlog](BACKLOG.md).

| Entrega | Estado e referência |
| --- | --- |
| Fundação | FND-01, ambiente e navegação, parecer em `origin/feat/fnd-01` (`ce29df4`). FND-02, autenticação e isolamento por empresa, entrega `422759c`. FND-03, modelo fundamental e idempotência, base publicada em `origin/feat/fnd-03` (`9830d5e`). |
| UX-01 | Protótipo das jornadas aprovado tecnicamente em `79e8ed5`. Validação física continua pendente. |
| EST-01 a EST-03 | Aquisições e alocação (`263371e`), consulta e preços (`7df583b`), inspeção, avarias e custo direto (`0fe6675`) aprovados tecnicamente. Parecer EST-03 publicado em `1641728`. |
| FIN-01 | Aprovada tecnicamente em `origin/feat/fin-01` (`5bb28f5`), CI `48823240266`. Os dois achados do parecer foram corrigidos e reexecutados no App com Supabase real. Aceite físico pendente. |
| NEG-01 | Aprovada tecnicamente em `origin/feat/neg-01` (`31a8b3d`), com CI `48837978475` verde e revisão independente do diff de contingência. Aceite físico pendente. |
| NEG-02 | Aprovada tecnicamente em `origin/feat/neg-02` (`bd43660`), com CI `48851340301` verde e 74 testes focados reexecutados. Aceite físico pendente. [Escopo](tarefas/NEG-02.md) · [Parecer](REVISOES.md#reavaliação-da-neg-02--11122026). |
| NEG-03 | Aprovada tecnicamente em `origin/feat/neg-03` (`90f16bd`), CI `48889212605` verde. Trocas, linhagem e base visual integradas no App. Aceite físico pendente. [Parecer](REVISOES.md#aceite-técnico-da-neg-03). |
| MIG-01 | Prévia de planilhas aprovada tecnicamente em `origin/feat/mig-01-integracao` (`4fe471c`), CI `48892918655` verde. O rascunho original em `feat/mig-01` sobre `577442a` foi preservado. [Parecer](REVISOES.md#aceite-técnico-da-mig-01). |

## Quadro de trabalho

Acompanhe os passos e as condições de avanço em [Gestão das entregas](GESTAO_ENTREGAS.md). O objetivo do ciclo atual é preparar o Painel, os recortes e a exportação.

| Coluna | Cartão | Responsável e próxima ação |
| --- | --- | --- |
| Aceite de Cássio | MIG-03 · Conciliação e abertura | Aceite técnico em `e6a385c`, CI `48942161007` verde. Prévia e confirmação integradas, com recuperação por recibo após perda de resposta. Data de corte e saldos reais ficam para o ensaio privado da MIG-05. [Parecer](REVISOES.md#aceite-técnico-integrado-da-mig-03-e-da-bi-01). |
| Aceite de Cássio | BI-01 · Métricas mensais | Aceite técnico em `e6a385c`, CI `48942161007` verde. Consulta, fechamento e despesas gerais integrados. Visão conciliada segue na BI-04. [Parecer](REVISOES.md#aceite-técnico-integrado-da-mig-03-e-da-bi-01). |
| Integrado no recorte operacional | BI-04 · Painel, recortes e exportação | `702f2e2` em `feat/mvp-integracao-caixa-v4`, com 1.536 testes unitários, 301 integrações e E2E verde. As aberturas v4 com caixa exibem evidência no recibo e saldo integral no Painel quando a cobertura se mantém. Aberturas v3 com caixa seguem parciais. Consolidado pré-corte e posição completa seguem pendentes. [CI combinado](https://github.com/Cassio06/hardware-manager/actions/runs/48983611175) · [Parecer](REVISOES.md#validação-do-painel-integrado-bi-04). |
| Preparado | MIG-05 · Ensaio privado | Roteiro CA-35 e conferência das planilhas preparados. O aceite depende da autorização do acervo real e da conferência de Cássio. [Roteiro](tarefas/MIG-05-PREPARACAO.md). |
| CA-17 verificado | MVP-01 · Reconsulta entre sessões | CA-17 em `1cadb5d`, CI `48977537940` verde. Duas sessões isoladas no Chromium recuperaram o preço atualizado após uma resposta antiga em curso. A validação física continua pendente. |
| Ensaios Postgres e Auth validados localmente | MVP-02 · Backup e restauração | `702f2e2`. Banco sintético restaurado com 23 verificações, incluindo 50 tabelas, 117 colunas de centavos e 197 vínculos sem órfãs. O login novo passou em 19 verificações, incluindo identidade, isolamento e saldos via PostgREST. Faltam o procedimento para Supabase gerenciado, o aceite físico e as decisões de retenção e recuperação. [Evidências](https://github.com/Cassio06/hardware-manager/blob/702f2e2faa49193005d6ebca9afeafd4edca45cb/docs/tarefas/MVP-02-ENSAIO-RESTAURACAO.md). |
| Aceite de Cássio | BI-03 · Desempenho de aquisições | Aceite técnico em `acde274`, CI `48959512658` verde e revisão independente sem bloqueios. Validação física pendente. [Parecer](REVISOES.md#aceite-técnico-da-bi-03). |
| Aceite de Cássio | BI-02 · Rankings | Aceite técnico em `70a213d`, CI `48947583022` verde e revisão independente sem bloqueios. Validação física pendente. [Parecer](REVISOES.md#aceite-técnico-da-bi-02). |
| Aceite de Cássio | ALT-01 · Alertas internos | Aceite técnico em `e3f5c54`, CI `48956722505` verde. Validação física pendente. [Parecer](REVISOES.md#aceite-técnico-da-alt-01). |
| Aceite de Cássio | NEG-04 · Estornos, devoluções e descarte | Aceite técnico em `c17427e`, CI `48921112637` verde. Validação física e integração estável pendentes. [Parecer](REVISOES.md#aceite-técnico-da-neg-04). |
| Aceite de Cássio | MIG-02 · Confirmação de histórico | Aceite técnico em `4a059bd`, CI `48909851771` verde. Validação física pendente. [Parecer](REVISOES.md#aceite-técnico-da-mig-02). |
| Aceite de Cássio | MIG-01 · Preparação de planilhas | Aceite técnico em `4fe471c`. Validação física pendente. A efetivação do histórico e o ensaio privado seguem MIG-02/03/05. |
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

Os 30% Codex, 40% Antigravity e 30% Claude orientam responsabilidades. A ordem acompanha dependências e cota. Claude lidera o frontend e também apoia Antigravity em tarefas técnicas delimitadas. Fixe o contrato e os arquivos de cada lead antes de editar em paralelo. Codex coordena uma frente por vez.

## Decisões e retomada

- Preserve React, TypeScript, Vite, Tailwind, Supabase e PostgreSQL, a direção visual D-21 e o mês da venda para lucro. O caixa segue pagamentos efetivos. Confira as [decisões registradas](DECISOES.md) antes de tocar em trocas de várias unidades, estornos, migração ou métricas.
- Com o Antigravity bloqueado pela cota, Codex pode assumir a tarefa de backend em andamento. Em troca de sessão ou conta autorizada, reconfirme o checkpoint remoto, a branch e o diff local antes de operar. Código escrito pelo Codex requer revisão por outro agente antes do aceite.
- Retome pelo [parecer da BI-04](REVISOES.md#validação-do-painel-integrado-bi-04) e pelo [roteiro da MIG-05](tarefas/MIG-05-PREPARACAO.md). Em cada marco, registre SHA, testes, aceite, pendências e o responsável seguinte.
