# BI-04 · Prova mensal da conciliação anterior ao corte (CA-43)

Investigação, contrato executável e primeira função SQL interna. Este checkpoint mantém o leitor,
os tipos públicos e a interface fora da prova mensal.
O módulo puro é `src/analytics/bi04MonthlyReconciliationProof.ts`, provado por
`bi04MonthlyReconciliationProof.test.ts` (46 casos, fixtures sintéticas; contrato `bi04-monthly-reconciliation-proof.v2`).

## 1. Conclusão

- A prova mensal não pode se apoiar em `summary.historyDigest` (global, receita sem NEG-04). Ela se apoia em
  três peças: um fingerprint **combinado** por fonte e mês (atividade da BI-01 + entradas do pareamento),
  um `linkDigest` dos pares da MIG-03 e um `monthsDigest` que amarra tudo ao `reviewContextHash`.
- O `activity_fingerprint` da BI-01 é reutilizado como a parte de atividade, sem recálculo em TypeScript.
  Sozinho ele **não basta**: o payload não traz `legacy_sales_records.normalized_product_name`,
  `sale_lines.title` nem os valores de `sales` que a MIG-03 usa para classificar pares (teste de contrato
  prova a ausência). A revisão da v1 apontou isso; a v2 passa a exigir as entradas do pareamento.
- A BI-01 também soma em `bigint` dentro de `compute_bi01_period_evidence`, o que pode dar SQLSTATE 22003.
  Leitura que não termina é "mês ilegível" e bloqueia; nunca vira zero nem prova.
- Capturar o fingerprint só na confirmação aceitaria mudança entre o momento revisado e o confirmado. A
  evidência precisa entrar no contexto da revisão (seção 5).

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

A migração `20261212090000` implementa `internal.compute_bi04_monthly_source_evidence` para uma empresa,
fonte e competência. Ela entrega os três fingerprints da seção 3.1 e a contagem de fatos sob um snapshot.
Enquanto a BI-01 calcula totais junto com o fingerprint, o SQLSTATE 22003 devolve apenas `numeric_overflow`.
O mês fica sem prova nesse caso. A função é interna, sem permissão de execução para clientes. A persistência
e a vinculação à revisão seguem no desenho abaixo.

A migração `20261212110000` captura as fontes dos meses completos anteriores ao corte em um snapshot.
Ela começa no primeiro mês com atividade ou entradas de pareamento e inclui os meses vazios entre esse
mês e o limite do corte. O teto acompanha as 120 competências da BI-01. Fatos anteriores à janela ou uma
fonte ilegível retornam `unavailable`. O `sourceMonthsDigest` vincula a empresa, a data de corte e o
conteúdo mensal. Ele é a parte de fontes da prova e ainda precisa ser ligado à revisão e complementado
pelos vínculos selados na confirmação.

A função interna `compute_bi04_unambiguous_month_values` (`20261212150000`) prova um primeiro recorte
de apuração em um snapshot. Usa a base de vendas da BI-01 para ambas as fontes, com mês completo,
prova inalterada e todos os registros legados verificados sem candidato ou confirmados como distintos.
Vínculos, pendências, custo ausente, ajustes, encargos e descarte impedem a apuração nesse recorte.
Meses vazios retornam `no_data`. O resultado é candidato interno, sem efeito nos totais do Painel.

A migração `20261212120000` adiciona a extensão `includeMonthlyHistoryProof: true` ao pedido v4. O
contexto devolve apenas situação, digest, mês inicial e quantidade de meses. O hash de revisão combina
o hash v4 anterior e a extensão. Pedidos antigos preservam o hash original, e revisões com digest
desatualizado passam pela proteção de concorrência da confirmação, com `P0412`.

A migração `20261212130000` grava as fontes e os vínculos em `opening_monthly_history_evidence`, junto
com uma abertura v4 com prova disponível. Recalcula a base após gravar os vínculos, confirma o digest
revisado e recusa mudança antes da selagem, revertendo a abertura. O replay continua retornando o recibo
anterior. A RPC `query_opening_monthly_history_evidence` da migração `20261212140000` exige owner ativo e
compara a prova selada e o estado vivo em um snapshot. Ela informa alteração ou indisponibilidade e
entrega as entradas da prova, sem calcular valores consolidados no Painel.

1. **Evidência selada**, na transação de `confirm_migration_opening` (já sob a trava exclusiva
   `opening_inputs_lock_key`), no padrão de `opening_cash_coverage_evidence`: tabela append-only, selada com
   `assert_opening_child_in_opening_transaction`, RLS + FORCE RLS, `unique (company_id, opening_id, competence_year, competence_month)`.
   Por mês da janela, gravar:
   - Por fonte (`operational`, `legacy`): `activity_fingerprint` e `activity_fact_count` (payload idêntico ao da
     BI-01), `pairing_inputs_fingerprint` e `combined_fingerprint` (seção 3.1). Não chamar a função da BI-01 se
     ela puder estourar (22003); ver a recomendação em 3.1.
   - `link_digest`: SHA-256 de `jsonb_agg([pair_key, decision, state, values_diverge, operational_sale_id] order by pair_key)` dos pares cujo
     `legacy_record_id` pertence ao mês (join em `legacy_sales_records.competence_*`).
   - `link_counts`: um resultado por registro legado (`linked`, `pending_value_decision`, `distinct`, `unreconciled`,
     `verified_no_candidate`, `not_reviewed`) e `linked_cross_month` (par `linked` cujo `sales.competence_*` difere do mês legado).
   - cabeçalho: `bound_review_version` (= `company_openings.review_version`), `reference_date`, `cutoff_semantics`,
     `window_from_month` (primeiro mês com qualquer linha) e `rows_before_window` (operacional e legado, devem ser 0).
   - `months_digest` e `review_context_binding = 'monthly_digest_in_review_context_hash'` (seção 5).
   - Contrato próprio `bi04-monthly-reconciliation-proof.v2`; sem linha, a abertura fica sem prova.
2. **Leitura viva** (função STABLE, uma só consulta/snapshot, como `OpeningCashSingleSnapshotRead`): abertura + evidência selada +
   os mesmos fingerprints e o mesmo `link_digest` recomputados + `rows_before_window` vivo.
   Diagnóstico apenas: contagem de linhas com `recorded_at`/`imported_at` > `company_openings.confirmed_at` por mês e fonte.
   Devolve também `recomputed_attested_months_digest` (digest recalculado sobre as linhas seladas) e, por mês cuja
   leitura falhou, `unreadableMonths` (`numeric_overflow` para 22003, `read_error` para o resto).
3. **Mapeamento para o domínio**: `snapshotFreshness` ← `evaluation.snapshotFreshness`; um mês só alimenta `byMonth`
   quando `provenForReconciledTotals`. Os valores em centavos de `Bi04ReconciledMonthProofInput` continuam a cargo
   da decisão de base (D-11/D-18/D-23), não deste contrato.

### 3.1 Fingerprint combinado e entradas do pareamento

`combined_fingerprint` (por fonte e mês) = SHA-256 do JSONB canônico
`{policy_tag:'bi04_monthly_proof_v2', source, competence_year, competence_month, activity_fingerprint, pairing_inputs_fingerprint}`.
`pairing_inputs_fingerprint` cobre exatamente o que `build_opening_history_context` (MIG-03, 002200) lê para formar pares:

- **Legado** (por `legacy_sales_records` do mês, ordenado por `id`): os campos do `row_hash` da MIG-03
  (`id`, `canonical_origin_key`, `content_sha256`, `file_name`, `sheet_name`, `row_number`, `mapping_version`,
  `product_name`, `date_precision`, `business_date`, `competence_*`, `quantity`, `unit_cost_cents`,
  `unit_sale_price_cents`, `total_cost_cents`, `total_revenue_cents`) mais `normalized_product_name`, que é o rótulo
  da similaridade e não está no `row_hash`.
- **Operacional** (por `sales` com `competence_year/month` do mês, ordenado por `id`): `delivery_date`,
  `charged_amount_cents` (receita da MIG-03), `total_cost_cents`, `version`, os títulos de `sale_lines` por
  `line_order` (como `normalize_migration_text_token(title)`) e os ajustes NEG-04 da venda
  (`id`, `adjustment_kind`, `effective_date`, `revenue_adjustment_cents`, `reintegrated_cost_cents`), que a MIG-03
  hasheia por `sale_id`, independentemente do mês do ajuste.

O mês do conjunto operacional do pareamento é `sales.competence_*`; o de atividade é `sale_lines.competence_*`. A SQL
deve manter os dois conjuntos explícitos e a prova SQL deve cobrir uma venda cujas linhas e cabeçalho concordam.

Estouro 22003: a função de fingerprints deve gerar o payload e o hash **sem** somar totais em `bigint` (somar em
`numeric` só se precisar de diagnóstico). O `activity_fingerprint` precisa continuar idêntico ao da BI-01; a prova SQL
deve comparar os dois em dados que não estouram. Se a BI-01 for refatorada para expor o payload sem totais, a
paridade fica garantida por construção. Falha de leitura no mês vira `unreadableMonths`; na confirmação, o contexto
da revisão carrega `monthlyProof.status = 'unavailable'` (determinístico) e nenhuma linha é gravada: a abertura
fica sem prova, sem derrubar a confirmação (decisão a confirmar).

## 4. Como cada risco é detectado

| Risco | Detecção | Código de bloqueio |
|---|---|---|
| Inserção retroativa (venda, ajuste, legado) | fingerprint vivo ≠ selado; `rows_added_after_confirmation` quando há `recorded_at` > confirmação | `operational_activity_changed` / `legacy_activity_changed` |
| Mudança só nas entradas do pareamento (nome normalizado, título, valores de `sales`) | fingerprint de atividade igual, `pairing_inputs_fingerprint` diferente; deriva `pairing_inputs_changed_only` | `legacy_pairing_inputs_changed` / `operational_pairing_inputs_changed` |
| Combinado que discorda das partes | combinado muda sem parte mudar, ou o inverso | `fingerprint_inconsistent` |
| Leitura viva que estoura ou falha | mês em `unreadableMonths` | `live_read_numeric_overflow` / `live_read_failed` |
| Linhas seladas ≠ digest revisado | `recomputed_attested_months_digest` ≠ `months_digest` ou ausente | `attested_rows_digest_mismatch` |
| Evidência sem amarra ao `reviewContextHash` | `review_context_binding` ausente | `review_binding_missing` |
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

## 5. Amarração à revisão e compatibilidade (evolução futura)

Problema: gravar o fingerprint na confirmação aceitaria uma base alterada entre a revisão e a confirmação, porque a
pessoa revisou outro estado. Hoje o `reviewContextHash` já cobre `historyFingerprints` globais (legado e
operacional) e o confirm recusa com P0412 se `review_version` mudou; falta o recorte mensal.

Desenho proposto (somente documentado; nenhuma migration aqui):

1. `build_opening_server_context` ganha a chave `monthlyProof`:
   `{contractVersion:'bi04-monthly-reconciliation-proof.v2', windowFromMonth, rowsBeforeWindow, monthsDigest}` (ou
   `{status:'unavailable', reason}` se a leitura falhar). `monthsDigest` = SHA-256 do JSONB canônico de
   `windowFromMonth`, `rowsBeforeWindow` e, por mês ordenado, `[competence, operational.combined, legacy.combined,
   link_digest, link_counts]`.
2. `compute_opening_review_context_hash` inclui `monthlyProof` **somente quando a chave existe no contexto**
   (concatenação condicional). Sem a chave, o JSON canônico é byte a byte o de hoje, então qualquer revisão ou
   hash antigo continua reproduzível.
3. A confirmação recomputa o contexto na mesma transação, sob a trava exclusiva já existente, e só então grava
   as linhas selando `months_digest`. Como o digest está no `review_version`, mudança entre revisão e
   confirmação cai em P0412. `verifyMonthlyReviewToConfirmBinding` é a conferência pura equivalente (defesa em
   profundidade, e recusa revisão sem digest).
4. A leitura viva recalcula o digest sobre as linhas seladas (`recomputed_attested_months_digest`) para detectar
   adulteração das linhas em relação ao que a revisão amarrou.

Compatibilidade com aberturas antigas:

- v3 e v4 já confirmadas guardam o `review_version` que tinham e **nunca são recomputadas**; sem linhas mensais
  ficam `opening_without_monthly_proof`. Não há backfill; um backfill futuro exige comando explícito com nova
  revisão e nova atestação (`MIG03-REOPENING`, em aberto).
- Proposta de marcador: manter `company_openings.contract_version = 'mig-03-contract.v4'` e tratar a existência
  das linhas mensais mais `review_context_binding` como o marcador de capacidade; assim nenhum tipo publicado do
  front muda. A alternativa é um `mig-03-contract.v5`, que exige ampliar `OpeningPersistedContractVersion` e o CHECK
  de `company_openings`; a decisão fica com a integração.
- A revisão feita por cliente ou servidor sem `monthlyProof` não gera evidência mensal: o resultado correto é
  abertura sem prova, nunca prova inferida.

## 6. Limitações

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

## 7. Implementação SQL do vínculo mensal (migration 20261212100000)

Primeira peça SQL da prova, somente leitura e isolada. A função de fingerprints combinados e a captura/binding na
revisão e na confirmação continuam fora desta migration (a 20261212090000 segue reservada).

Assinatura real:

```sql
internal.compute_bi04_monthly_overlap_evidence(
  p_company_id uuid, p_opening_id uuid, p_year integer, p_month integer
) returns jsonb
-- LANGUAGE plpgsql, STABLE, SECURITY INVOKER, search_path = pg_catalog
-- REVOKE ALL FROM public, anon, authenticated, service_role (sem RPC pública, sem leitor)
```

Retorno (`contractVersion: 'bi04-monthly-overlap-evidence.v1'`): `companyId`, `openingId`, `competenceYear`,
`competenceMonth`, `legacyRecordCount`, `linkDigest`, `linkCounts` (`linked`, `pendingValueDecision`, `distinct`,
`unreconciled`, `verifiedNoCandidate`, `notReviewed`, `linkedCrossMonth`), `coverage` (`legacy`, `operational`, como
declarados no `summary.lookupCoverage`) e `diagnostics` (`multiPairPocketCount`, `recordsAfterConfirmationCount`,
`structuralAmbiguityCount`). A soma das seis categorias é sempre `legacyRecordCount`. Nenhum valor monetário é lido.

Regras (cada uma tem caso em `tests/integration/supabase-bi04-monthly-overlap-evidence.test.ts`):

- `verifiedNoCandidate` só com cobertura `complete` do legado e do operacional e registro fora de `legacyReviews`;
  caso contrário `notReviewed`. `summary` sem cobertura nunca prova ausência.
- `summary.legacyReviews` precisa ser um array genuíno de objetos com `legacyRecordId` UUID em texto. Ausente, nulo,
  objeto, texto ou com qualquer entrada malformada, a fonte é recusada: todos os registros ficam `notReviewed`,
  `diagnostics.reviewSourceWellFormed = false` e nada vira `verifiedNoCandidate`, `linked` ou `distinct`. Só o array
  genuinamente vazio com cobertura completa prova ausência. O `legacyRecordId` é comparado sem diferenciar maiúsculas.
- Registro importado em ou depois de `confirmed_at`: `notReviewed`.
- Entrada de revisão duplicada, malformada ou truncada (`candidates_truncated`, `partial_bounded`, contagem inexata, mais
  de 20 candidatos), `states` que não fecha com a contagem ou com as decisões persistidas, e decisão sem entrada de
  revisão: `notReviewed`.
- Um candidato: o registro assume o estado do par; candidato revisado sem decisão persistida é `unreconciled`.
- Vários candidatos: só `distinct` se todos os pares são `distinct`; o resto é `unreconciled`. Não promove par algum
  (`MIG03-OVERLAP-CARDINALITY` aberta).
- `linkedCrossMonth`: par `linked` do conjunto do mês (legado OU venda no mês) com mês legado ≠ mês da venda; venda
  ausente conta. O vínculo cruzado aparece nos dois meses e entra nos dois `linkDigest`.
- `linkDigest`: SHA-256 hex do texto JSONB de `[pair_key, decision, state, values_diverge, operational_sale_id]` ordenado
  por `pair_key`, sobre o mesmo conjunto de pares.
- Recusas: parâmetro nulo ou competência fora de 1970–2100/1–12 (`22023`); abertura inexistente ou de outra empresa
  (`P0002`).

Limites:

- Lê o `summary` persistido na confirmação e as decisões atuais; não recalcula candidatos. A existência de candidato
  novo entre a revisão e hoje só aparece pelos fingerprints de atividade e de entradas do pareamento (função da
  integração), não por esta função.
- `verifiedNoCandidate` herda a cobertura declarada na revisão. Registros legados fora da janela de 500 revisões com
  candidatos já rebaixam a cobertura legada para `partial_bounded`, e então nada é provado vazio.
- Não olha o lado-venda em bolsões (uma venda candidata de vários registros): só o lado legado define o resultado.
- Sem `unreadableMonths`: a função não soma valores, então não tem estouro numérico; erro de leitura aborta a chamada.
- A prova SQL usa `session_replication_role = replica` só dentro de transação sintética que termina em ROLLBACK; ela
  não exercita os guards de gravação (cobertos nos testes da MIG-03).
- Stack da prova: fora do GitHub Actions o teste sobe a própria stack descartável e nunca lê `DATABASE_URL`. No GitHub
  Actions (`GITHUB_ACTIONS=true`) reutiliza a stack do job, só se `DATABASE_URL` for loopback e o contêiner
  `supabase_db_<project_id de supabase/config.jsonc>` estiver em execução, com o rótulo do projeto e publicando essa
  porta; falhando qualquer checagem, o teste aborta. Nenhum workflow foi alterado.

## 8. Diagnóstico no Painel (leitor TypeScript)

`src/analytics/bi04MonthlyHistoryEvidence.ts` adapta `query_opening_monthly_history_evidence(p_company_id)` com leitura
estrita (formas, digests hex, janela contínua de 1 a 120 meses, vetores de vínculo alinhados mês a mês e contagens que
fecham com `legacyRecordCount`). O leitor do Painel só a chama na visão `reconciled`, sem filtros de registro e com
abertura confirmada; as visões operacional e legada não ganham consulta nova. O cartão "Consolidado conciliado" mostra
"Base mensal da abertura" com cinco situações: confere, mudou (com o mês e a razão derivável das impressões digitais e
dos vínculos), sem prova, resumo divergente e não verificável (erro, resposta malformada, resposta de outra
empresa/abertura/corte/revisão ou incoerente com o status afirmado).

O diagnóstico é só informação: não promove `snapshotFreshness`, não alimenta `byMonth`, não muda totais, meses nem
lacunas, e nunca diz que um mês está conciliado. Mês com vínculo pendente continua fora do consolidado.

## 9. Consulta da apuração de vendas pré-corte

`query_opening_monthly_sales_values` (migração `20261212160000`) exige owner ativo e aceita até 120
competências. Revalida a evidência uma vez e calcula os meses completos do pedido no mesmo snapshot.
O retorno traz o escopo da abertura e uma situação por mês. `candidate` contém valores exatos em texto
decimal. `no_data` e `blocked` só informam situação e motivo, quando aplicável. Uma mudança na prova
retorna `proof_unverified` e omite os valores de todos os meses do pedido.

O recorte é a apuração de vendas com receita e custo completos, sem vínculo que exija escolher fonte de
valor, sem ajuste, encargo ou descarte que exija conciliação de base. Fechamento mensal, despesas gerais,
posição patrimonial e totais de todo o período seguem com as regras dos seus próprios relatórios.

A migração `20261212170000` conta uma única vez vínculos 1:1 com receita e custo iguais aos das linhas
operacionais, cabeçalho coerente e custo conhecido. Verifica a cardinalidade nas duas pontas contra candidatos
vivos e decisões seladas. Uma segunda candidata mantém o mês bloqueado mesmo quando marcada como distinta.
Custo indefinido, encargos, ajustes ou recuperação de encargo no par também impedem a deduplicação.

A migração `20261212180000` normaliza os títulos uma vez por competência e reaproveita o conjunto nas duas
checagens de candidatos. Contadores de ajuste, devolução, cancelamento ou recuperação no cabeçalho também
bloqueiam o vínculo quando faltam os eventos correspondentes em uma restauração.
