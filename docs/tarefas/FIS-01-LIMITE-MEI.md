# FIS-01 · Faturamento do ano e limite do MEI

Decisão D-33. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Mostrar quanto a empresa faturou no ano, quanto falta até o limite do regime e em que mês o limite deve ser atingido no ritmo atual, com avisos antes de estourar. Os valores legais são configuráveis por ano e regime; o código não fixa limite nenhum como regra.

## Regras

1. **Enquadramento** (`company_fiscal_regimes`, append-only com histórico): regime `mei` ou `me_simples`, data de início. O vigente numa data é o de maior início ≤ data. Sem enquadramento cadastrado, o painel mostra só o faturamento e um botão para cadastrar. Atalho: "MEI desde 01/01/2027" (D-31).
2. **Limite por ano e regime** (`fiscal_revenue_limits`, append-only, a última versão vale): ano, regime, limite anual em centavos, tolerância em pontos-base (padrão 2000 = 20%). Atalho com texto de confirmação: "Usar R$ 110.000 para o MEI em 2027 (confirme com o contador)". Nenhum outro valor legal no código.
3. **Ano de abertura:** se o regime começou depois de 1º de janeiro daquele ano, o limite do ano é proporcional: limite ÷ 12 × meses de atividade, contando o mês de início. Arredondamento para o centavo.
4. **Faturamento do ano** = soma do faturamento operacional por competência da venda, líquido de devoluções e cancelamentos, a partir da data de início do regime, usando a mesma leitura mensal do BI-01 que o FIN-04 usa. Mostra também o mês a mês. Texto: "Valor gerencial. A apuração oficial é com o contador."
5. **Projeção:** média mensal dos últimos 3 meses completos dentro do ano (ou dos meses completos que houver; sem mês completo, sem projeção). Mês previsto de atingir o limite = primeiro mês em que acumulado + média × meses seguintes ≥ limite. Mesma conta para o teto com tolerância (limite × (1 + tolerância)).
6. **Avisos** por percentual do limite usado: abaixo de 70% normal; 70% "Atenção"; 85% "Perto do limite"; 100% "Limite atingido. Até o teto de tolerância você sai do MEI no ano seguinte; acima dele o desenquadramento pode ser retroativo. Fale com o contador."; ao passar de 95% do teto com tolerância, aviso forte.
7. Nada muda em vendas, caixa, despesas, lucro, reservas ou fechamentos.

## Tela

- Financeiro, painel "Limite do regime": regime vigente, ano com navegação, faturado, limite, restante, barra de percentual com marcas em 70/85/100% e no teto de tolerância, mês previsto, lista mês a mês recolhível, editar limite e enquadramento.
- Início: uma linha curta só quando o aviso for 70% ou mais ("Limite do MEI: 72% usado. Previsão de atingir em outubro."), com link para o painel.
- Visual D-26, 320 px para cima, pt-BR simples.

## Restrições

- Migration aditiva depois de `20261217100000`, segura com o app no ar; guardas de patch normalizam `\r\n`; comandos novos entram em `get_idempotent_command_result` e `abandon_idempotent_command`; RLS forçada, leitura do dono, escrita só por RPC security definer idempotente.
- Se um teste existente compara listas exatas de campos ou comandos, atualize-o no mesmo commit.
- Dados sintéticos. Branch `feat/fis01-limite-mei`, commit sem push.

## Pronto quando

- Integração: RLS entre empresas, histórico de enquadramento e de limite, proporcional no ano de abertura (ex.: início em julho = 6/12), faturamento líquido de devolução, projeção e mês previsto, faixas de aviso nos limites exatos (69,99%, 70%, 85%, 100%, teto).
- Unitários da tela (faixas, linha do Início só a partir de 70%) e jornada no navegador em 320, 768 e 1280 px.
- Lint, typecheck, `npm test`, build e integrações afetadas verdes. CHANGELOG atualizado.
