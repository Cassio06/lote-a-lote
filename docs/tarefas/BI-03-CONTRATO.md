# BI-03 · Contrato de desempenho das aquisições

Base `70a213d` (`origin/feat/bi-02-integracao`), branch `feat/bi-03`. Referências: RF-11 §3.11.3, §4.3, CA-09, CA-41, CA-51 e `docs/tarefas/BI-03-PREPARACAO.md` em `origin/docs/equipe-frontend` (`618d75b`). Somente tipos, funções puras e provas sintéticas: sem App, componentes, migrations, escrita ou dados reais.

## 1. Assinatura

```ts
// src/analytics/bi03Domain.ts
buildBi03AcquisitionPerformance(dataset: Bi03Dataset, query?: Bi03Query): Bi03PerformanceReport

// src/analytics/bi03Types.ts — a implementar pelo backend
interface Bi03AnalyticsService {
  queryPerformance(companyId: string, query?: Bi03Query): Promise<AnalyticsResult<Bi03PerformanceReport>>
}
```

Partes exportadas para prova e reuso: `classifyBi03CashEntries`, `evaluateBi03CapitalTimeline`, `buildBi03ChainView`, `buildBi03Projection`, `assessBi03Consideration`, `rankBi03Lots`, `resolveBi03Exclusion`.

`Bi03Query` escolhe quais lotes comparar (competência da aquisição, tipo, ids). Nunca corta fatos: cada lote usa todo o histórico até `businessDate`, no fuso da empresa.

## 2. Reaproveitamento

| Base | Uso |
| --- | --- |
| BI-01 `buildAcquisitionOriginRollups` | Lucro por competência, custo, ROI, alocação por linha (o caixa da BI-01 fica desligado) |
| `OperationalAnalyticsDataset` | Vendas, ajustes NEG-04, recuperações, descartes e caixa FIN-01 |
| NEG-03 | Linhagem por `originAcquisitionId`/`originExchangeId`, volta de troca e custo carregado |
| FIN-01 | Obrigações e baixas de principal, frete e custo direto |

## 3. Decisões aplicadas

**Capital.** Contratado comparável = dinheiro contratado + valor atribuído e com fonte dos itens dados. Item sem valor ou sem fonte torna a cobertura insuficiente (`consideration_value_not_attributed`). Principal pago = baixas das obrigações `acquisition_supplier`; o saldo aparece à parte.

**Recuperação líquida** = recebimentos atribuíveis (venda, volta, recuperação de encargo, sinal de reserva convertida) − devoluções − despesas atribuíveis (taxa e frete de venda, custo direto). Cada `cashEntryId` entra uma vez; duplicata divergente é ignorada e reportada.

**Atribuição de caixa.** Exclusiva (todas as linhas da venda ou reserva são do mesmo lote) ou divisão comprovada que fecha com o lançamento (`provenCashAttributions`). Caso contrário fica em `unattributedCash`, sem rateio; datas, percentuais e saldo de cobertura dos lotes envolvidos ficam `partial`, e eles saem do ranking de prazo.

**Sinais devolvíveis** (reserva aberta, ou encerrada sem decisão) ficam fora da recuperação e impedem o encerramento financeiro.

**Duas coberturas (D-22).** As duas usam a mesma linha do tempo, a recuperação líquida atribuível e o saldo do fim do dia (data efetiva). Só a base muda.

| Campo em `recovery` | Base | Significado |
| --- | --- | --- |
| `paidPrincipal.firstCoveredDate` / `recoveryDays` | Principal em dinheiro pago até a própria data | **Recuperação do desembolso** (§4.3): primeira data com pago positivo e líquido ≥ pago |
| `paidPrincipal.currentlyCovered` / `coverageLostAfterFirst` / `coverageHistory` | Idem | Perda por nova parcela ou saída atribuível, e novos cruzamentos |
| `timeline[].coveredPrincipalPaid` / `remainingToCoverPrincipalPaidCents` | Idem | Evolução por data; `null` sem principal pago |
| `recoveryOverPrincipalPaidPercent` | Principal pago até `businessDate` | Líquido sobre pago |
| `firstCoveredDate` / `recoveryDays` / `currentlyCovered` / `coverageLostAfterFirst` / `coverageHistory` | Capital contratado comparável | **Cobertura do contratado**: referência separada, nunca "recuperação do desembolso" |
| `timeline[].covered` / `remainingToCoverCents`, `progressOverContractedPercent`, `surplusOrShortfallCents` | Capital contratado comparável | Progresso e saldo sobre o contratado |
| `principalRemainingCents` | Obrigações de principal registradas | Saldo a pagar |

A parcela paga entra só na base; não é subtraída da recuperação líquida. Sem principal pago positivo não há data (`no_principal_paid`); pago ainda não coberto usa `principal_paid_not_covered`. Contraprestação sem valor provado deixa a base paga e o percentual `unavailable` (`consideration_value_not_attributed`). A base paga é dinheiro efetivamente desembolsado: frete de entrada e itens dados não entram. Itens dados com valor comprovado entram na referência contratada.

**Estado dos valores.** `cashIncompleteReason` (leitura incompleta ou caixa sem atribuição) e `principalIncompleteReason` (leitura incompleta, contratado sem obrigação que o cubra, ou caixa de principal sem baixa) deixam `partial` as métricas afetadas. Os campos sem estado próprio (pago, líquido, entradas, saídas, booleanos, históricos, linha do tempo) são valores conhecidos e devem ser qualificados por esses dois campos.

Sem cruzamento observado e com lacuna, data e prazo ficam `unavailable` com a causa da lacuna (nunca `not_yet_covered` ou `principal_paid_not_covered`), `currentlyCovered` é `null` e `coverageHistoryStatus` é `partial`. Com cruzamento observado, a data conhecida continua `partial`.

**Leitura incompleta.** Lucro realizado e série mensal aparecem `partial` e o ROI fica `unavailable`, ambos com `missing_period_coverage_evidence`; `realized.incompleteReason` qualifica unidades e receitas. O contratado comparável e a projeção em estoque ficam `partial`, e o resultado projetado fica `unavailable`.

**Compromissos e retenção.** Custo direto sem obrigação, frete `additional` sem obrigação e encargo de venda em aberto entram em `commitments` e impedem o encerramento financeiro. O custo direto sem prova também deixa `partial` o que foi coberto (`expense_payment_unproven`); a ausência de cruzamento continua válida, pois um pagamento não registrado só reduziria a recuperação. Sinal retido com confirmação explícita deixa de ser devolvível e entra na recuperação líquida.

**Encerramento.** Físico: nenhuma unidade ou descendente em estoque. Financeiro: físico e sem obrigação, recebível, sinal ou quitação sem prova. Sem obrigação que cubra o contratado, há `principal_payment_unproven`.

**Resultado e projeção.** Ajuste sem linha ou encargo recuperado em venda de vários lotes deixa o lucro dos lotes `partial`. Lote só com descarte mostra o prejuízo. A projeção (`isRealized: false`) nunca é somada ao realizado.

**Completude.** `readCompleteness` diferente de `complete` impede encerramento e ranking (`dataset_completeness_unproven`).

**Rankings** (lucro realizado, ROI conhecido, prazo de cobertura do contratado na chave `recoveryDays`, prazo de encerramento): só lotes financeiramente encerrados, com evidência compatível com a métrica; os demais aparecem em `excluded` com motivo. Empates dividem a posição; o desempate é o id do lote. Custo pendente sai de lucro e ROI, mas não do prazo, que é uma métrica de caixa. O ranking `recoveryDays` declara `coverageBasis: 'contracted_capital'`: ordena pela cobertura do contratado, com contraprestação provada, e não pela recuperação do principal pago.

## 4. Provas

`src/analytics/bi03Contract.test.ts`: CA-09 (R$ 855,56 e R$ 119,44; caixa R$ 2.250,00 antes da última venda; R$ 975,00 ao fechar), CA-51, CA-41, recebimento tardio, parcelada com perda de cobertura, venda a prazo, custo pendente e zero, kit misto, sinais, contraprestação em itens, descarte, leitura parcial e validações. D-22: datas diferentes para pago e contratado em compra parcelada, perda por nova parcela e por devolução, saída contada uma vez, saldo do fim do dia, principal zero e estados parciais.

## 5. Pendências para backend

1. Leitor com guardas Auth/RLS montando `Bi03Dataset` **sem recorte de período** e declarando `readCompleteness`; os leitores mensais da BI-01 não bastam.
2. Entregar aquisições (tipo, competência, contratado, contraparte), obrigações com baixas, itens com custo carregado e data de saída, trocas com aquisição de origem, reservas com unidades e recebíveis em aberto.
3. A contraprestação em itens não tem hoje campo de valor atribuído nem fonte: precisa de modelagem (migration em tarefa própria). Até lá o leitor deve informar `kind` e itens sem valor, nunca omitir a contraprestação.
4. `provenCashAttributions` e valor estimado de liquidação não têm origem persistida; o leitor começa sem eles (preço anunciado pode entrar como base `listed_price`).
5. `itens`, `reservas` e `recebíveis` são o estado atual: não há reconstrução em data passada, por isso o contrato não oferece data de referência.

## 6. Pendências para UX

- Visão definitiva (rankings) separada da visão em andamento (`inProgressAcquisitionIds`), com `excluded` e o rótulo do motivo (`BI03_EXCLUSION_REASON_LABELS`, `BI03_GAP_REASON_LABELS`).
- Mostrar lucro, ROI, prazo e capital juntos; abrir o detalhe por `detailRef` usando `calculation` e `recovery.timeline`.
- Destacar `partial` como valor conhecido e incompleto; nunca exibir `unavailable` como zero.
- Mostrar `paidPrincipal` como "recuperação do principal pago", junto das obrigações remanescentes.
- Mostrar os campos de base contratada como "cobertura do contratado", inclusive no título do ranking de prazo.

## 7. Decisões do MVP e pendências

- Base paga: dinheiro efetivamente desembolsado. Itens dados com valor comprovado entram na referência contratada.
- Ranking de prazo: somente a referência contratada, com rótulo explícito.
- **D-05:** frete de entrada fica fora do principal e da recuperação (`entryCostsPaidCents` à parte).
- ROI segue a definição da BI-01 (lucro sobre o custo das unidades vendidas).

## 8. Estados parciais

1. Percentuais e saldo de cobertura com caixa sem atribuição ficam `partial`.
2. Com leitura incompleta, datas, percentuais, saldos, lucro realizado, série mensal, contratado e projeção ficam `partial`; ROI e resultado projetado ficam `unavailable`.
3. Saldo de principal menor que o contratado sem obrigação registrada fica `partial`.
4. Sem cruzamento observado sob lacuna, data e prazo devolvem a causa da lacuna.
