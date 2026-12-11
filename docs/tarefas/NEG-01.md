# NEG-01 · Reservas, sinais e liberação do estoque

Base aprovada em `5bb28f5356c89a5dfc3f0787b2a734283bdb8ddf`, de `origin/feat/fin-01`. Escopo em RF-04, CA-05 e CA-07 do [documento mestre](../../DOCUMENTO_MESTRE.md), na [decisão de trabalho D-06](../DECISOES.md#decisão-de-trabalho-para-neg-01--11122026) e no [contrato de integração](NEG-01-CONTRATO.md).

## Entrega

- Reservar uma ou várias unidades disponíveis da mesma empresa, com preço combinado, validade informada e cliente opcional. Atualizar a situação física em uma transação e preservar origem, custo e eventos. Unidades reservadas continuam no estoque físico e saem do total disponível. Uma falha em qualquer unidade impede a reserva inteira.
- Receber sinal e complementos com valor, data efetiva e meio opcional. Uma previsão registra vencimento e progresso, sem movimentar caixa ou gerar uma venda. Vincular recebimento a uma parcela prevista somente quando explicitamente selecionada. Exibir parcelas vencidas e competências reais. Preservar valores em centavos.
- Permitir cancelar ou encerrar uma reserva vencida sem sinal pendente. Com sinal, registrar devoluções reais, integralmente ou em partes, ligadas ao recebimento. Após registrar devoluções, confirmar explicitamente eventual saldo retido e seu motivo. Manter a liberação bloqueada enquanto falta tratar o sinal. Retenção mantém a entrada já registrada e fica identificada no histórico.
- Preparar identidade e trilha de recebimentos para a conversão na NEG-02. O fluxo atual não conclui vendas. Caixa continua em um registro central, com vendas, lucro, transferência entre contas e múltiplas contas para tarefas próprias.

## Aceite

1. Reservar por R$ 1.500 e registrar sinal de R$ 500 gera entrada efetiva de R$ 500 na data recebida e saldo da reserva de R$ 1.000. Vencimentos futuros não alteram o caixa. Estoque disponível cai por unidade reservada. Estoque físico e custo permanecem íntegros.
2. Cancelar sem sinal libera unidades e conserva histórico. Com R$ 500 de sinal, devolver R$ 200 e depois R$ 300 gera duas saídas reais, cada qual vinculada ao recebimento, e caixa líquido zero após a devolução. Encerrar libera as unidades. Testar saldo remanescente retido com confirmação e motivo, sem novo movimento de caixa. Reservas expiradas sem tratamento aparecem como pendentes. Validar limite no dia do vencimento no fuso da empresa.
3. Validar duas reservas concorrentes para a mesma unidade, falha em uma linha do kit, pagamentos/devoluções concorrentes, reenvio idêntico e recuperação após perda de resposta e recarga. Uma tentativa sem armazenamento de referência recuperável recebe aviso e fica sem enviar. Sem caixa duplicado, efeitos parciais ou perda de histórico.
4. Validar isolamento, vínculo revogado, privilégio das RPCs e upgrade com dados anteriores preservados. Confirmar que nenhuma reserva é presumida para uma unidade legada marcada como reservada sem origem conhecida. Conferir os totais do Financeiro e os formatos exatos da FIN-01.
5. Testar pelo App no navegador com Supabase efêmero e dados sintéticos. Exercitar seleção de várias unidades, data, revisão, sinal, complemento, vencimento, devolução e detalhe, com tema, teclado e viewport de 320 px. Identificar o que foi emulado. Entregar SHA integrado e CI, incluindo limitações e testes das duas contribuições.
