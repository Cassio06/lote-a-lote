# GAR-02 · Custo real das garantias

Decisão D-37. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Saber quanto as garantias custam de verdade (peça, frete, serviço, troca) por produto, por categoria e por mês, para ajustar preço e prazo. Hoje o atendimento de garantia (GAR-01) não tem valor.

## Regras

1. **Custo do atendimento:** um atendimento de garantia (`warranty_cases`) pode ter um ou mais custos: data (até hoje), tipo `parts` "Peça", `shipping` "Frete", `service` "Serviço/mão de obra", `replacement` "Troca por outra unidade", `other` "Outro"; descrição (1–240); valor em centavos > 0; e pagamento como numa despesa comum: "Pago agora" (com forma de pagamento) ou "A pagar" (com vencimento).
2. Cada custo vira uma **despesa geral** (`financial_obligations`, `general_expense`) com a categoria nova `warranty` "Garantias e devoluções" (acrescentar ao enum `expense_category` do FIN-03) e ligação `warranty_case_id` + `sale_id`. Reaproveite o caminho de criação de despesa categorizada e de baixa que já existem (`create_categorized_expense`, `record_financial_settlement` ou o equivalente usado pela tela), para o custo aparecer no extrato, nas contas a pagar, no resultado gerencial e no fechamento como qualquer despesa. Cuidado: `ALTER TYPE ... ADD VALUE` não pode ser usado na mesma transação em que é adicionado; use-o só dentro de corpos de função ou faça a migration de forma que isso funcione aplicada numa transação única.
3. Desfazer: cancelar o custo só enquanto a despesa estiver aberta e sem pagamento (motivo obrigatório); com pagamento, o caminho é o estorno de baixa que já existe. Nada é apagado.
4. O lucro por peça (D-06) e o lucro por lote (D-28) **não** mudam: o custo é despesa do mês, não custo da unidade. Dizer isso em uma linha na tela.
5. **Relatório "Custo das garantias"** por período (mês, ano ou intervalo): número de vendas com garantia, atendimentos abertos e encerrados, custo total, custo por tipo, custo por categoria de produto e por produto (o produto da unidade atendida), devoluções do período (quantidade e valor, já registradas pelo NEG-04) mostradas à parte, e custo de garantia como % do faturamento do período (mesma leitura de faturamento do FIS-01).
6. Leitura em RPC `stable security definer` com RLS e checagem de dono; escrita por RPC idempotente.

## Tela

- Ficha da venda, bloco de garantia, em cada atendimento: lista de custos e "Adicionar custo".
- Inteligência: aba ou seção "Garantias" com o relatório do item 5, seguindo o padrão de abas que a tela já usa (o simulador SIM-01 já criou uma aba lá).
- Visual D-26, 320 px para cima, pt-BR simples.

## Restrições

- Migration aditiva com timestamp `20261217140000` (outra entrega, `20261217130000_for01_suppliers`, entra antes). Guardas de patch normalizam `\r\n`. Comandos novos entram em `get_idempotent_command_result` e `abandon_idempotent_command` usando como âncora `'manage_mei_obligations', 'correct_sale_invoice', 'manage_fiscal_settings',` (aparece 2 vezes em cada função, antes e depois do FOR-01).
- Se testes ou roteiros existentes comparam listas exatas de categorias, campos ou comandos, atualize-os no mesmo commit.
- Dados sintéticos. Commit sem push.

## Pronto quando

- Integração: RLS entre empresas; custo pago agora entra no caixa; custo a pagar aparece em contas a pagar; cancelar só aberto e sem pagamento; categoria `warranty` no extrato; lucro por peça e por lote iguais antes e depois; relatório por tipo, produto e período; % do faturamento.
- Unitários da tela e jornada no navegador em 320, 768 e 1280 px.
- Lint, typecheck, `npm test`, build e integrações afetadas verdes. CHANGELOG atualizado.
