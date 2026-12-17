# Lucro só depois do lote pago

**Situação:** aprovado por Cássio em 17/12/2026 (D-28). Contrato de implementação: [BI-05](../../tarefas/BI-05-LUCRO-APOS-LOTE-PAGO.md).

## Por que

Cássio retira parte do lucro, mas só depois que o lote se paga. Hoje o "Lucro do mês" conta o ganho de cada peça na data da venda, mesmo com o resto do lote ainda por recuperar. O número do mês precisa dizer quanto já sobrou de verdade.

## Objetivos

- "Lucro do mês" e "Lucro por mês", no Início, só contam um lote depois que ele estiver pago.
- Cada lote mostra quanto já voltou, quanto falta e o lucro do lote.
- Vale para os lotes já cadastrados, sem recadastrar nada.

## Fora do escopo

- **Divisão entre Cássio e a empresa e registro de retiradas.** Cássio decidiu em 17/12/2026 fazer isso por conta própria.
- Meses fechados, recorde e rankings (D-19, D-24). Continuam no resultado por peça.
- Medidas de recuperação do BI-03 (D-22) e divisão do custo por pesos (D-04).
- Exportação do painel, que continua com o resultado por peça.

## O que não pode acontecer

- Dois números chamados "lucro" no Início com contas diferentes.
- Dado incompleto aparecer como zero ou como valor completo.
- Um lote terminar no prejuízo sem isso aparecer.

## Regras

1. **Meta** = valor contratado do lote, mesmo com parcelas a pagar, mais o frete de entrada cobrado à parte.
2. **Recuperado** = dinheiro recebido das vendas e trocas do lote, menos devoluções, taxas, fretes de venda e reparos. Venda a prazo conta quando o cliente paga. Sinal devolvível não conta.
3. **Lucro do lote** = recuperado − meta. Enquanto o lote está aberto, nunca fica abaixo de zero. Encerrado, pode ser negativo (regra 11).
4. **Lucro do mês** = soma, em todos os lotes, do lucro do lote no fim do mês menos o do fim do mês anterior. Uma devolução pode deixá-lo negativo.
5. Peça recebida em troca continua no lote de origem.
6. O cálculo usa todas as compras, vendas e recebimentos que já estão no app, desde o primeiro.
7. **Venda com peças de lotes diferentes:** o dinheiro é dividido pelo preço cobrado de cada peça, fechando os centavos.
8. **Peça da abertura, sem lote:** funciona como um lote próprio e a meta é o custo dela. Com custo desconhecido, fica fora da conta e a tela avisa.
9. Contas antigas da abertura, recebidas ou perdidas, não entram.
10. Lote sem valor contratado fica fora da conta, com o motivo. Lote com dado incompleto entra com o valor conhecido e o mês aparece como parcial.
11. **Lote encerrado no prejuízo:** quando todas as peças saíram e não há mais nada a receber, o que faltou para a meta é descontado do lucro do mês em que o lote encerrou (decisão de Cássio em 17/12/2026). A tela mostra o lote e o valor. Se o lote tiver dado incompleto, o app avisa e não desconta, porque o prejuízo pode não ser real.
12. Meses passados são recalculados quando um lançamento antigo muda.
13. Meses da planilha não têm lote e mantêm o lucro registrado nela. No mês do corte, o valor é a planilha mais a regra nova sobre as vendas do app.

## Exemplos que viram teste

**Lote de R$ 3.000, vendas recebidas em meses seguidos**

| Mês | Recebido | Acumulado | Lucro do lote | Lucro do mês |
|---|---|---|---|---|
| 1 | R$ 1.900 | R$ 1.900 | R$ 0 | R$ 0 |
| 2 | R$ 1.300 | R$ 3.200 | R$ 200 | R$ 200 |
| 3 | R$ 700 | R$ 3.900 | R$ 900 | R$ 700 |
| 4 | devolução de R$ 1.000 | R$ 2.900 | R$ 0 | −R$ 900 |

**Lote de R$ 1.000 que encerra no prejuízo:** recebe R$ 500 no mês 1 e R$ 300 no mês 2, quando sai a última peça. Lucro do mês 1: R$ 0. Lucro do mês 2: −R$ 200. Se no mês 3 entrar mais R$ 50 desse lote, o encerramento passa para o mês 3: mês 2 fica em R$ 0 e mês 3 em −R$ 150.

**Lote de R$ 970, com 6 peças e frete zero.** Uma peça de custo R$ 101,82 foi vendida e recebida por R$ 340, sem taxas (caso relatado por Cássio). Lucro do mês: R$ 0. Recuperado: R$ 340 (35%). Faltam R$ 630. O resultado daquela peça é R$ 238,18 e aparece só no lote e em Análises.

## Como aparece

```
Lote PC Gamer              R$ 3.000
Recuperado  ██████░░░░     R$ 1.900 (63%)
Faltam R$ 1.100 para começar a dar lucro
Lucro do lote              R$ 0
Resultado das peças        R$ 400
```

No Início ficam "Lucro do mês" e "Lucro por mês" pela regra nova. Margem, retorno sobre o custo e custo por mês saem de perto deles, porque seguem outra conta. O cálculo antigo passa a se chamar **"Resultado das peças vendidas"** e fica em "Ver análises do negócio", em Análises e no detalhe do lote. A direção visual é a da D-26, a partir de 320 px.

## Caminhos avaliados

| Caminho | Vantagem | Custo |
|---|---|---|
| **A. Regra nova no Início, resultado por peça em Análises (pedido de Cássio)** | O lucro em destaque é o que sobrou | O resultado por peça precisa de nome próprio |
| B. Trocar também fechamentos, recorde e rankings | Um número só em todo o app | Reescreve o histórico e esconde peça vendida no prejuízo |
| C. Manter o lucro por peça e só mostrar a recuperação ao lado | Nenhuma mudança de conta | É a situação que Cássio pediu para mudar |

## Entrega

Uma entrega, só de leitura: sem migration, sem RPC e sem gravação. Publicação em produção depende de Cássio.
