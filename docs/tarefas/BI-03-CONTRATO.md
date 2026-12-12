# BI-03 · Contrato de desempenho das aquisições

Base `70a213d` (`origin/feat/bi-02-integracao`), branch `feat/bi-03`. Referências: RF-11 §3.11.3, §4.3, CA-09, CA-41, CA-51 e `docs/tarefas/BI-03-PREPARACAO.md` em `origin/docs/equipe-frontend` (`618d75b`). Tipos, funções puras, leitor somente leitura e adaptador, com provas sintéticas: sem App, componentes, escrita ou dados reais.

## 1. Assinatura

```ts
// src/analytics/bi03Domain.ts
buildBi03AcquisitionPerformance(dataset: Bi03Dataset, query?: Bi03Query): Bi03PerformanceReport

// src/analytics/supabaseBi03AnalyticsService.ts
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

**Recuperação líquida** = recebimentos atribuíveis (venda, volta, recuperação de encargo, sinal de reserva convertida ou retido, a partir da liberação) − devoluções − despesas atribuíveis (taxa e frete de venda, custo direto). Cada `cashEntryId` entra uma vez; duplicata divergente é ignorada e reportada.

**Atribuição de caixa.** Exclusiva (todas as linhas da venda ou reserva são do mesmo lote) ou divisão comprovada que fecha com o lançamento (`provenCashAttributions`). Caso contrário fica em `unattributedCash`, sem rateio; datas, percentuais e saldo de cobertura dos lotes envolvidos ficam `partial`, e eles saem do ranking de prazo.

**Sinais devolvíveis** (reserva aberta, ou encerrada sem decisão) ficam fora da recuperação e impedem o encerramento financeiro.

**Liberação do sinal (D-22).** O sinal convertido ou retido era devolvível até a conversão ou a confirmação da retenção. Na recuperação, cada lançamento da reserva conta na maior data entre a sua data efetiva e a liberação (`releaseDate`: `converted_at` ou `retention_confirmed_at` no fuso da empresa). Recebimentos e devoluções anteriores se compensam no saldo liberado, sem lançamento novo; os posteriores ficam na própria data. `effectiveDate`, papéis e caixa auditável não mudam, e `cashEntries[].releaseDate` registra a prova.

Sem data comprovada (ausente ou posterior à referência), o saldo não entra em `netRecoveryCents`: aparece em `recovery.unreleasedReservationCash`, segue em `calculation.cashEntryIds` e `cashIncompleteReason` vira `reservation_release_unproven`. Cruzamento obtido sem o sinal fica `partial`; sem cruzamento, data e prazo ficam `unavailable` com essa causa. O lote também fica com pendência financeira (ver abaixo).

**Liberação e encerramento.** O encerramento financeiro não precede a liberação: `financial.closedDate` e `closureDays` usam, em cada lançamento da reserva, a maior data entre a efetiva e `releaseDate`, inclusive no caixa compartilhado entre lotes. O encerramento físico e as datas do caixa não mudam. Saldo convertido ou retido sem data comprovada gera a pendência `reservation_release_unproven` (valor `null` quando compartilhado): o financeiro segue aberto, sem `closedDate`, e o lote sai dos rankings como `not_financially_closed`. Sinal integralmente devolvido (saldo zero na reserva) não tem o que liberar: não gera pendência nem lacuna, não adia o encerramento e, sem data, não entra na linha do tempo.

**Duas coberturas (D-22).** As duas usam a mesma linha do tempo, a recuperação líquida atribuível e o saldo do fim do dia (data efetiva; no sinal de reserva, a data liberada). Só a base muda.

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

**Estado dos valores.** `cashIncompleteReason` (leitura incompleta, caixa sem atribuição, sinal sem data de liberação ou custo direto sem prova) e `principalIncompleteReason` (leitura incompleta, contratado sem obrigação que o cubra, ou caixa de principal sem baixa) deixam `partial` as métricas afetadas. Os campos sem estado próprio (pago, líquido, entradas, saídas, booleanos, históricos, linha do tempo) são valores conhecidos e devem ser qualificados por esses dois campos.

Sem cruzamento observado e com lacuna, data e prazo ficam `unavailable` com a causa da lacuna (nunca `not_yet_covered` ou `principal_paid_not_covered`), `currentlyCovered` é `null` e `coverageHistoryStatus` é `partial`. Com cruzamento observado, a data conhecida continua `partial`.

**Leitura incompleta.** Lucro realizado e série mensal aparecem `partial` e o ROI fica `unavailable`, ambos com `missing_period_coverage_evidence`; `realized.incompleteReason` qualifica unidades e receitas. O contratado comparável e a projeção em estoque ficam `partial`, e o resultado projetado fica `unavailable`.

**Compromissos e retenção.** Custo direto sem obrigação, frete `additional` sem obrigação e encargo de venda em aberto entram em `commitments` e impedem o encerramento financeiro. O custo direto sem prova também deixa `partial` o que foi coberto (`expense_payment_unproven`); a ausência de cruzamento continua válida, pois um pagamento não registrado só reduziria a recuperação. Sinal retido com confirmação explícita deixa de ser devolvível e entra na recuperação líquida a partir da data da confirmação.

**Encerramento.** Físico: nenhuma unidade ou descendente em estoque. Financeiro: físico e sem obrigação, recebível, sinal, liberação de sinal ou quitação sem prova. Sem obrigação que cubra o contratado, há `principal_payment_unproven`.

**Resultado e projeção.** Ajuste sem linha ou encargo recuperado em venda de vários lotes deixa o lucro dos lotes `partial`. Lote só com descarte mostra o prejuízo. A projeção (`isRealized: false`) nunca é somada ao realizado.

**Completude.** `readCompleteness` diferente de `complete` impede encerramento e ranking (`dataset_completeness_unproven`).

**Rankings** (lucro realizado, ROI conhecido, prazo de cobertura do contratado na chave `recoveryDays`, prazo de encerramento): só lotes financeiramente encerrados, com evidência compatível com a métrica; os demais aparecem em `excluded` com motivo. Empates dividem a posição; o desempate é o id do lote. Custo pendente sai de lucro e ROI, mas não do prazo, que é uma métrica de caixa. O ranking `recoveryDays` declara `coverageBasis: 'contracted_capital'`: ordena pela cobertura do contratado, com contraprestação provada, e não pela recuperação do principal pago.

## 4. Provas

`src/analytics/bi03Contract.test.ts`: CA-09 (R$ 855,56 e R$ 119,44; caixa R$ 2.250,00 antes da última venda; R$ 975,00 ao fechar), CA-51, CA-41, recebimento tardio, parcelada com perda de cobertura, venda a prazo, custo pendente e zero, kit misto, sinais, contraprestação em itens, descarte, leitura parcial e validações. D-22: datas diferentes para pago e contratado em compra parcelada, perda por nova parcela e por devolução, saída contada uma vez, saldo do fim do dia, principal zero e estados parciais. Liberação do sinal: retenção com devolução anterior, conversão sem duplicação, efeito posterior, data ausente ou futura, encerramento na liberação posterior à venda, pendência sem data, sinal devolvido por inteiro e reserva compartilhada entre lotes.

`tests/integration/supabase-bi03-performance.test.ts` repete CA-09/41/51, parcelamento, kit misto, custo ausente e zero, compromissos, retenção e conversão com liberação posterior ao sinal, descarte, isolamento, truncamento e caixa ausente sobre os comandos reais em Supabase efêmero.

## 5. Leitor e adaptador

`public.query_bi03_acquisition_dataset(p_company_id, p_max_rows)` (migration `20261212060000`) é `STABLE`, `SECURITY INVOKER`, exige vínculo ativo e devolve todas as coleções no mesmo snapshot, sem recorte por competência. O adaptador `createSupabaseBi03AnalyticsService` monta o `Bi03Dataset` e aplica o domínio.

- **Limite.** `p_max_rows` por coleção (padrão 5000, máximo 20000). Venda, troca e reserva vêm com todas as unidades. Coleção cortada é listada e rebaixa a leitura.
- **Provas.** `read_gaps` declara baixa, recebimento, devolução, encargo, recuperação, sinal ou volta sem lançamento de caixa correspondente, saldo de obrigação divergente e unidade baixada sem fato de saída. Qualquer lacuna torna a leitura `partial` para a empresa inteira.
- **Recebível.** Mesma conta da consulta de vendas: cobrado menos cancelado, sinal aproveitado e recebido.
- **Valor estimado.** Só o preço anunciado, para o que está em estoque (`listed_price`).
- **Contraprestação em itens.** O esquema não a registra: o leitor não a emite nem deriva. Toda aquisição chega como dinheiro; sem valor contratado, a base fica indisponível. Registrar valor de itens depende de modelagem em tarefa própria.
- **Atribuição comprovada.** `provenCashAttributions` não tem origem persistida; caixa compartilhado fica sem atribuição.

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
5. Sinal convertido ou retido sem data de liberação fica fora da recuperação , qualifica o lote e mantém o financeiro pendente (`reservation_release_unproven`).
