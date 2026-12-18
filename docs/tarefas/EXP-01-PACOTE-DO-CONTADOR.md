# EXP-01 · Pacote do contador

A tarefa é só frontend e leitura. Se precisar de uma RPC de leitura nova, use a migration `20261218130000_exp01_accountant_package.sql`.

## Por que

Cássio quer entregar ao contador, com poucos cliques, tudo de um mês (ou ano, ou intervalo) num arquivo ZIP organizado. Hoje há exportações CSV soltas (transações, estoque, correções) no Financeiro e no MVP-02.

## Escopo

1. Um botão **"Pacote do contador"** no Financeiro, numa área de exportação que já existe. Ele abre um diálogo para escolher:
   - o período: mês, ano ou intervalo de meses;
   - se inclui os documentos anexados (DOC-01).
2. Gere o ZIP no navegador com `fflate`, que já está no `package.json`:
   - `LEIA-ME.txt`: período, data de geração, empresa, explicação de cada arquivo em pt-BR simples e avisos de lacunas.
   - `resumo/resultado-do-mes.csv`: DRE por mês, via `query_income_statement`.
   - `resumo/faturamento-mei.csv`: faturamento do mês e acumulado do ano contra o limite (FIS-01).
   - `movimentos/caixa.csv`, `movimentos/contas-a-pagar.csv`, `movimentos/contas-a-receber.csv`, `movimentos/vendas.csv`, `movimentos/compras.csv` e `movimentos/retiradas-e-aportes.csv`. Reaproveite os exportadores CSV existentes (`financeCsv.ts` e os do MVP-02) e não duplique regras.
   - `estoque/estoque-no-fim-do-periodo.csv`: o que existir hoje; se não houver posição histórica, exporte a atual e diga isso no LEIA-ME.
   - `impostos/das-e-obrigacoes.csv`: OBR-01.
   - `documentos/<tipo>/<aaaa-mm>/<nome original>`: os arquivos do período baixados por URL assinada (DOC-01), mais o `documentos/indice.csv` com o vínculo de cada um. Nomes repetidos recebem sufixo.
3. Formato:
   - CSV em UTF-8 com BOM, separador `;`, decimal com vírgula e datas `dd/mm/aaaa`, para abrir direto no Excel em pt-BR;
   - colunas com nome claro;
   - toda linha com o período e o identificador da operação.
4. A tela mostra o progresso por etapa, deixa cancelar e informa o erro de cada parte sem perder as outras. Uma parte que falhar entra no LEIA-ME como "não incluído: motivo".

## Limites

- Só leitura: nada é gravado no banco.
- Valores em centavos convertidos só na formatação.
- Não use dados reais nos testes.
- PDF e Excel nativo ficam fora desta tarefa; o CSV em pt-BR abre no Excel.

## Critério de pronto

- Testes unitários:
  - formatação CSV (BOM, `;`, vírgula, datas);
  - montagem do ZIP com a lista de arquivos esperada para mês e ano;
  - nomes de documentos repetidos;
  - falha parcial registrada no LEIA-ME;
  - cancelamento.
- Teste da tela (diálogo, progresso, erro) e conferência em 320 px.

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
