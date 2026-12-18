# DRE-01 · Resultado do mês (DRE gerencial)

Migration, se necessária: `20261218100000_dre01_income_statement.sql`.

## Por que

Cássio quer ver, por mês e por ano, de onde veio e para onde foi o lucro, em linguagem simples. A DRE, o fluxo de caixa e o patrimônio ficam separados.

## Estrutura (competência, por mês)

| Linha | Conteúdo |
|---|---|
| Receita bruta | vendas confirmadas no mês |
| (−) Cancelamentos e descontos | devoluções ou estornos de venda que existirem no modelo |
| = Receita líquida | |
| (−) Custo das mercadorias vendidas | custo alocado só das unidades vendidas no mês |
| = Lucro bruto | |
| (−) Taxas de pagamento | |
| (−) Fretes | frete de venda e despesas da categoria frete |
| (−) Impostos | DAS e impostos reconhecidos; reserva para impostos NÃO conta |
| (−) Contador | categoria de honorários, se existir; senão "Outras despesas" |
| (−) Garantias e manutenção | categoria `warranty` e reparo pago |
| (−) Outras despesas | demais despesas gerais |
| = Resultado do mês | |

Regras:
- Compra de estoque não vendido NÃO é custo.
- Movimentos entre caixinhas, reserva, retiradas e aportes NÃO são despesa.
- Unidades em "Uso próprio" ou descartadas não são receita. A perda de descarte vai numa linha "Perdas de estoque", se o modelo já registrar essa perda; senão, fica fora e a limitação é escrita.
- Use as categorias de despesa da FIN-03 (`expense_category`) e as leituras de venda e custo que já existem (BI-01, `compute_bi01_period_evidence` e afins). Não invente uma segunda regra de custo: se uma linha divergir do "Resultado das peças vendidas" do BI, explique o motivo em teste.
- Cálculo no backend, numa RPC de leitura `query_income_statement(company_id, from_month, to_month)` restrita ao dono, devolvendo as linhas em centavos por mês e a cobertura (lacunas). Se a leitura em TS sobre serviços existentes for claramente mais segura, justifique no relatório.

## Tela

- Dentro de uma tela existente: a aba "Resultado do mês" em Análises/Inteligência, ou outra que já agrupe análises. Sem item novo no menu principal.
- Seletor de mês ou ano e comparação com o período anterior (diferença em R$ e %).
- Margem bruta e líquida em %. Barras simples da evolução de receita, custo e despesa nos últimos 12 meses.
- "Principais componentes": as 3 maiores despesas do período.
- Lacunas em texto simples, como "Venda sem custo alocado: o lucro pode estar maior que o real".

## Critério de pronto

- Testes do cálculo:
  - estoque comprado e não vendido fica fora do custo;
  - retirada, aporte e reserva ficam fora das despesas;
  - DAS conta como imposto;
  - garantia vai para a linha de garantia;
  - mês sem venda;
  - ano agregado igual à soma dos meses.
- Testes da tela: carregando, erro, vazio, comparação e 320 px.
- Teste de integração SQL, se houver RPC.

## Regras comuns

- Branch e worktree próprios, só com dados sintéticos. Commit sem push. O primeiro commit contém só este contrato.
- Migration nova somente com a versão indicada. Sem `begin;` nem `commit;` próprios, preserva os dados existentes e é aditiva. Leituras restritas ao dono e RLS forçada. Escritas por RPC `security definer` idempotente (`internal.begin_idempotent_command` e `complete_idempotent_command`). Tabelas append-only, correção por estorno.
- Dinheiro sempre em centavos (bigint).
- Interface no tema escuro D-26, sem rolagem horizontal em 320 px, alvos de no mínimo 44 px. Textos em pt-BR simples, sem jargão contábil.
- Complexidade no backend, simplicidade na tela. Sem menus novos.
- Antes do commit final: `npm run lint`; `npx tsc -b --noEmit`; `npx vitest run` com `VITEST_MAX_WORKERS=4` (timeouts conhecidos de ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03 rodam isolados); `npm run build`; com SQL, migration aplicada em Postgres local descartável e testes de integração afetados.
- Relatório final em até 10 linhas: arquivos, testes com resultado, limitações e SHA. Decisão de produto em aberto: parar e relatar em 3 linhas.
