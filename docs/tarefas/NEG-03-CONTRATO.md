# NEG-03 · Contrato de integração de trocas rastreáveis

Base técnica `bd436606b648acb2ba25c33dc79ab6526779834e` (`origin/feat/neg-02`), branch de trabalho `feat/neg-03`. Referência documental (preservando o histórico sem merge): `origin/docs/equipe-frontend` (`28939f7` e `13511ff6c915cca3b6f86265de7b7307eec85493`, que registra a aprovação parcial de D-07 por Cássio). Escopo: RF-06, seção 4.4 atualizada, CA-09, CA-10, CA-51 e confirmações de D-07 e D-22.

Antigravity publica primeiro este checkpoint compilável de contrato e testes focados em `src/domain/exchanges.ts`, `src/exchanges/types.ts` e `src/exchanges/pendingExchangeCommandStorage.ts`, sem migration, sem alterações em `src/App.tsx` e sem tocar na pasta reservada `src/components/exchanges/**`. Após a validação do SHA pelo Codex, o backend/integração (`feat/neg-03`) e a interface (`src/components/exchanges/**` por Claude, em worktree separado) podem avançar em paralelo a partir desta referência única.

---

## 1. Operações do contrato (`ExchangesService`)

| Operação | Método e entradas principais | Resultado, erros e garantias |
| --- | --- | --- |
| Listar trocas | `listExchanges(companyId, query?)` | Página ordenada com `businessDate`, `timezone`, `totals: ExchangeTotalsSummary` em `AggregateMoneyCents` (`bigint`), filtros (`bootFilter`, `resaleStatus`, período e busca) e paginação zero-based. |
| Consultar unidades elegíveis | `queryEligibleItems(companyId, query?)`, `getEligibleItemsByIds(companyId, itemIds)` | Reutiliza `InventoryListItem` da EST-02/EST-03 para unidades `available` com custo-base conhecido (`allocatedCostCents !== null`). A consulta pontual por IDs (ex.: atalho vindo do Estoque) separa `items` elegíveis de `ineligibleItems` com motivo tipado (`reserved`, `already_exited`, `not_available`, `unknown_cost_pending_decision`, `not_found`). |
| Revisar valores, rateio e versões | `reviewExchange(ReviewExchangeInput)` | Conferência autoritativa no servidor sob RLS antes da confirmação: verifica versões vigentes, custos atuais (`allocated + direct`), regra de origem (aquisição conhecida e idêntica em trocas múltiplas; 1:1 com custo conhecido preserva `originAcquisitionId = null` rastreável à unidade entregue), datas no fuso da empresa (`exchangeDate`/`boot.effectiveDate <= businessDate`, `exchangeDate >= entry_date` conhecida), disponibilidade dos SKUs propostos, sugestão proporcional padrão (ou fechamento exato do ajuste manual) e lista de `blockingIssues` tipadas. |
| Confirmar troca | `confirmExchange(ConfirmExchangeInput)` | Comando atômico e idempotente (`allocationConfirmedByUser: true` obrigatório). Revalida no servidor fuso/datas, origem, elegibilidade e versões; retira unidades entregues (`available -> traded`, evento `traded_out`, `version + 1`), incorpora unidades recebidas (`pending_inspection` ou `available`, evento `traded_in`, `originAcquisitionId` herdado sem inventar compra externa), grava o rateio exato de custo e volta e cria no máximo um lançamento de entrada em `cash_entries` (`exchange_boot_receipt`) quando `boot.kind === 'received_now'`. |
| Consultar detalhe e linhagem | `getExchangeDetail(companyId, exchangeId)`, `getItemLineage(companyId, itemId)` | Detalhe completo (`exchange`, `deliveredLines`, `receivedLines`, `bootSettlement`, `originAllocations`, `lineage`, `downstreamResales`, `postConfirmationAdjustmentStatus`) e trilha completa da origem até as unidades atuais ou revendas finais, separando lucro por mês (competência), resumo de valor no nível da venda e origem temporal comprovada de cada movimento real de caixa em `lineage.cashEvents` (deduplicado por `cashEntryId`). |
| Recuperar resultado incerto | `checkCommandResult(companyId, commandType, idempotencyKey)`, `abandonCommand(companyId, commandType, idempotencyKey)` | Cobre `confirm_exchange` com `in_progress`, `not_found`, `abandoned` e `completed` + recibo `ConfirmExchangeResult`. Marcadores estritamente opacos em `src/exchanges/pendingExchangeCommandStorage.ts` (`hm.neg03.pending-command.v1`), gravados e confirmados em `sessionStorage` antes do envio, sem persistir valores, contraparte, SKU ou notas. |

### Catálogo de erros (`ExchangeErrorCode`)

- **Determinísticos (`isUncertainExchangeOutcome === false`):** `session_expired`, `forbidden`, `not_found`, `validation`, `allocation_confirmation_required`, `allocation_mismatch`, `item_unavailable`, `item_reserved` (com `conflictingReservationId`), `sku_conflict` (com `conflictingSku`), `version_conflict` (com `currentVersion` e `conflictingItemIds`), `cost_unknown_pending_decision`, `boot_exceeds_origin_cost`, `pending_decision_scope` (com `pendingDecisionId` e `scopeGuardReason`), `idempotency_conflict`, `command_abandoned`.
- **Resultado incerto (`isUncertainExchangeOutcome === true`):** `network` e `unknown`. Mantêm o marcador opaco ativo para reconciliação via `checkCommandResult` ou abandono definitivo via `abandonCommand`.

---

## 2. Jornadas aprovadas, preservação de origem e reconciliação (CA-09 e CA-51)

### 2.1 Como a unidade recebida e sua revenda preservam origem, custo e caixa sem duplicação

1. **Sem nova compra externa e regra explícita de origem:** nenhuma linha é criada em `public.acquisitions`.
   - Em **troca múltipla** (`deliveredCount > 1` ou `receivedCount > 1`), todas as unidades entregues devem possuir `origin_acquisition_id` **conhecido e idêntico** (`traceabilityKind = 'acquisition'`, `shareBasisPoints = 10000`). Dois `origin_acquisition_id = NULL` **nunca** são tratados como um único lote (bloqueado por `unknown_origin_acquisition_for_multi_exchange_pending_d07`).
   - Em **troca 1:1 com custo-base conhecido** (`allocatedCostCents !== null`) e `origin_acquisition_id = NULL`, o fluxo é preservado sem inventar aquisição (`preservedOriginAcquisitionId = null`), mantendo rastreabilidade explícita à unidade entregue (`traceabilityKind = 'delivered_item_only'`, `originDeliveredItemId`).
2. **Sem receita nem lucro na troca:** na data da troca (`exchangeDate`), `recognizedRevenueOnExchangeCents = 0` e `recognizedProfitOnExchangeCents = 0`.
3. **Volta única no caixa e na apuração:** quando há volta efetivamente recebida (`boot.kind === 'received_now'`), cria-se uma única entrada em `cash_entries` (`exchange_boot_receipt`, `entry_direction = 'inflow'`) na `boot.effectiveDate` informada (independente da `exchangeDate`, jamais inferida quando ausente). Cada unidade recebida recebe sua parcela exata do custo de origem (`allocatedOriginCostCents`) e da volta (`allocatedBootReceivedCents`), formando seu **custo carregado líquido**:
   - `carriedCostBasisCents = allocatedOriginCostCents - allocatedBootReceivedCents` (`>= 0`), gravado em `inventory_items.allocated_cost_cents` da unidade recebida.
4. **Revenda futura (NEG-02) sem duplicar volta nem imputar data de caixa:** ao revender uma unidade recebida em qualquer mês futuro (com eventuais custos diretos pós-troca de EST-03), o lucro gerencial realizado exclusivamente no mês da revenda (`deliveryDate`) é:
   - `profit = resaleNetRevenue - (carriedCostBasis + postTradeDirectCost)`
   - Identidade equivalente: `profit = resaleNetRevenue + allocatedBootReceived - allocatedOriginCost - postTradeDirectCost`.
   - A volta já foi abatida uma única vez na formação de `carriedCostBasisCents` e já entrou uma única vez em `cash_entries` na `boot.effectiveDate`. Na revenda, somente os movimentos reais de recebimento em `cash_entries` (`sale_receipt` e eventuais sinais reaproveitados de reserva convertida) compõem o caixa efetivo, cada um em sua própria `effective_date` comprovada.
   - **Proibição de imputação de data:** nunca usar `resaleDeliveryDate` (nem `exchangeDate`) como data de caixa quando a data efetiva estiver ausente, nem colapsar duas ou mais parcelas de meses distintos em uma única data agregada.
5. **Distinção entre resumo de valor e origem temporal comprovada — e deduplicação de venda em kit:**
   - **Resumo de valor:** campos como `ExchangeDownstreamResaleSummary.saleCashCollectedCents`, `saleReceivableRemainingCents`, `ExchangeUnitResaleResult.resaleCashCollectedCents` e os totais de `ExchangeLineageChainSummary` expressam apenas valores monetários (sem carregar uma data única agregada). Em `downstreamResales`, `saleCashCollectedCents` pertence ao nível da venda (`saleId`), não à linha (`saleLineId`), acompanhado de `saleLineCount`, `saleIncludesExternalItems` e `saleCashReceiptCount` — a interface e os relatórios **nunca devem somar `saleCashCollectedCents` entre linhas da mesma venda**.
   - **Origem temporal comprovada:** `ExchangeLineageChain.cashEvents` (`ExchangeLineageCashEvent[]`, espelhado por `ExchangeChainCashEvent[]` no domínio) lista cada lançamento real de `public.cash_entries` com sua `effectiveDate` individual, inclusive várias parcelas em meses distintos.
   - **Como evitar duplicar dinheiro de venda de kit na linhagem:** na NEG-02, recebimentos (`sale_receipt` e sinais reaproveitados) vinculam-se a `sale_id`, não a `sale_line_id`. Portanto:
     1. Toda consulta de linhagem deduplica eventos estritamente por `DISTINCT cash_entries.id` (`cashEntryId`), agregando todas as unidades desta linhagem alcançadas por aquele lançamento em `relatedItemIds`.
     2. Quando um kit contém **somente unidades desta linhagem** (ex.: GPU B + Fonte B vendidas na mesma venda `sale-kit-1`), cada `cash_entry` recebe `attributionScope = 'exchange_lineage_only'` e entra **exatamente uma vez** em `lineage.cashEvents`, `totalSaleCashCollectedCents` e `totalCashCollectedCents`.
     3. Quando um kit combina unidades desta linhagem com **unidades externas** (ex.: GPU B + SSD de outra compra na mesma venda), cada `cash_entry` entra uma única vez em `lineage.cashEvents` com `attributionScope = 'shared_kit_sale'` e é consolidado separadamente em `sharedKitSaleCashCollectedCents` (`hasSharedKitSaleCashEvents = true`), sem superestimar o caixa exclusivo da linhagem e sem inventar rateio arbitrário de caixa por linha.
6. **Trocas encadeadas (múltiplos saltos):** se uma unidade recebida sofrer reparo EST-03 e entrar em uma nova troca antes da revenda, sua nova base de origem é `carriedCostBasisCents + postTradeDirectCostCents`, preservando o mesmo `origin_acquisition_id` raiz (ou a cadeia de `origin_exchange_id` no caso 1:1 sem aquisição) e fechando a cadeia ao centavo na venda final.

### 2.2 Cenários cobertos no domínio e nos testes focados

- **Troca 1:1 sem volta (`boot.kind = 'none'`):** custo de origem (alocação + custos diretos EST-03 da peça entregue) integralmente preservado em `carriedCostBasisCents`; zero caixa (`createsCashEntry = false`), zero recuperação na troca e lucro/prejuízo reconhecido exclusivamente no mês da revenda futura.
- **CA-51 (troca 1:1 com volta recebida na data efetiva):**
  - Peça entregue com custo de origem `R$ 1.000,00`, trocada por outra peça + `R$ 300,00` de volta recebida na data efetiva.
  - Na troca: caixa `+R$ 300,00` (`exchange_boot_receipt`), recuperação `+R$ 300,00`, saldo a recuperar `R$ 700,00`, custo carregado `R$ 700,00`, lucro na troca `R$ 0,00`.
  - Na revenda da peça recebida em outro mês por `R$ 900,00` à vista sem despesas adicionais: caixa `+R$ 900,00` (total acumulado da cadeia `R$ 1.200,00`), recupera os `R$ 700,00` restantes e reconhece **`R$ 200,00` de lucro gerencial somente no mês da revenda**.
- **CA-09 e seção 4.4 atualizada (`13511ff` — D-07 parcial: rateio proporcional padrão com ajuste manual na conferência):**
  - GPU A + fonte A do mesmo lote (custo combinado `R$ 1.500,00`) trocadas por GPU B (`R$ 1.600,00` atribuídos) + fonte B (`R$ 200,00` atribuídos) + `R$ 550,00` de volta recebida.
  - **Proporcional padrão** (maior resto em `BigInt`, desempate pelo menor índice):
    - GPU B: custo `R$ 1.333,33`, volta `R$ 488,89`, custo carregado `R$ 844,44`.
    - Fonte B: custo `R$ 166,67`, volta `R$ 61,11`, custo carregado `R$ 105,56`.
    - Caixa na troca: uma única entrada de `R$ 550,00` (nunca `R$ 2.350,00`).
    - Revenda da GPU B por `R$ 1.700,00` à vista: lucro de **`R$ 855,56`** no mês dessa venda, caixa acumulado da cadeia `R$ 2.250,00` e fonte B permanece em estoque.
    - Revenda da fonte B por `R$ 225,00` no mês seguinte: lucro de **`R$ 119,44`** no mês dessa venda; resultado total fechado da cadeia **`R$ 975,00`**.
  - **Ajuste manual na conferência (`allocationMode: 'manual'`):** o proprietário pode ajustar custo e/ou volta por unidade recebida durante a revisão, mantendo fechamento exato em centavos (`sum(custo) === originCostBasisTotal` e `sum(volta) === bootReceivedCents`), exibindo a sugestão proporcional como referência e exigindo confirmação explícita (`allocationConfirmedByUser: true`).

---

## 3. Separação entre custo de origem, custo carregado, valor atribuído, caixa e recuperação

| Conceito | Significado no contrato | Onde nasce / muda | O que nunca pode fazer |
| --- | --- | --- | --- |
| **Custo de origem** (`originCostBasisTotalCents` / `allocatedOriginCostCents`) | Capital real imobilizado nas unidades entregues (custo-base da aquisição + custos diretos pré-venda EST-03). | Herdado das unidades entregues e distribuído entre as recebidas. | Nunca é substituído pelo valor comercial atribuído na troca nem gera nova aquisição. |
| **Custo carregado líquido** (`carriedCostBasisCents`) | Parcela ainda não recuperada do custo de origem após abater a volta recebida (`allocatedOriginCost - allocatedBoot >= 0`). | Gravado em `inventory_items.allocated_cost_cents` da unidade recebida. | Nunca soma a volta duas vezes nem aceita valor negativo antes de decisão sobre excesso de volta. |
| **Valor atribuído / acordado** (`agreedValueCents`) | Avaliação comercial negociada para conferência da contrapartida (RF-06 §3.6) e peso do rateio proporcional (D-07). | Informado na revisão e confirmado pelo proprietário (`recebidos + volta` vs `entregues`). | Nunca entra em `cash_entries`, nunca gera receita ou lucro na troca e nunca sobrescreve o custo contábil. |
| **Caixa efetivo** (`cashInflowCents` / `cash_entries`) | Dinheiro efetivamente movimentado na data efetiva (`boot.effectiveDate`). | Uma única entrada `exchange_boot_receipt` apenas quando `bootReceivedCents > 0`. | Nunca registra o valor total acordado da troca nem lança entrada quando `boot.kind === 'none'`. |
| **Recuperação de capital** (`recoveryDeltaOnExchangeCents` / `remainingCostToRecoverCents`) | Medida temporal distinta do mês do lucro (D-22): abate o custo a recuperar na data efetiva da volta e nos recebimentos das revendas. | Atualizada nas datas efetivas de caixa (volta e revendas). | Não se confunde com o mês do lucro gerencial e não congela o indicador definitivo de D-22 para compras parceladas/contraprestação não monetária. |

---

## 4. Regras decididas vs pendências explicitamente não congeladas

O contrato adota formato extensível em arrays (`deliveredItems`, `receivedItems`, `originAllocations` em basis points `10000`) sem pares fixos 1:1 e sem arquitetura desnecessária, mantendo **guardas explícitos** (`ExchangeScopeGuardReason`) para tudo o que segue pendente de decisão de Cássio:

| Tema | Situação | Comportamento no contrato |
| --- | --- | --- |
| Troca 1:1 sem volta e com volta recebida na data efetiva (CA-51) | **Aprovado** (D-07 / D-22) | Suportado integralmente no domínio e no contrato de serviço; preserva também 1:1 com custo conhecido e `originAcquisitionId === null` sem inventar compra, rastreável à unidade entregue (`delivered_item_only`). |
| Múltiplas unidades de uma mesma origem com rateio proporcional padrão + ajuste manual na conferência (CA-09) | **Aprovado** (D-07 parcial · `13511ff`) | Suportado com fechamento exato em centavos, `BigInt` maior resto, `allocationConfirmedByUser: true` e **exigência de `originAcquisitionId` conhecido e idêntico** em todas as unidades entregues. |
| Troca múltipla com unidade(s) sem origem de aquisição (`originAcquisitionId === null`) | **Pendente** (D-07 complementos) | Bloqueado por `unknown_origin_acquisition_for_multi_exchange_pending_d07` (`pending_decision_scope`); dois `null` jamais são agrupados como um único lote. |
| Correção / ajuste após confirmar a troca | **Pendente** (D-07 complementos) | **Sem comando de edição pós-confirmação** em `ExchangesService`; `ExchangeDetail.postConfirmationAdjustmentStatus = 'pending_d07_approval'`. |
| Unidades entregues vindas de lotes de aquisição distintos (multi-lote) | **Pendente** (D-07 complementos) | Bloqueado por `multi_origin_pending_d07` (`pending_decision_scope`), preservando `originAllocations[]` pronto para evolução aditiva. |
| Custo de origem nulo / pendente (`allocatedCostCents === null`) | **Pendente** | Bloqueado por `unknown_origin_cost_pending_decision` / `cost_unknown_pending_decision`; nunca convertido em zero nem substituído por valor atribuído. |
| Volta a pagar pelo negócio (`paid_now`) ou volta pendente / a receber depois (`deferred`) | **Pendente** (D-07 / D-22) | Fora de `ConfirmExchangeBootInput`; diagnosticados na revisão como `boot_paid_pending_decision` e `boot_deferred_pending_d07`. |
| Excesso de volta sobre o custo de origem (total ou por unidade recebida, inclusive bordas de arredondamento) | **Pendente** (D-07 complementos) | Bloqueado por `boot_exceeds_origin_cost_pending_d07` / `boot_exceeds_origin_cost` sem inventar ganho na troca ou custo negativo. |
| Despesas compartilhadas ou acessórias na troca | **Pendente** (D-05 / D-07) | Bloqueado por `shared_exchange_expense_pending_d05_d07`; custos diretos individuais pré-venda continuam no fluxo aprovado de EST-03. |
| Indicador definitivo de recuperação de investimento (compras parceladas e contraprestação não monetária) | **Pendente** (D-22) | Expostos apenas fatos objetivos de caixa/recuperação da cadeia, com `definitiveInvestmentRecoveryMetricStatus = 'pending_d22_approval'`. |

---

## 5. Validação das entidades e transições existentes

Auditoria realizada sobre as migrations `000100..001500` e `src/domain/**`:

- **`public.inventory_items`:** já possui `operational_status = 'traded'` (saída definitiva, `is_physical = false`, `is_available = false`), `'pending_inspection'` e `'available'` (estados iniciais válidos da unidade recebida), `version` (trava otimista), `origin_acquisition_id` opcional com FK composta `(company_id, origin_acquisition_id)`, `allocated_cost_cents >= 0` (compatível com `carriedCostBasisCents >= 0`) e unicidade case-insensitive de SKU por empresa (`idx_inventory_items_company_sku_ci`).
- **`public.inventory_item_events`:** já possui `event_type` `'traded_out'` e `'traded_in'` com trigger imutável append-only. `query_inventory_items` (EST-02/03) já deriva `exit_date` para `operational_status = 'traded'`.
- **`EST-02` e `EST-03`:** `change_inventory_item_listed_price` e `record_inventory_item_technical_event` já bloqueiam unidades em status `'traded'`.
- **`EST-01` (`complete_acquisition_cost_allocation`):** **ponto de atenção identificado.** O comando de alocação inicial da compra trava todas as linhas de `inventory_items` com `origin_acquisition_id = p_acquisition_id`. Exigir custo-base conhecido na troca impede trocar peça de compra ainda pendente de alocação, e a futura migration da NEG-03 deve identificar unidades nascidas de troca (`origin_exchange_id` ou vínculo em `exchange_lines`) para que consultas de aquisição distingam claramente itens da compra original de descendentes de troca.
- **`NEG-01` e `NEG-02`:** reservas e vendas competem pela mesma linha de `public.inventory_items` com `operational_status = 'available'` e trava otimista `version`. `public.sale_lines` já impede revenda duplicada (`UNIQUE (company_id, item_id)`), mas sua constraint `cost_origin` hoje aceita apenas origens de aquisição/direto e precisará de evolução aditiva para sinalizar custo carregado de troca.
- **`public.cash_entries` (FIN-01 / NEG-01 / NEG-02):** já é a trilha única de caixa com vínculos exclusivos tipados; evoluirá aditivamente sem tabela paralela.
- **`internal.command_executions` (FND-03):** já provê idempotência por `(company_id, command_type, idempotency_key)`, hash de payload (`idempotency_conflict`), recibo imutável e tombstone (`abandoned`).

---

## 6. Atomicidade (CA-10), concorrência, RLS, data efetiva e retomada

- **Atomicidade (CA-10):** `confirm_exchange` executará em uma única transação PostgreSQL (`SECURITY DEFINER`, `SET search_path = pg_catalog`): `internal.begin_idempotent_command` → lock `FOR UPDATE` das unidades entregues em ordem determinística de `id` → validação de elegibilidade, versão, origem única, custos, SKUs recebidos e fechamento exato do rateio → atualização das entregues (`operational_status = 'traded'`, `version = version + 1`) + eventos `traded_out` → inserção das unidades recebidas + eventos `traded_in` → inserção de `exchanges`, `exchange_lines`, `exchange_origin_allocations` → inserção de `exchange_boot_settlements` e lançamento único em `cash_entries` somente quando `boot.kind === 'received_now'` → `internal.complete_idempotent_command`. Qualquer erro (inclusive ao inserir unidade recebida ou colisão de SKU) provoca rollback integral, preservando estoque original e caixa.
- **Concorrência com venda (NEG-02) e reserva (NEG-01):** disputa serializada pelo lock `FOR UPDATE` ordenado em `public.inventory_items` + checagem de `operational_status = 'available'` e `version = expectedVersion` (mais `expectedOriginCostBasisCents` opcional contra evento técnico concorrente EST-03). Retorno determinístico: `item_reserved`, `item_unavailable` ou `version_conflict`.
- **RLS por empresa:** todas as novas tabelas em `public` com `ENABLE`/`FORCE ROW LEVEL SECURITY`, `REVOKE ALL` de escrita direta para `public/anon/authenticated`, `SELECT` restrito a membro `active` em `public.company_memberships`, FKs compostas `(company_id, ...)` e verificação de `auth.uid()` + vínculo ativo em toda RPC.
- **Data efetiva e validação obrigatória no servidor (fuso da empresa):**
  - Tanto `review_exchange` quanto `confirm_exchange` resolvem obrigatoriamente `businessDate` (`v_today`) no fuso horário da empresa (`public.companies.timezone`, fallback `America/Sao_Paulo`, idêntico a FIN-01/NEG-01/NEG-02).
  - **Bloqueio de data futura:** `exchangeDate > businessDate` e, quando `boot.kind === 'received_now'`, `boot.effectiveDate > businessDate` são rejeitados no servidor com erro determinístico `validation`.
  - **Bloqueio de saída anterior à entrada conhecida:** para cada unidade entregue cujo `inventory_items.entry_date` seja conhecido (`IS NOT NULL`), exigir `exchangeDate >= entry_date` no servidor (erro determinístico `validation`). Quando `entry_date` for `NULL`, **nunca pressupor nem imputar data ausente** (nem substituir por `created_at` ou data da aquisição).
  - **Independência da data efetiva da volta:** `boot.effectiveDate` define exclusivamente a data do movimento em `cash_entries` (`exchange_boot_receipt`) e o marco temporal da recuperação pela volta; é **independente** de `exchangeDate` (pode ser anterior, igual ou posterior a `exchangeDate`, desde que `<= businessDate`) e **obrigatória** quando `boot.kind === 'received_now'`, sem nunca ser inferida de `exchangeDate` quando ausente.
  - **Separação temporal:** `exchangeDate` (ISO `YYYY-MM-DD`, calendário real) define `entry_date` das unidades recebidas e `business_date` dos eventos `traded_out`/`traded_in`; a competência do lucro pertence exclusivamente à `deliveryDate` de cada revenda futura; os recebimentos de revenda permanecem em suas `effective_date` reais de `cash_entries` (sem imputação pela entrega).
- **Retomada após resultado incerto:** gravar e confirmar o marcador opaco `hm.neg03.pending-command.v1` em `sessionStorage` antes do envio; em falha de rede/desconhecida ou após recarga, manter trava recuperável consultando `checkCommandResult` pela chave original ou encerrando definitivamente via `abandonCommand`; limpar marcadores/controllers em troca de usuário ou empresa.

---

## 7. Mudanças futuras em Estoque, Vendas e Caixa (após aprovação do contrato)

- **Estoque (`EST-01`/`EST-02`/`EST-03`):** adicionar referência `originExchangeId` e `chainDepth` em `InventoryListItem` e `InventoryItemDetail` (distinguindo entrada direta de compra vs entrada por troca sem nova aquisição), link para `getItemLineage` / detalhe da troca, atalho "Trocar unidade(s)" para `ExchangesSection` e distinção de descendentes de troca na visualização de aquisições.
- **Vendas (`NEG-02`):** evoluir aditivamente `public.sale_lines.cost_origin` e `SaleLineCostOrigin` com `'exchange_carried_cost'` e `'exchange_carried_plus_direct_costs'`, expor `originExchangeId` na linha vendida e no detalhe da venda, mantendo `profit = netRevenue - (carriedCostBasis + postTradeDirectCost)` sem duplicar a volta.
- **Caixa / Financeiro (`FIN-01`):** evoluir aditivamente `public.cash_entries` com `entry_origin = 'exchange_boot_receipt'` (`entry_direction = 'inflow'`), colunas `origin_exchange_id` e `exchange_boot_settlement_id`, FKs compostas, índice único `UNIQUE (company_id, exchange_boot_settlement_id) WHERE exchange_boot_settlement_id IS NOT NULL`, e integrar `ExchangeCashOrigin` em `src/domain/finance.ts` e `FinanceService`.

---

## 8. Montagem da UI, ownership de arquivos e ordem de integração

- **Pasta reservada para Claude:** `src/components/exchanges/**` (não criada nem alterada neste checkpoint).
- **Nome final proposto:** `ExchangesSection` em `src/components/exchanges/ExchangesSection.tsx`, seguindo `ExchangesSectionProps` em `src/exchanges/types.ts`. Caso a UI adote controller fora do React para reconciliação (como `pendingSaleController.ts`), exportar `resetAllPendingExchangeControllers()` em `src/components/exchanges/pendingExchangeController.ts`.
- **Navegação futura:** destino `'trocas'` em `src/app/navigation.ts` e `src/App.tsx` (integrado pelo Antigravity, avaliando a ergonomia da barra inferior mobile em 320/390 px ao incluir o novo destino).

### Divisão de responsabilidades (ownership)

| Lead | Arquivos e responsabilidades |
| --- | --- |
| **Antigravity** | `src/domain/exchanges.ts`, `src/exchanges/**`, migration aditiva da NEG-03 (`public.exchanges`, `exchange_lines`, `exchange_origin_allocations`, `exchange_boot_settlements`, RPCs e evolução aditiva de `cash_entries`/`sale_lines`), evolução de `src/domain/finance.ts`/`src/finance/**`/`src/sales/**`/`src/inventory/**`, integração em `src/App.tsx` e `src/app/navigation.ts`, testes de banco/integração (Supabase efêmero) e E2E no App real. |
| **Claude** | `src/components/exchanges/**` (`ExchangesSection.tsx`, fluxo de seleção, revisão com rateio proporcional/manual, confirmação explícita, detalhe/linhagem e painel de reconciliação) e testes de interface/acessibilidade dessa pasta, consumindo exclusivamente `src/exchanges/types.ts`, `src/exchanges/pendingExchangeCommandStorage.ts`, `src/domain/exchanges.ts` e utilitários compartilhados do design system. |
| **Codex** | Validação independente deste checkpoint de contrato antes da abertura paralela e revisão final do SHA integrado em `feat/neg-03`. |

### Ordem de integração

1. **Checkpoint de contrato (atual):** publicado em `feat/neg-03` sobre `bd43660`; Codex valida contrato, testes e limites de D-07/D-22.
2. **Implementação paralela sobre o SHA aprovado:** Antigravity implementa migration aditiva, `SupabaseExchangesService` e testes de integração na `feat/neg-03`; Claude implementa `src/components/exchanges/**` e testes de UI na `feat/neg-03-frontend` em worktree separado.
3. **Integração na branch de trabalho:** Antigravity incorpora `feat/neg-03-frontend` em `feat/neg-03` preservando autoria Claude, liga `ExchangesSection` no `App.tsx`/Estoque/Vendas/Financeiro e executa suíte completa (unitários, integração com Supabase efêmero e E2E desktop/320 px).
4. **Parecer e aceite:** Codex revisa o SHA integrado em `feat/neg-03`; Cássio decide pendências abertas de D-07/D-22 e eventual promoção para `main`.

---

## 9. Matriz planejada de RPCs e testes do backend (referência pré-migration)

> Esta seção organiza a implementação planejada para a etapa seguinte **sem criar migration nem novos fluxos** antes da aprovação deste contrato pelo Codex.

### 9.1 Matriz de RPCs (`SECURITY DEFINER`, `SET search_path = pg_catalog`, RLS ativa)

| RPC PostgreSQL | Método em `ExchangesService` | Validações e garantias obrigatórias no servidor |
| --- | --- | --- |
| `public.list_exchanges` | `listExchanges` | Vínculo ativo em `company_memberships`; resolve `businessDate` no fuso da empresa (fallback `America/Sao_Paulo`); filtros (`bootFilter`, `resaleStatus`, período, busca), paginação zero-based e `totals` exatos em `AggregateMoneyCents`. |
| `public.query_eligible_exchange_items` | `queryEligibleItems` | Lista unidades `available` com `allocated_cost_cents IS NOT NULL`, paginadas com `businessDate`/`timezone`, filtro opcional por `origin_acquisition_id` e busca. |
| `public.get_eligible_exchange_items_by_ids` | `getEligibleItemsByIds` | Separa `items` elegíveis de `ineligibleItems` com motivos tipados (`reserved`, `already_exited`, `not_available`, `unknown_cost_pending_decision`, `not_found`) respeitando isolamento por empresa. |
| `public.review_exchange` | `reviewExchange` | Somente leitura autoritativa sob RLS: resolve `businessDate` no fuso da empresa; bloqueia `exchangeDate > businessDate`, `boot.effectiveDate > businessDate` (independente de `exchangeDate`, obrigatória se `received_now`), `exchangeDate < entry_date` conhecida (sem presumir `NULL`); verifica versões, custos (`allocated + direct`), origem única conhecida em trocas múltiplas vs 1:1 `delivered_item_only`, disponibilidade de SKUs (case-insensitive) e rateio proporcional/manual exato. |
| `public.confirm_exchange` | `confirmExchange` | Transação atômica + `internal.begin_idempotent_command` / `complete_idempotent_command`; `FOR UPDATE` ordenado em `inventory_items`; reexecuta todas as validações de data/fuso/origem/versão/SKU/rateio/`allocationConfirmedByUser = true`; atualiza entregues (`traded`, `version + 1`, `traded_out`), cria recebidas (`origin_exchange_id`, `chain_depth`, `traded_in`, sem nova `acquisition`), grava `exchanges`/`exchange_lines`/`exchange_origin_allocations` e no máximo 1 `exchange_boot_settlements` + 1 `cash_entries` (`exchange_boot_receipt`); rollback integral em qualquer falha (CA-10). |
| `public.get_exchange_detail` | `getExchangeDetail` | Retorna `exchange`, `deliveredLines`, `receivedLines`, `bootSettlement`, `originAllocations` (`acquisition` ou `delivered_item_only`), `downstreamResales` (resumo de valor por venda com `saleLineCount`, `saleIncludesExternalItems`, `saleCashReceiptCount`) e `lineage` completa. |
| `public.get_item_lineage` | `getItemLineage` | Percorre a cadeia de `origin_exchange_id` e `exchange_lines` até a raiz (`rootAcquisition` ou unidade entregue 1:1), dedupando `cashEvents` por `DISTINCT cash_entries.id` (preservando cada parcela na sua `effective_date` e classificando `exchange_lineage_only` vs `shared_kit_sale`) e agrupando lucro por competência (`realizedProfitByMonth`). |
| `public.check_exchange_command_result` | `checkCommandResult` | Consulta `internal.command_executions` para `confirm_exchange` sob isolamento de empresa (`in_progress`, `not_found`, `abandoned`, `completed` + recibo imutável). |
| `public.abandon_exchange_command` | `abandonCommand` | Registra tombstone `abandoned` em `internal.command_executions` ou devolve o recibo `completed` se a gravação já tiver confirmado no servidor. |

### 9.2 Matriz de testes planejados do backend (unitários + integração Supabase efêmero)

| Grupo de teste | Casos obrigatórios a cobrir na etapa de implementação |
| --- | --- |
| **Atomicidade e concorrência (CA-10)** | Rollback integral em colisão de SKU case-insensitive na 2ª peça recebida (estoque entregue e caixa intactos); conflito de versão (`version_conflict`), disputa simultânea com venda NEG-02 (`item_unavailable`) e com reserva ativa NEG-01 (`item_reserved` + `conflictingReservationId`); replay idempotente com mesmo payload e rejeição `idempotency_conflict` com payload divergente; recuperação após resultado incerto (`checkCommandResult` / `abandonCommand`). |
| **Origens e guardas de escopo (P1.2 / D-07)** | Troca múltipla com dois `origin_acquisition_id = NULL` rejeitada (`unknown_origin_acquisition_for_multi_exchange_pending_d07`); troca múltipla misturando conhecido + `NULL` rejeitada; troca 1:N com `NULL` rejeitada; multi-lote distinto (`acq-1` + `acq-2`) rejeitado (`multi_origin_pending_d07`); troca 1:1 com `origin_acquisition_id = NULL` e custo conhecido (inclusive zero confirmado) aceita com `delivered_item_only` sem criar aquisição; custo `NULL`, volta `paid_now`/`deferred`, excesso de volta (total ou por linha) e despesa compartilhada barrados. |
| **Datas no fuso da empresa (servidor)** | Rejeição de `exchangeDate > businessDate` e `boot.effectiveDate > businessDate` usando fuso da empresa (e fallback `America/Sao_Paulo`); rejeição de `exchangeDate < entry_date` conhecida; aceitação quando `entry_date IS NULL` sem presumir data; `boot.effectiveDate` independente (anterior, igual ou posterior a `exchangeDate`, até `businessDate`) e rejeição quando ausente em `received_now`. |
| **Reconciliação, parcelas e kit na linhagem (P1.1 / CA-09 / CA-51)** | CA-51 (1:1 com volta) e CA-09 (2:2 proporcional e ajuste manual) com revendas em meses distintos; venda a prazo com 2 parcelas em meses distintos preservando ambas as `effective_date` em `lineage.cashEvents`; venda de kit com 2 peças da mesma troca deduplicando `cash_entries.id` sem dobrar caixa; venda de kit misto (peça da troca + peça externa) classificada como `shared_kit_sale` sem inflar caixa exclusivo; conversão de reserva NEG-01 -> NEG-02 sobre peça recebida preservando `cash_entry_id` e `effective_date` originais; custo carregado em `sale_lines.cost_origin` sem duplicar volta. |
| **Segurança, RLS e compatibilidade** | Isolamento estrito entre empresas (RLS bloqueando leitura/revisão/confirmação cruzada); revogação de escrita direta nas novas tabelas para `anon`/`authenticated`; `complete_acquisition_cost_allocation` (EST-01) preservada sem misturar descendentes de troca; regressão de `FIN-01`, `NEG-01` e `NEG-02` após migration aditiva e teste de upgrade sobre base pré-NEG-03. |
