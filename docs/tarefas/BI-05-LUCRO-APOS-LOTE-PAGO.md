# BI-05 · Lucro só depois do lote pago (D-28)

**Base:** `docs/lucro-livre-desenho`. **Branch:** `feat/bi05-lucro-apos-lote-pago`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Desenho:** [regras, exemplos e fora do escopo](../superpowers/specs/2026-12-17-lucro-apos-lote-pago-design.md). Leia inteiro antes de começar.

**Meta:** "Lucro do mês" e "Lucro por mês", no Início, só contam um lote depois que o recebido cobrir o valor dele.

**Arquitetura:** módulo puro `src/analytics/lotProfit.ts`, calculado sobre o mesmo `Bi03Dataset` e a mesma classificação de caixa do BI-03. O relatório do BI-03 carrega o resultado, sem leitura nova. O Início combina esse resultado com a parte da planilha que já vem do consolidado mensal.

## Limites

- Só leitura: nenhuma migration, RPC, tabela ou gravação. Se algo exigir isso, pare e relate.
- Centavos em `bigint`. Nenhum `number` para dinheiro além dos tipos já usados na entrada.
- Nenhum teste existente de valor do BI-01, BI-02, BI-03, recorde, ranking ou fechamento pode mudar de resultado. Testes de rótulo e do Início mudam só onde este contrato muda a tela.
- Não altere a atribuição de caixa do BI-03. A divisão de venda mista vale só para `lotProfit`.
- Dados sintéticos. Sem push. Commits em português, um por tarefa.

## Tarefa 1 · Cálculo

**Arquivos:** criar `src/analytics/lotProfit.ts` e `src/analytics/lotProfit.test.ts`; exportar em `src/analytics/index.ts`.

**Produz:**

```ts
export type LotProfitGap =
  | 'contracted_amount_missing' | 'opening_cost_unknown' | 'opening_exchange_unresolved'
  | 'cash_attribution_incomplete' | 'expense_payment_unproven'
  | 'reservation_release_unproven' | 'dataset_completeness_unproven'

export interface LotProfitEntry {
  /** `acquisition`: aquisição. `opening_item`: peça da abertura, sem lote. */
  readonly kind: 'acquisition' | 'opening_item'
  readonly id: string
  readonly title: string
  /** `null` quando a meta não é conhecida: fica fora dos meses. */
  readonly goalCents: bigint | null
  readonly recoveredCents: bigint
  readonly remainingCents: bigint | null
  /** Nunca negativo com o lote aberto; negativo no prejuízo confirmado de lote encerrado. */
  readonly profitCents: bigint | null
  /** Primeiro dia em que o recuperado cobriu a meta; `null` se hoje não cobre. */
  readonly paidSince: string | null
  /** Maior data entre saídas e movimentos de recuperação; `null` com o lote aberto. */
  readonly closedOn: string | null
  /** Meta − recuperado, só com o lote encerrado e abaixo da meta. */
  readonly closedLossCents: bigint | null
  /** `false` quando há lacuna: o prejuízo aparece, mas não desconta do mês. */
  readonly closedLossDeducted: boolean
  readonly gaps: readonly LotProfitGap[]
}

export interface LotProfitMonth {
  readonly competenceKey: CompetenceMonthKey
  readonly profitCents: bigint
  readonly partial: boolean
}

export interface LotProfitReport {
  readonly companyId: string
  readonly businessDate: string
  readonly entries: readonly LotProfitEntry[]
  /** Do primeiro mês com movimento de recuperação até o mês atual, sem buracos. */
  readonly months: readonly LotProfitMonth[]
  readonly excludedCount: number
}

export function buildLotProfit(dataset: Bi03Dataset, asOfDate: string): LotProfitReport
```

**Decisões de cálculo:**

- **Caixa:** parta de `classifyBi03CashEntries`. Entram os papéis `recovery_inflow`, `recovery_outflow` e `attributable_expense`. Sinal convertido ou retido conta na data de liberação, como no BI-03. Reaproveite a regra por função extraída, sem copiá-la.
- **Meta da aquisição:** contratado comparável do BI-03 mais obrigações `acquisition_freight` não canceladas, pelo valor original, mais `commitments` do tipo `freight_payment_unproven` da aquisição.
- **Venda mista:** divida cada lançamento da venda pelo `chargedAmountCents` das unidades. Na devolução (`sale_refund`), use os `revenueAdjustmentCents` das linhas de ajuste da venda; sem linhas, use o preço cobrado. Sobra de centavo vai para a maior parte fracionária e, no empate, para o menor `saleLineId`. Peso total zero gera `cash_attribution_incomplete`.
- **Reserva mista:** depois de convertida, use os pesos das unidades da venda quando todas as peças da reserva aparecerem em vendas. Senão, `cash_attribution_incomplete` nos lotes candidatos.
- **Peça da abertura:** unidade com `originAcquisitionId` nulo. Meta = `allocatedCostCents` da primeira venda da peça. Reparo pago (`direct_item_cost`) reduz o recuperado e não entra na meta. Só aparece quando houver venda ou descarte. Custo nulo gera `opening_cost_unknown`. Peça da abertura entregue ou recebida em troca gera `opening_exchange_unresolved`, com meta nula.
- **Parcial:** mês é parcial quando algum lote com meta conhecida tiver lacuna e movimento até o fim daquele mês. Lote com meta nula conta em `excludedCount` e torna parcial os meses a partir do primeiro movimento dele.
- **Encerrado:** todas as unidades do lote com saída datada e nenhum recebível aberto da venda de suas peças. `closedOn` é a maior data entre as saídas e os movimentos de recuperação. Saída sem data mantém o lote aberto.
- **Resultado do lote em uma data:** a partir de `closedOn`, sem lacunas, é `recuperado − meta`, com sinal. Antes, ou com lacuna, é `max(0, recuperado − meta)`. O mês é a diferença entre o fim dele e o fim do anterior.
- **Peça da abertura descartada sem venda:** meta = `carriedCostCents`, recuperado zero e reparo ignorado, porque já está nesse custo. O prejuízo entra no mês do descarte.

**Testes (valores em centavos):**

- [ ] `R$ 3.000 pago em três meses e devolvido no quarto`: `months` = `0n, 20000n, 70000n, -90000n`.
- [ ] `lote de R$ 970 com uma peça de R$ 340`: `profitCents 0n`, `remainingCents 63000n`, `paidSince null`, mês `0n`.
- [ ] Recebido igual à meta: lucro `0n`, `remainingCents 0n`, `paidSince` preenchido.
- [ ] Venda a prazo sem recebimento não muda nada; ao receber, conta no mês do recebimento.
- [ ] Parcela da compra em aberto não reduz a meta.
- [ ] Frete de R$ 100 à parte: meta `310000n`. Frete cancelado não entra.
- [ ] Taxa, frete de venda e reparo reduzem o recuperado.
- [ ] Troca com volta: volta e revenda da peça recebida ficam no lote de origem.
- [ ] Venda mista de R$ 100,01 com pesos iguais: `5001n` e `5000n`, e o BI-03 continua sem atribuir.
- [ ] Devolução de só uma peça da venda mista sai do lote certo.
- [ ] Sinal devolvível não conta; convertido conta na liberação.
- [ ] Peça da abertura com custo, sem custo e em troca.
- [ ] Lote de R$ 1.000 que recebe R$ 500 e R$ 300, com a última saída no mês 2: meses `0n, -20000n`, `closedLossCents 20000n`, `closedLossDeducted true`. Com mais R$ 50 no mês 3: `0n, 0n, -15000n`.
- [ ] Mesmo lote com recebível aberto: aberto, `closedLossCents null`, meses `0n, 0n`.
- [ ] Mesmo lote com lacuna: `closedLossCents` preenchido, `closedLossDeducted false`, mês `0n` e parcial.
- [ ] Peça devolvida que volta ao estoque reabre o lote e desfaz o prejuízo.
- [ ] Peça da abertura de custo R$ 80, com R$ 20 de reparo já no custo carregado, descartada: mês negativo só pelo custo carregado.
- [ ] Contratado nulo: fora da conta, `excludedCount 1`, mês parcial.
- [ ] Mês sem movimento entre dois meses aparece com `0n`.
- [ ] Lançamento com data futura não entra.
- [ ] Ordem de entrada dos dados embaralhada produz o mesmo relatório.

Escreva os testes primeiro, veja falhar, implemente e rode `npx vitest run src/analytics/lotProfit.test.ts`. Commit.

## Tarefa 2 · Relatório e mês do Início

**Arquivos:** `src/analytics/bi03Types.ts`, `bi03Domain.ts`, `bi04Types.ts`, `bi04Domain.ts`, `bi04MonthlyProfit.ts` e seus testes.

**Produz:**

- `Bi03PerformanceReport.lotProfit: LotProfitReport`, calculado sobre o conjunto inteiro, sem obedecer ao recorte de `Bi03Query`.
- `Bi04Bi03PanelSection.lotProfit: LotProfitReport | null`, nulo quando o BI-03 estiver indisponível.
- `Bi04InProgressLotHighlight.lotProfit: LotProfitEntry | null`.
- Em `bi04MonthlyProfit.ts`:

```ts
export interface HomeProfitMonth {
  readonly competenceKey: CompetenceMonthKey
  /** `history`: só planilha. `mixed`: mês do corte. `lots`: só a regra nova. */
  readonly source: 'history' | 'mixed' | 'lots'
  readonly kind: Bi04MonthlyProfitKind
  readonly inProgress: boolean
  readonly profit: MetricValue<bigint>
  readonly notes: readonly string[]
}
export function buildHomeProfit(
  monthly: Bi04MonthlyProfitReport | null,
  lots: LotProfitReport | null,
): readonly HomeProfitMonth[] | null
```

- Mês da planilha: `evaluation.history.profit`, com a mesma regra de custo ausente de hoje. Mês do corte: planilha mais `lots.months`. Depois: só `lots.months`.
- Mês `blocked` continua bloqueado e sem valor.
- Mês com recebimento de lote e sem venda nova aparece como `recorded`.
- `lots` nulo devolve `null`: a tela mostra "Indisponível" e **nunca** volta ao valor por peça com o nome de lucro.
- `monthly` nulo (sem abertura confirmada) usa só `lots`.

**Testes:** planilha, corte e operação na mesma série; mês bloqueado; custo ausente na planilha; mês só com recebimento; `lots` nulo; `monthly` nulo; relatório filtrado por aquisição mantém o mesmo `lotProfit`. Rode os testes de `src/analytics`. Commit.

## Tarefa 3 · Telas

**Arquivos:** `src/components/dashboard/` (`HomePanels.tsx`, `MonthlyProfitCard.tsx`, `DashboardSection.tsx`, `homeModel.ts`, `ResultPanel.tsx`, `dashboardFixtures.ts`), `src/components/analytics/` (`acquisition-performance/LotDetail.tsx`, `InProgressView.tsx`, `MonthLedger.tsx`, `MonthlyChart.tsx`, `MonthEvidencePanel.tsx`, `PeriodClosingFlow.tsx`, `PeriodClosingHistory.tsx`) e testes afetados. Use as skills `lote-a-lote-design-system`, `frontend-integration` e `responsive-design`.

- **Cartão "Lucro do mês":** valor de `buildHomeProfit` no mês em foco. Nota: `Só conta lotes já pagos`. Não obedece aos filtros de categoria e origem; com filtro ativo, use a nota padrão de "Não usa os filtros de". Margem e retorno sobre o custo saem dessa faixa. Receita e caixa ficam.
- **Frase do topo (`homeSummary`):** compara os valores novos, com as mesmas proteções de mês parcial.
- **"Lucro por mês":** gráfico, tabela e total com colunas Mês e Lucro; Vendido e Custo saem. Texto: `Um lote só entra no lucro depois que o valor dele voltar. Meses da planilha mantêm o lucro registrado nela.` A mensagem de erro não pode indicar outro gráfico como se fosse o mesmo lucro.
- **Aviso no cartão,** quando houver: `N lotes ou peças fora da conta por falta de valor`, com link para as aquisições, e `Lote X encerrou com prejuízo de R$ Y, descontado do lucro de <mês>.` Com `closedLossDeducted` falso: `Lote X pode ter encerrado com prejuízo de R$ Y. Faltam dados para confirmar, e o valor não foi descontado.`
- **Lotes ativos:** recuperado com percentual sobre a meta, `Faltam R$ X para começar a dar lucro` ou `Lote pago`, e "Lucro do lote". Mantenha pago e saldo a pagar.
- **Detalhe do lote:** bloco "Lucro do lote" antes de "Capital e caixa", com meta, recuperado, falta, lucro, data em que se pagou, prejuízo no encerramento e lacunas em texto simples.
- **Nome antigo:** nas telas listadas, "Lucro por mês de referência", "Lucro realizado" e "Lucro do período", quando forem o resultado por peça, passam a "Resultado das peças vendidas". Rankings por produto ficam como estão. O valor não muda.
- Vazio, carregando, erro, parcial e sessão expirada continuam tratados. Sem rolagem lateral a 320 px. Nome acessível em gráfico e barra.

**Testes:** caso do lote de R$ 970 no Início e no lote; lote pago; mês negativo; parcial; excluídos; prejuízo descontado e prejuízo não confirmado; BI-03 indisponível mostra "Indisponível" e não o valor por peça; filtro ativo. Commit.

## Tarefa 4 · Fechamento

- [ ] Ajuste os E2E em `scripts/` e `tests/` que leem os rótulos ou valores alterados. Liste quais mudou e por quê.
- [ ] `npx tsc -b`, `npx eslint .`, `npx vitest run src` e `npm run build`, todos verdes.
- [ ] Registre em `CHANGELOG.md`. Commit.

## Foco da revisão

1. Reparo da peça da abertura contado duas vezes, na meta e no recuperado.
2. Venda mista com devolução parcial tirada do lote errado.
3. Dezembro de 2026, mês do corte, somando planilha e app sem repetir venda.
4. Lote fora do recorte ou já encerrado sumindo do total do mês.
5. Tela voltando ao valor por peça quando o BI-03 falha.
6. Prejuízo descontado em lote que ainda tem peça, valor a receber ou dado incompleto.

## Resposta do executor

Até 10 linhas: arquivos, testes com resultado, limitações, dúvidas de regra e SHA.

## Ajustes da revisão

- No corte, havendo vendas vinculadas e lucro dos lotes diferente de zero, o mês fica parcial e avisa sobre possível repetição. O total avisa sempre que houver vínculos, mesmo se o dinheiro voltar em outro mês. A leitura não discrimina o valor dos pares.
- Taxa ou frete de venda em aberto (`sale_charge_open`) marca `expense_payment_unproven` em todos os lotes e peças da abertura envolvidos. O lucro fica parcial e não se desconta prejuízo de encerramento sem confirmação.
- O topo usa o mês em foco do painel mesmo quando só há recebimento. Mostra o mesmo valor da barra sem importar receita nem fechamento de outro mês.
