# MIG-03 · Efetivação da abertura (persistência) · checkpoint 2

Base `9e4659c` (checkpoint 1 publicado), branch `feat/mig-03-efetivacao`. Referências: [MIG-03-CONTRATO.md](MIG-03-CONTRATO.md) §4 a §6, [MIG-02-CONTRATO.md](MIG-02-CONTRATO.md) (padrão de confirmação), FND-03 (`internal.command_executions`) e as migrations `20261211002200` a `20261211002500`.

Esta rodada é local e sintética: nada na `main`, nada de deploy, nenhuma planilha, data de corte ou valor real, e a interface no App permanece em prévia somente leitura até revisão e execução das provas.

## Estado deste checkpoint

| Item | Estado |
| --- | --- |
| Padrões da versão inicial registrados (§1) | Entregue em `9e4659c`. Aguarda revisão de Cássio. |
| Esquema de persistência (`20261211002400_mig03_opening_persistence_schema.sql`) | Entregue e validado em Postgres efêmero: 21 provas em `supabase-mig03-opening-persistence-schema.test.ts`. |
| Comando de gravação `confirm_migration_opening` (`20261211002500_mig03_opening_confirmation.sql`) | **Implementado e validado** em Postgres efêmero + Auth/PostgREST HTTP, com travas R1 sem espera, recibo persistido R2, paridade TS/SQL das recusas e carga de 5.000 unidades. |
| Serviço Supabase (`createSupabaseMigrationOpeningService`) | Entregue em `src/migration/supabaseMigrationOpeningReviewService.ts`. `App.tsx` segue consumindo apenas `createSupabaseMigrationOpeningReviewService`. |
| Interface de confirmação | Fora desta rodada (mantida em prévia). |

As seis tabelas da abertura seguem somente leitura para `authenticated` (RLS forçada `owner` ativo) e sem acesso para `anon`. `public.confirm_migration_opening` é a única função pública de escrita da abertura, com `grant execute` restrito a `authenticated`.

## 1. Padrões da versão inicial (`mig-03-initial-defaults.v1`)

Padrões adotados durante a autonomia da madrugada, **para revisão de Cássio**. Valem só para a persistência inicial e **não resolvem** nenhuma decisão de D-11/D-18. A data de corte real e os valores reais (`MIG03-CUTOFF-REAL`) seguem abertos e **fora** desta lista: nada aqui os codifica. Mudar um padrão exige nova versão (`defaults_version` é gravada na abertura).

| Decisão do contrato | Padrão inicial | Onde é imposto |
| --- | --- | --- |
| `MIG03-CUTOFF-INCLUSIVITY` | Fotografia de **fim do dia** no **fuso da empresa**, corte **inclusivo**. Data de referência informada pelo usuário e validada contra o dia de negócio do servidor (não futura). | `company_openings.cutoff_semantics = 'end_of_day_inclusive'`, `server_timezone`, `server_business_date`, `reference_date <= server_business_date`. |
| `MIG03-STRADDLING-METHOD` | O mês atravessado **permanece separado**, com **atestação explícita**. O lado de cada registro e o dia nunca são deduzidos; o mês não entra no consolidado. | `opening_straddling_months`: `side_of_cutoff_deduced = false`, `included_in_consolidated_view = false`, atestação exige confirmação e justificativa. |
| `MIG03-REOPENING` | **Uma abertura por empresa**, imutável por operação comum, com recibo auditável. Correção futura exige evento compensatório próprio. Sem apagamento e sem segunda abertura. | `unique (company_id)`, gatilhos append-only, selagem (§2), recibo em `internal.command_executions`. |
| `MIG03-PARTIAL-OPENING` | **Três naturezas** de saldo (caixa, a receber, a pagar), cada uma com confirmação explícita. | Comando exige as três. `unique (company_id, nature)`. |
| `MIG03-CASH-BOXES` | **Caixa único** por empresa nesta versão. | `unique (company_id, nature)` e detalhe recusado em `cash`. |
| Zero e `MIG03-NEGATIVE-CASH` | Zero **só com atestação** (`confirmed_zero`). Caixa de abertura **negativo é bloqueado**. | `amount_state` + `amount_cents >= 0` + `opening_balances_zero_requires_attestation_check`. |
| `MIG03-OBLIGATION-DETAIL` | Detalhe a pagar e a receber **opcional**, com **soma exata** ao total. | Gatilho de restrição diferido `trg_opening_balances_breakdown_exact` (conta e soma no commit). |
| Natureza do saldo | **Saldo inicial não é entrada, pagamento ou recebimento.** Fica em tabela própria, nunca em `cash_entries`, obrigação, parcela ou liquidação. | Sem FK para FIN/NEG. Teste de não efeito (§5). |
| `MIG03-RESERVED-UNITS` | **Peça reservada fica em revisão**, sem criar reserva, sinal ou caixa. | `opening_stock_units_reserved_stays_in_review_check`: `reserved` só com `kept_in_review` ou `ignored`. `reserved` com criar ou vincular continua sendo erro que bloqueia (o usuário escolhe manter em revisão). |
| Unidade nova × vínculo | **Separados.** Unidade nova cria item e evento de origem. Vínculo só registra a origem e **não altera** o item (custo, status, data, versão). Valores da planilha não alteram o estoque vinculado. Custo e data nulos são preservados. | `outcome in (created, linked, ...)`, sem `update` em `inventory_items` vinculado, evento só para criadas. |
| `MIG03-OVERLAP-CARDINALITY` | Vínculo **estritamente 1:1**. | Índices únicos parciais por linha legada e por venda em `link_same_fact`. |
| `MIG03-OVERLAP-VALUE-PRECEDENCE` | **Divergência permanece pendente** e fora do total conciliado, com as duas fontes consultáveis. Nenhuma fonte prevalece. | `state = 'pending_value_decision'` ⇔ `values_diverge`; FKs compostas para `legacy_sales_records` e `sales` (`restrict`). |
| Resultado após ajustes pós-venda | **Fora do contrato de gravação.** Receita operacional segue sendo o valor cobrado na entrega (§4.2 do contrato). | Sem coluna nem regra. |

Nenhuma mudança é necessária em `openingTypes.ts` ou `openingDomain.ts` para estes padrões: o domínio já os aplica (`keep_in_review` com `reserved` passa, `reserved` com criar bloqueia, `unique` 1:1, zero com atestação, caixa sem detalhe). O que muda é que passam a ser **impostos também no servidor**.

## 2. Esquema entregue (resumo operacional)

Todas as tabelas têm `company_id`, RLS forçada, `select` só para `owner` ativo, FKs compostas `(company_id, id)` e gatilhos append-only (`update` e `delete` recusados, SQLSTATE `42501`).

| Tabela | Papel | Garantias principais |
| --- | --- | --- |
| `company_openings` | A abertura: corte, fonte, versão, hashes, responsável, instante e resumo calculado pelo servidor. | `unique (company_id)`; `unique (company_id, idempotency_key)`; `unique (company_id, command_execution_id)` com FK diferida para `internal.command_executions`; ator por FK composta com `company_memberships`; `review_version = content_hash.review_context_hash`. |
| `opening_stock_units` | Destino de cada unidade selecionada: `created`, `linked`, `kept_in_review`, `ignored`. Proveniência, valores originais e valores declarados (nunca aplicados a vínculo). | `unique (company_id, unit_origin_key)`; `unique (company_id, item_id)` parcial; `item_id` só em criada ou vinculada; forma da origem; custo e data nulos preservados. |
| `opening_balances` | Uma linha por natureza. | `unique (company_id, nature)`; `amount_cents` de 0 a 10^14; zero só atestado; `conferred_by_user` verdadeiro. |
| `opening_balance_items` | Detalhe opcional de a receber e a pagar. | Só `receivable` e `payable` (FK composta com a natureza); vencimento `exact_date`, `month_only` ou `unknown`, sem dedução; soma exata no commit. |
| `opening_overlap_decisions` | Decisão por par, com comparações e reconhecimentos. | Índices 1:1 parciais; `pair_key` derivada dos dois ids; estado coerente com a decisão. |
| `opening_straddling_months` | Atestação do mês atravessado. | Único por mês; lado nunca deduzido. |

**Selagem.** `internal.assert_opening_child_in_opening_transaction()` só deixa inserir filhos quando `company_openings.confirmed_at = now()` (início da transação). Depois do commit a abertura está selada: nenhum filho novo entra, nem pelo dono das tabelas.

**Evento de origem.** A restrição de `inventory_item_events.event_type` ganhou `opening_recorded`. A unidade criada não tem aquisição fictícia: o evento usa `business_date = reference_date`, sem `acquisition_id`.

Fora do esquema, de propósito: `corrections`/evento compensatório (a tabela só nasce com a decisão de correção), leitura consolidada e consumo do caixa de abertura por FIN/BI (incrementos próprios).

## 3. Comando `confirm_migration_opening` (implementado em `20261211002500`)

```
public.confirm_migration_opening(
  p_company_id uuid, p_idempotency_key text, p_expected_review_version text,
  p_user_confirmed_effect boolean, p_review jsonb
) returns table (replayed boolean, execution_id uuid, response_payload jsonb)
  language plpgsql security definer set search_path = pg_catalog   -- grant só a authenticated
```

Ordem (cada passo só roda se o anterior passou; qualquer exceção desfaz tudo):

1. **Autorização.** `internal.assert_opening_owner(p_company_id)` antes de qualquer leitura (sessão + `owner` ativo). `42501`.
2. **Confirmação do efeito.** `p_user_confirmed_effect` precisa ser `true` (`22023 effect_confirmation_required`). Versão esperada com formato `^[0-9a-f]{64}\.[0-9a-f]{64}$` (`P0413`).
3. **Forma e limites.** `internal.assert_opening_review_request` (já existe). Campo inesperado, ausente ou de tipo errado: `22023` com o caminho. Isto cobre `forbidden_server_field` de modo mais estrito que o domínio.
4. **Conteúdo canônico e pedido.** `internal.canonicalize_opening_content` e `contentHash` (já existem). `request_payload = {commandType:'confirm_opening', expectedReviewVersion, userConfirmedEffect:true, content}`.
5. **Idempotência e replay antes do estado vivo.** `internal.begin_idempotent_command(company, 'confirm_opening', key, payload, auth.uid(), 'user')`:
   - `replayed` → devolve o **recibo original** com `replayed = true`, **sem** reler candidatos nem recomputar `reviewContextHash` (a própria gravação mudou o estado lido);
   - mesma chave com conteúdo ou ator diferente → `P0409`; chave encerrada → `P0410`.
6. **Serialização por empresa (R1, só chave inédita, sem espera).** `pg_try_advisory_xact_lock(internal.opening_inputs_lock_key(company))`. Se outro escritor relevante ou outra abertura da mesma empresa estiver em andamento, falha imediatamente com `P0432` (`opening_busy`, recuperável com a mesma chave), sem esperar. Depois da trava, se já existe `company_openings` da empresa: `P0431 opening_already_confirmed` (SQLSTATE novo, `P0430` já é da NEG-04). `unique (company_id)` é a rede de segurança: `23505` é reerguido como `P0431`.
7. **Guarda não bloqueante nas escritas relevantes (R1).** Em vez de `for share` apenas nos itens já lidos (que não fecha inserção de candidato novo nem histórico novo), os gatilhos `BEFORE` abaixo adquirem `pg_try_advisory_xact_lock_shared(internal.opening_inputs_lock_key(company))` sem espera (`55P03` recuperável quando a abertura detém a trava exclusiva):
   - Estoque (`public.inventory_items`): `INSERT` e `UPDATE` somente quando mudam `sku`, `title`, `condition`, `serial_number`, `operational_status`, `version`, `allocated_cost_cents` ou `entry_date` (escritas irrelevantes como `listed_price_cents` ou `notes` não acionam a trava).
   - Histórico operacional (`public.sales`, `public.sale_lines`, `public.sale_adjustments`): `INSERT` nas três tabelas e `UPDATE` em `sales` somente quando mudam `delivery_date`, `competence_year`, `competence_month`, `charged_amount_cents`, `total_cost_cents` ou `version` (`sale_lines` e `sale_adjustments` são append-only).
   - Histórico legado (`public.legacy_sales_records`, `public.legacy_period_expenses`): `INSERT` (tabelas append-only).
   - Dia/fuso (`public.companies`): `UPDATE` somente quando muda `timezone` (alterar `name` não aciona a trava).
   - **Tratamento caso outro escritor já segure travas (ex.: contador de SKU).** Se uma aquisição ou troca já tiver adquirido a trava de linha em `internal.company_sku_counters` antes de inserir em `inventory_items` e a abertura tomar `opening_inputs_lock_key` nesse intervalo, a abertura aguarda o contador de SKU e, ao chegar no `INSERT` de `inventory_items`, o gatilho do outro escritor chama `pg_try_advisory_xact_lock_shared` (não bloqueante), falha imediatamente com `55P03` e faz rollback, liberando o contador sem ciclo de deadlock. Se o outro escritor já tiver inserido uma linha antes (detendo a trava compartilhada), a abertura falha imediatamente com `P0432` antes de tocar no contador de SKU. Como advisory locks no PostgreSQL são reentrantes na própria sessão, a abertura consegue inserir seus próprios itens sob sua trava exclusiva.
8. **Contexto recalculado sob trava.** Novo `internal.build_opening_server_context(company, review)` (extraído, sem mudar o resultado, de `review_migration_opening`; a prévia passa a chamá-lo e os hashes dos testes atuais **não mudam**). Inclui fuso com fallback `22023`, dia de negócio, candidatos, histórico e cobertura. `existingOpening` e `openingUnitOriginKey` passam a vir das tabelas novas, e continuam `null` enquanto a empresa não tem abertura.
9. **Comparação de versão.** `contentHash` diferente: `P0413 review_version_mismatch` (detalhe com a versão vigente). `reviewContextHash` diferente: `P0412 concurrent_conflict_detected`, **sem gravar**.
10. **Validação em servidor.** `internal.evaluate_opening_confirmation(company, review, context)` devolve `canConfirm`, os erros bloqueantes e o **plano** (destino por unidade, estado por par, status por mês). `canConfirm` do cliente nunca é lido. Falha: `P0428` se o primeiro erro carrega `pendingDecisionId`, senão `P0422`, com os erros por campo no `hint` (limitados) e nenhuma gravação.
11. **Gravação atômica** na mesma transação e sem reler o estado entre a validação e o commit, **consumindo o plano** (avaliação e gravação não podem divergir):
    1. `company_openings` com `confirmed_by = auth.uid()`, `server_timezone`, `server_business_date`, hashes e resumo calculado no servidor;
    2. unidades criadas, em lote: faixa de SKU reservada em `internal.company_sku_counters` e candidatos gerados por categoria, com colisão resolvida por `internal.next_inventory_sku`; `inventory_items` com `recorded_by_source = 'migration'`, `created_by = auth.uid()`, `entry_date` só se exata, `allocated_cost_cents` só se declarado ou zero atestado, sem `origin_acquisition_id`; um evento `opening_recorded` por unidade; linha em `opening_stock_units`;
    3. vínculos: somente linha em `opening_stock_units`. Nenhum `update`, nenhum evento no item;
    4. unidades em revisão e ignoradas: somente linha em `opening_stock_units`, sem item;
    5. `opening_balances` e `opening_balance_items`;
    6. `opening_overlap_decisions` com os estados do plano;
    7. `opening_straddling_months` (um por mês atravessado, `pending_reconciliation` quando não há atestação).
12. **Recibo.** `internal.complete_idempotent_command(...)` com o recibo: ids criados ou vinculados por unidade, por natureza e por par, mais contadores calculados no servidor. Recibo imutável (tabela append-only).
13. **Retorno** `(false, execution_id, recibo)`.

**Consulta de resultado e abandono.** `get_idempotent_command_result` e `abandon_idempotent_command` têm lista fixa de tipos. A migration do comando as recria (`create or replace`, corpo da `20261211002000`) acrescentando `confirm_opening`, exigindo `owner` para esse tipo.

**Estado.** `get_migration_opening_state` passa a devolver a abertura gravada (corte, contadores e recibo) e páginas de unidades por `limit`/`offset` ou cursor. O consolidado é recalculado pelo mesmo `buildOpeningConsolidatedPreview`.

### Mapa de erros

| SQLSTATE e mensagem | `OpeningErrorCode` |
| --- | --- |
| `42501` sem sessão / sem `owner` | `session_expired` / `forbidden` |
| `22023`, `P0422`, `23514` | `validation` (campos no `hint`) |
| `P0413` | `review_version_mismatch` |
| `P0412` | `concurrent_conflict_detected` |
| `P0428` | `pending_decision_scope` |
| `P0431` | `opening_already_confirmed` |
| `P0432`, `55P03` | `opening_busy` (conflito de trava recuperável; repetir com a mesma chave) |
| `P0409` | `idempotency_conflict` |
| `P0410` | `command_abandoned` |
| rede e demais | `network` / `unknown` (incertos: consultar a **mesma** chave) |

## 4. Validação em servidor (matriz de regras)

`internal.evaluate_opening_confirmation` porta **todas** as regras de severidade `error` de `evaluateOpeningReview`. Não há "subconjunto seguro": uma regra de domínio que não rodar no servidor seria uma regra que o cliente decide. As de severidade `warning` ficam só no domínio (pendências visíveis).

| Grupo | Códigos (domínio) | Aplicação no servidor |
| --- | --- | --- |
| Lote e corte | `invalid_reference_date`, `reference_date_in_future`, `invalid_source`, `invalid_audit_files`, `opening_already_confirmed`, `too_many_units`, `duplicate_unit_key`, `duplicate_unit_origin_in_batch`, `company_scope_mismatch` | Dia de negócio e fuso resolvidos no servidor; abertura existente vem das tabelas. |
| Origem e proveniência | `invalid_unit_key`, `invalid_unit_origin`, `unit_source_mismatch`, `unit_provenance_not_in_audit_files` | Mesma identidade `companyId::sha256::s::r::u` e correspondência com `auditFiles`. |
| Unidade a criar | `quantity_*`, `unit_ordinal_out_of_range`, `title_missing`, `category_missing`, `status_not_allowed`, `reserved_unit_pending_decision`, `cost_invalid`, `cost_zero_requires_confirmation`, `entry_date_invalid`, `entry_date_after_reference_date`, `listed_price_invalid`, `serial_duplicate_in_batch` | Limites idênticos (`maxUnitCostCents` etc.). |
| Sugestão e vínculo | `suggestion_not_acknowledged`, `suggestion_coverage_incomplete`, `serial_already_registered`, `link_target_missing`, `link_target_not_allowed`, `link_target_not_in_company`, `link_target_not_physical`, `link_target_duplicated_in_batch` | Contexto lido sob trava; alvo de outra empresa é indistinguível de inexistente. |
| Saldos | `balance_nature_missing`, `balance_nature_duplicated`, `balance_amount_invalid`, `balance_zero_requires_confirmation`, `balance_amount_unknown`, `balance_not_conferred`, `breakdown_not_allowed`, `breakdown_item_invalid`, `breakdown_total_mismatch` | Soma em `numeric`, sem perda de precisão. |
| Sobreposição | `overlap_decision_unknown_pair`, `overlap_decision_duplicated`, `overlap_not_acknowledged`, `overlap_coverage_incomplete`, `overlap_link_not_one_to_one` | Pares e coberturas vêm do contexto do servidor, nunca do cliente. |
| Mês atravessado | `straddling_decision_unknown_month`, `straddling_decision_duplicated`, `straddling_reconciliation_not_confirmed` | Mês atravessado derivado do histórico lido. |

**Paridade com o domínio.** Teste diferencial `supabase-mig03-opening-confirm-parity.test.ts`: cada fixture sintética passa por `evaluateOpeningReview` (TS, sobre o contexto devolvido pela RPC de prévia) e por `evaluate_opening_confirmation` (SQL). Compara `canConfirm`, o conjunto `(subjectKind, subjectId, code)` de erros e o plano (estado por unidade, par e mês). Pelo menos uma fixture por código da tabela. A diferença aceita e documentada: campo desconhecido é `22023` no servidor.

## 5. Matriz de provas do checkpoint 2

Todas contra Postgres efêmero (e a trilha HTTP com Auth e PostgREST para o caminho feliz, o replay e a recusa). Dados sintéticos.

| Prova | O que verifica |
| --- | --- |
| Atomicidade | Sucesso grava todas as tabelas e o recibo bate com as linhas. |
| Rollback | Falha injetada no meio (gatilho de teste em tabela filha) não deixa abertura, item, evento, saldo, contador de SKU nem execução; a mesma chave volta a funcionar. |
| Idempotência por ator, chave e conteúdo | Replay devolve o recibo original; conteúdo diferente com a mesma chave e ator diferente dão `idempotency_conflict`; chave abandonada dá `command_abandoned`. |
| Replay depois do commit | Reenvio idêntico depois de a própria gravação e de dados novos mudarem o contexto devolve o recibo sem erro de versão. |
| Revisão recalculada na transação | Mudança de versão de item, venda nova ou histórico entre a prévia e o comando dá `P0412` sem gravar; conteúdo adulterado dá `P0413`. |
| `canConfirm` do cliente | Versão válida com conteúdo que o domínio recusa (caixa negativo, natureza ausente, `reserved` com criar, série duplicada, `distinct` com cobertura parcial, vínculo 1:N, soma de detalhe divergente) é recusada sem gravar. |
| Concorrência | Mesma chave em duas conexões: uma execução e um replay. Chaves diferentes: exatamente uma abertura. Corrida de vínculo do mesmo item e da mesma origem: uma vence. |
| Isolamento por empresa | Alvo, origem, venda e registro legado de outra empresa recusados ou invisíveis; sem sessão, sem `owner` ou vínculo revogado falham antes de qualquer leitura; nenhuma linha da outra empresa muda. |
| Ausência de efeitos | Fotografia por tabela antes e depois: `legacy_*`, `sales`, `sale_*`, `cash_entries`, `financial_*`, `reservation_*`, `exchange_*` e itens existentes idênticos; só crescem `company_openings`, `opening_*`, `inventory_items` criados, seus eventos e uma `command_executions`. |
| Semântica da unidade | Custo e data nulos preservados; `month_only` não vira dia; sem aquisição; vínculo deixa `version` e `updated_at` do item intactos; reservada não cria reserva, sinal nem caixa. |
| Desempenho | 5.000 unidades criadas dentro dos 8 s da API (protótipo em lote: cerca de 1,1 s para 5.000 itens e eventos). |

## 6. Decisões R1/R2 aplicadas e pontos em aberto

| ID | Ponto | Resolução aplicada no checkpoint 2 |
| --- | --- | --- |
| R1 | Exclusão por empresa entre releitura e gravação sem deadlock com contador de SKU. | **Aplicado (§3.6–§3.7):** `pg_try_advisory_xact_lock` exclusivo no comando (`P0432`) e `pg_try_advisory_xact_lock_shared` (`55P03`) nos gatilhos das escritas relevantes de estoque, histórico e fuso. Sem espera em nenhum lado: elimina inversão de travas e permite reentrância na própria abertura. |
| R2 | `ConfirmOpeningResult` e `getOpeningState` com recibo persistido. | **Aplicado:** `ConfirmOpeningResult` traz IDs, contadores e `nonEffects` calculados na transação e gravados em `internal.command_executions`. Replay devolve o mesmo recibo sem reler o estoque. `getOpeningState` serve o estado confirmado, o recibo e o consolidado apenas da evidência persistida (`persisted`), sem reconstruir a partir do estoque atual. |
| R3 | Evento `opening_recorded` altera a restrição compartilhada de `inventory_item_events`. | Nenhuma função SQL filtra por lista de tipos. No frontend, `InventoryItemEventType` e `EVENT_TYPE_LABELS` (`Record` exaustivo) ganharam `opening_recorded` ("Entrada por abertura"); sem ela a linha do tempo do item mostraria rótulo vazio. |
| R4 | `ignored` e `kept_in_review` são gravadas em `opening_stock_units` com a origem única. Como há uma só abertura por empresa, a origem não pode ser reenviada depois. | Resolver revisão pendente é comando futuro, com evento compensatório. |
| R5 | `already_existing_same_origin` não ocorre na prática: com abertura única, o reenvio vira `opening_already_confirmed`. | Mantido no domínio por defesa. |
| R6 | Quem lê a abertura: o esquema usa só `owner` ativo (único papel hoje). | Reavaliar se surgirem outros papéis. |

## 7. Verificação do checkpoint 2

- Banco efêmero dedicado (`hm-mig03-agy`, Postgres 17 + Auth + PostgREST) com as 25 migrations aplicadas em ordem.
- `supabase-mig03-opening-persistence-schema.test.ts` (21 provas), `supabase-mig03-opening-review.test.ts` (15 provas), `supabase-mig03-opening-review-http.test.ts` (1 prova), `supabase-mig03-opening-confirm.test.ts` (4 provas, incluindo carga de 5.000 unidades), `supabase-mig03-opening-confirm-rules.test.ts` (20 provas), `supabase-mig03-opening-confirm-parity.test.ts` (66 provas, cobrindo paridade TS/SQL de cada código bloqueante inclusive cobertura parcial), `supabase-mig03-opening-confirm-concurrency.test.ts` (7 provas cobrindo R1, escrita irrelevante, replay, empresa independente e inversão de trava com SKU) e `supabase-mig03-opening-confirm-http.test.ts` (trilha completa Auth + PostgREST HTTP).
- `App.tsx` preservado em prévia (`createSupabaseMigrationOpeningReviewService`); bundle, lint, typecheck, testes unitários e E2E do App validados.
