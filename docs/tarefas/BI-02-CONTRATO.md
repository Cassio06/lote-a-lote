# BI-02 · Contrato tipado e domínio puro de rankings, rentabilidade e giro

Base técnica: `a79c20e` (linha integrada da BI-01). Branch de trabalho: `feat/bi-02`.
Referências: `docs/tarefas/BI-02-PREPARACAO.md` (de `origin/docs/equipe-frontend`, sem merge), `DOCUMENTO_MESTRE.md` (RF-11 §3.11.2 e §3.11.4, CA-38/39/40/44/45) e `docs/tarefas/BI-01-CONTRATO.md`.

Este primeiro checkpoint compilável entrega somente tipos e cálculos puros com provas sintéticas:

- `src/analytics/bi02Types.ts` — contrato de consulta, fatos de entrada, métricas por grupo e rankings.
- `src/analytics/bi02Domain.ts` — `buildBi02Rankings` e utilitários determinísticos.
- `src/analytics/bi02Contract.test.ts` — 57 testes com dados 100% sintéticos.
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
- **Fatos operacionais** (`Bi02OperationalDataset`): `saleFacts` (venda por unidade/ciclo + taxonomia + entrada do ciclo + caixa atribuído opcional), `adjustments` (NEG-04), `movements` (reserva, proposta, troca, cancelamento, descarte), `cohort` (eventos de aptidão e nível de evidência).
- **Fatos legados** (`Bi02LegacyDataset`): registros MIG-02 com alias oficial opcional.
- **Saída** (`Bi02RankingsReport`): `groups` (volume, giro, rentabilidade, sell-through, cada bloco com `evidence`), `rankings` (sete métricas), `sampleFilterEffect`, `scopeAccounting` e `unattributedAdjustments`.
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
2. **Devolução de venda anterior ao recorte** é só informativa (`returnsOfPriorWindowSales`); não reduz o volume nem o lucro do recorte atual.
3. **Resultado parcial não entra nos rankings** de lucro total, lucro médio, margem e ROI (vai para `unranked`); a margem e o ROI não são calculados sobre o subconjunto conhecido, em coerência com a BI-01. O lucro total parcial mostra a base conhecida e a contagem.
4. **Legado mensal só entra se o mês inteiro couber na janela**, pois não se divide um mês. Mês parcialmente coberto vira exclusão `legacy_month_not_fully_inside_window`.
5. **Empate em posição de competição** (1, 1, 3), não densa. A ordem dentro do empate usa os desempates declarados.
6. **Agrupamento por modelo sem alias** usa o texto original exato; "RTX 3060" e "RTX3060" ficam em grupos distintos até haver alias oficial. Isso favorece não misturar variantes, ao custo de fragmentar grafias.
7. **Filtro por canal de venda** não se aplica à coorte nem aos movimentos que não são venda: com ele o sell-through fica indisponível e reservas/trocas não aparecem como exclusão.
8. **Amostra mínima** é medida em unidades elegíveis (legado conta quantidade). Valor 3 permanece o padrão sugerido; a aprovação formal de D-19 continua pendente.

## 5. Lacunas e dependências para backend e interface

**Backend (Antigravity)**
- Fornecer `Bi02OperationalDataset` por recorte: entrada **do ciclo** com precisão (`exact_date`, `month_only`, `unknown`) e base (`cycle_entry`, `item_first_entry`); marca, modelo, capacidade, VRAM e revisão estruturadas (a BI-01 só tem `title`, `category` e `condition`); alias oficial confirmado; eventos de coorte com `apt_at_start`/`became_apt` e níveis de evidência (`start`, `entries`, `states`); ciclos indeterminados em `unresolvedCycles`.
- Garantir `taxonomy.category`/`condition` idênticos aos da unidade (o domínio rejeita divergência) e fatos de uma única empresa (o domínio falha fechado).
- Incluir vendas anteriores ao recorte quando houver devolução no recorte (para `returnsOfPriorWindowSales`), movimentos de reserva/proposta/troca/cancelamento/descarte e caixa atribuído por linha quando comprovado.
- Tabela de alias oficial e classificação manual do legado ainda não existe (pendência já registrada na BI-01 §10, item 5).
- Nenhuma migration, RPC ou adaptador Supabase foi criado neste checkpoint.

**Interface (Claude Code)**
- Consumir apenas `src/analytics/index.ts`; exibir `status`, `reason` (com `BI02_UNAVAILABLE_REASON_LABELS`), amostra, exclusões e `sampleFilterEffect`, sem recalcular dinheiro. Dinheiro agregado chega em `bigint` (centavos).
- Exibir `rank`, `isTied` e `tiedGroupKeys`; separar visualmente `partial`, `below_minimum_sample` e `unavailable`; mostrar o grupo `pending_classification` sem esconder descrições originais.
- Ainda não há tela, rota nem item de navegação para a BI-02.

## 6. Verificações executadas neste checkpoint

- `npm run typecheck`: verde.
- `npm run lint`: verde.
- `npx vitest run src/analytics`: 4 arquivos, 87 testes (57 novos da BI-02; os 30 anteriores da BI-01 inalterados).
- `npm test`: 66 arquivos, 1009 testes passando.
- `npm run build`: verde.
- Mutação manual (arredondamento e deduplicação de coorte quebrados) derrubou 3 testes; o código foi restaurado.
- Não foram executados `npm run test:integration` nem E2E: este checkpoint não toca banco nem interface.
