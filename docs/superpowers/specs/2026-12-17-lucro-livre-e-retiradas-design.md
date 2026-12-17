# Lucro livre do lote e divisão com o dono

**Situação:** aguardando aprovação de Cássio. Nenhum código foi escrito.

## Por que

Cássio retira 50% do lucro e deixa 50% na empresa, mas só depois que o lote se paga. Hoje o app mostra o lucro de cada peça no mês da venda e, à parte, a recuperação do lote. Falta o número que responde: **quanto posso tirar agora sem mexer no dinheiro do lote?**

## Objetivos

- Mostrar, por lote, quanto falta para ele se pagar e quanto já sobrou (**Lucro livre**).
- Mostrar o lucro livre que entrou em cada mês, somando os lotes.
- Dividir o que sobrou entre Cássio e a empresa, registrar retiradas e mostrar o saldo disponível.

## O que não muda

- O cálculo do resultado por peça no mês da venda (D-06), que sai do Início mas continua em Análises, a divisão do custo por pesos (D-04), meses fechados, recorde e rankings (D-19, D-24).
- As medidas de recuperação do BI-03 (D-22). O Lucro livre é uma medida nova ao lado delas.

## O que não pode acontecer

- Lucro por peça e lucro livre com nomes ou cartões que se confundam.
- O app sugerir uma retirada com base em dado incompleto sem avisar.
- O app movimentar dinheiro sozinho.

## Regras

### Lucro livre do lote

1. **Meta** = valor contratado do lote, mesmo com parcelas a pagar, mais o frete de entrada cobrado à parte.
2. **Recuperado** = dinheiro recebido das vendas e trocas do lote, menos devoluções, taxas, fretes de venda e reparos. Venda a prazo conta quando o cliente paga. Sinal devolvível não conta.
3. **Lucro livre** = recuperado − meta, nunca abaixo de zero.
4. **Lucro livre do mês** = lucro livre no fim do mês − lucro livre no fim do mês anterior. Uma devolução pode deixá-lo negativo.
5. Peça recebida em troca continua no lote de origem.
6. **Vale para os lotes já cadastrados.** O cálculo usa todas as compras, vendas e recebimentos que já estão no app, desde o primeiro. Não é preciso recadastrar nada.

### Divisão

7. **Para dividir** = lucro livre do mês − despesas gerais do mês − saldo negativo trazido do mês anterior. Se der negativo, ninguém recebe e a diferença passa para o mês seguinte.
8. Sua parte começa em 50% e é configurável. A mudança vale do mês escolhido em diante. Centavo ímpar fica com a empresa.
9. **Disponível** = soma das suas partes − retiradas. Se um lançamento posterior deixar o valor negativo, ele aparece como "a compensar" e sai das próximas partes.
10. O mês atual entra na conta, marcado como parcial.
11. A retirada tem data, valor, forma e observação. Sai do caixa, não é despesa e não reduz lucro. Para corrigir, registra-se um estorno; nada é apagado.
12. O app avisa, sem bloquear, quando a retirada passa do disponível, quando o caixa não cobre ou quando não sobra o suficiente para as contas dos próximos 30 dias.

## Exemplos que viram teste

**Lote de R$ 3.000, vendas recebidas em meses seguidos**

| Mês | Recebido | Acumulado | Lucro livre do lote | Lucro livre do mês |
|---|---|---|---|---|
| 1 | R$ 1.900 | R$ 1.900 | R$ 0 | R$ 0 |
| 2 | R$ 1.300 | R$ 3.200 | R$ 200 | R$ 200 |
| 3 | R$ 700 | R$ 3.900 | R$ 900 | R$ 700 |

Se no mês 4 houver devolução de R$ 1.000, o acumulado cai para R$ 2.900, o lucro livre volta a zero e o mês 4 fica em −R$ 900.

**Lote já cadastrado de R$ 970, com 6 peças e frete zero. Uma peça de custo R$ 101,82 foi vendida e recebida por R$ 340** (caso relatado por Cássio em 17/12/2026, supondo que não haja taxas nem outras vendas do lote)

Lucro livre: R$ 0. Recuperado: R$ 340 (35%). Faltam R$ 630 para o lucro livre começar. O resultado daquela peça continua sendo R$ 238,18, em segundo plano, e não entra na divisão.

**Divisão**

| Mês | Lucro livre | Despesas gerais | Trazido | Para dividir | Sua parte | Retirada | Disponível |
|---|---|---|---|---|---|---|---|
| 1 | R$ 900 | R$ 100 | R$ 0 | R$ 800 | R$ 400 | R$ 150 | R$ 250 |
| 2 | R$ 0 | R$ 120 | R$ 0 | −R$ 120 | R$ 0 | R$ 0 | R$ 250 |
| 3 | R$ 500 | R$ 80 | −R$ 120 | R$ 300 | R$ 150 | R$ 0 | R$ 400 |

## Como aparece

Em cada lote:

```
Lote PC Gamer              R$ 3.000
Recuperado  ██████░░░░     R$ 1.900 (63%)
Faltam R$ 1.100 para começar a dar lucro
Lucro do lote              R$ 0
Resultado das peças        R$ 400
```

No Início:

```
Lucro do mês               R$ 900
Despesas gerais           −R$ 100
Para dividir               R$ 800
  Sua parte (50%)          R$ 400   retirado R$ 150 · disponível R$ 250
  Empresa (50%)            R$ 400
                           [Registrar retirada]
```

**O cartão "Lucro do mês" e o gráfico "Lucro por mês" do Início passam a usar a regra nova** (pedido de Cássio em 17/12/2026). A venda de uma peça só aparece no lucro do mês depois que o lote dela estiver pago. "Lucro livre" é o nome da regra neste documento; na tela, o nome é "Lucro do mês" e, no lote, "Lucro do lote".

O cálculo antigo, preço menos custo da peça, passa a se chamar "Resultado das peças vendidas". Ele sai do Início e fica no detalhe do lote e em Análises. Margem, retorno sobre o custo e a frase de comparação com o mês anterior, que dependem dele, deixam o Início ou passam a usar o número novo. Meses que vieram da planilha não têm lote e mantêm o lucro registrado nela, com essa indicação no gráfico.

Os dois blocos seguem a direção visual D-21 e funcionam a partir de 320 px.

## Escolhas do Claude, para Cássio conferir

- **Frete de entrada entra na meta.** Sem isso, o lucro livre começaria antes de o frete voltar. O BI-03 continua com o frete à parte.
- **Venda com peças de lotes diferentes:** o dinheiro recebido é dividido pelo preço de cada peça na venda, fechando os centavos. Hoje o BI-03 deixa esse caixa sem lote. A divisão vale só para o Lucro livre.
- **Estoque antigo, da abertura, sem lote:** cada peça funciona como um lote próprio e a meta é o custo dela. Peça com custo desconhecido não gera lucro livre até o custo ser informado.
- **Valores da abertura:** contas antigas recebidas ou perdidas não entram no lucro livre nem na divisão.
- **Início da divisão:** Cássio escolhe o mês inicial. O mês pode ser dezembro de 2026. Retiradas e lucro livre de meses anteriores ficam fora da divisão, porque já foram acertados por fora do app. As vendas anteriores continuam contando para pagar cada lote.
- **Despesas gerais** entram pelo mês a que pertencem, mesmo ainda não pagas.
- **Lote sem valor contratado** ou com dado incompleto aparece como "não dá para calcular" ou "parcial", com o motivo, e nunca como zero.
- **Meses passados são recalculados** quando um lançamento antigo muda. O fechamento mensal não congela o lucro livre.

## Caminhos avaliados

| Caminho | Vantagem | Custo |
|---|---|---|
| **A. Regra nova no Lucro do mês, com o resultado por peça em Análises (pedido de Cássio)** | Responde quanto retirar e mantém a avaliação de cada peça | O resultado por peça precisa de nome próprio em Análises |
| B. Trocar também fechamentos, recorde e rankings | Um número só em todo o app | Reescreve meses fechados, recorde e rankings e esconde peça vendida no prejuízo |
| C. Dividir o lucro por peça na hora da venda | Retirada mais cedo | Pode tirar dinheiro de um lote que termina no prejuízo |

## Entregas

1. **Lucro livre.** Cálculo em módulo próprio em `src/analytics`, a partir dos dados do BI-03, com cartão no lote e no Início. O total do mês inclui lotes encerrados. Não grava nada. O plano confirma se o leitor do BI-03 já traz as peças da abertura ou se precisa de migration de leitura.
2. **Divisão e retiradas.** Migration com percentual por mês, mês inicial, retirada e estorno. Gravação por RPC atômica e idempotente, com RLS por empresa. A nova origem de caixa precisa ser reconhecida por todos os leitores que listam origens: BI-03, caixa do BI-04, evidência do fechamento e exportação CSV.

A entrega 2 só começa depois do aceite da 1. A migration em produção exige autorização de Cássio.

## Critérios de aceite

- Os exemplos acima passam em teste, em centavos exatos.
- Testes cobrem venda a prazo, parcela em aberto, troca, devolução após recuperação, venda mista, frete, custo desconhecido e dado incompleto.
- Nenhum teste existente de lucro, recorde, ranking ou recuperação muda de resultado.
- Retirada repetida por falha de rede grava uma vez só, e uma empresa não lê nem grava dados de outra.
- A retirada reduz o caixa e não altera lucro nem resultado após despesas.

## Fica com quem implementa

Nomes internos, formato das tabelas, divisão em componentes e textos de apoio, desde que respeitem as regras acima.

## Registro

Com a aprovação, as regras entram em `docs/DECISOES.md` como decisão nova, ligada a D-04, D-06, D-19 e D-22.
