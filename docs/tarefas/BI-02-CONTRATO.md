# BI-02 · Contrato tipado e domínio puro de rankings, rentabilidade e giro

Base técnica: `a79c20e` (linha integrada da BI-01). Branch de trabalho: `feat/bi-02`.
Referências: `docs/tarefas/BI-02-PREPARACAO.md` (de `origin/docs/equipe-frontend`, sem merge), `DOCUMENTO_MESTRE.md` (RF-11 §3.11.2 e §3.11.4, CA-38/39/40/44/45) e `docs/tarefas/BI-01-CONTRATO.md`.

Este primeiro checkpoint compilável entrega somente tipos e cálculos puros com provas sintéticas:

- `src/analytics/bi02Types.ts` — contrato de consulta, fatos de entrada, métricas por grupo e rankings.
- `src/analytics/bi02Domain.ts` — `buildBi02Rankings` e utilitários determinísticos.
- `src/analytics/bi02Contract.test.ts` — 74 testes com dados 100% sintéticos (57 do checkpoint inicial `8864cbf` e 17 do corretivo da seção 7).
- `src/analytics/index.ts` — barril acrescido dos dois módulos novos (duas linhas; nada da BI-01 foi alterado).

Fora de escopo: migrations, RPCs, adaptador Supabase, `src/App.tsx`, componentes, navegação, dados reais, deploy e `main`.

## 1. Reaproveitamento da BI-01 (sem recálculo)

| Origem | Uso na BI-02 |
| --- | --- |
| `OperationalSaleUnitRecord`, `buildUnitOriginDetail` | Venda efetiva por unidade e ciclo; valida custo, lucro e receita e informa `UnitCostBasisState`. |
| `OperationalSaleAdjustmentRecord` (NEG-04) | Devolução física, desconto e cancelamento por linha, com `profitImpactCents` já calculado. |
| `LegacyMonthlySaleRecord`, `evaluateLegacyCostBasisState` | Legado mensal; custo zero sem confirmação continua desconhecido. |
| `computeAggregateRatioPercent` | Margem, ROI e sell-through a partir de totais em `bigint` (duas casas, meio afasta de zero). |
| `MetricUnavailableReason`, `ConcreteAnalyticsDataSource` | Motivos de indisponibilidade e fontes; os motivos novos da BI-02 ficam em `Bi02UnavailableReason`, sem alterar os tipos da BI-01. |

Nenhuma fórmula da BI-01 mudou. `reconciled` segue indisponível (`unavailable_pending_mig03`).

## 2. Contrato de entrada e saída

`buildBi02Rankings({ companyId, query, operational?, legacy? })` recebe fatos já filtrados por empresa e devolve `Bi02RankingsResponse`. Uma consulta usa **uma fonte**; legado e operacional nunca se somam (sem consolidado até a MIG-03).

- **Consulta** (`Bi02RankingQuery`): `source`, `startDate`/`endDate` (dias inclusivos no fuso da empresa), `groupBy` (`category | brand | model | condition`), `filters` (`category`, `brand`, `condition`, `salesChannel`) e `minSample` (inteiro ≥ 1; padrão `BI02_DEFAULT_MIN_SAMPLE = 3`).
- **Fatos operacionais** (`Bi02OperationalDataset`): `saleFacts` (venda por unidade/ciclo + taxonomia + entrada do ciclo + caixa atribuído opcional; inclui vendas anteriores ao recorte que tenham ajuste efetivo nele), `adjustments` (NEG-04), `movements` (reserva, proposta, troca, cancelamento, descarte), `cohort` (eventos de aptidão e nível de evidência) e `coverage` (evidência de cobertura do recorte).
- **Fatos legados** (`Bi02LegacyDataset`): registros MIG-02 com alias oficial opcional e `coverage`.
- **Saída** (`Bi02RankingsReport`): `coverage`, `groups` (volume, giro, rentabilidade, sell-through, cada bloco com `evidence`), `rankings` (sete métricas, cada uma com `coverage`), `sampleFilterEffect`, `scopeAccounting`, `unattributedAdjustments` e `profitCoverage`.
- **Proveniência, recorte e elegibilidade** (`Bi02Evidence`): `provenance` (fontes e referências ordenadas), `scope` (janela, fuso, filtros, agrupamento, amostra, grupo) e `eligibility` (considerados, elegíveis, excluídos e motivos com referências). `considered = eligible + excluded` em todos os blocos.
- **Serviço previsto**: `Bi02AnalyticsService.queryRankings(companyId, query)`, para o adaptador Supabase e para a interface. A interface não deve recalcular valores financeiros.

## 3. Regras implementadas

### Volume (CA-38)
- Unidade de contagem: `physical_unit_cycle`, uma unidade física por ciclo efetivamente vendido. Kit conta cada unidade; `distinctSales` informa as negociações separadamente.
- Reserva, proposta, troca sem revenda, cancelamento e descarte nunca entram; aparecem como exclusão com referência.
- Identidade `(empresa, item, ciclo)`: segundo evento de venda do mesmo ciclo vira `duplicate_cycle_identity`. Revenda de ciclo posterior conta como venda própria (`resaleNetUnits`).
- Devolução física efetiva até o fim do recorte retira a venda do volume líquido (`returnedUnits`). Desconto ou reembolso sem devolução não cria nem remove unidade.

### Giro (CA-39)
- Dias corridos entre a entrada conhecida do ciclo e a venda efetiva. Média (duas casas, meio afasta de zero) e mediana (média dos dois centrais em amostra par) usam a mesma amostra (`observedDays`).
- Exclusões com motivo e contagem: `missing_entry_date`, `entry_date_not_exact`, `cycle_entry_not_proven` (ciclo ≥ 2 exige entrada do próprio ciclo), `entry_after_sale`, `physical_return_reversed`, `legacy_without_exact_dates`.
- A idade do estoque atual não faz parte deste bloco (indicador distinto).

### Rentabilidade (CA-40, CA-45)
- Somas em `bigint` antes de qualquer razão: lucro total, lucro médio por unidade (arredondado ao centavo com base exata em `basis`), margem (`Σ lucro / Σ receita líquida`, receita > 0) e ROI (`Σ lucro / Σ custo`, custo > 0 e completo).
- **Duas bases, ligadas explicitamente** (`profitability.bases`, ver seção 7): a *coorte de vendas* (vendas efetivas dentro do recorte, líquidas dos ajustes efetivos dentro do recorte) alimenta volume, giro, lucro médio, margem e ROI; a *competência* soma à coorte os ajustes efetivos dentro do recorte sobre vendas anteriores (`priorSaleAdjustments`) e forma o `totalProfitCents`, igual ao reconhecimento por data efetiva da BI-01 e do NEG-04.
- Estados distintos: receita reconhecida (competência) separada de caixa recebido; `costBasisCounts` separa custo positivo, zero confirmado e desconhecido; custo desconhecido dá lucro `partial` com base e torna margem e ROI `incomplete_cost_coverage`; custo zero confirmado dá margem e `zero_confirmed_cost_denominator` no ROI; prejuízo válido permanece negativo (`negativeProfit`).
- Grupo sem venda: `no_sales_in_period`. Nada vira zero por ausência.

### Sell-through (CA-44)
- Coorte = `apt_at_start` + `became_apt` na janela, deduplicada por empresa, unidade e ciclo; disponível e reservado pertencem à coorte. Numerador = vendas efetivas da própria coorte, líquidas de devolução. 10 + 5 entradas e 9 vendas dão 9/15 = 60%.
- Exclusões do denominador (`duplicate_cohort_event`, `cohort_event_outside_window`) ficam separadas das do numerador (`sale_not_in_proven_cohort`, `physical_return_reversed`). Saídas por troca ou descarte aparecem em `nonSaleExits`.
- Indisponível por `missing_cohort_start_evidence`, `missing_cohort_entry_evidence`, `missing_cohort_state_evidence`, `unresolved_cohort_cycle_state`, `empty_cohort`, `legacy_cohort_unknown` ou `sales_channel_filter_not_applicable_to_cohort`.

### Amostra, rankings e empates
- A amostra mínima vale para giro, lucro médio, margem, ROI e sell-through (`below_minimum_sample`, com a amostra visível). Volume e lucro total nunca são filtrados. `sampleFilterEffect` lista os grupos afetados.
- Posição de competição (1, 1, 3). Empates declaram `isTied` e `tiedGroupKeys`. Desempates declarados em `tiebreakers`, sempre terminando em `group_key_ascending` (ponto de código, sem dependência de idioma). Resultado `partial` ou abaixo da amostra vai para `unranked` com motivo.

### Taxonomia e legado
- Agrupamento por categoria, marca, condição ou modelo. Modelo sem alias oficial usa a descrição original exata mais marca, capacidade, VRAM, revisão e condição; alias oficial confirmado une descrições, mas as variantes continuam separando. Variante ausente é um valor próprio, nunca curinga. Dimensão não informada forma grupo `unspecified_dimension`.
- Legado sem alias oficial vai ao grupo `pending_classification`. Entra em volume e valores compatíveis; fica fora de giro e sell-through. Legado rejeita filtros operacionais (`unsupported_filter_for_source`), como na BI-01.

## 4. Escolhas de produto que afetam a comparabilidade (para decisão de Cássio)

1. **Venda devolvida fora do giro e fora das médias.** Unidade com devolução física efetiva até o fim do recorte sai do volume líquido, do giro, de lucro médio, margem e ROI. O resíduo realizado (ex.: taxa retida) fica em `returnedResidualProfitCents` e **entra no lucro total**; por isso lucro total pode diferir de lucro médio × unidades líquidas.
2. **Devolução de venda anterior ao recorte** não altera volume, giro, médias, margem nem ROI (coorte de vendas); é contada em `returnsOfPriorWindowSales` e seu impacto financeiro **entra no lucro total por competência**, no grupo da venda original (seção 7).
3. **Resultado parcial não entra nos rankings** de lucro total, lucro médio, margem e ROI (vai para `unranked`); a margem e o ROI não são calculados sobre o subconjunto conhecido, em coerência com a BI-01. O lucro total parcial mostra a base conhecida e a contagem.
4. **Legado mensal só entra se o mês inteiro couber na janela**, pois não se divide um mês. Mês parcialmente coberto vira exclusão `legacy_month_not_fully_inside_window`.
5. **Empate em posição de competição** (1, 1, 3), não densa. A ordem dentro do empate usa os desempates declarados.
6. **Agrupamento por modelo sem alias** usa o texto original exato; "RTX 3060" e "RTX3060" ficam em grupos distintos até haver alias oficial. Isso favorece não misturar variantes, ao custo de fragmentar grafias.
7. **Filtro por canal de venda** não se aplica à coorte nem aos movimentos que não são venda: com ele o sell-through fica indisponível e reservas/trocas não aparecem como exclusão.
8. **Cobertura obrigatória.** Sem `coverage.declared = 'complete'` (ausente, `missing` ou `partial`), receita, caixa, lucro total e médias saem `partial`, margem, ROI e sell-through ficam `unavailable` e os rankings financeiros ignoram o grupo (seção 7.4).
9. **Amostra mínima** é medida em unidades elegíveis (legado conta quantidade). Valor 3 permanece o padrão sugerido; a aprovação formal de D-19 continua pendente.

## 5. Lacunas e dependências para backend e interface

**Backend (Antigravity)**
- Enviar `coverage` derivada dos fechamentos mensais da BI-01 que cobrem o recorte (`complete` só quando todos os meses tocados estão fechados com cobertura completa); sem ela nenhum total sai completo.
- Incluir em `saleFacts` as vendas anteriores ao recorte com ajuste efetivo dentro dele, com `saleLineId` igual ao das linhas do ajuste; sem a linha o ajuste vai para `unattributedAdjustments`.
- Fornecer `Bi02OperationalDataset` por recorte: entrada **do ciclo** com precisão (`exact_date`, `month_only`, `unknown`) e base (`cycle_entry`, `item_first_entry`); marca, modelo, capacidade, VRAM e revisão estruturadas (a BI-01 só tem `title`, `category` e `condition`); alias oficial confirmado; eventos de coorte com `apt_at_start`/`became_apt` e níveis de evidência (`start`, `entries`, `states`); ciclos indeterminados em `unresolvedCycles`.
- Garantir `taxonomy.category`/`condition` idênticos aos da unidade (o domínio rejeita divergência) e fatos de uma única empresa (o domínio falha fechado).
- Incluir movimentos de reserva/proposta/troca/cancelamento/descarte e caixa atribuído por linha quando comprovado.
- Tabela de alias oficial e classificação manual do legado ainda não existe (pendência já registrada na BI-01 §10, item 5).
- Nenhuma migration, RPC ou adaptador Supabase foi criado neste checkpoint.

**Interface (Claude Code)**
- Consumir apenas `src/analytics/index.ts`; exibir `status`, `reason` (com `BI02_UNAVAILABLE_REASON_LABELS`), amostra, exclusões e `sampleFilterEffect`, sem recalcular dinheiro. Dinheiro agregado chega em `bigint` (centavos).
- Exibir `rank`, `isTied` e `tiedGroupKeys`; separar visualmente `partial`, `below_minimum_sample` e `unavailable`; mostrar o grupo `pending_classification` sem esconder descrições originais.
- Ainda não há tela, rota nem item de navegação para a BI-02.

## 6. Verificações do checkpoint inicial (`8864cbf`)

- `npm run typecheck`, `npm run lint`, `npm run build`: verdes.
- `npx vitest run src/analytics`: 57 testes novos da BI-02 e os 30 anteriores da BI-01 inalterados.
- Mutação manual (arredondamento e deduplicação de coorte) derrubou 3 testes; código restaurado.

## 7. Corretivo sobre `8864cbf`: competência, lacunas e cobertura

Motivo: manter o ranking financeiro compatível com a competência da BI-01 (ajuste na data efetiva) e com RF-11 §3.11.4 / CA-42 (cobertura declarada, nada de lacuna virando total completo).

### 7.1 Bases distintas e seu vínculo

| Base | Conteúdo | Alimenta |
| --- | --- | --- |
| Coorte de vendas (`salesCohort`) | Vendas efetivas com data dentro do recorte, líquidas dos ajustes cuja data efetiva está dentro do recorte; devolução física efetiva dentro do recorte retira a venda do volume líquido e a deixa fora de giro e médias, com o resíduo em `returnedResidualProfitCents`. | `volume`, `turnover`, lucro médio, margem, ROI, `salesCohortProfitCents` |
| Competência (`competence`) | Coorte de vendas **mais** ajustes efetivos dentro do recorte sobre vendas anteriores a ele, atribuídos ao grupo da venda original (`priorSaleAdjustments`). | `totalProfitCents` e o ranking de lucro total |

Definição da devolução que afeta a coorte: física, com data efetiva em `[startDate, endDate]`, sobre uma venda da própria coorte. Devolução depois do fim do recorte não afeta a coorte; antes do início não pode existir para venda do recorte; sobre venda anterior vai para a competência. Cada linha de ajuste (`adjustmentId` + `saleLineId`) é aplicada uma única vez, a uma única base ou à lacuna.

Reconciliação provada: venda em fevereiro e devolução em março dão 40.000 / −40.000 nos recortes de fevereiro e de março e 0 no recorte que cobre os dois, e a soma dos dois recortes é igual ao recorte combinado.

### 7.2 Ajustes sem linha e lacunas (`unattributedAdjustments`, `profitCoverage`)

- Só entram ajustes **efetivos dentro do recorte**; antes ou depois ficam contados em `profitCoverage.adjustments.effectiveOutsideWindow` e não viram lacuna.
- Ajuste sem linha, ou com `saleLineId` desconhecido, pertence à empresa: nunca é somado a um grupo. É exposto com valor conhecido, contagem de impacto desconhecido e referências; `profitCoverage.status = 'partial_unattributed_adjustments'` e `unattributedProfitImpactCents` carrega o valor (`available`, `partial` ou `unavailable`).
- `narrowFilterActive` avisa que, com filtros estreitos, a lacuna da empresa não pode ser reduzida ao recorte filtrado.
- `Bi02AdjustmentAccounting` descreve o destino de cada item: linhas na coorte, em vendas anteriores, sem atribuição, descartadas por filtro, descartadas por venda excluída (duplicada ou posterior ao recorte) e duplicatas ignoradas.
- Caixa continua separado: `cashReceivedCents` vem somente do caixa atribuído às linhas da coorte; ajuste de competência nunca o altera.

### 7.3 Escolha de produto afetada
- Item 2 da seção 4 mudou: a devolução de venda anterior **entra** no lucro total do grupo da venda original, mas **não** em volume, giro, médias, margem ou ROI. O lucro total deixa de ser igual a lucro médio × unidades líquidas e esta diferença está nomeada por campo (`salesCohortProfitCents`, `returnedResidualProfitCents`, `priorSaleAdjustments`).
- Um grupo pode aparecer só com ajustes de vendas anteriores (volume 0, lucro total negativo), e é ranqueado por lucro total.

### 7.4 Cobertura (fato sem evidência não gera total completo)

- BI-01 já diferencia isso por mês: `declaredCoverage = 'missing'` produz `unverified_coverage`, totais `partial` com `missing_period_coverage_evidence` e percentuais indisponíveis. Provas existentes em `src/analytics/bi01Contract.test.ts`: asserções de `coverageStatus === 'unverified_coverage'` com totais `partial` nas linhas 1806 (operacional), 1988 (legado) e 2927 (regressão de março).
- A BI-02 não tinha esse conceito: consultava por dias e devolvia `available` sobre os fatos entregues. Agora `Bi02OperationalDataset.coverage` e `Bi02LegacyDataset.coverage` são lidos por `resolveBi02Coverage`; ausente equivale a `not_provided`.
- Sem cobertura `complete`: receita, caixa, lucro total, parcelas e giro médio/mediano ficam `partial` (valor conhecido preservado); lucro médio fica `partial`; margem, ROI e sell-through ficam `unavailable`; custo desconhecido mantém o motivo mais específico `incomplete_cost_coverage`. `Bi02Ranking.coverage` e `Bi02GroupAnalytics.coverage` acompanham cada resultado e rankings financeiros deixam o grupo em `unranked`.
- Quantidades (volume) permanecem visíveis, mas a cobertura não verificada acompanha o ranking de volume.

### 7.5 Verificações do corretivo
- Prova nova: venda em um mês e ajuste no seguinte (recortes de fevereiro, março e combinado), ajuste sem linha antes, dentro e depois do recorte, linha desconhecida e repetida, linha de venda filtrada ou posterior, custo desconhecido sobre venda anterior, caixa separado, cobertura ausente, `missing` e `partial` (operacional e legado).
- Mutações manuais (limite inferior da janela de ajustes; rebaixamento por cobertura) derrubaram 1 e 5 testes; código restaurado.
- `npm run typecheck`, `npm run lint`, `npm run build` e `npm test`: resultados no commit do corretivo.
- Sem backend, tela, App ou `main`.

## 8. Leitor Supabase e adaptador de `Bi02AnalyticsService`

Base: `b3f793d` (descendente de `a70a1ca`). Somente backend, contrato aditivo e verificação; sem componentes, App, navegação, `main` ou deploy.

### 8.1 Assinatura de uso

```ts
import { createSupabaseBi02AnalyticsService } from './analytics'

const service = createSupabaseBi02AnalyticsService(supabaseClient, {
  pageSize: 500,          // 1–1000 (padrão 500)
  maxPagesPerSection: 40, // padrão 40; excedido => retrieval.truncated e cobertura partial
})
const report = await service.queryRankings(companyId, query) // Bi02RankingsQuery
```

- `Bi02RankingsReport` ganhou `retrieval?: Bi02RetrievalSummary` (páginas, linhas e `truncated` por seção). `Bi02CoverageEvidence`/`Bi02CoverageSummary` ganharam `source`, `intervals` e `note` opcionais; nada removido.
- Janela máxima: 1.830 dias. A base `reconciled` não é lida pelo adaptador (devolve indisponível sem consulta).
- Erros mapeados por `mapSupabaseAnalyticsError` (validação, `unsupported_filter_for_source`, permissão, empresa).

### 8.2 Leitores (migration `20261212050000_bi02_rankings_readers.sql`)

| RPC | Segurança | Conteúdo |
| --- | --- | --- |
| `query_bi02_fact_page(company, section, start, end, after, limit)` | SECURITY INVOKER, `auth.uid()` + vínculo ativo, RLS | Seções `sale_facts`, `adjustments`, `movements`, `cohort`, `legacy_sales`; paginação por cursor (`has_more`, `next_after`), limite 1–1000 |
| `query_bi02_period_coverage(company, source, start, end)` | SECURITY DEFINER somente leitura, vínculo ativo | Por mês tocado: intervalo recortado, `fully_inside_window`, fechamento revalidado por `internal.resolve_bi01_period_closing_state`, contagem de legado `month_only` |

Só índices e funções novos; nenhuma tabela ou coluna alterada. Grants somente para `authenticated`, `search_path = pg_catalog`. O fuso e as datas vêm da empresa; a data de caixa e a de venda são independentes.

### 8.3 Regras

- **Vendas e ajustes**: linhas com `delivery_date` no recorte mais as linhas de vendas originais anteriores cujo ajuste é efetivo no recorte (indispensável para `priorSaleAdjustments`). Ajuste sem linha ou com linha desconhecida permanece em `unattributedAdjustments`.
- **Cobertura por fonte e intervalo**: `complete` só com fechamento válido em todos os meses tocados. Fechamento invalidado retroativamente → `missing` (`closing_invalidated_by_retroactive_change`); sem fechamento → `no_closing`; legado `month_only` com mês cortado pela janela → `partial` (`legacy_month_only_without_daily_granularity`) e exclusão `legacy_month_not_fully_inside_window`; leitura truncada ou alterada durante a leitura (assinatura de cobertura lida antes e depois) → `partial`. **Ordem da coleta**: a cobertura inicial termina antes da primeira requisição de fatos (operacional e legado); depois as coleções operacionais correm em paralelo e a cobertura final é lida após todas as páginas. Assim o par de assinaturas iguais só vale se a primeira leitura precedeu todos os fatos. Cobertura de fechamento não é prova de aptidão para o denominador da coorte.
- **Coorte (CA-44)**: derivada de `inventory_item_events` por unidade/ciclo. Apto = `available` ou `reserved`. `apt_at_start` = último estado antes do início; `entries` = primeira transição para apto dentro do recorte vindo de não apto. Início só é `proven` quando há evento da empresa anterior ao início e nenhuma `opening_recorded` na janela; estado inicial nunca é imputado. Unidade sem evento, cadeia quebrada ou estado final divergente do cadastro → ciclo `unresolved` (`unresolved_cohort_cycle_state`).
- **Caixa**: líquido (recebimentos − estornos) com data efetiva no recorte, atribuído somente quando a venda tem uma única linha; caso contrário, nulo.
- **Dimensões**: disponíveis categoria, marca, modelo, condição e título. `capacity`, `vram` e `revision` ficam nulos; sem tabela de alias, `alias` é nulo e o modelo agrupa pela descrição original; legado fica em `pending_classification`.

### 8.4 Escolhas operacionais da versão
1. Caixa líquido por janela de caixa, atribuído somente a venda de linha única (venda multilinha não rateia caixa).
2. A coorte depende de evento comprovado e falha fechada: sem prova, o ciclo fica não resolvido em vez de assumir estado.
3. Limites de 1.830 dias de janela e 40 páginas por seção (padrão); acima disso a resposta é marcada truncada.
4. Limitação de consistência: as requisições não compartilham um snapshot único. A dupla leitura de cobertura (inicial antes de qualquer fato, final depois de todas as páginas) sinaliza `changed_during_read`, mas não elimina a janela entre requisições. O App deve destacar recorte incompleto (`retrieval.truncated`, cobertura `partial`/`missing` e `intervals`).

### 8.5 Verificações
- Unitários do adaptador (cliente `rpc` simulado) e integração real em Supabase efêmero: mesma venda e ajuste em meses diferentes, acumulado combinado igual à competência da BI-01, coorte 9/15 (60%) e 9/16 com devolução (56,25%), fechamento retroativamente invalidado, ausência de cobertura, legado mensal, paginação e truncamento, validações PostgREST, reserva apta, ciclo órfão e isolamento entre duas empresas; teste de upgrade/grants (`supabase-bi02-upgrade.test.ts`).
- Corretivo: migration renomeada para `20261212050000` (posterior à `20261212040000` da ALT-01, sem incorporá-la); prova unitária determinística com a cobertura inicial bloqueada (nenhuma página começa, operacional e legado) e prova de fuso distinto da empresa B (`Pacific/Kiritimati` contra `America/Sao_Paulo`).
- Mutações manuais (reserva fora do estado apto; remoção do ramo de ajustes anteriores) derrubaram 1 e 2 testes de integração; código restaurado.
