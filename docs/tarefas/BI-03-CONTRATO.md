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

**Atribuição de caixa.** Exclusiva (todas as linhas da venda ou reserva são do mesmo lote) ou divisão comprovada que fecha com o lançamento (`provenCashAttributions`). Caso contrário fica em `unattributedCash`, sem rateio; a data de recuperação dos lotes envolvidos fica `partial` e fora do ranking de prazo.

**Sinais devolvíveis** (reserva aberta, ou encerrada sem decisão) ficam fora da recuperação e impedem o encerramento financeiro.

**Cobertura do contratado.** `firstCoveredDate` é a primeira data efetiva em que a recuperação líquida alcança o contratado. `coverageHistory` registra perda posterior; lote que perdeu a cobertura sai do ranking de prazo. O percentual sobre o principal pago só existe com pagamento positivo.

**Encerramento.** Físico: nenhuma unidade ou descendente em estoque. Financeiro: físico e sem obrigação, recebível, sinal ou quitação sem prova. Sem obrigação que cubra o contratado, há `principal_payment_unproven`.

**Resultado e projeção.** Ajuste sem linha ou encargo recuperado em venda de vários lotes deixa o lucro dos lotes `partial`. Lote só com descarte mostra o prejuízo. A projeção (`isRealized: false`) nunca é somada ao realizado.

**Completude.** `readCompleteness` diferente de `complete` impede encerramento e ranking (`dataset_completeness_unproven`).

**Rankings** (lucro realizado, ROI conhecido, prazo de recuperação, prazo de encerramento): só lotes financeiramente encerrados, com evidência compatível com a métrica; os demais aparecem em `excluded` com motivo. Empates dividem a posição; o desempate é o id do lote. Custo pendente sai de lucro e ROI, mas não do prazo, que é uma métrica de caixa.

## 4. Provas

`src/analytics/bi03Contract.test.ts`: CA-09 (R$ 855,56 e R$ 119,44; caixa R$ 2.250,00 antes da última venda; R$ 975,00 ao fechar), CA-51, CA-41, recebimento tardio, parcelada com perda de cobertura, venda a prazo, custo pendente e zero, kit misto, sinais, contraprestação em itens, descarte, leitura parcial e validações.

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
- Mostrar recuperação sobre o principal pago junto das obrigações remanescentes.

## 7. Para decisão de Cássio

- **D-22:** confirmar a data de recuperação sobre o contratado. O §4.3 do Documento Mestre fala em custo efetivamente desembolsado; este contrato segue a preparação da BI-03 (contratado) e expõe também o percentual sobre o principal pago.
- **D-05:** frete de entrada fica fora do principal e da recuperação (`entryCostsPaidCents` à parte).
- ROI segue a definição da BI-01 (lucro sobre o custo das unidades vendidas).
