# ALT-01 · Contrato de alertas internos e capital parado

Contrato compilável e backend da ALT-01 em `feat/alt-01`. O primeiro checkpoint (`62c6c43`, sobre `a79c20e`) fixou tipos, funções puras e a matriz de testes sintéticos em `src/alerts/`. O segundo acrescenta persistência, deduplicação durável, serviço Supabase e provas de integração. Referências: RF-09, CA-13, CA-14, D-08 e os contratos EST-02 e NEG-04. A trilha é independente dos rankings da BI-02. App, navegação e interface de alertas ficam fora deste documento.

## Decisões da primeira versão

| Tema | Regra |
| --- | --- |
| Faixas padrão | Saudável 0–15, atenção 16–30, parado 31–45, crítico a partir de 46 dias. Os limites são crescentes e configuráveis por categoria (`CategoryAgingPolicy`). Categoria sem política usa o padrão. |
| Idade | Dias de calendário do ciclo vigente (NEG-04), da entrada válida do ciclo até hoje no fuso da empresa. Em unidade que saiu, até a saída. Fuso ausente ou inválido cai em `America/Sao_Paulo`. |
| Sem data confiável | Entrada ausente, malformada, impossível ou futura, e saída futura, anterior à entrada ou ausente, sinalizam idade indisponível com o motivo. Não geram faixa nem aviso. A peça continua no estoque físico e em `report.unavailableAge`. |
| Custo | `costState` da EST-02. Custo zero declarado é valor conhecido. Custo pendente ou desconhecido conta a peça, não entra na soma e rebaixa a cobertura monetária. Estado contraditório (declarado sem valor, ou pendente com valor) é rejeitado em vez de gerar número fictício. |
| Capital | Custo e preço anunciado são totais separados, cada um com cobertura própria (`complete`, `partial`, `unavailable`, `empty`), em `bigint`. O total completo só existe com cobertura completa. Do contrário, expõe o subtotal conhecido. |
| Reservada e em manutenção | Continuam no estoque físico e na idade. Por padrão, suspendem novos avisos acionáveis. Avisos já abertos saem da fila acionável e permanecem no histórico com o motivo de suspensão visível (`suspensionReason`). A suspensão é derivada do status atual e da política, nunca persistida como resolução. Ao voltar a disponível, a faixa atual é reavaliada e o mesmo aviso reaparece sem duplicar a faixa/ciclo. A política da categoria pode habilitar cada estado. |
| Deduplicação | Chave durável `(empresa, unidade, ciclo, faixa)`, formato `empresa:unidade:c<ciclo>:faixa`. Aviso lido, adiado ou resolvido permanece como histórico e não é recriado na mesma faixa e ciclo. |
| Escalada | Ao entrar em faixa mais grave no mesmo ciclo, o aviso aberto da faixa inferior é encerrado como `superseded_by_higher_band` e o novo é criado. |
| Ausência longa | A verificação cria apenas o aviso da faixa atual. As faixas puladas ficam em `skippedLowerBands`, sem sequência retroativa. |
| Resolução | Venda, saída em troca e descarte resolvem os avisos ativos, inclusive lidos e adiados, e guardam o motivo. Resolução manual aceita observação de até 240 caracteres. Ciclo novo encerra os avisos do anterior e recomeça a avaliação. |
| Gatilho | Verificação ao abrir o app e sob demanda (`StockAlertsService.evaluateOnAppOpen`). Push e rotina em segundo plano ficam fora do checkpoint. |

## Superfície do contrato

- `types.ts`: faixas, políticas, `StockAlertRecord`, `StockAgingAlertCandidate`, relatório, resultado da avaliação e a interface `StockAlertsService`.
- `domain.ts`: `classifyAgingBand`, `evaluateCycleAge`, `resolveCategoryAgingPolicy`, `evaluateStockAgingAlerts`, `aggregateMonetaryCoverage`, `markStockAlertRead`, `snoozeStockAlert`, `resolveStockAlertManually` e `alertCandidateFromInventoryListItem`, que converte a linha da EST-02/NEG-04.
- `evaluateStockAgingAlerts` é pura: recebe candidatos, alertas existentes e políticas, e devolve o estado final, o que mudou e o relatório. A persistência e a unicidade durável pertencem ao backend futuro.

## Matriz de testes

`src/alerts/domain.test.ts`, 55 casos sintéticos: fronteiras 15/16, 30/31 e 45/46, limites por categoria, datas inválidas e futuras, fuso, troca de ciclo, verificação repetida, ausência longa, escalada, leitura, adiamento e reabertura, resolução por venda, troca e descarte, reserva e manutenção (padrão e política), retorno ao disponível, custo nulo contra zero, preço anunciado e capital separados, e a conversão da EST-02/NEG-04.

## Backend (migration `20261212040000_alt01_stock_aging_alerts.sql`)

Aditiva sobre `20261212030000`. Não altera tabelas, colunas, comandos nem leitores existentes. App, navegação e `src/components/alerts/**` ficam com a interface.

| Elemento | Papel |
| --- | --- |
| `stock_alerts` | Aviso persistido. `UNIQUE (company_id, item_id, cycle_number, band)` é a deduplicação durável. Resolvido é imutável, nada é apagado e as transições seguem unread/read/snoozed para resolved. |
| `stock_alert_events` | Trilha append-only (criado, lido, adiado, reaberto, resolvido), com ator `user` ou `system`. |
| `stock_aging_category_policies` | Limites crescentes por categoria (chave normalizada por `lower(btrim)`), flags de reservada e manutenção e versão otimista. |
| `stock_alert_evaluations` | Última verificação da empresa: dia de negócio, fuso, gatilho, contagem e efeitos. |
| Gatilho em `inventory_items` | Venda, saída em troca e descarte resolvem os avisos ativos na mesma transação (`sold`, `traded_out`, `discarded`). A avaliação repete a regra como rede de segurança. |

Todas as RPCs são `SECURITY DEFINER` com `search_path = pg_catalog`, exigem sessão e vínculo ativo e são executáveis só por `authenticated`. As tabelas têm RLS forçada e `authenticated` só lê. Nenhuma RPC recebe lista de unidades: a avaliação lê o estoque canônico inteiro, então ausência em um recorte nunca comprova saída. O dia de negócio vem de `companies.timezone`, com fallback `America/Sao_Paulo`. A avaliação toma um advisory lock por empresa e insere com `ON CONFLICT DO NOTHING`, então avaliações concorrentes não duplicam a faixa/ciclo.

### Contrato de montagem para a interface

Serviço: `createSupabaseStockAlertsService(client)` em `src/alerts`, que implementa `StockAlertsService`. Resultados seguem `StockAlertResult<T>` com os códigos `session_expired`, `forbidden`, `validation`, `not_found`, `already_resolved`, `version_conflict` (com `currentVersion`), `conflict`, `network` e `unknown`.

| Chamada | Uso |
| --- | --- |
| `evaluateOnAppOpen({ companyId, trigger })` | Ao abrir o app (`app_open`) e no botão de atualizar (`manual_refresh`). Devolve contagens (`createdCount`, `resolvedCount`, `reopenedCount`, `actionableCount`, `unreadCount`, `suspendedCount`), `businessDate` e `timezone`. Chame antes de listar. |
| `listAlerts(companyId, { status, band, category?, page, limit? })` | `status`: `actionable` (fila), `all`, `unread`, `read`, `snoozed`, `resolved` ou `suspended`. Página 1-based, limite padrão 25 e máximo 100. Ordem: faixa mais grave, depois mais recente. `total` é do recorte filtrado. `counts` é da empresa inteira (fila, não lidos, adiados, suspensos, resolvidos e fila por faixa) e não muda com filtro ou página. |
| Item da lista (`StockAlertListItem`) | `isActionable`, `suspensionReason` (`reserved` ou `in_maintenance`, nulo quando elegível ou resolvido), `itemOperationalStatus`, `skippedLowerBands`, `policySnapshot`, `snoozeCount`, `resolutionReason` e `version`. Mostre o motivo de suspensão como informação derivada e não como resolução. |
| `markAlertRead`, `snoozeAlert`, `resolveAlert` | Devolvem o item atualizado. Adiamento exige data de negócio futura em até 365 dias, resolução aceita observação de até 240 caracteres. Aviso resolvido responde `already_resolved`. |
| `getAgingReport(companyId, { category? })` | Estoque físico e capital parado. Cada recorte traz `costCapital` e `estimatedSaleValue` separados, em `bigint`, com `coverageStatus` (`complete`, `partial`, `unavailable`, `empty`), `knownItemCount`, `declaredZeroItemCount` e `knownSubtotalCents`. Exiba `completeTotalCents` só quando completo. Recortes: físico, atenção ou mais, parado ou crítico, crítico, suspensos, idade indisponível (com motivos), por faixa e por categoria. |
| `listCategoryPolicies`, `upsertCategoryPolicy`, `deleteCategoryPolicy` | Atualizar ou remover exige `expectedVersion`. Cada mudança reavalia a fila na mesma transação e devolve a avaliação. A fila passa a apontar para a faixa atual, os avisos antigos vão ao histórico (`superseded_by_higher_band`, `superseded_by_policy_change` ou `reclassified_healthy`) e a deduplicação impede recriar faixa já resolvida no ciclo. |

## Evidências

- Unitários: `src/alerts/domain.test.ts` (60 casos) e `src/alerts/supabaseStockAlertsService.test.ts` (8 casos).
- Integração real: `tests/integration/supabase-alt01-alerts.test.ts` (18 casos: faixas, repetição, ausência longa, escalada, datas, custo nulo contra zero, capital separado, fuso, transições, saídas, ciclo novo, D-08, política, concorrência, recorte parcial, paridade com o domínio puro e isolamento entre empresas) e `tests/integration/supabase-alt01-upgrade.test.ts` (upgrade sobre as 28 migrations anteriores, grants, RLS forçada e execução sobre dados existentes).
- A criação protege cada unidade candidata até o fim da avaliação. Unidades bloqueadas por outra operação ficam para a próxima avaliação. Os testes cobrem tanto a saída iniciada antes da avaliação quanto a saída que aguarda a criação do aviso e o resolve na própria transação.
- A lista de evidências de RLS, grants e rotinas do workflow `ci-supabase.yml` inclui as tabelas e RPCs novas.

## Pendências e pontos para revisão

1. Fixtures de ciclo 2 usam sessão em modo réplica porque a devolução real exige uma linha de venda. A integração com o fluxo de devolução da NEG-04 por RPC fica para a interface ou para a revisão.
2. Verificação com o app fechado, push e rotina em segundo plano permanecem fora do checkpoint (D-15).
3. A categoria do aviso e a política usam a categoria atual da unidade. Renomear a categoria de uma unidade muda a política aplicada na próxima verificação.
4. Aviso resolvido numa faixa não volta mesmo que a política da categoria mude e a unidade retorne a essa faixa no mesmo ciclo. É a deduplicação durável pedida.
5. Dado corrompido na entrada do domínio puro (custo contraditório, empresa divergente, ciclo inválido) lança `StockAlertValidationError`. No banco, esses estados são impedidos por constraints.
