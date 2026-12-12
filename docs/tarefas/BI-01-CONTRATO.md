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

## 9. Pendências

1. **Visão conciliada (`source: 'reconciled'`):** permanece indisponível por desenho até o backend da MIG-03 fornecer data de corte verificada e vínculos de deduplicação operacional/legado.
2. **Políticas pendentes de D-19:** procedimento formal de fechamento mensal após despesas gerais, dedução de despesas gerais no resultado gerencial líquido e limiar padrão de amostra mínima para rankings aguardam decisão de Cássio.
3. **Filtros por canal/categoria/condição em legado:** `LegacyMonthlySaleRecord` da MIG-02 ainda não possui taxonomia normalizada de categoria/condição/canal operacional (mapeamento/aliases previstos na BI-02).
