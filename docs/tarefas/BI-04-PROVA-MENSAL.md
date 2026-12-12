# BI-04 · Prova mensal da conciliação anterior ao corte (CA-43)

Investigação e contrato executável. Nada aqui altera migration, leitor, tipo publicado, App ou UI.
O módulo puro é `src/analytics/bi04MonthlyReconciliationProof.ts`, provado por
`bi04MonthlyReconciliationProof.test.ts` (31 casos, fixtures sintéticas). A SQL é implementada depois.

## 1. Conclusão

- A prova mensal não pode se apoiar em `summary.historyDigest` (global, receita sem NEG-04). Ela se apoia em
  duas peças: o `activity_fingerprint` da BI-01 por fonte e mês, e um `linkDigest` novo dos pares da MIG-03.
- O fingerprint da BI-01 é reutilizado, não recalculado em TypeScript. O módulo só compara hex persistido × vivo.
  Duplicar o payload em TS não traria ganho: o teste prova que o módulo não calcula hash e que
  `compute_bi01_period_evidence` já cobre os campos necessários.
- O que a BI-01 não cobre é o vínculo (`opening_overlap_decisions`). Esse é o único cálculo de hash novo.

## 2. Fontes, data e imutabilidade

| Fonte | Tabela | Mês por | Instante de gravação | Mutável? |
|---|---|---|---|---|
| Venda operacional | `sale_lines` | `competence_year/month` (entrega) | `recorded_at` | não, append-only |
| Ajuste NEG-04 (e linhas) | `sale_adjustments`, `sale_adjustment_lines` | `effective_date` | `recorded_at` | não, append-only |
| Recuperação de encargo | `sale_charge_recoveries` | `effective_date` | `recorded_at` | não, append-only |
| Descarte gerencial | `inventory_item_disposals` | `disposal_date` | `recorded_at` | não, append-only |
| Venda legada | `legacy_sales_records` | `competence_year/month` (+ `date_precision`) | `imported_at` | não, append-only |
| Vínculo | `opening_overlap_decisions` | mês do registro legado | selado na confirmação | não, append-only |
| Cabeçalho `sales` | `sales` | `competence_*` | `recorded_at` | colunas monetárias e de competência imutáveis |

Consequência: as correções reais entram como linha nova (ajuste, venda, registro). "Correção que mantém
contagem e soma" só acontece por intervenção privilegiada ou restauração, e mesmo assim o fingerprint (ids,
valores e datas, ordenado por `id`) muda. O teste mostra um caso em que contagem, receita e custo coincidem e o
mês é bloqueado.

## 3. Mapa exato para a SQL

1. **Evidência selada**, na transação de `confirm_migration_opening` (já sob a trava exclusiva
   `opening_inputs_lock_key`), no padrão de `opening_cash_coverage_evidence`: tabela append-only, selada com
   `assert_opening_child_in_opening_transaction`, RLS + FORCE RLS, `unique (company_id, opening_id, competence_year, competence_month)`.
   Por mês da janela, gravar:
   - `operational_activity_fingerprint`, `operational_activity_fact_count`: `internal.compute_bi01_period_evidence(company,'operational',y,m)`
     campos `activity_fingerprint` e `activity_fact_count`.
   - `legacy_activity_fingerprint`, `legacy_activity_fact_count`: mesma função com `'legacy'`.
   - `link_digest`: SHA-256 de `jsonb_agg([pair_key, decision, state, values_diverge, operational_sale_id] order by pair_key)` dos pares cujo
     `legacy_record_id` pertence ao mês (join em `legacy_sales_records.competence_*`).
   - `link_counts`: um resultado por registro legado (`linked`, `pending_value_decision`, `distinct`, `unreconciled`,
     `verified_no_candidate`, `not_reviewed`) e `linked_cross_month` (par `linked` cujo `sales.competence_*` difere do mês legado).
   - cabeçalho: `bound_review_version` (= `company_openings.review_version`), `reference_date`, `cutoff_semantics`,
     `window_from_month` (primeiro mês com qualquer linha) e `rows_before_window` (operacional e legado, devem ser 0).
   - Contrato próprio `bi04-monthly-reconciliation-proof.v1`; sem linha, a abertura fica sem prova.
2. **Leitura viva** (função STABLE, uma só consulta/snapshot, como `OpeningCashSingleSnapshotRead`): abertura + evidência selada +
   os mesmos fingerprints e o mesmo `link_digest` recomputados + `rows_before_window` vivo.
   Diagnóstico apenas: contagem de linhas com `recorded_at`/`imported_at` > `company_openings.confirmed_at` por mês e fonte.
3. **Mapeamento para o domínio**: `snapshotFreshness` ← `evaluation.snapshotFreshness`; um mês só alimenta `byMonth`
   quando `provenForReconciledTotals`. Os valores em centavos de `Bi04ReconciledMonthProofInput` continuam a cargo
   da decisão de base (D-11/D-18/D-23), não deste contrato.

## 4. Como cada risco é detectado

| Risco | Detecção | Código de bloqueio |
|---|---|---|
| Inserção retroativa (venda, ajuste, legado) | fingerprint vivo ≠ selado; `rows_added_after_confirmation` quando há `recorded_at` > confirmação | `operational_activity_changed` / `legacy_activity_changed` |
| Correção mantendo contagem e soma | fingerprint muda; deriva `same_count_content_changed` | idem |
| Remoção/restauração | fingerprint e contagem menor, `rows_removed` | idem |
| Troca de vínculo | `link_digest` muda mesmo com as mesmas contagens | `link_digest_changed` |
| Linha em mês anterior à janela | `rows_before_window` vivo > 0 ou atividade no mês pedido | `rows_before_attested_window` |
| Revisão incompleta | `not_reviewed > 0`; `lookupCoverage` legado/operacional ≠ `complete` | `review_incomplete`, `lookup_coverage_incomplete` |
| Conciliação pendente | `unreconciled` ou `pending_value_decision` > 0 | `overlap_unresolved` |
| Contagens que não fecham | soma das categorias ≠ registros legados do mês | `link_counts_inconsistent` |
| Vínculo entre meses | `linked_cross_month > 0` | `link_month_inconsistent` |
| Prova ausente ou malformada | mês, evidência ou leitura faltando; fingerprint fora de `^[0-9a-f]{64}$` | `attested_month_missing`, `live_month_missing`, `fingerprint_malformed`, `duplicate_month_evidence` |
| Escopo errado | empresa, abertura, corte ou `review_version` diferentes | `attested_scope_mismatch`, `review_version_mismatch` |
| Leitura sem snapshot único | `singleSnapshotGuaranteed = false` | `single_snapshot_not_guaranteed` |

Regras mantidas: mês atravessado fica sempre `excluded_straddling`, com ou sem prova, sem deduzir o lado. Abertura
v3, ou v4 confirmada antes da prova, fica `opening_without_monthly_proof`; evidência anexada a v3 é recusada
(`opening_contract_not_supported`). Nunca há backfill presumido. Corte no último dia fecha o mês (pré-corte).

## 5. Limitações

- **Base de valor não escolhida.** O módulo autoriza ou bloqueia o mês; não produz centavos. Receita (NEG-04) e
  lucro seguem em D-11/D-18/D-23.
- **Despesas gerais fora.** Usa-se só `activity_fingerprint`. `general_expenses_fingerprint` não é vinculado,
  então o resultado após despesas continua indisponível.
- **Meses posteriores ao corte** seguem pela prova de ausência de legado já existente (`legacyPresenceByMonth`).
- **Precedência por registro legado com vários pares** é decisão aberta (`MIG03-OVERLAP-CARDINALITY`); a SQL precisa
  emitir um resultado por registro, e o módulo só confere que a soma fecha.
- **Mudança do payload da BI-01** invalida a prova (fingerprint diverge): falha para o lado seguro, exigindo nova
  atestação. O `activity_fingerprint` não carrega `policy_tag`; só `evidence_fingerprint` carrega.
- **Carimbos de tempo explicam, não provam.** `recorded_at` aceita valor de escritor privilegiado e relógio
  pode divergir; a decisão sempre vem do fingerprint.
- **Aberturas v4 já confirmadas** (sem a nova tabela) ficam sem prova até uma reabertura (`MIG03-REOPENING`, em aberto).
- **Custo**: `compute_bi01_period_evidence` por mês e fonte na confirmação; o teto é a janela de meses da empresa.
- **Filtros operacionais** (categoria, marca, canal) continuam bloqueados pelo domínio atual, fora desta prova.
