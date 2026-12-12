# BI-01 · Contrato tipado e domínio puro de métricas mensais

Base técnica aprovada: `c17427e` (`feat/neg-04`, que já incorpora `MIG-02`). Branch de trabalho: `feat/bi-01`.
Referências: `origin/docs/equipe-frontend:docs/tarefas/BI-01-PREPARACAO.md` (sem merge), `DOCUMENTO_MESTRE.md` (RF-11, seção 4.5, CA-36, CA-37, CA-43, CA-45, CA-50) e `docs/DECISOES.md` (D-04, D-05, D-06, D-14, D-19, D-22).

Este primeiro checkpoint compilável da BI-01 entrega exclusivamente:
- `src/analytics/types.ts` — contrato tipado de consulta (`MonthlyAnalyticsQuery`, `AnalyticsService`), séries separadas de competência e caixa, cobertura e fechamento explícitos, recordes com empate, origem por unidade e aquisição, guarda da visão conciliada indisponível até MIG-03 e políticas abertas de D-19.
- `src/analytics/domain.ts` — funções puras determinísticas em centavos exatos (`MoneyCents`, `SignedMoneyCents`, `AggregateMoneyCents` em `bigint`), reaproveitando os tipos e cálculos da NEG-04 (`src/domain/sales.ts`, `src/finance/types.ts`) sem criar segunda regra para estornos ou descartes.
- `src/analytics/index.ts` — barril público do módulo para consumo futuro pelo backend Supabase e pela interface React (Claude Code).
- `src/analytics/bi01Contract.test.ts` — suíte de testes unitários com dados 100% sintéticos cobrindo CA-50, CA-36, CA-37, CA-45, fronteiras de CA-43, fechamento explícito e políticas abertas de D-19.

Fora de escopo neste checkpoint: migrations SQL, RPCs de banco, `src/App.tsx`, componentes de frontend (`src/components/**`), dados reais, deploy e integração em `main`.

---

## 1. Contrato de consulta e fontes separadas (`AnalyticsService`)

Versão do contrato: `bi-01-contract.v1` (`BI01_CONTRACT_VERSION`).

| Elemento | Contrato | Garantias |
| --- | --- | --- |
| Serviço | `AnalyticsService.queryMonthlyMetrics(companyId, query)` | Escopo isolado por `companyId`; retorna `AnalyticsResult<MonthlyAnalyticsResponse>`. |
| Consulta | `MonthlyAnalyticsQuery` | `source` (`'operational' \| 'legacy' \| 'reconciled'`), intervalo `startMonth..endMonth` (`YYYY-MM`, máximo de `120` meses), filtros opcionais (`acquisitionId`, `category`, `condition`, `salesChannel`) e flags de projeção (`includeCashSeries`, `includeAcquisitionRollups`, `includeUnitOrigins`). Em `source: 'legacy'`, filtros operacionais indisponíveis (`acquisitionId`, `category`, `condition`, `salesChannel`) sofrem rejeição tipada (`AnalyticsQueryValidationError` / `code: 'unsupported_filter_for_source'`) em vez de devolver o total global legado. |
| Operacional | `OperationalMonthlyAnalyticsReport` (`source: 'operational'`) | Agrega exclusivamente fatos operacionais do app (vendas, ajustes NEG-04, recuperações de encargo, descartes e caixa efetivo), sem mesclar registros legados. Expõe `sliceAttributionGaps` para fatos de vendas mistas mantidos no nível da empresa e `cashSeries` discriminado (`MonthlyCashSeries \| OmittedMonthlyCashSeries`). |
| Legado | `LegacyMonthlyAnalyticsReport` (`source: 'legacy'`) | Agrega exclusivamente registros confirmados da MIG-02 (`legacy_sales_records` e `legacy_period_expenses` separadas), preservando `LegacyDatePrecision` (`exact_date` vs `month_only`), `dailyGranularityAvailable`, `cashSeries.status = 'not_applicable_legacy_no_cash'` e rejeição tipada para filtros operacionais indisponíveis. |
| Conciliado | `ReconciledMonthlyAnalyticsUnavailable` (`source: 'reconciled'`) | Tipado explicitamente como `available: false`, `status: 'unavailable_pending_mig03'`, `series: null`, `recordSummary: null`, `cashSeries: null`, expondo apenas diagnósticos não somados de sobreposição (`overlappingCompetenceKeys`, `potentialOverlapDiagnostics`) até a entrega de corte e vínculos verificados pela MIG-03. |

---

## 2. Separação de competência vs caixa e reaproveitamento da NEG-04

- **Competência gerencial (`competenceSeries`):**
  - Vendas operacionais entram no mês de `deliveryDate` (entrega/saída confirmada no fuso da empresa), validado com `extractSaleCompetence` (`src/domain/sales.ts`).
  - Cada unidade física por ciclo `(itemId, itemCycleNumber)` tem custo atribuído uma única vez; duplicidade do mesmo ciclo é rejeitada explicitamente, enquanto revendas em ciclos posteriores (`itemCycleNumber >= 2`, NEG-04) são aceitas normalmente.
  - **Reaproveitamento direto da NEG-04 (D-14 / CA-36):** estornos, devoluções físicas, abatimentos e cancelamentos de saldo reutilizam `computeSaleAdjustmentPreview` (`buildOperationalAdjustmentViaNeg04Preview`) e os contratos `SaleAdjustmentItem`, `ManagerialChargeRecoveryEntry`, `ManagerialDisposalLossItem` e `ManagerialMonthlyResultSlice`. O ajuste entra na competência de `effectiveDate` sem reescrever a venda original; taxas e fretes efetivos seguem como encargo até recuperação documentada (`OperationalChargeRecoveryRecord`); descartes aplicam perda gerencial no mês de `disposalDate` com `cashImpactCents: 0`.
  - A função `reconcileMonthlyPointWithNeg04Slice` comprova reconciliação centavo a centavo com `public.query_company_managerial_result` da NEG-04.
- **Caixa efetivo (`cashSeries` · `OperationalCashSeriesResult`):**
  - Quando `includeCashSeries === false`, retorna `{ status: 'omitted_by_query', reason: 'excluded_by_query_option', cashWindow: null, byMonth: null }` — nunca `status: 'available'` com zeros fabricados.
  - Quando incluída (`status: 'available'`), informa explicitamente `cashWindow` (`query_period` com `startMonth..endMonth`), `filterScope` (`CashSeriesFilterScope`, declarando quando filtros por `category`/`condition`/`salesChannel` não se aplicam ao caixa), `companyCashWindowTotals` e `unattributedCash`.
  - Construído exclusivamente a partir de movimentos reais de caixa (`OperationalCashEntryRecord`) pela `effectiveDate`, separados em entradas, saídas, saldo líquido e totais exatos `byOrigin` (`CashEntryOrigin`), validando a direção canônica por origem.
  - Sinais de reserva (`reservation_receipt`), recebimentos posteriores (`sale_receipt`), reembolsos (`sale_refund`) e pagamentos de compra (`acquisition_supplier`) alteram exclusivamente `cashSeries` em suas datas reais e nunca redistribuem o lucro gerencial por competência (CA-36 / CA-50).
- **Atribuição verificável de kits mistos, origem por unidade e acumulado por aquisição (`unitOrigins`, `acquisitionRollups`, `sliceAttributionGaps` · CA-50):**
  - A atribuição de recebimentos sem `originAcquisitionId` explícito, recuperações de encargo e ajustes sem detalhamento por linha é sempre validada contra o **conjunto completo e autorizado de linhas da venda** (`allSaleUnitsForAttribution`, sem corte prévio por período/lote/categoria), funcionando mesmo quando a venda original ocorreu em competência anterior à janela de caixa consultada.
  - Em vendas mistas (ex.: kit combinando lotes A + B), recebimentos sem origem explícita e recuperações de encargo da venda inteira **nunca** são atribuídos 100% a um lote nem duplicados em mais de um subtotal; permanecem no nível da empresa e têm sua lacuna exposta em `sliceAttributionGaps`, `cashSeries.unattributedCash` e nos campos `unattributedMixedSale*` de `AcquisitionOriginRollup`.
  - Cada linha vendida preserva `saleId`, `saleLineId`, `itemId`, `sku`, `itemCycleNumber`, `originAcquisitionId`, `originAcquisitionTitle`, `originAcquisitionCompetenceDate`, `originExchangeId` e `costOrigin`.
  - `buildAcquisitionOriginRollups` agrega o lucro mensal e o acumulado da aquisição (ex.: março R$ 500 + abril R$ 1.000 = R$ 1.500 no mesmo PC) mantendo o caixa atribuído em `attributedCash` (`AcquisitionAttributedCashSummary`) com `cashWindow` explícita (ou `omitted_by_query` quando `includeCashSeries === false`) e sinalizando `capitalRecoveryPolicy: 'deferred_to_bi03_d22'`.

---

## 3. Fechamento explícito, cobertura, custo indisponível vs zero e recordes

- **Fechamento e cobertura explícitos (`ExplicitPeriodClosingState` · CA-37 · D-19):**
  - Tanto o estado de fechamento (`'closed' | 'open_partial' | 'unconfirmed'`) quanto a evidência de cobertura (`declaredCoverage: 'complete' | 'partial' | 'missing'`) são consumidos exclusivamente como dados explícitos em ambas as fontes (`operational` e `legacy`).
  - Meses passados sem registro explícito de fechamento permanecem `'unconfirmed'` — o domínio nunca infere fechamento pelo calendário.
  - **Guarda de ausência de evidência de cobertura:** mesmo que `closingStatus === 'closed'` e o custo das vendas registradas seja conhecido, `declaredCoverage: 'missing'` produz `coverageStatus: 'unverified_coverage'`, impede elegibilidade ao recorde (`exclusionReasons` inclui `'missing_coverage_evidence'`) e impede apresentar totais como completos (os totais ficam `status: 'partial'` com `reason: 'missing_period_coverage_evidence'` e percentuais ficam `unavailable`).
  - Meses parciais (`open_partial` ou `declaredCoverage: 'partial'`) também mantêm totais como `status: 'partial'` (`partial_period_coverage`) e fora do recorde fechado.
  - Meses sem vendas — inclusive quando há despesas gerais ou legadas registradas — sem confirmação expressa de zero de atividade recebem `coverageStatus: 'no_data'` e `realizedProfit: unavailable ('no_data')`, preservando a referência separada de despesas sem fabricar `R$ 0,00`.
  - Zero de atividade só aparece como `{ status: 'available', value: 0n }` quando houver fechamento explícito com `closingStatus === 'closed'`, `declaredCoverage === 'complete'` e `zeroActivityVerified === true` (`coverageStatus: 'zero_activity_confirmed'`).
- **Custo indisponível vs zero confirmado vs resultado negativo (CA-45):**
  - `UnitCostBasisState` distingue explicitamente `'known_positive'`, `'confirmed_zero'` e `'unknown'` (`null`).
  - No legado (MIG-02), custo `0` sem `unitCostZeroConfirmed: true` é tratado como `'unknown'`.
  - Custo zero confirmado permite apurar lucro e margem, mantendo `roiPercent` como `{ status: 'unavailable', value: null, reason: 'zero_confirmed_cost_denominator' }` (nunca `0%` nem `Infinity`).
  - Prejuízos válidos permanecem visíveis (`hasNegativeProfit` / `hasNegativeRealizedResult` com valores negativos exatos em centavos).
  - Meses com mistura de custos conhecidos e desconhecidos expõem `coverageStatus: 'partial_cost'` (ou `'partial_period_and_cost'`), `realizedProfit.status = 'partial'` com contagens explícitas (`knownRecordCount`, `unavailableRecordCount`) e percentuais indisponíveis (`incomplete_cost_coverage`).
- **Recordes e empates (`evaluateMonthlyProfitRecord` · CA-37):**
  - Elegíveis ao recorde fechado: apenas meses com `closingStatus === 'closed'` e cobertura completa ou zero verificado (`recordEligibility.eligible === true`).
  - Empates retornam `status: 'tied'`, `isTie: true` e todos os meses vencedores em `tiedMonths` (ordem cronológica determinística).
  - Meses parciais com lucro superior ao recorde fechado ficam fora de `tiedMonths` e são destacados separadamente em `partialHighlights` com `exceedsClosedRecord: true` e delta exato em centavos.
- **Comparação entre frações de mês (`comparePartialMonthFractions` · CA-37 / CA-43):**
  - Só disponível quando ambos os meses possuem granularidade diária (`exact_date`). Qualquer registro `month_only` (como linhas mensais legadas da MIG-02) retorna `unavailable ('daily_granularity_unavailable')`, sem fabricar datas.

---

## 4. Políticas mantidas abertas (D-19 e integração futura com MIG-03)

`BI01_PENDING_POLICIES_SNAPSHOT` registra explicitamente o que permanece aberto sem congelar fórmulas:

| Tema em aberto | Referência | Estado no contrato |
| --- | --- | --- |
| Visão consolidada conciliada (corte e resolução de sobreposição) | MIG-03 · D-11 / D-18 | `reconciledViewPolicy: 'unavailable_pending_mig03'`; `source: 'reconciled'` retorna `available: false` e `series: null`. |
| Resultado após despesas gerais e política de fechamento após despesas gerais | D-19 | Despesas gerais ficam em referência separada (`recordedGeneralExpensesReferenceCents` / `legacyRecordedExpensesCents`); `resultAfterGeneralExpenses` retorna `{ status: 'unavailable', value: null, reason: 'pending_d19_policy' }`. |
| Limiar padrão de amostra mínima para rankings (médias e percentuais) | D-19 (BI-02) | `rankingDefaultMinSamplePolicy: 'pending_d19_approval'`; `rankingDefaultMinSampleThreshold: null`. |
| Política definitiva de recuperação de capital (parcelas e trocas) | D-22 (BI-03) | `capitalRecoveryDefinitivePolicy: 'deferred_to_bi03_d22'`. |

---

## 5. Divisão de responsabilidades e próximos passos

- **Antigravity (próximo passo após backend da MIG-03):**
  - Integrar a evidência verificada de corte e vínculos de sobreposição da MIG-03 ao contrato da visão conciliada (`source: 'reconciled'`).
  - Implementar migrations/RPCs somente leitura da BI-01 e o adaptador Supabase `AnalyticsService`, consumindo o estado explícito de fechamento mensal quando a política D-19 for aprovada.
- **Claude Code (quando a interface da BI-01 for liberada):**
  - Consumir exclusivamente `src/analytics/index.ts` (`AnalyticsService`, `MonthlyAnalyticsQuery`, `MonthlyAnalyticsResponse` e rótulos exportados), sem recalcular fórmulas financeiras nos componentes visuais.

---

## 6. Verificações executadas neste checkpoint

- `npm run typecheck` (`tsc -b --noEmit`): verde, sem erros.
- `npm run lint` (`eslint .`): verde, sem erros nem avisos.
- `npx vitest run src/analytics/bi01Contract.test.ts`: 16/16 testes sintéticos passando (CA-50, CA-36 + reconciliação NEG-04, CA-37 com empate/parcial/lacuna/fechamento explícito, CA-45 com custo desconhecido/zero confirmado/prejuízo, CA-43 com separação operacional/legado/visão conciliada indisponível e guarda de granularidade diária, D-19 em aberto, precisão em `BigInt`, regressões de fechamento/cobertura ausente em operacional e legado, kit misto A+B com caixa posterior/origem explícita/janela declarada e rejeição tipada de filtros no legado + `filterScope` do caixa + `includeCashSeries=false` omitido).
- `npm test` (`vitest run`): 51 arquivos, 693/693 testes passando sem regressões.
- `npm run build` (`vite build`): build compilável verde (224 módulos).

---

## 7. Serviço de leitura e validação em Supabase

A migration `20261212013000_bi01_monthly_analytics_readers.sql` acrescenta as consultas operacionais e legadas somente leitura. O adaptador `createSupabaseAnalyticsService` usa os dados das duas fontes separadamente. As RPCs exigem sessão e vínculo ativo, retornam centavos em texto decimal e buscam as linhas completas das vendas relevantes para evitar atribuição indevida em kits. Caixa conserva a própria janela e o escopo de filtros. A migração usa uma versão distinta da sequência já ocupada pela MIG-03.

O checkpoint inclui testes com Postgres, Auth e PostgREST em Supabase efêmero, verificação de permissões no CI e upgrade sobre NEG-04. A numeração no teste de upgrade segue a migration publicada. A política de fechamento continua sem persistência.

## 8. Integração da interface (`feat/bi-01-integracao`)

Base: prévia MIG-03 aprovada `29278d0`. Incorpora o backend `11ffab7` e a tela `66ddc8f` com a autoria original. A efetivação da MIG-03 não faz parte desta base.

- **App:** `src/App.tsx` monta `AnalyticsScreen` com `createSupabaseAnalyticsService` sobre o cliente Supabase compartilhado. `analyticsServiceOverride` substitui o serviço nos testes (`null` desliga a tela e informa a indisponibilidade).
- **Janela inicial:** o dia de negócio vem de `companies.timezone` (`src/app/businessDate.ts`), nunca do fuso do computador. Fuso vazio ou inválido cai em `America/Sao_Paulo`, a convenção do backend (SQLSTATE 22023). O dia é fixado na montagem da tela.
- **Acesso:** item "Inteligência" na navegação lateral e atalho "Abrir inteligência" no Início. A barra inferior continua com seis destinos (Início, Estoque, Aquisições, Reservas, Vendas, Financeiro), com alvos de 48 px de altura a 320 px.
- **Atalhos com retorno:** Ver venda, Ver unidade e Ver aquisição abrem o destino com "Voltar à inteligência". A consulta (fonte, janela, filtros) e o mês selecionado ficam no App e voltam intactos, também ao retornar pelo menu. O estado pertence ao par usuário/empresa e é descartado ao sair ou trocar de sessão.
- **Migrations:** `20261212013000_bi01_monthly_analytics_readers.sql` é a última da sequência, depois das três migrations da prévia MIG-03 (`20261211002100`, `20261211002200` e `20261211002300`).
- **Verificação no navegador:** `scripts/verify-bi01-app-supabase-e2e.mjs` (Chromium + Supabase efêmero, dados sintéticos) cobre separação operacional/legado, filtro de competência, caixa por data efetiva, kit misto, custo desconhecido versus zero, mês sem fechamento, isolamento entre empresas, 320/1280 px, teclado e os dois temas. Está no workflow `ci-supabase.yml`.
- **Limitações conhecidas:** o legado não admite custo desconhecido (MIG-02 bloqueia a confirmação), então o contraste desconhecido versus zero é operacional e o legado só traz zero confirmado. Não há fechamento mensal persistido (D-19), então todo mês com dados aparece como "Fechamento pendente" e nenhum entra em recorde. A visão conciliada segue indisponível.

## 9. Fechamento mensal persistido e resultado após despesas gerais v1 (`feat/bi-01-fechamento`)

Base técnica: `4bd74ec` (`feat/bi-01-integracao`, CI `48933725395`). Branch de trabalho: `feat/bi-01-fechamento`.

Este incremento entrega exclusivamente **backend, migration, contrato tipado, domínio puro, adaptador Supabase e testes** (sem tocar em componentes de UI ou rankings), implementando as decisões delegadas para a primeira versão de CA-37 e D-19:

### 9.1 Persistência append-only, revalidação e concorrência (`20261212020000_bi01_period_closings_and_general_expenses.sql`)

- **Versão da migration:** `20261212020000` — estritamente posterior a `20261212013000` e independente das migrations da MIG-03 (validado em teste de upgrade sobre `000100..002000 + 20261212013000`, sem MIG-03).
- **Tabela `public.monthly_period_closings`:**
  - Append-only (`trg_monthly_period_closings_append_only` bloqueia `UPDATE`/`DELETE`), `RLS + FORCE RLS`, `SELECT` apenas para membro ativo e escrita exclusiva via RPC transacional.
  - Escopo por `(company_id, source, competence_year, competence_month, closing_sequence)` com `source in ('operational', 'legacy')`.
  - Invariantes em `CHECK`: competência estritamente passada no fuso da empresa (`business_date_at_closing`), coerência bidirecional entre `zero_activity_verified` e conjunto vazio (`empty_activity_set_verified` + `activity_fact_count = 0`), bloqueio de dedução no legado (`general_expenses_coverage_attested = false`, `result_after_general_expenses_cents is null`) e coerência exata de `result_after_general_expenses_cents = realized_profit_cents - general_expenses_total_cents` somente com custo completo e cobertura atestada.
- **Autorização, fuso, idempotência e concorrência:**
  - `review_bi01_period_closing` (`SECURITY DEFINER`, `STABLE`) e `confirm_bi01_period_closing` (`SECURITY DEFINER`, `VOLATILE`) exigem sessão autenticada e `company_memberships.role = 'owner' and status = 'active'`. `list_bi01_period_closings` exige vínculo ativo.
  - O mês em curso é sempre resolvido no servidor via `companies.timezone` com fallback para `America/Sao_Paulo` (`internal.resolve_company_business_date` / `internal.is_competence_past_in_timezone`). Fechar mês em curso ou futuro falha com `22023` (`current_or_future_month_cannot_be_closed`).
  - `confirm_bi01_period_closing` reutiliza `internal.begin_idempotent_command` / `internal.complete_idempotent_command` (registrado nos reconciliadores `get_idempotent_command_result` e `abandon_idempotent_command`), exige `expected_evidence_fingerprint` conferido em `review_bi01_period_closing` (rejeitando `P0409` em `closing_evidence_stale`) e serializa fechamentos concorrentes da mesma `(company_id, source, YYYY-MM)` via `pg_advisory_xact_lock`.
- **Revalidação por fingerprint nos leitores existentes (`SECURITY INVOKER`):**
  - `query_bi01_operational_dataset` e `query_bi01_legacy_dataset` preservam `SECURITY INVOKER` e RLS, integrando `public.monthly_period_closings` sem emitir cobertura artificial para meses não fechados.
  - Cada competência com fechamento persistido tem `activity_fingerprint`, `general_expenses_fingerprint` e `evidence_fingerprint` recalculados sobre o estado vivo. Alteração retroativa relevante (venda, ajuste NEG-04, recuperação de encargo, descarte, nova despesa geral ou cancelamento de despesa geral; ou registro legado MIG-02) marca `validation_status = 'invalidated_by_retroactive_change'`, rebaixa `closing_status = 'unconfirmed'` e `declared_coverage = 'missing'`, remove elegibilidade ao recorde e indisponibiliza `resultAfterGeneralExpenses` até nova conferência (`closing_sequence = N + 1`), sem sobrescrever o histórico.
  - Liquidações posteriores em caixa (`financial_settlements`, `sale_receipts`, `cash_entries`) seguem pela data efetiva em `cashSeries` e não invalidam o fechamento gerencial da competência.

### 9.2 Política v1 de resultado após despesas gerais e separação de fontes

- **Operacional (`OperationalResultAfterGeneralExpenses`):** indicador separado de `realizedProfit` (que continua sendo a base única do recorde fechado com preservação de empate). Deduz, uma única vez por competência, `financial_obligations` confirmadas com `obligation_origin = 'general_expense'` e `status <> 'cancelled'`, exclusivamente quando:
  1. não há filtro estreito (`acquisitionId`, `category`, `condition`, `salesChannel`);
  2. o fechamento é válido (`closingStatus === 'closed'` e `validationStatus !== 'invalidated_by_retroactive_change'`);
  3. `realizedProfit.status === 'available'` (lucro completo, incluindo `zero_activity_confirmed`); e
  4. `generalExpensesCoverageAttested === true`.
- Principal da compra (`acquisition_supplier`), frete de compra (`acquisition_freight`), custo direto pré-venda (`direct_item_cost`), liquidações em caixa, sinais de reserva e taxas/fretes de venda já reconhecidos ficam estritamente fora da dedução.
- **Legado:** sem dedução automática (`resultAfterGeneralExpenses.reason = 'legacy_expense_deduction_disabled_pending_mig03_d11_d18'`) e sem visão consolidada até MIG-03 e D-11/D-18.
- **BI-02:** a sugestão inicial de amostra de 3 unidades para médias e percentuais permanece fora da BI-01 (`rankingDefaultMinSampleThreshold: null`) e não limita a série mensal.
- **Conflitos com o Documento Mestre:** nenhum conflito identificado com as regras aprovadas (D-04, D-05, D-06, D-07, D-11/D-18, D-14, D-22); as políticas de fechamento v1 e dedução separada ficam explicitamente versionadas em `BI01_PENDING_POLICIES_SNAPSHOT` para revisão final de Cássio.

### 9.3 Contrato tipado para o próximo incremento de UI (`src/analytics/index.ts`)

`createSupabaseAnalyticsService` implementa `AnalyticsService & PeriodClosingService`:
- `reviewPeriodClosing(companyId, { source, competenceYear, competenceMonth })` -> `PeriodClosingReview`
- `confirmPeriodClosing({ companyId, idempotencyKey, source, competenceYear, competenceMonth, expectedEvidenceFingerprint, zeroActivityVerified?, generalExpensesCoverageAttested?, note? })` -> `ConfirmPeriodClosingReceipt`
- `listPeriodClosings(companyId, { source?, startMonth?, endMonth? })` -> `readonly PeriodClosingHistoryEntry[]`
- `checkPeriodClosingCommand(companyId, idempotencyKey)` -> `PeriodClosingCommandReconciliation`
- `abandonPeriodClosingCommand(companyId, idempotencyKey)` -> `PeriodClosingCommandAbandonment`
- Cada ponto mensal expõe `closingEvidence: PeriodClosingEvidenceSummary | null` e `resultAfterGeneralExpenses` com rótulos em `RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS`.

### 9.4 Plano de UI e E2E para o próximo incremento (Claude Code + integração)

1. **Superfície visual (`src/components/analytics/**`, sem alterar regras financeiras nem recalcular totais):**
   - No `MonthEvidencePanel`:
     - Exibir cartão separado **"Resultado após despesas gerais"** (somente operacional), mostrando o valor líquido quando `status === 'available'` (incluindo prejuízo negativo válido e contagem de despesas deduzidas) ou o motivo exato de `RESULT_AFTER_GENERAL_EXPENSES_UNAVAILABLE_REASON_LABELS` quando indisponível, preservando "Lucro por competência (antes de despesas gerais)" e "Despesas gerais registradas" distintos.
     - Exibir selo e alerta explícito quando `closingEvidence?.validationStatus === 'invalidated_by_retroactive_change'`, listando `invalidationReasons` (`activity_changed` / `general_expenses_changed`) e preservando data/sequência do fechamento anterior.
     - Adicionar ação **"Conferir e fechar mês"** (ou **"Reconferir fechamento"** quando invalidado ou para atestar cobertura de despesas gerais) acessível por teclado e toque (alvo >= 48 px em 320 px), somente quando o serviço expuser `reviewPeriodClosing` e `confirmPeriodClosing`.
   - Fluxo de conferência em duas etapas (mesmo padrão seguro de FIN-01 / NEG-02 / MIG-02):
     - Etapa 1 (`reviewPeriodClosing`): mostra competência, fuso/data de negócio, bloqueios (`current_or_future_month_not_closable`, `already_closed_with_current_evidence`), contagens, lucro realizado, despesas gerais do mês, projeção após despesas e resumo do fingerprint auditável. Exige caixa de seleção expressa para `zeroActivityVerified` quando `requiresZeroActivityAttestation === true`; oferece caixa opcional de `generalExpensesCoverageAttested` somente quando `canAttestGeneralExpensesCoverage === true` (operacional); desabilita confirmação quando `canClose === false`.
     - Etapa 2 (`confirmPeriodClosing`): gera `idempotencyKey`, persiste marcador opaco de envio pendente no `sessionStorage`, bloqueia duplo clique e oferece recuperação/abandono (`checkPeriodClosingCommand` / `abandonPeriodClosingCommand`) em erro de rede incerto, além de recarregar a consulta (`queryMonthlyMetrics`) após sucesso ou conflito `closing_evidence_stale`.
   - Histórico auditável recolhível no detalhe do mês (`listPeriodClosings`): lista todas as sequências (`valid`, `invalidated_by_retroactive_change`, `superseded`) sem permitir edição ou exclusão.
   - Atualizar o aviso `PendingPolicies` em `AnalyticsSection.tsx` para refletir que o fechamento mensal v1 e o resultado após despesas gerais operacional já estão ativos, mantendo registradas as pendências reais (consolidado MIG-03 / D-11 / D-18, amostra mínima BI-02 e recuperação definitiva BI-03 / D-22).
2. **Testes unitários de UI (`src/components/analytics/*.test.tsx`):**
   - Fluxo completo conferir -> fechar com vendas + atestação de despesas gerais, zero confirmado expresso, bloqueio de mês em curso, conflito `closing_evidence_stale`, resultado incerto + reconciliação/abandono, exibição de fechamento invalidado e histórico multi-sequência, e contraste/acessibilidade.
3. **Verificação E2E no navegador (Chromium + Supabase efêmero, dados 100% sintéticos):**
   - Estender `scripts/verify-bi01-app-supabase-e2e.mjs` (ou adicionar `scripts/verify-bi01-closing-app-supabase-e2e.mjs` no `ci-supabase.yml`) cobrindo:
     - conferência e fechamento de mês passado com despesas gerais atestadas -> exibição do cartão separado e manutenção do recorde por lucro realizado;
     - fechamento de segundo mês empatado -> banner de empate preservado e mês em curso (lucro maior) mantido fora do recorde e com fechamento bloqueado;
     - fechamento com zero confirmado expresso vs mês vazio sem fechamento (`Sem dados`);
     - inserção retroativa após fechamento -> recarga mostra invalidação imediata, perda de elegibilidade ao recorde e reconferência criando sequência 2 sem apagar sequência 1;
     - fechamento no legado sem opção de dedução automática de despesas;
     - isolamento entre Empresa A e Empresa B, 320/1280 px, navegação por teclado e contraste nos temas claro e escuro.

### 9.5 Verificações executadas neste checkpoint

- `npm run typecheck`: verde, zero erros.
- `npm run lint`: verde, zero erros/avisos.
- `npm test`: 62 arquivos, 901/901 testes unitários passando (incluindo 21 testes em `src/analytics/bi01Contract.test.ts` e 5 em `src/analytics/supabaseAnalyticsService.test.ts`).
- `npm run build`: verde (256 módulos).
- `npm run test:integration` (Supabase local real): 28 arquivos, 115/115 testes passando, incluindo:
  - `tests/integration/supabase-bi01-closing.test.ts` (Auth/PostgREST HTTP, duas empresas, dono ativo vs revogado, escrita direta bloqueada, append-only, faixa de fuso na virada de mês + fallback inválido, bloqueio mês em curso/futuro, zero confirmado vs ausência, dedução separada única de despesas gerais excluindo caixa/principal/frete/custo direto/sinal/taxa/cancelada, empate no recorde fechado, corrida concorrente, idempotência/replay/conflito/tombstone, invalidação retroativa de atividade e despesa, reconferência preservando histórico e fonte legada sem dedução automática);
  - `tests/integration/supabase-bi01-analytics.test.ts` (leitores e paridade NEG-04);
  - `tests/integration/supabase-bi01-upgrade.test.ts` (upgrade `002000 -> 20261212013000 -> 20261212020000` sem depender da MIG-03, RLS + FORCE RLS, `SECURITY INVOKER` e grants).
- `node scripts/verify-bi01-app-supabase-e2e.mjs` (Chromium + Supabase real): `ok: true`, `consoleErrors: 0`, `lowContrast: 0` (temas claro/escuro), `readOnlyProof: true`.

## 10. Pendências

1. **Interface de fechamento e resultado após despesas gerais (BI-01 UI + E2E):** próximo incremento conforme plano na seção 9.4 (Claude Code + integração).
2. **Visão conciliada (`source: 'reconciled'`):** permanece indisponível por desenho até o backend da MIG-03 fornecer data de corte verificada e vínculos de deduplicação operacional/legado (D-11 / D-18).
3. **Dedução de despesas no legado:** permanece desabilitada até resolução de MIG-03 e D-11/D-18.
4. **Limiar de amostra mínima (BI-02) e recuperação definitiva de capital (BI-03 / D-22):** permanecem fora da BI-01 e não limitam a série mensal.
5. **Filtros por canal/categoria/condição em legado:** `LegacyMonthlySaleRecord` da MIG-02 ainda não possui taxonomia normalizada de categoria/condição/canal operacional (mapeamento/aliases previstos na BI-02).
