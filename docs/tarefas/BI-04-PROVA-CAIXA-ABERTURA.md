# BI-04 · Prova Técnica de Cobertura do Caixa de Abertura

- **Branch isolada:** `feat/bi-04-prova-caixa` (base `021429c4a0e8f16d87194e9349459b1196ccaac3`, `origin/feat/bi-04-integracao`).
- **Referências:** `docs/tarefas/BI-04-CONTRATO.md` (§2-A), `supabase/migrations/20261211001100_fin01_payables_expenses_and_cash.sql`, `20261211002200_mig03_opening_review.sql`, `20261211002400_mig03_opening_persistence_schema.sql` e `20261211002500_mig03_opening_confirmation.sql`.
- **Escopo deste checkpoint:** contrato executável, comparação de opções e provas sintéticas (unitárias e no PostgreSQL/Supabase efêmero real). **Ainda NÃO habilitado no App, no leitor runtime da BI-04 nem em migrations de produção.** Nenhuma migration já publicada, D-23, histórico pré-corte, saldo a receber/pagar, App ou CI principal foi alterado. Somente dados sintéticos.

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

## 3. Contrato executável entregue (checkpoint aditivo)

Sem habilitar ainda em App, `supabaseBi04DashboardService.ts`, `bi04Domain.ts` ou `supabase/migrations/`:

1. **`src/analytics/bi04OpeningCashProof.ts`** — Contrato executável puro (`bi04-opening-cash-proof.v1`):
   - `OpeningCashCutoffEvidence`: evidência selada por abertura (`companyId`, `openingId`, `referenceDate`, `cutoffSemantics: 'end_of_day_inclusive'`, `serverTimezone`, `boundReviewVersion`, `cutoffEntryCount`, `cutoffInflowsCents`, `cutoffOutflowsCents`).
   - `verifyReviewToConfirmCashCutoffBinding(attestedAtReview, liveAtConfirm)`: prova de paridade entre revisão atestada e confirmação; qualquer desvio de contagem, somas, empresa, data ou fuso recusa com `concurrent_conflict` / `scope_mismatch`.
   - `evaluateOpeningCashPositionProof(snapshot)`: avaliador fail-closed sobre `OpeningCashSingleSnapshotRead` exigindo `singleSnapshotGuaranteed === true`, evidência presente e aderente à abertura/revisão, mesmo fuso, janela pós-corte exata e `liveCutoffLedger === attestedEvidence` para liberar `available` (ou `isConfirmedZero: true` quando `0n`).
2. **`src/analytics/bi04OpeningCashProof.test.ts`** — Matriz unitária determinística (8 cenários) que reprova explicitamente as Alternativas A, C e leitura partida, e prova a Alternativa D em todos os casos de borda (incluindo entradas/saídas retroativas `+X`/`-X` que se anulam em `net = 0`).
3. **`tests/integration/supabase-bi04-opening-cash-proof.test.ts`** — Prova sintética no **PostgreSQL/Supabase efêmero real** (6 cenários multi-conexão) exercitando `public.cash_entries`, `public.record_financial_settlement`, `public.review_migration_opening`, `public.confirm_migration_opening` e a consulta SQL de snapshot MVCC único (`SINGLE_SNAPSHOT_OPENING_CASH_SQL`).

---

## 4. Esboço da futura migration aditiva (aguardando aceite — NÃO aplicada aqui)

Quando autorizada a habilitação em banco/leitor:

1. **Nova tabela append-only e selada `public.opening_cash_coverage_evidence`:**
   - Colunas: `company_id`, `opening_id` (FK composta para `public.company_openings (company_id, id)` + `UNIQUE (company_id)`), `reference_date`, `cutoff_semantics` (`end_of_day_inclusive`), `server_timezone`, `bound_review_version`, `cutoff_entry_count bigint >= 0`, `cutoff_inflows_cents bigint >= 0`, `cutoff_outflows_cents bigint >= 0`.
   - Gatilhos já existentes reutilizados: `trg_..._append_only` (`internal.prevent_append_only_mutation()`) e `trg_..._sealed` (`internal.assert_opening_child_in_opening_transaction()`), garantindo que só pode ser gravada na mesma transação da confirmação e que aberturas anteriores sem linha nessa tabela sigam `partial`.
   - RLS `select` apenas para membros ativos da empresa; nenhuma permissão de escrita direta ao papel `authenticated`.
2. **Nova RPC somente leitura `STABLE` (`public.query_opening_cash_position(p_company_id uuid, p_position_date date default null)`):**
   - Valida membro ativo da empresa (`42501`), executa em uma única instrução `SELECT ... FILTER` sobre `companies`, `company_openings`, `opening_balances (nature = 'cash')`, `opening_cash_coverage_evidence` e `cash_entries`, garantindo o mesmo snapshot MVCC entre verificação do corte e soma pós-corte.
   - Usa o índice existente `idx_cash_entries_company_date_origin (company_id, effective_date desc, ...)`, com varredura única por empresa.
3. **Sem alteração em `public.cash_entries`, `FIN-01`, `NEG-*`, `D-23`, histórico pré-corte ou saldos a receber/pagar.**

---

## 5. Lacunas de contrato que exigem decisão antes da habilitação em produção

Nenhuma data real ou valor real é inferido (`MIG03-CUTOFF-REAL` permanece aberta). Duas decisões pequenas de contrato ficam registradas para aceite:

### D-CAIXA-01 · Como vincular a evidência de caixa à revisão sem quebrar a paridade `mig-03-contract.v3`

- **Lacuna:** `internal.compute_opening_review_context_hash` (SQL `002200`) e `computeOpeningReviewContextHash` (TS `src/migration/openingDomain.ts`) mantêm paridade bit-a-bit de `reviewContextHash` na versão `mig-03-contract.v3`, e testes publicados (`supabase-mig03-opening-review.test.ts` / `supabase-mig03-opening-confirm-rules.test.ts`) auditam essa paridade e a lista de funções `public.*` da abertura.
- **Menor decisão recomendada:** em um incremento coordenado de habilitação, incluir `cashCutoffContext: { cutoffEntryCount, cutoffInflowsCents, cutoffOutflowsCents }` no `context` de `review_migration_opening` e no cálculo canônico de `reviewContextHash` (em paridade TS + SQL, versionando o critério de detecção ou contrato `mig-03-contract.v4` / `mig-03-detection.v2`), persistindo `opening_cash_coverage_evidence` em `confirm_migration_opening`. Assim, a mesma trava de versão de revisão (`P0412`) protege automaticamente estoque, histórico **e** razão de caixa até o corte.
- **Alternativa:** manter `reviewContextHash` `v3` inalterado e passar um parâmetro aditivo opcional `p_expected_cash_cutoff_evidence jsonb default null` numa revisão do comando de confirmação; quando omitido, a abertura confirma sem evidência e o caixa segue `partial`. (Menor impacto em `v3`, porém exige um segundo token fora de `reviewVersion`.)

### D-CAIXA-02 · Representação de zero confirmado quando a cobertura é provada

- **Menor decisão recomendada:** quando `openingCashBalanceCents = 0n` (`confirmed_zero`), `postCutoffNetCents = 0n` e a cobertura é provada, devolver `{ status: 'available', value: 0n, isConfirmedZero: true }` no domínio da BI-04 (já aderente ao tipo `Bi04PositionMetric<AggregateMoneyCents>` em `src/analytics/bi04Types.ts` e projetado como `confirmed_zero` na exportação CSV/JSON).
- **Alternativa:** manter `reconciledCashBalance` com rótulo/estado próprio de saldo de abertura zerado distinto de `available` padrão — desnecessário enquanto `isConfirmedZero: true` já distingue zero confirmado de lacuna.
