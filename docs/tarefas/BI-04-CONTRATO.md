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
- Na fonte conciliada, CSV e JSON discriminam as origens, a transição, a cobertura e os conflitos. Só o cálculo vivo alimenta o total, conforme §3.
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
| BI-01 legado | não | sem filtro | não | competência |
| BI-04 consolidado mensal | não | não | sem filtro e com abertura confirmada | competência |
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
- **Consolidado mensal:** a RPC do §3 lê as duas origens ao vivo. As auditorias da abertura permanecem independentes.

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

## 3. Consolidado mensal do Painel (D-11, D-18 e D-19)

### 3.1 Corte e fontes

Com abertura confirmada, `query_bi04_reconciled_months` lê abertura, vínculos, fatos, conflitos e cobertura de fechamento na mesma fotografia. A função é estável, restrita ao responsável ativo da empresa, executável por `authenticated` e limitada a 120 competências inteiras entre 1970 e 2100. Os centavos chegam em texto e o domínio usa `bigint`. Empresa, abertura, revisão, data inclusiva, fuso e sequência de meses precisam conferir. Sem essa prova o Painel não calcula o consolidado.

- Até `reference_date`, inclusive, entram as vendas e despesas confirmadas da MIG-02. Um registro sem dia no mês do corte pertence ao histórico. Não se inventa uma data.
- Depois da data de corte entram as linhas de venda, ajustes, recuperações, descartes e despesas gerais não canceladas do aplicativo, na competência e nas bases da BI-01. Uma peça de abertura não é venda.
- O **Mês de transição** mostra as duas partes, mesmo quando o corte cai no último dia e a parte operacional está vazia. Antes dele só há histórico e depois só operação.
- Filtros operacionais como categoria, marca, condição, canal ou lote tornam o consolidado inaplicável. As visões individuais continuam separadas. Caixa, giro e venda da coorte permanecem operacionais.

### 3.2 Conflitos vivos e vendas vinculadas

Um fato do aplicativo até o corte ou do histórico depois dele bloqueia o mês, inclusive se incluído depois da abertura. A tela e o arquivo informam quantos conflitos existem, as referências e onde conferir. Os meses sem conflito continuam disponíveis. O total do período informa a cobertura e exclui meses bloqueados.

Só um vínculo explícito `linked` na abertura permite contar uma venda repetida uma vez. A competência, a receita líquida original e o custo conhecido precisam coincidir exatamente, em centavos. Preserva-se a venda histórica até o corte ou a operacional posterior quando a histórica está fora do corte. Divergência de valores ou competências bloqueia os meses afetados, com os dois valores. Ajustes, recuperações e descartes posteriores entram uma vez na competência do evento e identificam a venda vinculada.

### 3.3 Cobertura, despesas e recordes

Receita conhecida continua visível quando falta custo. O lucro parcial mostra quantos fatos não têm custo e só soma a parte conhecida. Sem nenhum custo conhecido não se apresenta lucro numérico. Zero exige confirmação. As despesas gerais das duas origens reduzem o resultado do mês uma vez e não alteram o lucro de uma peça. Mês só com despesas mostra essas despesas e deixa lucro e resultado indisponíveis, salvo atividade zero confirmada. Sem atestação de cobertura de todo o mês, a tela e a exportação identificam **Resultado provisório** e o motivo. O recorde por lucro considera apenas meses operacionais posteriores ao mês de transição com fechamento válido e lucro disponível.

A leitura viva substitui o bloqueio por falta de leitor mensal e a comparação com o resumo congelado. `opening_straddling_months` registra a conferência da abertura. A integridade da base, os valores pré-corte e `query_bi04_precutoff_expenses` continuam como auditorias separadas. Seus limites, sugestões e indicadores antigos de dedução não autorizam, bloqueiam ou alimentam o cálculo vivo.

**Limite da MIG-02.** O leitor aceita custo ausente. A importação ainda exige custo na tabela `legacy_sales_records` em `supabase/migrations/20261211001700_mig02_legacy_history_confirmation.sql` (110, 112 e 148–150, custos obrigatórios e zero confirmado). Em `supabase/migrations/20261211001800_mig02_p1_consistency_hardening.sql` a revisão rejeita ausência e zero não confirmado (1758–1765, 2987) e a confirmação reavalia e exige `canConfirm` (3204, 3239). No cliente, `src/migration/confirmationDomain.ts` (2010–2028, 3775) reproduz a regra. Em `src/components/migration/`, `SalesReviewRow.tsx` (164–180) exibe o erro e pede confirmação de zero, e `ReviewStep.tsx` (157, 424) só libera a etapa com revisão válida. A mudança da importação é uma entrega separada.

Provas em `src/analytics/bi04Contract.test.ts`, `tests/integration/supabase-bi04-{dashboard,precutoff-expenses}.test.ts` e `scripts/verify-bi01-app-supabase-e2e.mjs`.

### 3.4 Auditoria separada de despesas anteriores ao corte (`20261212200000`)

`public.query_bi04_precutoff_expenses(p_company_id uuid, p_from_month date, p_to_month date) returns jsonb` mostra, para conferência humana, as despesas das duas fontes nos meses inteiros anteriores ao corte. O Painel consome a consulta na fonte conciliada, sem filtros de registro e com abertura confirmada. Confere a empresa, a abertura e as competências do recorte. A pessoa confere as sugestões. Os subtotais deste diagnóstico não alimentam o cálculo mensal, que relê as despesas na RPC do §3.1.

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
| `deduction` | `{allowed: false, pendingDecisions: ['D-11','D-18']}` é um campo de compatibilidade da auditoria v1. A regra vigente é a do §3.3. |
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

A evidência v4 cobre o saldo de caixa. A leitura mensal do §3 cobre a passagem do histórico para o aplicativo.

### Fontes / leitores pendentes no backend
1. **Caixa de abertura no Financeiro (FIN-01 + MIG-03):** `query_company_financial_overview` ainda retorna `has_opening_balance = false`. A posição de caixa do Painel usa a leitura específica da abertura v4 quando há evidência.
2. **Vínculo de liquidação dos saldos iniciais a receber e a pagar (MIG-03):** hoje são fotografias estáticas sem baixa posterior; qualquer saldo inicial > 0 mantém a posição empresarial líquida em `partial`.
3. **Estimativa confirmada de liquidação (EST-02/EST-03):** não modelada separadamente de `listed_price_cents`.
4. **Taxonomia e aliases oficiais para o legado (BI-02 / MIG-02):** ainda sem tabela persistida, mantendo o legado sem filtros operacionais e em `pending_classification`.
5. **Contraprestação em itens e divisão comprovada de caixa compartilhado (BI-03):** ainda sem persistência no esquema.
6. **Fotografias patrimoniais históricas (MIG-04):** após o MVP, conforme D-17.

### Decisões de produto pendentes de Cássio
- **Abertura real:** data e saldos reais, cardinalidade dos vínculos e reabertura permanecem fora desta entrega.
- **D-22:** regras aceitas, aplicadas como estão e não reabertas por este marco.
- **D-21:** confirmação visual das prioridades do Painel/Início quando a UI da BI-04 for implementada (Claude Code).

---

## 6. Verificações

Todas com dados sintéticos.

- `tests/integration/supabase-bi04-precutoff-expenses.test.ts`: corte inclusivo, mês de transição, vínculos, eventos posteriores, alterações concorrentes e conferência de despesas pré-corte (paridade das duas fontes, pares ambíguos, zero × ausência, centavos grandes, recorte e corte, teto, acesso A/B, revogado, anônimo e permissões).
- `src/analytics/bi04Contract.test.ts`: domínio puro, incluindo o corte em 15/11, ausência de custo, recorde, filtros, exportação, posição histórica, abertura não lida e o caixa na posição (período exato, zero e ausência, dia do corte, lançamento tardio, empresa e fuso).
- `src/analytics/supabaseBi04DashboardService.test.ts`: chamadas feitas e omitidas, sem escrita, falha por fonte, sessão expirada, outra empresa, consulta inválida, a leitura pós-corte e a procura de tardios.
- `tests/integration/supabase-bi04-dashboard.test.ts` (Supabase local descartável): janelas independentes, data passada, legado separado, conciliado antes e depois de um legado pós-corte, conteúdo das tabelas da empresa idêntico antes e depois, exportação, isolamento A/B e anônimo e o caixa pós-abertura (movimento no dia do corte fora, dia seguinte dentro, total sem paginação, retroativo posterior, RLS e a janela de concorrência).
