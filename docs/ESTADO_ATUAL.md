# Estado atual do Hardware Manager

Atualizado em 11/12/2026. Etapa atual: encerrar FIN-01 e preservar a preparação de MIG-01. Fonte central: repositório privado `Cassio06/hardware-manager`. A `main` ainda está no marco documental `273344c`. Entregas testadas estão em branches de trabalho. Consulte os [pareceres](REVISOES.md) e o [backlog](BACKLOG.md) conforme a tarefa.

| Entrega | Estado e referência |
| --- | --- |
| Fundação | FND-01, ambiente e navegação, parecer em `origin/feat/fnd-01` (`ce29df4`). FND-02, autenticação e isolamento por empresa, entrega `422759c`. FND-03, modelo fundamental e idempotência, base publicada em `origin/feat/fnd-03` (`9830d5e`). |
| UX-01 | Protótipo das jornadas aprovado tecnicamente em `79e8ed5`. Validação física continua pendente. |
| EST-01 a EST-03 | Aquisições e alocação (`263371e`), consulta e preços (`7df583b`), inspeção, avarias e custo direto (`0fe6675`) aprovados tecnicamente. Parecer EST-03 publicado em `1641728`. |
| FIN-01 | Frontend do Claude (`935ce8d`) integrado pelo Antigravity em `feat/fin-01`, no checkout `C:/Users/cassi/hardware-manager`. SHA remoto `d23498c` e CI verde. Parecer do Codex exige corrigir a recuperação da compra com pagamento e o acesso a custos diretos além da primeira página. |
| MIG-01 | Implementação parcial local em `feat/mig-01`, em `C:/Users/cassi/orca/workspaces/hardware-manager/mig-01`. Base inicial `577442a`. Preservar o avanço e retomar após preparar o contrato do parser e confirmar a ordem de integração. |

## Pendências e responsáveis

| Frentes | Antigravity | Claude Code | Codex |
| --- | --- | --- | --- |
| FIN-01, próximo marco | Corrigir as duas lacunas do [parecer](REVISOES.md#fin-01--revisão-técnica-inicial--11122026) e exercitar a jornada integrada no App com Supabase. | Análise em Opus 5.5 High e primeiro incremento de UI em Sonnet 5.5 High concluídos. Disponível para ajustes de componente após integração. | Reexecutou 49 testes de domínio, serviço e UI e sete de integração real. Reavaliar as correções antes de aprovar. |
| MIG-01 a MIG-05 | Parser, proveniência, revalidação, idempotência, importação/exportação e conciliação. | Assistente de arquivos, mapeamento, prévia editável, conflitos, histórico e reversão. | Revisar limites, precisão, deduplicação e corte, com ensaio privado só quando autorizado. |
| NEG-01 a NEG-04 | Reserva, sinal, venda, recebíveis, trocas e estornos, com transações e testes. | Jornadas de negociação, revisão, detalhe e recuperação de falhas. | Registrar decisões aplicáveis antes de cada tarefa e verificar competência, unicidade e origem. |
| BI-01 a BI-04 | Dados, contratos de métrica, consultas e exportação. | Dashboard, gráficos, rankings, filtros, relatórios e acessibilidade. | Validar fórmulas, recortes, amostras e reconciliação entre telas, fontes e exportação. |
| ALT, GAR, EST-04 e MVP | Alertas, sincronização, sessão, backup e módulos opcionais conforme decisões do backlog. | Visibilidade de pendências, UX entre dispositivos e acabamento. | Revisar escopo e resultados. Cássio valida Galaxy S25 Ultra, PC e notebook e aprova o aceite final. |

Os 30% Codex, 40% Antigravity e 30% Claude orientam responsabilidades. A ordem acompanha dependências e cota. Nesta rodada, a análise do frontend e a consolidação do backend foram iniciadas em paralelo e em checkouts separados. O frontend funcional da FIN-01 parte de um checkpoint que contém a interface parcial e o contrato. Codex acompanha e revisa somente a FIN-01 neste marco.

## Decisões e retomada

- Preserve React, TypeScript, Vite, Tailwind, Supabase e PostgreSQL, a direção visual D-21 e o mês da venda para lucro. O caixa segue pagamentos efetivos. Confira as [decisões registradas](DECISOES.md) antes de tocar em trocas de várias unidades, estornos, migração ou métricas.
- Com o Antigravity bloqueado pela cota, Codex pode assumir a tarefa de backend em andamento. Em troca de sessão ou conta autorizada, reconfirme o checkpoint remoto, a branch e o diff local antes de operar. Código escrito pelo Codex requer revisão por outro agente antes do aceite.
- Retome pela [entrega FIN-01](tarefas/FIN-01-RETOMADA.md), pelo [parecer de frontend](tarefas/FIN-01-PARECER-FRONTEND.md) e pelos prompts de [Antigravity](tarefas/FIN-01-ANTIGRAVITY.md) e [Claude Code](tarefas/FIN-01-CLAUDE.md). Em cada marco, registre SHA, testes, aceite, pendências e o responsável seguinte.
