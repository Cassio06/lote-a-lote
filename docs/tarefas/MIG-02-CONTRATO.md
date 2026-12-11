# MIG-02 · Contrato aditivo de revisão, conflitos e confirmação idempotente

Base técnica `4fe471c9b721c686007c8c3f2803af8b5a1d58ee` (MIG-01 aprovada), branch de trabalho `feat/mig-02`. Referências: `origin/docs/equipe-frontend:docs/tarefas/MIG-02-PREPARACAO.md` (sem merge), RF-10 (§3.10), CA-25 a CA-30, CA-33 e decisões D-11/D-18 em [DECISOES.md](../DECISOES.md).

Este checkpoint entrega somente o contrato compilável aditivo em `src/migration/` (`confirmationTypes.ts`, `confirmationDomain.ts`, `pendingMigrationCommandStorage.ts`, reexportados em `index.ts`) e testes sintéticos de domínio (`confirmationContract.test.ts`). Ficam fora deste checkpoint: migrations, persistência/RPCs, alterações em `src/App.tsx`, efeito operacional, arquivos reais e `src/components/migration/**` (reservada para Claude).

---

## 1. Fluxo em duas etapas e entradas/saídas (`MigrationConfirmationService`)

Reaproveita `MoneyCents`, `AggregateMoneyCents` (`bigint`), `LegacyBusinessDate`, `LegacyRowProvenance` (`src/domain/contracts.ts`) e `PreparedProvenance`, `PreparedSalesRow`, `ExpenseConferenceRow` (`src/migration/types.ts`). Autoria (`confirmedByUserId`), instante (`confirmedAt`) e escopo de empresa são sempre derivados da sessão no servidor.

| Operação | Entrada principal | Saída e garantias |
| --- | --- | --- |
| **Etapa 1 · Pré-voo** `reviewBatch` | `ReviewMigrationBatchInput`: `companyId`, `auditFiles`, `salesRows[]`, `expenseRows[]`, `unselectedCandidateRowsCount?`, `serverBusinessDate?` | Somente leitura. Retorna `ReviewMigrationBatchResult` com `reviewVersion` (SHA-256 canônico), `canConfirm`, avaliações por linha/despesa, `fieldErrors` estáveis (`rowId` + `field`), `batchErrors`, `effectSummary` (com `byCompetence` e `nonEffects`) e `pendingPolicies`. |
| **Etapa 2 · Confirmação** `confirmBatch` | `ConfirmMigrationBatchInput`: mesmo snapshot + `idempotencyKey`, `expectedReviewVersion`, `userConfirmedEffect: true` | Lote lógico atômico (`atomic_logical_batch`) e idempotente por `(companyId, 'confirm_migration_batch', idempotencyKey)`. Retorna `ConfirmMigrationBatchResult` com `batchId`, `executionId`, `reviewVersion`, `replayed`, `rowOutcomes`, `expenseOutcomes`, `summary` (por competência), `reversalState` e `pendingPolicies`. |
| **Reconciliação do incerto** `checkCommandResult` / `abandonCommand` | `(companyId, 'confirm_migration_batch', idempotencyKey)` | Consulta pela **mesma chave**: `completed` (com recibo imutável), `in_progress`, `abandoned` ou `not_found`. `abandonCommand` grava tombstone ou devolve `completed` se já confirmou. |
| **Histórico de lotes** `listImportBatches` / `getImportBatchDetail` | `companyId`, paginação (`limit`, `offset`) ou `batchId` | Consulta auditável dos lotes já confirmados na empresa, com `reversalState` tipado. |

### Semântica de versão da revisão (`reviewVersion`)

- `computeMigrationReviewVersion` gera SHA-256 canônico sobre seleção, origens canônicas, disposições, valores revisados, confirmações de zero, competências, decisões de conflito e conferência de despesas (independente da ordem das linhas/chaves).
- Qualquer mudança de seleção, campo revisado, zero confirmado ou decisão de conflito altera `reviewVersion` e invalida o pré-voo anterior (`isReviewVersionMatching === false`).
- `confirmBatch` exige `expectedReviewVersion === reviewVersion` atual; divergência falha deterministicamente com `review_version_mismatch` e exige nova revisão.

---

## 2. Estados de revisão/correção de linha e despesas

- **Linha de venda (`MigrationSalesRowSubmissionInput`):** preserva `original` imutável lado a lado com `revised` e `provenance`. Disposições: `confirm_legacy_sale`, `keep_in_review`, `ignore` e `ongoing_operation_link_pending_decision` (guardada por D-11/D-18).
- **Estados avaliados (`MigrationRowReviewState`):** `ready_to_confirm`, `revised_ready`, `zero_confirmation_required`, `pending_review`, `validation_error`, `conflict_unresolved`, `already_existing_same_origin`, `excluded_from_selection`, `ignored`, `pending_decision_blocked`.
- **Validação por campo (`MigrationFieldValidationError`):** cada erro retorna `{ rowId, rowKind, field, code, severity, message }` com códigos estáveis (`MigrationRowValidationCode`) para vinculação direta à célula; erros sem campo (`rowId: null`, `field: 'batch'`) vão ao resumo do lote.
- **Valores, ausência e zero explícito (CA-25/26):**
  - Ausência (`null`) nunca vira `0` nem `1` (quantidade ausente e custo ausente bloqueiam `confirm_legacy_sale`, mas podem permanecer em `keep_in_review`). Quantidade `0` é distinta de `null` e bloqueia `confirm_legacy_sale`.
  - Zero explícito exige confirmação isolada por linha e por campo (`zeroConfirmations.unitCostZeroConfirmed`, `unitSalePriceZeroConfirmed`; em despesas, `fixedAmountZeroConfirmed`, `percentZeroConfirmed`).
  - Nome numérico é preservado em `original.rawProductName` e exige edição ou `numericProductNameConfirmed: true`.
  - Subtotais são recalculados em centavos exatos (`BigInt`); valores de fórmula em cache servem apenas para conferência e divergências exigem `subtotalDivergenceConfirmed: true`.
- **Competência (CA-29):** validada por `parseLegacyBusinessDate`: `month_only` exige `businessDate: null` (nunca dia `01` fictício), `dayRecorded: false` e `turnoverEligible: false`; `exact_date` rejeita data futura frente a `serverBusinessDate`; `unknown` bloqueia confirmação de venda/despesa e permanece permitido em `keep_in_review`/`ignore`.
- **Despesas (CA-30):**
  - `singleRecordGuarantee: true` e `cashImpactStatus: 'not_paid_not_cash'`.
  - Modos explícitos: `fixed_amount`, `percentage_of_base` (com `baseKind` e `baseCents` escolhidos explicitamente, sem padrão silencioso) ou `percentage_with_confirmed_override` (1 único registro quando `%` e `R$` coexistem). Preencher ambos sem modo override falha com `expense_mode_conflict_requires_single_choice`.
  - Linhas de `TOTAL`, subtotal ou `RELATÓRIO FINAL` falham com `control_row_forbidden_as_expense`. Aceite por despesa (`acceptedByUser: true`) e confirmação de divergência (`divergenceConfirmed: true`) são obrigatórios.

---

## 3. Identidade de origem vs similaridade (CA-27 e CA-28)

- **Identidade canônica (`CanonicalRowOrigin`):** `(companyId, contentSha256, sheetIndex, rowNumber)` → `${companyId}::${contentSha256}::s${sheetIndex}::r${rowNumber}`.
  - `fileName` e `mappingVersion` ficam exclusivamente na trilha de auditoria (`MigrationAuditProvenance`). Renomear o arquivo ou mudar `mappingVersion` mantém a mesma origem e nunca cria venda/despesa nova.
  - Linhas em posições diferentes do mesmo arquivo (`rowNumber` distinto com mesmo `contentSha256`) são vendas distintas legítimas, nunca conflito.
  - Duplicação da mesma origem dentro do mesmo payload falha com `duplicate_origin_in_batch`.
- **Classificação de conflitos (`MigrationConflictKind`, resolução sempre por linha `resolutionScope: 'per_row'`):**
  1. `exact_origin_already_confirmed`: mesma origem canônica já confirmada na empresa. Ação permitida: `keep_existing_history` (sem opção de importar de novo; resultado `already_processed_same_origin`). Se valores revisados diferirem do histórico existente, sobrescrita silenciosa é bloqueada (`same_origin_revision_pending_decision` · D-11/D-18).
  2. `similar_cross_file_record`: `contentSha256` diferente com produto/rótulo normalizado e competência equivalentes. Expõe `fieldComparisons` com rótulos `equal` / `different`. Ações permitidas: `import_as_distinct_occurrence` (ocorrência legítima), `discard_as_same_record` (`ignored`), `keep_in_review_decide_later` (`kept_in_review`) e `link_existing_pending_decision` (bloqueado por D-11/D-18).
  3. `concurrent_session_conflict`: conflito detectado no commit entre duas sessões; ação permitida: `refresh_review` preservando as decisões já tomadas.

---

## 4. Resumo de efeito, resultado idempotente e reconciliação (CA-33)

- **Resumo por competência (`MigrationBatchEffectSummary.byCompetence`):** calculado no pré-voo e ecoado no resultado final com contagens (confirmadas, em revisão, ignoradas, já existentes, excluídas, ausências de custo/quantidade, zeros confirmados), totais exatos em `AggregateMoneyCents` (`bigint`), `dayRecorded` e `nonEffects` (`createsCashEntries: false`, `createsStockItems: false`, `createsOperationalSales: false`, `createsWarranties: false`, `altersOperationalProfit: false`).
- **Idempotência (`evaluateIdempotentBatchCommand`):** escopada por `(companyId, 'confirm_migration_batch', idempotencyKey)`. Reenvio equivalente com mesmo ator devolve `replay_completed` (`replayed: true`); reuso da chave com conteúdo alterado ou outro ator devolve `idempotency_conflict`; chave encerrada devolve `command_abandoned`.
- **Erros determinísticos vs incertos (`isUncertainMigrationOutcome`):** `network` e `unknown` são incertos (nada é assumido; consultar via `checkCommandResult` com a mesma chave); demais códigos são recusas determinísticas (nada foi gravado).
- **Marcador opaco (`pendingMigrationCommandStorage.ts`):** chave `hm.mig02.pending-command.v1:${userId}:${companyId}`, persistindo somente `{ commandType, idempotencyKey, reviewVersion, startedAt }` com confirmação de leitura e zero dado de planilha.

---

## 5. Pontos pendentes tipados (sem eleger política financeira)

| Tema pendente | Decisão | Como o contrato tipa sem eleger regra |
| --- | --- | --- |
| Consolidação histórico legado + operacional | D-11 / D-18 | `pendingPolicies.consolidationWithOperational = 'pending_d11_d18_approval'`; `nonEffects.altersOperationalProfit = false`. |
| Escopo operacional de despesas (vincular a negociação / deduzir do lucro operacional) | D-11 / D-18 | `scopeRequest` operacional bloqueado com `pending_decision_scope` (`expense_operational_scope_pending_d11_d18`). |
| Vínculo de "operação em andamento" a aquisição real | D-11 / D-18 | `ongoing_operation_link_pending_decision` aceita `ongoingAcquisitionRef` para referência, mas bloqueia efetivação (`ongoing_operation_acquisition_link_pending_d11_d18`). |
| Vínculo/mesclagem ou alteração pós-confirmação sobre registro existente | D-11 / D-18 | `link_existing_pending_decision` e revisão divergente na mesma origem bloqueados (`existing_record_link_or_merge_pending_d11_d18` / `same_origin_revision_policy_pending_d11_d18`). |
| Reversão / desfazer lote e verificação de dependências | D-11 / D-18 | Sem comando de reversão em `MigrationConfirmationService`; `reversalState` expõe `policyStatus: 'pending_d11_d18_approval'`, `undoAvailable: false`, `cascadeDeleteForbidden: true`. |
| Confirmação em massa de zeros / exportação de relatório / base padrão de despesa | Produto | `bulkZeroConfirmationPolicy: 'pending_product_decision'`, `reportExportPolicy: 'pending_product_decision'`, `expenseDefaultBasePolicy: 'explicit_user_choice_no_silent_default'`. |
| Estoque inicial / saldos de abertura e fotografias patrimoniais | MIG-03 / MIG-04 | `initialStockOpeningScope: 'deferred_to_mig03'`, `patrimonySnapshotsScope: 'deferred_to_mig04'`. |

---

## 6. Ownership e ordem de integração

- **Antigravity:** `src/migration/**` (contrato, domínio e futuro serviço/migrations/RPCs da MIG-02), integração em `src/App.tsx` e testes de integração em Supabase efêmero.
- **Claude:** `src/components/migration/**` (edição inline, zeros explícitos, conflitos, despesas, seleção parcial, revisão final, reconciliação do incerto e relatório), consumindo exclusivamente `src/migration/index.ts` com `MigrationConfirmationService` injetado via prop.
- **Ordem:** (1) aprovação deste checkpoint de contrato pelo Codex → (2) implementação paralela de backend (`feat/mig-02`) e frontend (`src/components/migration/**`) → (3) integração na branch de trabalho, E2E e parecer final do Codex.
