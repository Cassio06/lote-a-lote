# MIG-02 · Contrato aditivo de revisão, conflitos e confirmação idempotente

Base técnica `4fe471c9b721c686007c8c3f2803af8b5a1d58ee` (MIG-01 aprovada), branch de trabalho `feat/mig-02`. Referências: `origin/docs/equipe-frontend:docs/tarefas/MIG-02-PREPARACAO.md` (sem merge), RF-10 (§3.10), CA-25 a CA-30, CA-33 e decisões D-11/D-18 em [DECISOES.md](../DECISOES.md).

Este checkpoint entrega somente o contrato compilável aditivo em `src/migration/` (`confirmationTypes.ts`, `confirmationDomain.ts`, `pendingMigrationCommandStorage.ts`, reexportados em `index.ts`) e testes sintéticos de domínio (`confirmationContract.test.ts`). Ficam fora deste checkpoint: migrations, persistência/RPCs, alterações em `src/App.tsx`, efeito operacional, arquivos reais e `src/components/migration/**` (reservada para Claude).

---

## 1. Fronteira de confiança (cliente vs server-only) e separação de hashes

Reaproveita `MoneyCents`, `AggregateMoneyCents` (`bigint`), `LegacyBusinessDate`, `LegacyRowProvenance` (`src/domain/contracts.ts`) e `PreparedProvenance`, `PreparedSalesRow`, `ExpenseConferenceRow` (`src/migration/types.ts`).

### Fronteira estritamente server-only (`MigrationServerValidationContext`)

O cliente (`ReviewMigrationBatchInput` e `ConfirmMigrationBatchInput`) **nunca** envia contextos confiáveis de servidor. São sempre derivados exclusivamente no servidor:
- **Sessão e escopo:** `actorUserId` (`auth.uid()`), vínculo `active` em `public.company_memberships`, `confirmedByUserId` e `confirmedAt`.
- **Calendário confiável:** `serverTimezone` (`public.companies.timezone`, fallback `America/Sao_Paulo`) e `serverBusinessDate` (`YYYY-MM-DD`, usado para bloquear `exact_date` futura e exposto em `ReviewMigrationBatchResult.resolvedServerBusinessDate` apenas de forma informativa).
- **Estado transacional:** leitura sob trava dos `existingRecords` da empresa e da tabela interna de comandos idempotentes (`internal.command_executions`).

### Separação das três chaves/hashes

| Identificador | Fórmula / conteúdo vinculado | Papel no contrato |
| --- | --- | --- |
| **Chave canônica anti-duplicata** (`CanonicalRowOrigin`) | `${companyId}::${contentSha256}::s${sheetIndex}::r${rowNumber}` | Detecta origem repetida no banco ou intra-lote (CA-27). Imune a `fileName` e `mappingVersion`, que ficam na auditoria. |
| **Hash de conteúdo / pedido** (`contentHash` / `requestHash`) | SHA-256 canônico (independente da ordem de linhas/chaves) sobre `companyId`, `unselectedCandidateRowsCount`, `auditFiles`, e para cada linha/despesa: `rowId`, `selected`, `disposition`, `provenance` completa, `original` completo (totais/cache, `sourceRowKind`, issues), `revised`, `conflictResolution` (com `acknowledgedCandidateIds`) e `ongoingAcquisitionRef`. `requestHash` adiciona `expectedReviewVersion` e `userConfirmedEffect`. | Identidade do pedido na tabela de idempotência. Qualquer mudança em `original`, `provenance`, `auditFiles`, seleção ou valores altera o hash e dispara `idempotency_conflict` no reuso da chave. |
| **Hash de contexto server-side** (`reviewContextHash`) e **`reviewVersion`** | `reviewContextHash` vincula `serverBusinessDate`, `serverTimezone` e o conjunto exato de conflitos/candidatos exibidos. `reviewVersion = ${contentHash}.${reviewContextHash}` (token opaco). | Permite invalidação imediata local na UI via `isReviewVersionValidForContent` quando o rascunho muda (`contentHash`), e detecção de concorrência no primeiro commit quando o contexto do banco muda (`reviewContextHash`). |

---

## 2. Fluxo em duas etapas, entradas/saídas e ordem transacional (`MigrationConfirmationService`)

| Operação | Entrada principal | Saída e garantias |
| --- | --- | --- |
| **Etapa 1 · Pré-voo** `reviewBatch` | `ReviewMigrationBatchInput`: `companyId`, `auditFiles`, `salesRows[]`, `expenseRows[]`, `unselectedCandidateRowsCount?` | Somente leitura. Retorna `ReviewMigrationBatchResult` com `contentHash`, `reviewContextHash`, `reviewVersion`, `resolvedServerBusinessDate`, `canConfirm`, avaliações por linha/despesa, `fieldErrors` estáveis (`rowId` + `field`), `batchErrors`, `effectSummary` (`byCompetence` + `nonEffects`) e `pendingPolicies`. |
| **Etapa 2 · Confirmação** `confirmBatch` | `ConfirmMigrationBatchInput`: mesmo snapshot + `idempotencyKey`, `expectedReviewVersion`, `userConfirmedEffect: true` | Lote lógico atômico (`atomic_logical_batch`) e idempotente por `(companyId, 'confirm_migration_batch', idempotencyKey)`. Retorna `ConfirmMigrationBatchResult` montado com correspondência estrita por `rowId` + `canonicalOriginKey` e IDs efetivamente persistidos (`PersistedMigrationRecordIds`). |
| **Reconciliação do incerto** `checkCommandResult` / `abandonCommand` | `(companyId, 'confirm_migration_batch', idempotencyKey)` | Consulta pela **mesma chave**: `completed` (com recibo imutável), `in_progress`, `abandoned` ou `not_found`. `abandonCommand` grava tombstone ou devolve `completed` se já confirmou. |
| **Histórico de lotes** `listImportBatches` / `getImportBatchDetail` | `companyId`, paginação (`limit`, `offset`) ou `batchId` | Consulta auditável dos lotes confirmados na empresa, com `reversalState` tipado. |

### Ordem obrigatória no servidor (`evaluateIdempotentBatchCommand`)

1. Validar pré-requisitos estruturais (`idempotencyKey`, `userConfirmedEffect === true`, formato de `expectedReviewVersion`) e calcular `requestHash` puro do pedido.
2. **Checar replay/idempotência ANTES de reler o estado vivo do banco:** se `(companyId, 'confirm_migration_batch', idempotencyKey)` já estiver `completed` com mesmo `requestHash` e mesmo `actorUserId`, devolver `replay_completed` (`replayed: true`) com o recibo original — **sem invalidar** pelas gravações geradas pelo próprio commit. Conteúdo ou ator divergente → `idempotency_conflict`; chave `abandoned` → `command_abandoned`; `in_progress` → `in_progress`.
3. **Somente no primeiro commit (chave inédita):** recomputar `liveReview` sob trava transacional com `MigrationServerValidationContext` atual:
   - `expectedContentHash !== liveReview.contentHash` → `review_version_mismatch`.
   - `expectedContextHash !== liveReview.reviewContextHash` → `concurrent_conflict_detected` (com `liveReview` e `conflictingRowIds`) exigindo nova revisão.
   - `!liveReview.canConfirm` → recusa determinística (`validation` / `conflict_unresolved` / `pending_decision_scope`).
4. Persistir atomicamente e montar o recibo via `assembleConfirmedBatchResult` com **correspondência estrita por `rowId` único e `canonicalOriginKey`** (nunca por índice posicional, seguro contra reordenação) e IDs reais retornados pelo PostgreSQL (`PersistedMigrationRecordIds`).

---

## 3. Estados de revisão/correção de linha e despesas

- **Unicidade de `rowId`:** `rowId` vazio ou repetido no lote é rejeitado (`invalid_row_id`, `duplicate_row_id_in_batch`) no pré-voo e em `assembleConfirmedBatchResult`.
- **Linha de venda (`MigrationSalesRowSubmissionInput`):** preserva `original` imutável lado a lado com `revised` e `provenance`. Disposições: `confirm_legacy_sale`, `keep_in_review`, `ignore` e `ongoing_operation_link_pending_decision` (guardada por D-11/D-18).
- **Estados avaliados (`MigrationRowReviewState`):** `ready_to_confirm`, `revised_ready`, `zero_confirmation_required`, `pending_review`, `validation_error`, `conflict_unresolved`, `already_existing_same_origin`, `excluded_from_selection`, `ignored`, `pending_decision_blocked`.
- **Erros por campo (`MigrationFieldValidationError`):** `{ rowId, rowKind, field, code, severity, message }` com códigos estáveis (`MigrationRowValidationCode`); erros sem campo (`rowId: null`, `field: 'batch'`) vão ao resumo do lote.
- **Valores, ausência e zero explícito (CA-25/26):** ausência (`null`) nunca vira `0` ou `1`; quantidade `0` bloqueia `confirm_legacy_sale`; zero explícito exige confirmação isolada por linha e por campo (`unitCostZeroConfirmed`, `unitSalePriceZeroConfirmed`; em despesas, `fixedAmountZeroConfirmed`, `percentZeroConfirmed`); nome numérico preservado em `original.rawProductName` exige edição ou `numericProductNameConfirmed: true`; subtotais recalculados em `BigInt` comparados com cache (`subtotalDivergenceConfirmed`).
- **Competência (CA-29):** validada por `parseLegacyBusinessDate`: `month_only` exige `businessDate: null`, `dayRecorded: false` e `turnoverEligible: false`; `exact_date` não pode ultrapassar `serverBusinessDate`; `unknown` bloqueia confirmação e permanece permitido em `keep_in_review`/`ignore`.
- **Despesas (CA-30):** `singleRecordGuarantee: true` e `cashImpactStatus: 'not_paid_not_cash'`; modos `fixed_amount`, `percentage_of_base` (base explícita, sem padrão silencioso) ou `percentage_with_confirmed_override` (1 registro quando `%` e `R$` coexistem); linhas de `TOTAL`/subtotal/`RELATÓRIO FINAL` falham com `control_row_forbidden_as_expense`; aceite por despesa (`acceptedByUser`) e confirmação de divergência obrigatórios.

---

## 4. Identidade de origem vs similaridade (banco e rodada conjunta · CA-27/28)

- **Origem idêntica (`exact_origin_already_confirmed`):** mesma `(companyId, contentSha256, sheetIndex, rowNumber)` já confirmada na empresa (mesmo com novo `fileName` ou `mappingVersion`). Ação permitida: `keep_existing_history` (`already_processed_same_origin`, zero duplicação). Valores revisados divergentes sobre a mesma origem bloqueiam sobrescrita silenciosa (`same_origin_revision_pending_decision` · D-11/D-18). Duplicação da mesma origem dentro do mesmo payload falha com `duplicate_origin_in_batch`.
- **Similaridade entre arquivos diferentes (`similar_cross_file_record`):** detectada tanto contra `existingRecords` (`sourceScope: 'existing_record'`) quanto entre **duas ou mais planilhas diferentes carregadas conjuntamente no mesmo lote** (`sourceScope: 'intra_batch_cross_file'` ou `'existing_and_intra_batch'`), para **vendas e despesas**.
  - **Vendas/despesas legítimas na mesma planilha** (`same contentSha256`, `rowNumber` diferente) nunca geram conflito de similaridade.
  - Cada conflito expõe `candidateIds` ordenados (`existing:<recordId>` e/ou `batch:<rowId>`), `similarRecords`, `intraBatchSimilarRows` e `fieldComparisons` com rótulos `equal`/`different`.
  - Resolução sempre **por linha** (`resolutionScope: 'per_row'`). Ações: `import_as_distinct_occurrence` (ocorrência legítima), `discard_as_same_record` (`ignored`), `keep_in_review_decide_later` (`kept_in_review`) e `link_existing_pending_decision` (bloqueada por D-11/D-18).
  - **Vínculo da decisão ao conjunto mostrado:** `import_as_distinct_occurrence` e `discard_as_same_record` exigem `acknowledgedCandidateIds` cobrindo todos os `candidateIds` atualmente exibidos; se surgir novo candidato não reconhecido (no lote ou no banco), falha com `conflict_candidates_changed`.
- **Conflito concorrente (`concurrent_session_conflict`):** detectado no primeiro commit via `reviewContextHash`; ação permitida: `refresh_review` preservando as decisões já tomadas na tela.

---

## 5. Resumo por competência, reconciliação do incerto e pontos pendentes (CA-33)

- **Resumo por competência (`MigrationBatchEffectSummary.byCompetence`):** contagens e totais exatos em `AggregateMoneyCents` (`bigint`) por mês/ano e `unknown`, com `dayRecorded` e `nonEffects` (`createsCashEntries: false`, `createsStockItems: false`, `createsOperationalSales: false`, `createsWarranties: false`, `altersOperationalProfit: false`).
- **Resultado incerto vs recusa determinística (`isUncertainMigrationOutcome`):** `network` e `unknown` são incertos (consultar `checkCommandResult` pela mesma chave; nunca gerar nova chave); demais códigos são recusas determinísticas.
- **Marcador opaco (`pendingMigrationCommandStorage.ts`):** `hm.mig02.pending-command.v1:${userId}:${companyId}` guarda somente `{ commandType, idempotencyKey, reviewVersion, startedAt }` com verificação de leitura e zero dado de planilha.

### Pontos pendentes tipados (sem eleger política financeira)

| Tema pendente | Decisão | Como o contrato tipa sem eleger regra |
| --- | --- | --- |
| Consolidação histórico legado + operacional | D-11 / D-18 | `pendingPolicies.consolidationWithOperational = 'pending_d11_d18_approval'`; `nonEffects.altersOperationalProfit = false`. |
| Escopo operacional de despesas (negociação / dedução consolidada) | D-11 / D-18 | `scopeRequest` operacional bloqueado com `pending_decision_scope` (`expense_operational_scope_pending_d11_d18`). |
| Vínculo de "operação em andamento" a aquisição real | D-11 / D-18 | `ongoing_operation_link_pending_decision` aceita `ongoingAcquisitionRef`, mas bloqueia efetivação (`ongoing_operation_acquisition_link_pending_d11_d18`). |
| Vínculo/mesclagem ou revisão pós-confirmação sobre existente | D-11 / D-18 | `link_existing_pending_decision` e revisão divergente na mesma origem bloqueados (`existing_record_link_or_merge_pending_d11_d18` / `same_origin_revision_policy_pending_d11_d18`). |
| Reversão / desfazer lote e dependências | D-11 / D-18 | Sem comando de reversão em `MigrationConfirmationService`; `reversalState` expõe `policyStatus: 'pending_d11_d18_approval'`, `undoAvailable: false`, `cascadeDeleteForbidden: true`. |
| Confirmação em massa de zeros / exportação / base padrão de despesa | Produto | `bulkZeroConfirmationPolicy: 'pending_product_decision'`, `reportExportPolicy: 'pending_product_decision'`, `expenseDefaultBasePolicy: 'explicit_user_choice_no_silent_default'`. |
| Estoque inicial / saldos de abertura e fotografias patrimoniais | MIG-03 / MIG-04 | `initialStockOpeningScope: 'deferred_to_mig03'`, `patrimonySnapshotsScope: 'deferred_to_mig04'`. |

---

## 6. Ownership e fronteira backend / Claude

- **Antigravity (`src/migration/**`, futuro backend e `src/App.tsx`):** contrato/domínio puro, futuras migrations/RPCs aditivas em PostgreSQL (com resolução server-only de `serverBusinessDate`, `serverTimezone`, `existingRecords`, trava transacional, replay prioritário e IDs reais em `PersistedMigrationRecordIds`), serviço Supabase e ligação no shell.
- **Claude (`src/components/migration/**`):** edição inline, confirmação de zero por linha/campo, resolução de conflitos (ecoando `conflict.candidateIds` em `acknowledgedCandidateIds`), conferência de despesas, seleção parcial, pré-voo com invalidação local via `isReviewVersionValidForContent`, confirmação/reconciliação do incerto com `pendingMigrationCommandStorage.ts` e relatório, consumindo exclusivamente `src/migration/index.ts` com `MigrationConfirmationService` injetado via prop.
- **Ordem:** aprovação deste corretivo pelo Codex → implementação paralela de backend (`feat/mig-02`) e frontend (`src/components/migration/**`) → integração na branch de trabalho, E2E e parecer final do Codex.
