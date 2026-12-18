# OBR-01 · Central de obrigações, relatório mensal e declaração anual do MEI

Decisão D-34 (detalha a D-31). Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Lembrar Cássio só do que importa, sem checklist diário. O app aponta as pendências que ele consegue detectar sozinho, guarda lembretes de tarefas que ele não consegue conferir e prepara os dados do Relatório Mensal de Receitas Brutas e da DASN-SIMEI. Nada é enviado ao governo; obrigação externa só fica concluída quando Cássio confirma.

## Regras

1. **Início das obrigações:** data de início do regime MEI vigente em `company_fiscal_regimes` (FIS-01). Sem regime MEI cadastrado, não há obrigação fiscal; a central mostra só um aviso para cadastrar o regime. Nada antes da data de início.
2. **Nota fiscal na venda:** coluna `invoice_issued boolean not null default false` em `sales`. Os formulários de venda (normal e rápida) ganham "Nota fiscal emitida?" com "Não" como padrão, e a venda pode ser corrigida depois por RPC idempotente própria, sem mexer em valores, caixa ou fechamento. Vendas antigas ficam "não".
3. **Pendências detectadas** (obrigações legais), calculadas no servidor:
   - **DAS do mês:** despesa `das_mei` (FIN-03) da competência anterior aberta com vencimento em até 7 dias ou vencida; ou nenhuma despesa `das_mei` cadastrada para uma competência já iniciada (sugere "Adicionar DAS do MEI"). Fica concluída quando a despesa é paga pelo fluxo de baixa que já existe.
   - **Relatório Mensal de Receitas Brutas:** do mês anterior, a partir do dia 1 até Cássio confirmar "Preenchi e guardei o relatório" (prazo legal: dia 20).
   - **DASN-SIMEI:** do ano anterior, de 1º de janeiro até a confirmação de envio (prazo 31 de maio). Com início em 01/01/2027, a primeira é a de 2027, em 2028.
4. **Lembretes** (tarefas recomendadas que o app não confere): título (1–120), frequência `monthly`, `quarterly` ou `yearly`, dia do mês (1–28), mês inicial, observação opcional; ativo/encerrado. Exemplo sugerido na tela, não pré-cadastrado: "Conferir a Caixa Postal do DTE-SN". "Feito" registra a conclusão daquele período; o próximo aparece no período seguinte.
5. **Confirmações** (`obligation_confirmations`, append-only, com desfazer por estorno com motivo): tipo (`monthly_report`, `dasn`, `reminder`), período (`YYYY-MM` ou `YYYY`), referência ao lembrete quando houver, data, observação. Idempotente, RLS forçada, leitura do dono, escrita por RPC security definer.
6. **Relatório Mensal de Receitas Brutas** (dados para o modelo oficial): por mês, receita bruta de revenda de mercadorias (comércio) **com** documento fiscal e **sem** documento fiscal, separadas por `invoice_issued`, e o total; usa a mesma leitura de faturamento mensal do FIS-01 (competência da venda, líquida de devoluções atribuídas ao mês da venda). Linhas de indústria e serviços aparecem zeradas. Página para imprimir ou salvar em PDF pelo navegador e CSV.
7. **DASN-SIMEI** (preparação): por ano, receita bruta total de comércio, de serviços (zero) e a pergunta "Teve empregado?" (configuração simples, padrão "não"). Mostra os valores para copiar e o botão "Enviei a declaração".
8. **Início:** no máximo três linhas, primeiro as legais vencidas, depois as legais próximas do prazo, depois lembretes; obrigação legal com aparência diferente de lembrete (rótulo "Obrigação" × "Lembrete"). Link para a central.
9. Nada muda em valores de vendas, caixa, despesas, lucro, reservas, limite ou fechamentos.

## Tela

- Financeiro, painel "Obrigações do MEI": pendências do momento, botão de confirmar em cada uma, lista de lembretes com "Novo lembrete", e acesso ao relatório mensal e à preparação da DASN por mês/ano. Sem item novo de menu.
- Visual D-26, 320 px para cima, pt-BR simples. Texto fixo no painel: "O app organiza e lembra. O envio oficial é no Portal do Empreendedor."

## Restrições

- Migration aditiva depois de `20261217110000`; guardas de patch normalizam `\r\n`; comandos novos entram em `get_idempotent_command_result` e `abandon_idempotent_command`.
- Se testes ou roteiros existentes comparam listas exatas de campos de venda, comandos ou exportações, atualize-os no mesmo commit.
- Dados sintéticos. Branch `feat/obr01-central-obrigacoes`, commit sem push.

## Pronto quando

- Integração: RLS entre empresas; nada antes do início do MEI; DAS pendente/vencido/pago/ausente; relatório e DASN aparecem e somem com a confirmação e voltam com o estorno; lembrete mensal, trimestral e anual; relatório separa com e sem nota e bate com o faturamento do FIS-01; corrigir a nota da venda não altera valores.
- Unitários: ordem e limite de três linhas no Início, aparência obrigação × lembrete, campo de nota padrão "Não".
- Jornada no navegador em 320, 768 e 1280 px. Lint, typecheck, `npm test`, build e integrações afetadas verdes. CHANGELOG atualizado.
