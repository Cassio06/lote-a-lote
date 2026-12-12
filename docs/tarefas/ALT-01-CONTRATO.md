# ALT-01 · Contrato de alertas internos e capital parado

Primeiro checkpoint compilável, em `feat/alt-01` sobre `a79c20e`. Cobre tipos, funções puras e matriz de testes sintéticos em `src/alerts/`. Não altera App, migrations nem interface. Referências: RF-09, CA-13, CA-14, D-08 e os contratos EST-02 e NEG-04. A trilha é independente dos rankings da BI-02.

## Decisões da primeira versão

| Tema | Regra |
| --- | --- |
| Faixas padrão | Saudável 0–15, atenção 16–30, parado 31–45, crítico a partir de 46 dias. Os limites são crescentes e configuráveis por categoria (`CategoryAgingPolicy`). Categoria sem política usa o padrão. |
| Idade | Dias de calendário do ciclo vigente (NEG-04), da entrada válida do ciclo até hoje no fuso da empresa. Em unidade que saiu, até a saída. Fuso ausente ou inválido cai em `America/Sao_Paulo`. |
| Sem data confiável | Entrada ausente, malformada, impossível ou futura, e saída futura, anterior à entrada ou ausente, sinalizam idade indisponível com o motivo. Não geram faixa nem aviso. A peça continua no estoque físico e em `report.unavailableAge`. |
| Custo | `costState` da EST-02. Custo zero declarado é valor conhecido. Custo pendente ou desconhecido conta a peça, não entra na soma e rebaixa a cobertura monetária. Estado contraditório (declarado sem valor, ou pendente com valor) é rejeitado em vez de gerar número fictício. |
| Capital | Custo e preço anunciado são totais separados, cada um com cobertura própria (`complete`, `partial`, `unavailable`, `empty`), em `bigint`. O total completo só existe com cobertura completa. Do contrário, expõe o subtotal conhecido. |
| Reservada e em manutenção | Continuam no estoque físico e na idade. Por padrão, suspendem novos avisos acionáveis, e os avisos já abertos ficam ocultos da lista acionável, com histórico intacto. A política da categoria pode habilitar cada estado. Ao voltar ao disponível, a faixa atual é reavaliada. |
| Deduplicação | Chave durável `(empresa, unidade, ciclo, faixa)`, formato `empresa:unidade:c<ciclo>:faixa`. Aviso lido, adiado ou resolvido permanece como histórico e não é recriado na mesma faixa e ciclo. |
| Escalada | Ao entrar em faixa mais grave no mesmo ciclo, o aviso aberto da faixa inferior é encerrado como `superseded_by_higher_band` e o novo é criado. |
| Ausência longa | A verificação cria apenas o aviso da faixa atual. As faixas puladas ficam em `skippedLowerBands`, sem sequência retroativa. |
| Resolução | Venda, saída em troca e descarte resolvem os avisos ativos, inclusive lidos e adiados, e guardam o motivo. Resolução manual aceita observação de até 240 caracteres. Ciclo novo encerra os avisos do anterior e recomeça a avaliação. |
| Gatilho | Verificação ao abrir o app e sob demanda (`StockAlertsService.evaluateOnAppOpen`). Push e rotina em segundo plano ficam fora do checkpoint. |

## Superfície do contrato

- `types.ts`: faixas, políticas, `StockAlertRecord`, `StockAgingAlertCandidate`, relatório, resultado da avaliação e a interface planejada `StockAlertsService`.
- `domain.ts`: `classifyAgingBand`, `evaluateCycleAge`, `resolveCategoryAgingPolicy`, `evaluateStockAgingAlerts`, `aggregateMonetaryCoverage`, `markStockAlertRead`, `snoozeStockAlert`, `resolveStockAlertManually` e `alertCandidateFromInventoryListItem`, que converte a linha da EST-02/NEG-04.
- `evaluateStockAgingAlerts` é pura: recebe candidatos, alertas existentes e políticas, e devolve o estado final, o que mudou e o relatório. A persistência e a unicidade durável pertencem ao backend futuro.

## Matriz de testes

`src/alerts/domain.test.ts`, 55 casos sintéticos: fronteiras 15/16, 30/31 e 45/46, limites por categoria, datas inválidas e futuras, fuso, troca de ciclo, verificação repetida, ausência longa, escalada, leitura, adiamento e reabertura, resolução por venda, troca e descarte, reserva e manutenção (padrão e política), retorno ao disponível, custo nulo contra zero, preço anunciado e capital separados, e a conversão da EST-02/NEG-04.

## Pontos para revisão e backend

1. Aviso aberto de unidade reservada ou em manutenção sai da lista acionável enquanto durar o estado. A redação de D-08 fala só em novos avisos. Confirme se ele deve continuar visível.
2. Alerta de unidade ausente do lote avaliado permanece como está. O backend deve avaliar o estoque completo da empresa.
3. Aviso resolvido numa faixa não volta mesmo que a política da categoria mude e a unidade retorne a essa faixa no mesmo ciclo.
4. O backend precisa de índice único em `(company_id, item_id, cycle_number, band)`, motivos de resolução e RLS por empresa. Nada disso foi criado.
5. Dado corrompido (custo contraditório, empresa divergente, ciclo inválido) lança `StockAlertValidationError`. O serviço decide se isola a unidade ou interrompe a verificação.
