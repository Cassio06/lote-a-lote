# BI-04 · Contrato, domínio puro e leitor do Painel, filtros e exportação

Base técnica: `1a762bb` (`origin/feat/bi-03-integracao`). Branch de trabalho: `feat/bi-04`.
Referências: `DOCUMENTO_MESTRE.md` (RF-11 §3.11, RF-10, CA-42/43/46), `docs/tarefas/BI-04-PREPARACAO.md` em `origin/docs/equipe-frontend` (`466f069`), `docs/DECISOES.md` (D-11/D-18/D-19/D-21/D-22/D-23) e contratos `BI-01`, `BI-02`, `BI-03`, `ALT-01` e `MIG-03`.

O primeiro checkpoint (`1811199`, branch `feat/bi-04`) entregou contrato tipado, domínio puro e matriz de provas sintéticas:
- `src/analytics/bi04Types.ts` — consulta com eixos temporais explícitos, envelope de degradação por fonte (`Bi04SourceInput`), projeções canônicas do Painel/Início, interseção comprovada sobre MIG-03, posição empresarial D-23, fotografias condicionais MIG-04, contrato de exportação e assinatura `Bi04DashboardService`.
- `src/analytics/bi04Domain.ts` — `buildBi04DashboardReport`, `resolveBi04TemporalAxes`, `evaluateBi04ReconciledIntersection`, `buildBi04BusinessPosition`, `buildBi04ExportDocument`, `sanitizeCsvCell`, `serializeBi04ExportToCsv` e `serializeBi04ExportToJson`.
- `src/analytics/bi04Contract.test.ts` — matriz sintética de 16 casos reutilizando diretamente os construtores puros de BI-01, BI-02, BI-03 e ALT-01.
- `src/analytics/index.ts` — duas linhas aditivas de reexportação (nada da BI-01/02/03 foi alterado).

O segundo checkpoint (branch `feat/bi-04-leitores`) acrescenta o leitor `createSupabaseBi04DashboardService` (seção 2-A), sem migration nem SQL próprio. Continuam fora: dashboard/UI, `src/App.tsx`, navegação, dados reais, deploy e `main`.

---

## 1. Como o Início/Painel consome cada módulo (sem recálculo)

Todos os valores monetários preservam centavos exatos em `AggregateMoneyCents` (`bigint`) / `MoneyCents`. Nenhuma fórmula financeira é duplicada no Painel.

| Bloco do Painel | Fonte reutilizada | O que usa e o que preserva |
| --- | --- | --- |
| Resultado por competência (`result`) | BI-01 (`MonthlyAnalyticsResponse`, `computeAggregateRatioPercent`) | Mês em foco (`focusMonth`), rollup do período (`startMonth..endMonth`), recorde fechado e empates (`recordSummary`), `resultAfterGeneralExpenses` v1, cobertura/fechamento revalidado e `sliceAttributionGaps`. Nunca converte `no_data` em zero; em `legacy`, rejeita filtros operacionais (`unsupported_filter_for_source`) e falha fechado em `scope_mismatch`. |
| Giro e rankings (`rankings.bi02`) | BI-02 (`Bi02RankingsResponse`) | Preserva `coverage`, `retrieval.truncated`, `sampleFilterEffect`, `profitCoverage`, `ranked` e `unranked` sem fabricar cobertura (`isComparable === true` só com `coverage.verified && !truncated`). Destaque de giro usa exclusivamente `entry_to_effective_sale_days` (nunca idade de estoque). |
| Desempenho das aquisições (`rankings.bi03`) | BI-03 (`Bi03PerformanceReport`) | Somente operacional. Mantém ranking definitivo restrito a lotes financeiramente encerrados (`excluded` com rótulo) e separa `inProgressHighlights` com **recuperação do desembolso** (`paidPrincipalRecovery`, principal pago) distinta da **cobertura do contratado** (`contractedComparableCents` / `progressOverContractedPercent`, D-22). |
| Caixa e compromissos (`finance`) | FIN-01 (`FinancialOverview`), BI-01 `cashSeries`, NEG-02 (`SaleTotalsSummary`), NEG-01 (`ReservationTotalsSummary`) e abertura MIG-03 | Separa fluxo por data efetiva, posição de caixa, obrigações, encargos, recebíveis e sinais devolvíveis. A posição soma o saldo conferido aos movimentos estritamente pós-corte. A cobertura é revalidada nas aberturas v4, conforme §2-A. Em `legacy`, caixa é `legacy_history_does_not_create_cash_entries`. |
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
- Na fonte conciliada, CSV e JSON levam as situações e os motivos da apuração de vendas pré-corte. Receita, custo e lucro saem em centavos exatos apenas nos meses apurados e ficam fora dos totais do período.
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

## 2-A. Leitor do Painel (`src/analytics/supabaseBi04DashboardService.ts`)

`createSupabaseBi04DashboardService(client, { now? })` implementa `Bi04DashboardService.queryDashboard(companyId, query)`. Compõe leitores já aceitos e faz uma única consulta direta (a procura em `cash_entries` abaixo, sob RLS): não tem SQL próprio, não grava e nunca chama `evaluateOnAppOpen`. Lê o fuso em `public.companies` (sem vínculo ativo: `forbidden`, antes de qualquer fonte) e valida a consulta antes de ler as áreas (`validation`).

| Fonte | `operational` | `legacy` | `reconciled` | Recorte enviado |
| --- | --- | --- | --- | --- |
| MIG-03 `getOpeningState` | sim | sim | sim | empresa |
| BI-01 operacional | sim | não | sem filtro de registro | competência e filtros suportados |
| BI-01 legado | não | sem filtro | sem filtro e com abertura confirmada | competência |
| BI-02 | sim | sem filtro | não | primeiro ao último dia da competência |
| BI-03 | sim | não | não | histórico do lote; aquisição quando filtrada |
| FIN-01 | sim | não | sim | janela de caixa e aquisição |
| Prova do caixa v4 | posição atual, com evidência de abertura | não | idem | revisão atestada, razão até o corte e movimentos pós-corte em um snapshot |
| FIN-01 pós-corte | posição atual, com abertura sem evidência v4 | não | idem | dia seguinte ao corte até a posição |
| `cash_entries` após a abertura | posição atual, com abertura sem evidência v4 | não | idem | empresa, data efetiva até o corte, `recorded_at > confirmedAt`, `limit(1)` |
| NEG-02 e NEG-01 | só posição atual | não | só posição atual | totais da empresa (`limit: 1`) |
| ALT-01 relatório | só posição atual | só posição atual | só posição atual | categoria |
| ALT-01 contadores | atual e sem categoria | idem | idem | empresa |
| EST-02 | só se o relatório ALT-01 falhar | idem | idem | empresa, sem categoria |

Regras do leitor:
- **Posição histórica:** não há leitor por data. Se `positionDate` não é o dia corrente da empresa, vendas, reservas, estoque e alertas não são consultados e saem como `position_history_not_supported`. O fluxo da janela de caixa continua disponível. O domínio puro aplica a mesma regra mesmo que receba a fonte carregada.
- **Falha por fonte:** `forbidden` vira `permission_denied`; `unsupported_filter_for_source` é preservado; o restante vira `read_failed`. Ausência nunca vira zero.
- **Sessão expirada em qualquer fonte:** a consulta inteira responde `session_expired`.
- **Outra empresa na resposta de qualquer fonte que informa empresa:** consulta inteira descartada. Na MIG-03 o próprio serviço recusa e a fonte sai como `read_failed`, sem dado.
- **Virada de data entre leituras:** vendas, reservas, contadores e EST-02 de dia diferente da posição saem como `scope_mismatch`.
- **Legado na visão conciliada:** o leitor BI-01 devolve, sem paginação, todos os registros do intervalo, e daí sai `legacyPresenceByMonth`. Se essa leitura falha, o mês pós-corte fica bloqueado.

**Caixa na posição (`finance.cashPosition.reconciledCashBalance`):** usa a regra `end_of_day_inclusive` e fica separado de `cashWindowFlow`. O saldo atual fica disponível quando a evidência v4 corresponde à abertura e ao razão até o corte. A leitura `query_opening_cash_position` verifica essa cobertura e soma os movimentos dos dias seguintes no mesmo snapshot. [Contrato da prova](BI-04-PROVA-CAIXA-ABERTURA.md).

| Situação | `status` e valor | `reason` |
| --- | --- | --- |
| Abertura v4, posição atual e evidência válida | `available`: saldo gravado + líquido pós-corte. Zero confirmado exige abertura confirmada em zero e líquido pós-corte zero. | — |
| Abertura v4, razão até o corte mudou depois da revisão atestada | `partial`: saldo gravado + líquido pós-corte | `cash_entry_recorded_after_opening` |
| Há lançamento até o corte com `recorded_at > confirmedAt` | `partial`: saldo gravado + pós-corte conhecido; o lançamento tardio não é somado | `cash_entry_recorded_after_opening` |
| Abertura sem evidência v4 e ausência ou falha na procura de retroativos | `partial`: saldo gravado + líquido pós-corte conhecido | `cash_cutoff_coverage_unproven` |
| Leitura pós-corte com falha, de outro dia, fuso ou período | `partial`: só o saldo gravado | `cash_cutoff_reconciliation_unproven` |
| Corte posterior à posição | `unavailable` | `cash_position_before_opening` |
| Data passada | `unavailable` | `position_history_not_supported` |
| Sem abertura | `partial`: histórico registrado, como antes | `opening_cash_balance_unconfirmed` |

**Movimentos depois do corte em aberturas anteriores** vêm do total FIN-01 do dia seguinte ao corte até a posição, em todas as origens e aquisições. O total é calculado antes da paginação da lista. Aberturas nessas versões preservam a trilha e o subtotal parcial.

**Procura de tardios:** leitura autenticada de `public.cash_entries` (`company_id`, `effective_date <= referenceDate`, `recorded_at > confirmedAt`, `limit(1)`), pelo índice `idx_cash_entries_company_effective_date`. A política `cash_entries_select_active_member` limita a membros ativos; sem sessão não há `grant`. Falha ou resposta inválida vale como prova ausente. Lançamentos retroativos continuam permitidos; só são sinalizados.

**Por que "nenhum encontrado" não prova cobertura:**
- Todos os gravadores de `cash_entries` carimbam `recorded_at = now()`, o **início** da transação (padrão da coluna ou `v_now := now()`); `confirmed_at` também é `now()` da confirmação.
- A trava `mig03_opening_inputs` protege estoque, histórico e fuso, mas **nenhum gravador de caixa a toma**.
- Uma gravação iniciada antes da confirmação e concluída depois fica com `recorded_at < confirmed_at` sem ter sido visível na abertura. O teste de integração reproduz isso com o `record_financial_settlement` real.
- Nenhuma margem de tempo foi adotada: o esquema não limita a duração da transação gravadora.

**Prova v4:** o contexto da revisão liga a contagem, as entradas e as saídas até o corte à confirmação da abertura. O leitor revalida essa evidência no mesmo snapshot que calcula o líquido pós-corte. A migração não modifica as gravações do razão. A posição empresarial segue as condições adicionais de cobertura da D-23 (§4).

**Mudança de contrato da entrada do domínio:** `reconciledEvidence.postCutoffCashMovementsNetCents` foi substituído por `Bi04DashboardInputs.postCutoffCash` (período pedido e resposta do FIN-01) e há o novo `Bi04DashboardInputs.lateCashEntry` (`Bi04LateCashEntryProbe`). Novos motivos `cash_cutoff_coverage_unproven` e `cash_entry_recorded_after_opening` (um `Record` exaustivo precisa deles). Novas exportações: `resolveBi04PostCutoffCashScope` e `nextBi04IsoDay`.

**Mudanças de contrato sobre `1811199` (avisar o frontend):** motivo `position_history_not_supported`; lacunas `mig03_after_cutoff_absence_unproven` e `mig03_opening_state_unavailable`; campo opcional `legacyPresenceByMonth` e tipo `Bi04LegacyPresenceProof`; novas exportações `createSupabaseBi04DashboardService`, `resolveBi04CompetenceWindow`, `normalizeBi04Filters` e `getBi04UnsupportedLegacyFilters`. Um `Record` exaustivo sobre os motivos ou lacunas precisa das novas chaves.

**Limitações do leitor:**
- As seções têm leituras independentes. Os seis componentes da posição empresarial compartilham a fotografia descrita no §4.
- `monthlyCashSeries` e `unattributedCash` vêm da BI-01 e cobrem os meses de competência, não a janela de caixa. O total da janela vem da FIN-01.
- Os contadores da ALT-01 são da empresa inteira e ficam indisponíveis sob filtro de categoria.
- A BI-03 é o histórico do lote até hoje, fora dos eixos de competência e posição.
- Competência acima do limite de janela da BI-02 (1830 dias) deixa só o ranking indisponível.
- Sem fechamento conferido do mês, BI-01 devolve o conhecido como `partial`.
- Nenhum leitor entrega `byMonth` ou fotografias MIG-04: o pré-corte segue bloqueado e a MIG-04 fica para após o MVP.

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
2. **Competência estritamente pós-corte (`zone: 'after_cutoff'`):** reutiliza o ponto operacional da BI-01 somente com a **ausência de legado comprovada no mês**: `legacyPresenceByMonth` com leitura `complete` e zero registro, ou a prova mensal `byMonth` com `afterCutoffLegacyCount === 0`. Desconhecido não é zero: sem prova ou com leitura incompleta, `mig03_after_cutoff_absence_unproven`; com registro, `mig03_legacy_records_after_cutoff`. Filtro operacional que o legado não suporta também bloqueia. Abertura que não pôde ser lida gera `mig03_opening_state_unavailable`, e não "sem abertura".
3. **Competência estritamente pré-corte (`zone: 'before_cutoff'`):** somente quando existem: (a) abertura confirmada, (b) `lookupCoverage.legacy === 'complete'` e `operational === 'complete'` com `legacyNotReviewedCount === 0`, (c) `snapshotFreshness === 'verified_unchanged'`, (d) evidência mensal explícita (`byMonth`) sem pares `unreconciled`/`pending_value_decision`/`not_reviewed` e (e) nenhum filtro operacional ativo não suportado pelo legado. Pares `linked` contam a venda operacional uma única vez (sem duplicação); linhas sem custo conhecido tornam o lucro `partial` sem inflar o lucro com a receita sem custo.

### 3.3 Lacunas que bloqueiam a implementação em produção do consolidado

1. **Snapshot congelado sem revalidação viva (`mig03_snapshot_not_live_revalidated`):** `company_openings` não persiste fingerprints separados de `legacy_sales_records` e `sales` pré-corte para provar que nenhum fato entrou após `confirmed_at`, nem há comando compensatório de reabertura (`MIG03-REOPENING`).
2. **Sem leitor mensal consolidado do pré-corte (`mig03_history_digest_not_monthly`):** falta RPC somente leitura que cruze `company_openings`, `opening_overlap_decisions`, `opening_straddling_months`, `legacy_sales_records` e `sales` por `YYYY-MM` com prova de integridade pós-abertura.
3. **Divergência de base de receita com NEG-04 (`mig03_revenue_basis_excludes_neg04_adjustments`):** MIG-03 compara valor cobrado na entrega; falta definir como ajustes pós-venda, taxas e fretes da NEG-04/BI-01 entram em meses pré-corte consolidados.
4. **Despesas legadas não reconciliadas (`mig03_legacy_expenses_unreconciled`):** não existe deduplicação entre `legacy_period_expenses` e `financial_obligations` (`general_expense`).
5. **Decisões de produto abertas:** `MIG03-CUTOFF-REAL`, `MIG03-CUTOFF-INCLUSIVITY`, `MIG03-STRADDLING-METHOD`, `MIG03-OVERLAP-VALUE-PRECEDENCE`, `MIG03-OVERLAP-CARDINALITY`, `MIG03-REOPENING` e `D-11/D-18`.

### 3.4 Conferência viva das despesas anteriores ao corte (`20261212200000`)

`public.query_bi04_precutoff_expenses(p_company_id uuid, p_from_month date, p_to_month date) returns jsonb` mostra, para conferência humana, as despesas das duas fontes nos meses inteiros anteriores ao corte. O Painel consome a consulta na fonte conciliada, sem filtros de registro e com abertura confirmada. Confere a empresa, a abertura e as competências do recorte. As sugestões aguardam conferência, e os subtotais por fonte ficam fora do lucro e dos totais do consolidado.

- **Natureza e acesso:** `STABLE`, `SECURITY DEFINER`, `search_path = pg_catalog`, somente leitura, resposta montada numa única instrução. `internal.assert_opening_owner` (owner ativo; `42501` para outra empresa, vínculo revogado ou sessão sem identidade); `execute` somente para `authenticated`.
- **Recorte:** meses informados pelo primeiro dia, em ordem, entre 1970-01 e 2100-12, no máximo 120; fora disso, `22023`.
- **Elegibilidade:** o último dia do mês não passa de `reference_date` (corte inclusivo), como na apuração mensal de vendas. O mês atravessado nunca entra.
- **`status`:** `ready`; `no_opening` (sem abertura, `months` vazio mesmo havendo despesas); `no_eligible_months` (abertura existe, recorte todo depois do último mês inteiro).

| Campo | Conteúdo |
|---|---|
| `contractVersion`, `singleSnapshot`, `companyId` | `bi04-precutoff-expenses.v1`, `true`, empresa consultada |
| `requested` / `eligible` | `{fromMonth, toMonth}` em `YYYY-MM`; `eligible` é `null` sem mês elegível |
| `opening` | `openingId`, `referenceDate`, `reviewVersion`, `contractVersion`, `cutoffSemantics`, `serverTimezone`, `confirmedAt`; `null` sem abertura |
| `straddlingMonth` | `{competenceKey, withinRequestedWindow, excluded: true}`; `null` sem abertura ou com corte no último dia do mês |
| `evidence` | `{kind: 'live_read_not_sealed', sealedByOpening: false, promotesCoverage: false}` |
| `deduction` | `{allowed: false, pendingDecisions: ['D-11','D-18']}` |
| `limits`, `truncated` | 25 registros por fonte por mês e 25 pares por mês; `truncated` é `true` se algum bloco foi cortado |
| `months[]` | todos os meses elegíveis do recorte: `competenceKey`, `legacy`, `operational`, `candidates` |

- **`legacy` e `operational`:** `count`, `subtotalCents`, `records[]`, `omittedRecordCount`. `count` e `subtotalCents` são calculados **antes** do teto. `count = 0` sai com `subtotalCents: null` (ausência); zero declarado sai com `count ≥ 1` e `'0'`.
  - `legacy.records[]`: `id`, `datePrecision` (`exact_date`/`month_only`), `businessDate` (ou `null`), `label`, `amountCents`, `zeroConfirmed`, `recordedAfterOpening`.
  - `operational.records[]`: `id`, `datePrecision: 'exact_date'`, `competenceDate`, `label`, `counterpartyName`, `amountCents` (valor original), `status`, `recordedAfterOpening`. Só `general_expense` não cancelada.
  - Valores em centavos, texto decimal exato. Não existe total combinado.
- **`candidates`:** `{totalCount, items[], omittedCount}`. Um par só existe com a **mesma competência mensal** e valor igual ou rótulo igual depois de `internal.normalize_migration_text_token` (acentos, caixa e espaços). Cada item traz `legacyExpenseId`, `obligationId`, `reasons` (`same_amount`, `same_normalized_label`), `decision: 'undecided'`, `legacyRecordListed` e `operationalRecordListed` (falso quando o par cita um registro cortado pelo teto). Vários pares para o mesmo registro continuam todos indecididos.
- **Ordem sob o teto:** registros com candidato primeiro, depois data e `id`; pares por `id` legado e `id` operacional.
- A migração `20261212210000` conta os pares por grupos de competência, valor e rótulo. Desconta da contagem a interseção em que os dois critérios coincidem e limita os detalhes antes de montar a lista, preservando a ordem e o total exato.

Limites: é o estado vivo, não a foto da abertura. `recordedAfterOpening` compara `imported_at`/`recorded_at` com `confirmedAt` e não detecta edição, baixa ou cancelamento posteriores (a despesa cancelada some da lista). Ausência de candidato não prova que não há duplicidade: diferença de valor **e** de rótulo, ou competência em outro mês, não é pareada. Os itens além do teto ficam contados, mas esta RPC não os pagina.

Prova: `tests/integration/supabase-bi04-precutoff-expenses.test.ts`.

---

## 4. Posição líquida empresarial (D-23) e fotografias após o MVP (D-17)

Cássio aprovou a D-23, a D-17 e a D-19 em 12/12/2026. Na data de negócio da empresa (`positionDate`), o domínio calcula a posição líquida em centavos a partir de uma única fotografia.

**Posição líquida = caixa conciliado + estoque a custo + recebíveis de vendas − contas a pagar − encargos de venda em aberto − sinais devolvíveis.**

- As obrigações da FIN-01 e os encargos das vendas são parcelas distintas do total a pagar. Cada uma entra uma vez.
- O estoque usa apenas o custo das unidades físicas (`stockBasis: 'cost'`). Preço anunciado e estimativa de revenda ficam em `stockValuationReferences`. Sua ausência não limita a cobertura. Bens pessoais ficam fora da posição.
- O total exige os seis componentes completos na mesma fotografia e nenhum saldo inicial a receber ou a pagar sem vínculo de baixa. Zero declarado é um valor válido, assim como o líquido negativo.
- Sem essa cobertura, `netBusinessPosition` tem estado `partial` ou `unavailable` e `value: null`. O cartão mostra **Total incompleto**, os componentes, os subtotais conhecidos e os motivos em `coverageGaps`. A linha `business_position_net` do CSV e JSON preserva o estado, o motivo e o rótulo, sem valor numérico.
- A MIG-04 fica **após o MVP**, indicada apenas em texto. O estado padrão de `historicalSnapshots` é `after_mvp`. Fotografias fornecidas ao domínio continuam separadas da posição operacional, excluindo projeções e bens pessoais.

### 4.1 Fotografia única dos componentes (`20261213010000`)

`public.query_bi04_position_components(p_company_id uuid, p_position_date date) returns jsonb` entrega, numa única instrução `SELECT` (um snapshot MVCC), os componentes do cartão de posição empresarial.

- **Natureza:** `STABLE`, `SECURITY DEFINER`, `search_path = pg_catalog`, somente leitura. Sem líquido, sem estimativa, sem histórico e sem escrita. A versão `bi04-position-components.v2` remove o bloco `d23`. O leitor recusa qualquer outra versão e exige `singleSnapshot: true`.
- **Acesso:** `internal.assert_opening_owner` (owner ativo; `42501` para outra empresa, membro revogado, anônimo ou usuário desconhecido). `execute` somente para `authenticated`; revogado de `public`, `anon` e `service_role`. Os leitores originais aceitam qualquer membro ativo; esta API é só do owner por desenho.
- **Data:** `p_position_date` precisa ser a data de negócio atual da empresa, no fuso da empresa e com recaída em `America/Sao_Paulo` para fuso inválido. Data nula, passada ou futura é recusada com `22023` (`position_date_required` / `position_date_not_current`), sem devolver valores.
- **Valores:** centavos decimais exatos como texto; contagens como inteiros. Custo desconhecido é `null`, nunca zero.

| Bloco | Conteúdo | Mesma definição de |
|---|---|---|
| `contractVersion`, `singleSnapshot`, `companyId`, `positionDate`, `businessDate`, `currentTimezone`, `scope` | validação e escopo (`company_unfiltered_current_position`) | — |
| `opening` | `openingId`, `referenceDate`, `contractVersion`, `cutoffSemantics`, `serverTimezone`, `reviewVersion`; `null` sem abertura | `company_openings` |
| `cash.proof` | retorno literal de `query_opening_cash_position(company, positionDate)` (estado da prova, evidência atestada, razão ao vivo, razão pós-corte, líquido registrado) | `evaluateOpeningCashPositionProof` |
| `physicalStock` | `scope: 'all_physical'` (cinco status físicos), `itemCount`, `knownCostItemCount`, `unknownCostItemCount`, `declaredZeroCostItemCount`, `knownCostSubtotalCents` (`null` se nenhum custo é conhecido; `'0'` só para estoque vazio ou zero declarado), `coverageStatus` (`empty`/`complete`/`partial`/`unavailable`), `countsByStatus` | `all_physical.cost` do ALT-01 (`internal.stock_aging_units`) |
| `operationalReceivables` | `saleCount`, `remainingCents`, `openCount` | `totals.receivable_remaining_total_cents` (NEG-02/NEG-04) |
| `saleCharges` | `remainingCents`, `pendingSaleCount` | `totals.charge_remaining_total_cents` (NEG-02/NEG-04) |
| `payables` | `remainingCents`, `openCount`, `partiallyPaidCount`, `overdueCount`, `overdueRemainingCents`, `noDueDateOpenCount` | `obligations_summary` (FIN-01) |
| `refundableReservationDeposits` | `netReceivedCents`, `openReservationCount`, `expiredPendingReservationCount` | `totals.open_net_received_total_cents` (NEG-01) |
| `openingBalances` | `receivable` e `payable` (`amountState`, `amountCents`, `breakdownItemCount`; `null` sem abertura) e `notLinkedToSettlements` (`true` quando algum saldo é maior que zero) | `opening_balances` |

Não há recebíveis em atraso porque o cálculo por parcela dos leitores originais não foi replicado. Lançamentos de caixa com data futura entram em `cash.proof.registeredCompanyNetCents`, como na prova de abertura.

O Painel usa os seis componentes no cartão **Posição empresarial** para o dia de negócio, na fonte operacional ou conciliada, quando não há filtros de registro. Confere empresa, data, fuso e abertura antes de exibir os valores e reaproveita o caixa da prova v4 no cartão financeiro. Os compromissos e fluxos das demais seções continuam com os recortes próprios. Sem fotografia verificada, o domínio omite o líquido. Os saldos iniciais sem vínculo de baixa seguem fora da soma.

Prova: `tests/integration/supabase-bi04-position-components.test.ts` (paridade contra `query_company_financial_overview`, `query_company_sales`, `query_company_reservations`, `query_stock_aging_report` e `query_opening_cash_position`; custo ausente × zero; fuso; acesso A/B e membro revogado; data histórica; atomicidade com gravação concorrente confirmada).

### 4.2 Critérios da D-19

- O resultado após despesas gerais é um indicador separado. O teste em `src/analytics/bi01Contract.test.ts:2808–2818` confere lucro de R$ 500, resultado de R$ 250 e recorde pelo lucro.
- Só meses fechados após conferência confirmada, com cobertura elegível, concorrem a melhor mês. Ver `src/analytics/domain.ts:1977–1978` e o empate entre fechados com exclusão do parcial em `src/analytics/bi01Contract.test.ts:719`.
- Médias e percentuais exigem por padrão 3 unidades elegíveis, com mínimo ajustável. Ver `src/analytics/bi02Contract.test.ts:305–312`, `:580–599` e `:602–613`. Volume e lucro total independem desse mínimo.

---

## 5. Fontes e decisões que ainda exigem atenção antes da integração

### Próxima menor entrega de prova

A evidência v4 cobre o saldo de caixa. A conciliação mensal pré-corte exige outra prova, descrita no item 3.

### Fontes / leitores pendentes no backend
1. **Caixa de abertura no Financeiro (FIN-01 + MIG-03):** `query_company_financial_overview` ainda retorna `has_opening_balance = false`. A posição de caixa do Painel usa a leitura específica da abertura v4 quando há evidência.
2. **Vínculo de liquidação dos saldos iniciais a receber e a pagar (MIG-03):** hoje são fotografias estáticas sem baixa posterior; qualquer saldo inicial > 0 mantém a posição empresarial líquida em `partial`.
3. **Leitor mensal consolidado + revalidação pós-abertura (BI-04 / MIG-03):** necessário para sair do modo bloqueado em `source: 'reconciled'` na interseção comprovada.
4. **Estimativa confirmada de liquidação (EST-02/EST-03):** não modelada separadamente de `listed_price_cents`.
5. **Taxonomia e aliases oficiais para o legado (BI-02 / MIG-02):** ainda sem tabela persistida, mantendo o legado sem filtros operacionais e em `pending_classification`.
6. **Contraprestação em itens e divisão comprovada de caixa compartilhado (BI-03):** ainda sem persistência no esquema.
7. **Fotografias patrimoniais históricas (MIG-04):** após o MVP, conforme D-17.

### Decisões de produto pendentes de Cássio
- **D-11 / D-18 e padrões `mig-03-initial-defaults.v1`:** `MIG03-CUTOFF-REAL` (data de corte e saldos reais), `MIG03-CUTOFF-INCLUSIVITY`, `MIG03-STRADDLING-METHOD`, `MIG03-OVERLAP-VALUE-PRECEDENCE`, `MIG03-OVERLAP-CARDINALITY`, `MIG03-REOPENING`, ajustes NEG-04 no consolidado e despesas legadas.
- **D-22:** regras aceitas, aplicadas como estão e não reabertas por este marco.
- **D-21:** confirmação visual das prioridades do Painel/Início quando a UI da BI-04 for implementada (Claude Code).

---

## 6. Verificações

Todas com dados sintéticos.

- `tests/integration/supabase-bi04-precutoff-expenses.test.ts`: conferência de despesas pré-corte (paridade das duas fontes, pares ambíguos, zero × ausência, centavos grandes, recorte e corte, teto, acesso A/B, revogado, anônimo e permissões).
- `src/analytics/bi04Contract.test.ts`: domínio puro, incluindo a regressão do mês pós-corte sem prova, posição histórica, abertura não lida e o caixa na posição (período exato, zero e ausência, dia do corte, lançamento tardio, empresa e fuso).
- `src/analytics/supabaseBi04DashboardService.test.ts`: chamadas feitas e omitidas, sem escrita, falha por fonte, sessão expirada, outra empresa, consulta inválida, a leitura pós-corte e a procura de tardios.
- `tests/integration/supabase-bi04-dashboard.test.ts` (Supabase local descartável): janelas independentes, data passada, legado separado, conciliado antes e depois de um legado pós-corte, conteúdo das tabelas da empresa idêntico antes e depois, exportação, isolamento A/B e anônimo e o caixa pós-abertura (movimento no dia do corte fora, dia seguinte dentro, total sem paginação, retroativo posterior, RLS e a janela de concorrência).
