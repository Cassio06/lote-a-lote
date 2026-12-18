# PAT-01 · Patrimônio mês a mês

Se precisar de migration, use a versão `20261218120000_pat01_monthly_equity.sql`.

## Por que

Cássio quer ver como o patrimônio da empresa evolui mês a mês e no ano, sem contar o mesmo dinheiro duas vezes. Hoje a posição líquida (D-23, D-17) só existe para o dia atual (BI-04, Início).

## Regra

Valor no último dia de cada mês, na data de corte em diante (D-17: antes do corte não há histórico).

| Parcela | Conteúdo |
|---|---|
| Dinheiro disponível | caixa operacional fora das caixinhas |
| Reservas | caixinhas e reserva de imposto (FIN-04). É o mesmo dinheiro, só separado: a soma de disponível + reservas é igual ao caixa total, sem dupla contagem |
| Estoque pelo custo | unidades em estoque naquela data. "Uso próprio" e descartadas ficam fora |
| A receber | |
| A pagar | |
| Sinais de reserva reembolsáveis | |
| **Patrimônio líquido** | caixa total + estoque + a receber − a pagar − sinais (fórmula D-23) |
| Movimentos do titular no mês | aportes, retiradas em dinheiro e retiradas em produto (FIN-02, CMP-01) |
| Resultado do mês | o da DRE-01, se já estiver na `main`; senão, o lucro operacional do BI-01 |

- Conferência: PL do mês − PL do mês anterior = resultado + aportes − retiradas ± diferenças explicadas. Mostre a diferença não explicada como aviso, nunca escondida.
- O total só aparece com cobertura suficiente, como na D-23. Sem cobertura, mostre as parcelas e o aviso.
- Reaproveite as regras da posição atual (BI-04 e o que o Início usa) e reconstrua "na data" a partir dos lançamentos com data efetiva. Se alguma parcela não puder ser reconstruída com segurança numa data passada (por exemplo, o estoque antes de eventos sem data), deixe-a como lacuna com texto simples, nunca com valor inventado.
- Cálculo no backend, numa RPC de leitura `query_monthly_equity(company_id, from_month, to_month)` só do dono, devolvendo centavos e lacunas por mês.

## Tela

- Dentro de Inteligência, ao lado de "Resultado do mês" (DRE-01; se a aba ainda não existir na sua base, crie a seção "Patrimônio" no mesmo lugar).
- Para o mês escolhido: um cartão com o PL e a variação no mês, uma tabela curta das parcelas e uma barra de evolução de 12 meses.
- Seletor de ano, com a evolução anual (dezembro de cada ano ou o mês atual).
- Explicação curta: "Passar dinheiro para a reserva não muda o patrimônio."

## Critério de pronto

- Testes SQL e de domínio:
  - transferência para a caixinha não muda o PL;
  - aporte aumenta e retirada diminui o PL;
  - a compra à vista troca caixa por estoque sem mudar o PL;
  - a venda com lucro aumenta o PL no valor do lucro;
  - a venda a prazo vira "a receber";
  - "uso próprio" tira o custo do estoque e aparece como retirada em produto;
  - mês antes do corte fica vazio;
  - a conferência fecha num cenário completo.
- Testes da tela: carregando, erro, sem cobertura e 320 px.

## Regras comuns (valem para as três tarefas do dia)

- Trabalhe na própria branch e worktree, só com dados sintéticos. Faça commit sem push. Comece com um commit que só contém este contrato.
- Migration nova somente com a versão indicada no contrato. Ela não leva `begin;` nem `commit;` próprios, preserva os dados existentes e é aditiva. Leituras ficam restritas ao dono e a RLS forçada. Escritas passam por RPC `security definer` idempotente (`internal.begin_idempotent_command` e `complete_idempotent_command`). Tabelas são append-only, e correção é feita por estorno.
- Dinheiro sempre em centavos (bigint).
- Interface no tema escuro D-26, sem rolagem horizontal em 320 px, com alvos de no mínimo 44 px. Textos em pt-BR simples, sem jargão contábil, porque o usuário não é técnico.
- Princípio do projeto: complexidade no backend, simplicidade na tela. Não crie menus novos; encaixe nas telas que já existem.
- Antes do commit final:
  - `npm run lint`;
  - `npx tsc -b --noEmit` (é este que o CI usa; `-p .` não checa nada);
  - `npx vitest run` com `VITEST_MAX_WORKERS=4`, rodando isolados os timeouts conhecidos de ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03;
  - `npm run build`;
  - se houver SQL, aplique a migration num Postgres local descartável e rode os testes de integração afetados.
- Relatório final em até 10 linhas: arquivos, testes com resultado, limitações e SHA. Se depender de decisão de produto, pare e relate em 3 linhas.
