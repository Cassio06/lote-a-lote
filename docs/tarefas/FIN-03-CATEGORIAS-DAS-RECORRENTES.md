# FIN-03 · Categorias de despesa, DAS e despesas fixas

Decisão D-31. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Toda despesa geral passa a ter uma categoria. Despesas que se repetem todo mês (internet, DAS do MEI, assinaturas) são cadastradas uma vez e o app cria a despesa de cada mês sozinho, como uma conta a pagar comum. Nada é pago automaticamente: o pagamento continua pelo fluxo de baixa que já existe.

## Regras

1. **Categorias fixas, sem cadastro pelo usuário.** Códigos e rótulos:
   `das_mei` "Imposto (DAS do MEI)", `other_taxes` "Outros impostos e taxas", `shipping_packaging` "Frete e embalagem", `sales_fees` "Taxas de venda e maquininha", `software_internet` "Internet, sistemas e assinaturas", `tools_equipment` "Ferramentas e equipamentos", `marketing` "Divulgação", `accounting_bank` "Contador e banco", `other` "Outras despesas".
2. Coluna nova e opcional `expense_category` em `financial_obligations`, aceita só nos códigos acima e só quando `obligation_origin = 'general_expense'`. Despesas antigas ficam sem categoria e aparecem como "Sem categoria". Nenhuma linha existente é reescrita pela migration.
3. Toda despesa geral nova pede categoria (obrigatória na tela e na RPC; a RPC antiga continua aceitando a chamada sem categoria para não quebrar clientes antigos, gravando nulo).
4. **Classificar despesa antiga:** RPC idempotente para definir a categoria de uma despesa geral sem categoria ou trocar a categoria de uma despesa geral. Não muda valor, data, status nem caixa. Categoria não entra em nenhum fingerprint de fechamento.
5. **Despesas fixas (`recurring_expense_templates`):** descrição (1–240), categoria, valor em centavos > 0, dia de vencimento 1–28, `due_month_offset` 0 (vence no próprio mês) ou 1 (vence no mês seguinte), mês inicial, mês final opcional, observação opcional, `version`. RLS forçada, leitura pelo dono da empresa, escrita só por RPCs security definer com idempotência no padrão do projeto.
6. **Geração dos meses:** RPC idempotente `materialize_recurring_expenses(company_id, up_to_month)` cria, para cada modelo ativo e cada mês de competência entre o mês inicial e `min(mês final, up_to_month)`, uma `financial_obligation` `general_expense` aberta com a categoria, competência no dia 1 do mês e vencimento no dia escolhido do mês (ou do seguinte). Liga a obrigação ao modelo por `recurring_template_id` + `recurring_month`, com índice único, então chamar duas vezes nunca duplica. `up_to_month` não pode passar do mês atual no fuso da empresa. A tela chama ao abrir o Financeiro. Mês com fechamento confirmado não recebe despesa nova; a resposta lista os meses pulados e a tela mostra um aviso curto.
7. **Editar modelo:** mudar valor, dia, descrição ou categoria vale só para meses ainda não gerados. Encerrar define o mês final. Nada é apagado.
8. **Pular um mês:** RPC para cancelar uma ocorrência gerada que ainda está aberta e sem pagamento (`status = 'cancelled'`, motivo obrigatório). Ocorrência cancelada não é recriada.
9. **DAS do MEI:** atalho "Adicionar DAS do MEI" cria um modelo com categoria `das_mei`, descrição "DAS do MEI", dia 20, `due_month_offset = 1`, mês inicial padrão 2027-01 (data de abertura do MEI, D-31) e valor digitado pelo usuário, com o texto de ajuda "Confira o valor no PGMEI. Ele muda todo ano com o salário mínimo." O app não traz valor de DAS embutido.
10. Retiradas, aportes, vendas, lucro por peça, lucro por lote (D-28) e recuperação de lotes não mudam. A despesa gerada se comporta exatamente como uma despesa geral criada à mão (fechamento, resultado gerencial, extrato, contas a pagar).

## Tela (Financeiro, sem item novo de menu)

- Formulário de despesa geral: campo "Categoria" obrigatório.
- Lista de despesas: mostra a categoria; filtro por categoria; despesa sem categoria tem ação "Classificar".
- Painel "Despesas do mês por categoria": total por categoria do mês escolhido (competência), com navegação de mês como em Retiradas e aportes.
- Painel "Despesas fixas": lista de modelos (descrição, categoria, valor, vencimento, próximo mês), botões "Nova despesa fixa", "Adicionar DAS do MEI", editar, encerrar; e "Pular este mês" na ocorrência aberta.
- CSV do extrato financeiro ganha a coluna de categoria.
- Visual D-26 escuro, funciona de 320 px para cima, textos em pt-BR simples.

## Restrições

- Migration aditiva, segura para rodar com o app atual no ar. Patches em funções existentes seguem o padrão de guarda do FIN-02, mas **compare texto normalizando `\r\n` para `\n`** ou use trechos que não atravessam linhas, porque a migration pode ser aplicada a partir de um checkout Windows.
- Atualize `get_idempotent_command_result` e `abandon_idempotent_command` para os comandos novos.
- Só dados sintéticos. Commit na própria branch `feat/fin03-categorias-das`, sem push.

## Pronto quando

- Integração (Postgres local, como no FIN-02): categoria válida/ inválida, RLS entre empresas, materialização idempotente (duas chamadas, mesma quantidade), mês inicial/final, `due_month_offset`, mês fechado pulado, `up_to_month` futuro recusado, edição só afeta meses futuros, pular mês não recria, classificação não muda valor nem fingerprint de fechamento.
- Unitários da tela: categoria obrigatória, filtro, painel por categoria, atalho do DAS com dia 20 e mês seguinte, pular mês com motivo.
- Jornada no navegador em 320, 768 e 1280 px no script E2E do FIN-01.
- `npm run lint`, typecheck, `npm test` e `npm run build` verdes. CHANGELOG atualizado.
