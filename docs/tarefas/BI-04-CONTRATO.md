# BI-04 · Contrato compilável e domínio puro do Painel, filtros e exportação

Base técnica: `1a762bb` (`origin/feat/bi-03-integracao`). Branch de trabalho: `feat/bi-04`.
Referências: `DOCUMENTO_MESTRE.md` (RF-11 §3.11, RF-10, CA-42/43/46), `docs/tarefas/BI-04-PREPARACAO.md` em `origin/docs/equipe-frontend` (`466f069`), `docs/DECISOES.md` (D-11/D-18/D-19/D-21/D-22/D-23) e contratos `BI-01`, `BI-02`, `BI-03`, `ALT-01` e `MIG-03`.

Este primeiro checkpoint entrega somente contrato tipado, domínio puro e matriz de provas sintéticas:
- `src/analytics/bi04Types.ts` — consulta com eixos temporais explícitos, envelope de degradação por fonte (`Bi04SourceInput`), projeções canônicas do Painel/Início, interseção comprovada sobre MIG-03, posição empresarial D-23, fotografias condicionais MIG-04, contrato de exportação e assinatura `Bi04DashboardService`.
- `src/analytics/bi04Domain.ts` — `buildBi04DashboardReport`, `resolveBi04TemporalAxes`, `evaluateBi04ReconciledIntersection`, `buildBi04BusinessPosition`, `buildBi04ExportDocument`, `sanitizeCsvCell`, `serializeBi04ExportToCsv` e `serializeBi04ExportToJson`.
- `src/analytics/bi04Contract.test.ts` — matriz sintética de 16 casos reutilizando diretamente os construtores puros de BI-01, BI-02, BI-03 e ALT-01.
- `src/analytics/index.ts` — duas linhas aditivas de reexportação (nada da BI-01/02/03 foi alterado).

Fora de escopo neste checkpoint: dashboard/UI, `src/App.tsx`, migrations SQL, adaptador Supabase, dados reais, integração e `main`.

---

## 1. Como o Início/Painel consome cada módulo (sem recálculo)

Todos os valores monetários preservam centavos exatos em `AggregateMoneyCents` (`bigint`) / `MoneyCents`. Nenhuma fórmula financeira é duplicada no Painel.

| Bloco do Painel | Fonte reutilizada | O que usa e o que preserva |
| --- | --- | --- |
| Resultado por competência (`result`) | BI-01 (`MonthlyAnalyticsResponse`, `computeAggregateRatioPercent`) | Mês em foco (`focusMonth`), rollup do período (`startMonth..endMonth`), recorde fechado e empates (`recordSummary`), `resultAfterGeneralExpenses` v1, cobertura/fechamento revalidado e `sliceAttributionGaps`. Nunca converte `no_data` em zero; em `legacy`, rejeita filtros operacionais (`unsupported_filter_for_source`) e falha fechado em `scope_mismatch`. |
| Giro e rankings (`rankings.bi02`) | BI-02 (`Bi02RankingsResponse`) | Preserva `coverage`, `retrieval.truncated`, `sampleFilterEffect`, `profitCoverage`, `ranked` e `unranked` sem fabricar cobertura (`isComparable === true` só com `coverage.verified && !truncated`). Destaque de giro usa exclusivamente `entry_to_effective_sale_days` (nunca idade de estoque). |
| Desempenho das aquisições (`rankings.bi03`) | BI-03 (`Bi03PerformanceReport`) | Somente operacional. Mantém ranking definitivo restrito a lotes financeiramente encerrados (`excluded` com rótulo) e separa `inProgressHighlights` com **recuperação do desembolso** (`paidPrincipalRecovery`, principal pago) distinta da **cobertura do contratado** (`contractedComparableCents` / `progressOverContractedPercent`, D-22). |
| Caixa e compromissos (`finance`) | FIN-01 (`FinancialOverview`), BI-01 `cashSeries`, NEG-02 (`SaleTotalsSummary`), NEG-01 (`ReservationTotalsSummary`) e `opening_balances` (MIG-03) | Separa fluxo na janela de caixa (`cashWindow`), posição de caixa na data (`positionDate`), contas a pagar, encargos de venda em aberto, recebíveis e sinais devolvíveis de reservas (mantendo saldo acordado restante como previsão). Nunca soma saldo inicial de caixa ao histórico bruto sem movimentos pós-corte isolados. Em `legacy`, caixa é `legacy_history_does_not_create_cash_entries`. |
| Capital em estoque e alertas (`stockAndAlerts`) | EST-02 (`InventoryTotals`) e ALT-01 (`StockAgingReport`, `StockAlertListCounts`) | Separa estritamente **custo** (`costCapital`), **preço anunciado** (`listedSaleValue`) e **estimativa confirmada de liquidação** (`confirmedLiquidationEstimate`, indisponível até modelagem própria). Preserva fila acionável separada de avisos suspensos por reserva/manutenção (`suspendedCount`, `suspendedByStatus`). |
| Ações e navegação (`quickActions`, `drillDown`) | `NavSectionId` (`src/app/navigation.ts`) | Atalhos de topo e links por cartão carregam apenas `supportedParams` do destino e explicitam `omittedFilters`. |

### Eixos temporais explícitos e escopo de filtros (`Bi04TemporalAxes` / `Bi04FilterScope`)

- **Competência gerencial:** `competencePeriod` (`startMonth..endMonth` e `focusMonth`).
- **Janela de caixa:** `cashWindow` (`startDate..endDate`, `basis: 'effective_cash_date'`), sempre independente da competência.
- **Data da posição:** `positionDate` (`YYYY-MM-DD`, no fuso da empresa via `resolveBusinessDateInTimezone`), usada em estoque, alertas, posição de caixa, compromissos e posição empresarial.
- **Aplicabilidade de filtros:** cada bloco declara `appliedFilters`, `ignoredFilters` e `note` (ex.: `brand` aplica só na BI-02; `acquisitionId` aplica na BI-01/BI-03/Financeiro; filtros de unidade não filtram caixa; `legacy` rejeita filtros operacionais).
- **Degradação isolada:** cada fonte entra como `Bi04SourceInput<T>` (`loaded` ou `unavailable`). Falha em uma fonte degrada apenas os blocos dependentes, mantendo valores `null` e motivo tipado (`BI04_SOURCE_UNAVAILABLE_LABELS`).

---

## 2. Contrato de exportação (`buildBi04ExportDocument`, CSV e JSON)

- **Fonte única:** a exportação recebe exclusivamente o `Bi04DashboardReport` já filtrado e nunca recalcula totais sobre fatos brutos (reconciliação garantida por construção, CA-42).
- **Cabeçalho de escopo:** inclui `schemaVersion`, `contractVersion`, `exportedAt`, `companyId`, `source`, `temporalAxes` (posição, competência e janela de caixa), `filters` e `countsByValueState`.
- **Estados distintos (`Bi04ExportValueState`):**
  - `available` — valor completo (incluindo prejuízo negativo válido, ex.: `rawValue: "-40000"`).
  - `confirmed_zero` — zero explicitamente confirmado (`zero_activity_confirmed`, estoque vazio/zero declarado, saldo zero confirmado), com `rawValue: "0"`.
  - `partial` — subtotal conhecido com cobertura parcial/não verificada ou leitura truncada, acompanhado de `reasonCode` e `reasonLabel`.
  - `unavailable` — lacuna, `no_data` ou fonte indisponível, sempre com `rawValue: null` (nunca `"0"`).
  - `below_minimum_sample` e `unranked` — grupos/lotes fora do ranking preservados com `rank: null`, `rawValue: null`, amostra (`sampleEligible`/`sampleExcluded`) e motivo explícito (sem cobertura falsa).
- **Segurança para texto livre (`sanitizeCsvCell` + `serializeBi04ExportToCsv`):**
  - Remove bytes NUL (`\0`).
  - Neutraliza injeção de fórmulas em planilhas (prefixo `'` quando texto livre começa — inclusive após espaços, tabs ou quebras de linha — com `=`, `+`, `-`, `@`, `\t` ou `\r`).
  - Em colunas numéricas (`rawValue`), preserva números puros assinados (ex.: `"-40000"`) sem quebrar interoperabilidade, neutralizando qualquer fórmula malformada (ex.: `"-40000+CMD()"`).
  - Aplica escape RFC 4180 completo (aspas duplicadas, delimitador `;` ou `,`, quebras de linha e BOM UTF-8 opcional).
  - `serializeBi04ExportToJson` serializa centavos exatos em texto decimal sem erro de `BigInt`.

---

## 3. Consolidado conciliado: provas persistidas pela MIG-03, interseção e lacunas

### 3.1 O que a MIG-03 realmente persiste (`20261211002400` / `20261211002500`)

| Tabela / Campo persistido | Prova efetivamente gravada | Limite real da prova |
| --- | --- | --- |
| `public.company_openings` | `reference_date`, `cutoff_semantics = 'end_of_day_inclusive'`, `server_timezone`, `confirmed_at`, `review_version`, `defaults_version`, `summary.lookupCoverage`, `summary.historyDigest`, `summary.legacyReviews`. | Uma abertura imutável/selada; `summary.historyDigest` é **agregado global da empresa no instante `confirmed_at`**, sem quebra por competência mensal (`YYYY-MM`) e sem fingerprint vivo pós-abertura. |
| `public.opening_overlap_decisions` | Decisões 1:1 por par (`legacy_record_id × operational_sale_id`): `linked`, `pending_value_decision` (`values_diverge = true`), `distinct`, `unreconciled`. | Cobre apenas pares existentes em `confirmed_at`; compara receita cobrada na entrega sem descontar ajustes NEG-04; não cobre `legacy_period_expenses`. |
| `public.opening_straddling_months` | Mês atravessado (`competence_year`, `competence_month`), `status` (`pending_reconciliation` \| `explicitly_reconciled`), `legacy_record_count`, `reconciliation_note`. | Constraints no banco impõem `side_of_cutoff_deduced = false` e `included_in_consolidated_view = false`: **o mês atravessado nunca entra no consolidado na v1**, mesmo com atestação do usuário. |
| `public.opening_balances` / `opening_balance_items` | Fotografia inicial de `cash`, `receivable` e `payable` na data de corte (`declared` ou `confirmed_zero`). | Sem FK nem vínculo com liquidações/recebimentos posteriores; FIN-01 ainda retorna `has_opening_balance = false`. |

### 3.2 Interseção comprovada calculável (`evaluateBi04ReconciledIntersection`)

O domínio só calcula valores consolidados (receita, custo conhecido e lucro gerencial de vendas — **nunca** caixa, giro, sell-through ou resultado após despesas gerais) quando todas as provas fecham:
1. **Competência atravessada (`zone: 'straddling_cutoff'`):** sempre destacada em `straddlingCompetence` e excluída dos totais (`includedInTotals: false`).
2. **Competência estritamente pós-corte (`zone: 'after_cutoff'`):** reutiliza o ponto operacional da BI-01, desde que não haja anomalia de registros legados pós-corte (`afterCutoffLegacyCount === 0`).
3. **Competência estritamente pré-corte (`zone: 'before_cutoff'`):** somente quando existem: (a) abertura confirmada, (b) `lookupCoverage.legacy === 'complete'` e `operational === 'complete'` com `legacyNotReviewedCount === 0`, (c) `snapshotFreshness === 'verified_unchanged'`, (d) evidência mensal explícita (`byMonth`) sem pares `unreconciled`/`pending_value_decision`/`not_reviewed` e (e) nenhum filtro operacional ativo não suportado pelo legado. Pares `linked` contam a venda operacional uma única vez (sem duplicação); linhas sem custo conhecido tornam o lucro `partial` sem inflar o lucro com a receita sem custo.

### 3.3 Lacunas que bloqueiam a implementação em produção do consolidado

1. **Snapshot congelado sem revalidação viva (`mig03_snapshot_not_live_revalidated`):** `company_openings` não persiste fingerprints separados de `legacy_sales_records` e `sales` pré-corte para provar que nenhum fato entrou após `confirmed_at`, nem há comando compensatório de reabertura (`MIG03-REOPENING`).
2. **Sem leitor mensal consolidado (`mig03_history_digest_not_monthly`):** falta RPC somente leitura que cruze `company_openings`, `opening_overlap_decisions`, `opening_straddling_months`, `legacy_sales_records` e `sales` por `YYYY-MM` com prova de integridade pós-abertura.
3. **Divergência de base de receita com NEG-04 (`mig03_revenue_basis_excludes_neg04_adjustments`):** MIG-03 compara valor cobrado na entrega; falta definir como ajustes pós-venda, taxas e fretes da NEG-04/BI-01 entram em meses pré-corte consolidados.
4. **Despesas legadas não reconciliadas (`mig03_legacy_expenses_unreconciled`):** não existe deduplicação entre `legacy_period_expenses` e `financial_obligations` (`general_expense`).
5. **Decisões de produto abertas:** `MIG03-CUTOFF-REAL`, `MIG03-CUTOFF-INCLUSIVITY`, `MIG03-STRADDLING-METHOD`, `MIG03-OVERLAP-VALUE-PRECEDENCE`, `MIG03-OVERLAP-CARDINALITY`, `MIG03-REOPENING` e `D-11/D-18`.

---

## 4. Posição empresarial (D-23) e fotografias condicionais (MIG-04)

- Ancorada explicitamente em `positionDate`.
- **Uma única base de estoque (`stockBasis: 'cost'`):** usa apenas `costCapital` da ALT-01; preço anunciado e estimativa confirmada de liquidação ficam em `stockValuationReferences` (`neverMixedWithPrimaryStockBasis: true`).
- **Exclusão estrita de bens pessoais (`personalAssetsExcluded: true`):** nenhum item `personal` ou fotografia `personal_only` entra no estoque, caixa ou patrimônio empresarial.
- **Lacunas explícitas de D-23:**
  - `netBusinessPosition` só sai como `available` quando todos os seis componentes centrais (caixa conciliado pós-corte, estoque a custo completo, recebíveis, contas a pagar, encargos de venda em aberto e sinais devolvíveis) têm cobertura completa **e** não há saldos iniciais a receber/pagar não zerados sem vínculo de liquidação; caso contrário, sai `partial` ou `unavailable` listando cada lacuna em `coverageGaps`.
  - Mesmo com cobertura completa, `d23ApprovalPending: true` permanece registrado até aprovação formal de D-23.
- **Fotografias MIG-04 condicionais (`historicalSnapshots`):** `status: 'not_adopted_mig04_pending'` por padrão; quando presentes, mantêm `separateFromOperationalPosition: true`, data/base/escopo próprios e excluem projeções (`isProjection: true`) e itens/fotografias pessoais.

---

## 5. Fontes e decisões que ainda exigem atenção antes da integração

### Fontes / leitores pendentes no backend
1. **Consumo do caixa de abertura no Financeiro (FIN-01 + MIG-03):** `query_financial_overview` ainda retorna `has_opening_balance = false` e não isola movimentos líquidos estritamente posteriores a `company_openings.reference_date` (impede posição de caixa completa pós-abertura).
2. **Vínculo de liquidação dos saldos iniciais a receber e a pagar (MIG-03):** hoje são fotografias estáticas sem baixa posterior; qualquer saldo inicial > 0 mantém a posição empresarial líquida em `partial`.
3. **Leitor mensal consolidado + revalidação pós-abertura (BI-04 / MIG-03):** necessário para sair do modo bloqueado em `source: 'reconciled'` na interseção comprovada.
4. **Estimativa confirmada de liquidação (EST-02/EST-03):** não modelada separadamente de `listed_price_cents`.
5. **Taxonomia e aliases oficiais para o legado (BI-02 / MIG-02):** ainda sem tabela persistida, mantendo o legado sem filtros operacionais e em `pending_classification`.
6. **Contraprestação em itens e divisão comprovada de caixa compartilhado (BI-03):** ainda sem persistência no esquema.
7. **Fotografias patrimoniais históricas (MIG-04):** módulo opcional ainda não adotado.

### Decisões de produto pendentes de Cássio
- **D-23 e D-17:** aprovar dedução de contas a pagar, encargos abertos e sinais devolvíveis na posição empresarial líquida, adoção da MIG-04 e visibilidade de bens pessoais.
- **D-11 / D-18 e padrões `mig-03-initial-defaults.v1`:** `MIG03-CUTOFF-REAL` (data de corte e saldos reais), `MIG03-CUTOFF-INCLUSIVITY`, `MIG03-STRADDLING-METHOD`, `MIG03-OVERLAP-VALUE-PRECEDENCE`, `MIG03-OVERLAP-CARDINALITY`, `MIG03-REOPENING`, ajustes NEG-04 no consolidado e despesas legadas.
- **D-19:** validação final do fechamento mensal v1, dedução de despesas gerais e amostra mínima padrão (3 unidades).
- **D-22:** validação das duas referências de recuperação (principal pago vs contratado) e contraprestação em itens.
- **D-21:** confirmação visual das prioridades do Painel/Início quando a UI da BI-04 for implementada (Claude Code).

---

## 6. Verificações deste checkpoint

- `npm run typecheck` (`tsc -b --noEmit`): verde, zero erros.
- `npm run lint` (`eslint .`): verde, zero erros nem avisos.
- `npx vitest run src/analytics/bi04Contract.test.ts src/analytics/bi01Contract.test.ts src/analytics/bi02Contract.test.ts src/analytics/bi03Contract.test.ts`: 4 arquivos, 183/183 testes passando (16 novos em BI-04 + 21 BI-01 + 74 BI-02 + 72 BI-03, dados 100% sintéticos).
