# BI-04 · Prova Técnica de Cobertura do Caixa de Abertura

- **Branch isolada:** `feat/bi-04-prova-caixa` (base `021429c4a0e8f16d87194e9349459b1196ccaac3`, `origin/feat/bi-04-integracao`).
- **Referências:** `docs/tarefas/BI-04-CONTRATO.md` (§2-A), `supabase/migrations/20261211001100_fin01_payables_expenses_and_cash.sql`, `20261211002200_mig03_opening_review.sql`, `20261211002400_mig03_opening_persistence_schema.sql`, `20261211002500_mig03_opening_confirmation.sql` e `20261212070000_bi04_opening_cash_coverage_proof.sql`.
- **Escopo implementado:** banco (migration aditiva `20261212070000`), serviços/contratos TS+SQL em paridade sob `mig-03-contract.v4` (D-CAIXA-01 e D-CAIXA-02), leitor BI-04 em snapshot MVCC único e suíte completa de provas unitárias e de integração no Supabase efêmero dedicado. **Nenhuma edição em componentes React/`src/App.tsx`, D-23, histórico pré-corte, saldos a receber/pagar, migrations já publicadas ou CI principal.** Somente dados sintéticos.

---

## 1. Resposta direta: a contagem por empresa e `effective_date <= referenceDate` é prova suficiente?

**Sim, é matematicamente necessária e suficiente sob `public.cash_entries` estritamente append-only, DESDE QUE três condições obrigatórias sejam cumpridas simultaneamente:**

1. **Invariante append-only no razão:** `public.cash_entries` possui `trg_cash_entries_append_only` (`BEFORE UPDATE OR DELETE`, SQLSTATE `42501`) e `CHECK (amount_cents > 0)`. Logo, nenhuma linha com `effective_date <= referenceDate` pode ser removida nem ter data/valor/direção alterados. Para quaisquer snapshots MVCC $t_1$ (revisão/confirmação) e $t_2$ (leitura posterior):
   $$S_c(D, t_1) \subseteq S_c(D, t_2) \quad\Longrightarrow\quad S_c(D, t_1) = S_c(D, t_2) \iff |S_c(D, t_1)| = |S_c(D, t_2)|$$
   Qualquer inserção até o corte (seja iniciada antes da confirmação com `recorded_at < confirmed_at` e comitada depois, seja retroativa gravada posteriormente) incrementa $|S_c(D)|$ em pelo menos $+1$, sem depender de `recorded_at`, relógio de parede ou travas sobre gravadores de caixa.
2. **Vínculo obrigatório à revisão atestada pelo usuário (`review -> confirm`):** a contagem até o corte precisa ser capturada na revisão (`review_migration_opening`) e conferida novamente na confirmação (`confirm_migration_opening`). Capturar a contagem apenas na confirmação abre uma brecha fatal: uma baixa comitada entre a revisão e a confirmação seria selada silenciosamente sem o usuário tê-la considerado ao atestar o saldo de abertura.
3. **Revalidação no mesmo recorte MVCC consistente que a soma pós-corte:** a leitura do fuso/dia de negócio da empresa, da abertura, da evidência atestada, da contagem atual até `referenceDate` e da soma líquida estritamente posterior ao corte (`referenceDate < effective_date <= positionDate`) precisa ocorrer numa **única consulta SQL (`STABLE`, mesmo snapshot MVCC)**. Separar a verificação do corte e a soma pós-corte em duas chamadas independentes (`READ COMMITTED`) permite leitura partida (*torn read*) diante de uma transação atômica com lançamentos nos dois lados do corte ou de virada de dia/fuso.

**Reforço de custo zero (defesa em profundidade):** além de `cutoff_entry_count`, armazenar `cutoff_inflows_cents` e `cutoff_outflows_cents` no mesmo scan de índice não acrescenta I/O, dá transparência auditável ao usuário durante a revisão e detecta inclusive eventual adulteração fora da banda. Nota: o saldo líquido (`net_cents`) **sozinho não é suficiente** porque um par `+X` / `-X` se anula com variação líquida zero, ao passo que `cutoff_entry_count` cresce monotonicamente ($+2$) e `inflows`/`outflows` crescem em $+X$.

---

## 2. Comparação de opções

| Critério | Opção A (insegura): `recorded_at > confirmed_at` sozinho (§2-A atual) | Opção B (descartada): gatilho `BEFORE INSERT` em `cash_entries` com trava compartilhada `mig03_opening_inputs` + `recorded_at := clock_timestamp()` | Opção C (insegura): contagem capturada só dentro de `confirm_migration_opening` (sem vínculo à revisão) | Opção D (**provada e recomendada**): evidência append-only `(count, inflows, outflows)` vinculada à revisão atestada + persistida de forma selada + revalidada em snapshot MVCC único |
| --- | --- | --- | --- | --- |
| Baixa iniciada antes da confirmação e comitada depois (`recorded_at < confirmed_at`) | **FALHA** (falso `available`; reprovada em teste real) | Fecha só com trava + `clock_timestamp()` | Detecta após commit | **DETECTA (`partial`, `driftCount = +1`)** |
| Baixa comitada entre revisão e confirmação | **FALHA** (não detecta) | **FALHA** (a menos que caixa também entre na revisão) | **FALHA** (sela silenciosamente fato não atestado; reprovada em teste real) | **RECUSA (`concurrent_conflict` / `P0412`)** |
| Retroativo `effective_date <= referenceDate` gravado depois | Detecta | Detecta | Detecta | **DETECTA (`partial`)** e preserva o fato na trilha |
| Evita trava/enfileiramento em gravadores de caixa (`record_financial_settlement`, `confirm_sale`, etc.) | Sim | **NÃO** (expõe `opening_inputs_locked` `55P03` em toda operação de caixa durante a abertura) | Sim | **SIM (zero trava em `cash_entries`)** |
| Evita alterar `recorded_at` ou depender de relógio monotônico (NTP) | Depende de `recorded_at` | **NÃO** (quebra paridade com `financial_settlements.recorded_at = now()` e fica vulnerável a recuo de relógio NTP) | Sim | **SIM (independe de timestamp/relógio)** |
| Consistência atômica com soma pós-corte (sem *torn read*) | **NÃO** (2 chamadas PostgREST) | **NÃO** (sem leitor único) | Só com leitor único | **SIM (1 única `SELECT ... FILTER` em snapshot MVCC)** |
| Aberturas já confirmadas antes da mudança | Permanecem `partial` | Permanecem `partial` | Permanecem `partial` | **Permanecem `partial` (`cash_cutoff_coverage_unproven`)** |
| Fuso alterado após a abertura / data futura / data passada | Conferido em múltiplas chamadas | Conferido em múltiplas chamadas | Conferido | **Conferido no mesmo snapshot MVCC** |

**Conclusão:** a **Opção B** (sugerida como hipótese inicial no §2-A) deve ser **descartada** porque acopla todas as operações de caixa à trava de abertura e muta timestamps (`clock_timestamp()`) sem sequer fechar sozinha a janela revisão→confirmação nem a leitura partida. A **Opção D** prova cobertura com precisão matemática, sem travas em caixa e sem mudar timestamps.

---

## 3. Implementação entregue (Opção D · D-CAIXA-01 e D-CAIXA-02)

1. **Migration aditiva `supabase/migrations/20261212070000_bi04_opening_cash_coverage_proof.sql`:**
   - Tabela `public.opening_cash_coverage_evidence` (append-only via `prevent_append_only_mutation`, selada na transação de abertura via `assert_opening_child_in_opening_transaction`, RLS `owner` ativo somente `SELECT`, zero permissão de escrita direta). Contagens ficam em `bigint` (`cutoff_entry_count >= 0`) e somas monetárias (`cutoff_inflows_cents`, `cutoff_outflows_cents`) usam `numeric` inteiro sem escala (`>= 0`, `scale = 0`, `trunc`), evitando estouro de `bigint` acima de `2^63 - 1`.
   - `public.company_openings` aceita `mig-03-contract.v3` (aberturas anteriores preservadas sem backfill) e `mig-03-contract.v4` (novas aberturas com evidência selada).
   - `internal.opening_review_has_cash_balance`, `internal.build_opening_server_context`, `internal.compute_opening_review_context_hash`, `public.review_migration_opening` e `public.confirm_migration_opening` evoluídos em paridade TS+SQL para `mig-03-contract.v4`:
     - Quando há saldo de caixa declarado ou zero confirmado (`confirmedByUser = true`), vinculam `cashCutoffContext` ao `reviewContextHash` (`P0412` em stale review mesmo sem drift líquido) e selam `opening_cash_coverage_evidence`.
     - Quando **não** há saldo de caixa declarado nem zero confirmado no payload (ex.: abertura só de estoque/recebíveis ou caixa `unknown`), não derivam, não validam e não gravam contexto/evidência de caixa (`cashCutoffContext: null` em paridade TS+SQL, recibo sem `cashCutoffEvidence` e 0 linhas em `opening_cash_coverage_evidence`), de modo que mudanças no razão não invalidam a revisão/confirmação.
     - Sem nenhuma trava em `public.cash_entries` e mantendo replay idempotente exato de chaves `v3`.
   - `public.get_migration_opening_state` devolve `cashCutoffEvidence` (`null` em aberturas `v3` ou sem caixa) com somas serializadas em texto decimal inteiro exato e preserva recibos `v3` e `v4` reconciliáveis após F5 e `session_expired`.
   - Nova RPC somente leitura `STABLE` `public.query_opening_cash_position(p_company_id uuid, p_position_date date default null)` com guarda `internal.assert_opening_owner`, consulta única `SELECT ... FILTER` no mesmo snapshot MVCC, contagens em `bigint` e somas monetárias em `numeric` inteiro exato serializado como texto decimal no JSON (`AggregateMoneyCents`).
2. **Assinatura estável para o frontend (sem editar componentes/App):**
   - `OPENING_CONTRACT_VERSION = 'mig-03-contract.v4'` e `OPENING_LEGACY_CONTRACT_VERSION = 'mig-03-contract.v3'` (`OpeningPersistedContractVersion`).
   - `ReviewOpeningResult` / `OpeningReviewEvaluation` expõem `cashCutoffContext: { referenceDate, cutoffSemantics: 'end_of_day_inclusive', entryCount, inflowsCents, outflowsCents } | null` para exibição na etapa de revisão antes da confirmação.
   - `PersistedOpeningState` e `ConfirmOpeningResult` expõem `cashCutoffEvidence?: PersistedOpeningCashCutoffEvidence | null` (`null` em aberturas `v3`).
3. **Leitor e avaliador BI-04 (`src/analytics/bi04OpeningCashProof.ts`, `bi04Domain.ts`, `supabaseBi04DashboardService.ts`):**
   - **D-CAIXA-02:** `isConfirmedZero: true` **apenas** quando `openingCashAmountState === 'confirmed_zero' && openingCashBalanceCents === 0n && postCutoffNetCents === 0n` com cobertura provada; saldo não zero + movimento compensatório pós-corte que zera o total devolve `{ status: 'available', value: 0n, isConfirmedZero: false }`.
   - Para aberturas `v4` com `cashCutoffEvidence`, `createSupabaseBi04DashboardService` consulta apenas `query_opening_cash_position` (eliminando chamadas redundantes de `FIN-01 pós-corte` e procura `recorded_at`). Para aberturas `v3` sem evidência, preserva integralmente o envelope legado (`partial`), nunca promovendo `v3` para `available`.
   - Mantém intactos `d23ApprovalPending: true`, bloqueio do consolidado pré-corte e guardas de recebíveis/a pagar iniciais e estoque a custo.

---

## 4. Verificações executadas (dados 100% sintéticos)

- **Unitários (`npm test` / Vitest):** `bi04OpeningCashProof.test.ts` (incluindo distinção D-CAIXA-02 entre zero confirmado da abertura e zero numérico compensatório, além de somas `BigInt > 2^63 - 1`), `supabaseBi04DashboardService.test.ts` (snapshot único sem chamadas redundantes, downgrade/ausência de evidência, `v3` preservado como `partial`, outra empresa e `session_expired`), `supabaseMigrationOpeningReviewService.test.ts` (`cashCutoffContext` nulo quando não há caixa, drift líquido zero, soma `> 2^63 - 1` e reconciliação `v3` pós-F5/relogin) e toda a suíte `src/analytics/` + `src/migration/`.
- **Integração real (Supabase efêmero dedicado):** `supabase-bi04-opening-cash-proof.test.ts` (9 cenários: append-only/selagem/RLS/auth `owner`, stale review sem drift líquido, commit tardio concorrente sem trava em caixa, snapshot MVCC único vs *torn read*, D-CAIXA-02 + guardas D-23, upgrade `v3 -> v4` sem backfill com replay/reconciliação `v3`, retroativos/fuso/isolamento A/B, abertura sem caixa imune a mudança em `cash_entries` com recibo sem evidência e fixture sintética com 1.025 lançamentos no teto por linha somando `> 2^63 - 1` em `numeric` inteiro exato + CHECKs `23514`), além de regressão em `supabase-bi04-dashboard.test.ts`, `supabase-mig03-opening-review.test.ts`, `supabase-mig03-opening-confirm-rules.test.ts`, `supabase-mig03-opening-confirm.test.ts`, `supabase-mig03-opening-confirm-concurrency.test.ts`, `supabase-mig03-opening-confirm-parity.test.ts` e `supabase-mig03-opening-persistence-schema.test.ts`.

---

## 5. Decisões registradas neste ensaio

Nenhuma data real ou valor real foi inferido (`MIG03-CUTOFF-REAL` permanece aberta para Cássio).

- **D-CAIXA-01 (adotada):** `cashCutoffContext` integrado ao `reviewContextHash` em paridade TS+SQL sob `mig-03-contract.v4`, preservando leitura, reconciliação e replay idempotente de aberturas/recibos `mig-03-contract.v3` sem backfill nem promoção indevida.
- **D-CAIXA-02 (adotada):** `isConfirmedZero: true` restrito a abertura explicitamente `confirmed_zero` com líquido pós-corte zero e cobertura provada; saldo não zero zerado por movimento compensatório sai `available` com `value: 0n` e `isConfirmedZero: false`.
- **Pendente para próxima etapa separada:** UI de exibição do `cashCutoffContext` na revisão da abertura (frontend separado) e aprovação para integração/CI principal.
