# LOT-01 · Quanto o lote já recuperou, na tela de Aquisições

Contrato para o worker. Antes de alterar qualquer código, salve este texto como `docs/tarefas/LOT-01-RECUPERACAO-NAS-AQUISICOES.md` e faça um commit só com ele.

## Por que

Cássio quer ver na tela **Aquisições** quanto cada compra já recuperou. Hoje esse dado aparece só no Início, no cartão "Lotes ativos" (até 4 lotes), e em Análises → detalhe do lote. O motivo é praticidade: é em Aquisições que ele procura a compra. Siga D-28, "Lucro após o lote pago".

## Escopo (só frontend, sem migration e sem RPC nova)

1. **Lista de Aquisições** (`src/components/acquisitions/AcquisitionsSection.tsx`): cada compra do tipo lote ganha uma linha curta com:
   - `Recuperado R$ X de R$ Y (Z%)` e uma barra fina, no mesmo estilo de `HomeActiveLots` em `src/components/dashboard/HomePanels.tsx`;
   - a situação: `Lote pago`, `Faltam R$ X para começar a dar lucro` ou, se o lote encerrou abaixo da meta, `Encerrou com prejuízo de R$ X`.
   - Quando a meta não tem prova, escreva o motivo em texto simples. Use os textos de `LotProfitGap` que já existem em `LotDetail.tsx` e extraia-os para um módulo compartilhado; não duplique.
2. **Detalhe da compra** (`AcquisitionDetailView.tsx`): um bloco "Lucro do lote" com meta, recuperado, falta recuperar, lucro do lote, data em que se pagou e lacunas. Reaproveite a apresentação de `LotDetail.tsx`, extraindo um componente compartilhado em vez de copiar.
3. **Fonte dos números:** `buildLotProfit` em `src/analytics/lotProfit.ts`, alimentado pelo dataset BI-03 que o serviço `Bi03AnalyticsService` já lê (veja como `App.tsx` e `AnalyticsScreen` carregam). Use uma única leitura para a tela inteira, nunca uma por compra. A leitura não pode atrasar a lista:
   - mostre a lista primeiro e preencha a recuperação depois;
   - enquanto carrega, use `Calculando…` discreto;
   - se a leitura falhar, mostre `Recuperação indisponível agora` sem quebrar a tela.
4. **Peças da abertura** (sem aquisição) ficam fora, porque não aparecem nessa lista.

## Limites

- Não mude as contas de `lotProfit.ts`, BI-03, BI-04 nem o Início, a não ser para extrair textos e componentes compartilhados sem mudar o comportamento.
- Tema escuro D-26, legível em 320 px sem rolagem horizontal, alvos de toque com no mínimo 44 px e números com `tabular-nums`.
- Dinheiro em centavos (bigint/number já usados), formatado com o formatador existente.
- Dados sintéticos apenas.

## Critério de pronto

- Testes unitários da linha da lista para: lote pago, falta recuperar, encerrado com prejuízo, meta sem prova, carregando e erro.
- Teste do bloco no detalhe.
- Teste provando que a tela faz uma só leitura do BI-03 com várias compras.
- Testes atuais de `acquisitionPerformance`, `HomePanels` e aquisições continuam verdes.
- `npx tsc --noEmit`, `npx eslint .` e `npx vitest run` verdes. Use `VITEST_MAX_WORKERS=4`. Se só os timeouts de carga conhecidos (ExchangesSection, OpeningConfirmation) falharem, rode esses arquivos isolados e relate.
- Faça a conferência visual em 320, 768 e 1280 px com a fixture.
- Commit na própria branch, sem push. Relate em até 10 linhas: arquivos, testes, limitações e SHA.
