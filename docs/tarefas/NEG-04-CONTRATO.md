# NEG-04 · Contrato de implementação

Base aceita `4a059bdce045fc2bfab4408636f6baec7e720255`. Cássio aprovou [D-14](NEG-04-PROPOSTA-D14.md) e autorizou separar o backend entre Claude e Antigravity. A aprovação cobre o recorte financeiro da proposta. Use a matriz de [preparação](NEG-04-PREPARACAO.md) para os cenários de RF-02, RF-05, RF-08, CA-16 e CA-36.

## Divisão e ordem de integração

| Frente | Responsável | Arquivos sob sua responsabilidade |
| --- | --- | --- |
| Ciclo, avaliação e baixa física | Claude Code | Migration `20261211001900_neg04_inventory_cycles_and_disposals.sql`. Domínio e serviços de estoque relacionados. Testes exclusivos `tests/integration/supabase-neg04-inventory.test.ts`. |
| Estorno, recebível e reembolso | Antigravity | Migration `20261211002000_neg04_sale_adjustments_and_refunds.sql`. Domínio e serviços de vendas e caixa, reconciliadores de comandos e leitores de cadeia de trocas. Testes de Vendas e Financeiro, workflow e integração. |
| Interface | Claude Code | Componentes de Vendas, Estoque e Financeiro após publicar o contrato TypeScript das operações. Antigravity conecta o App e preserva autoria. |

Comece as duas frentes de backend sobre a mesma base em checkouts distintos. Integre a migration de estoque antes da de vendas. O domínio puro e os testes de Vendas podem avançar enquanto a migration de estoque é construída. Alterações em arquivos compartilhados, App e workflow aguardam a integração. Valide em Supabase efêmero com projeto e portas isolados entre os dois checkouts. Sem integração à `main`.

## Fronteira de integração

- Estoque fornece `inventory_items.current_cycle_number` inteiro com padrão 1 e mantém o registro original da peça, seu custo atribuído, origem, SKU e série. A entrada da devolução abre o novo ciclo como `returned_for_inspection`. A peça fica disponível após avaliação explícita. Custos de reparo durante a avaliação pertencem ao ciclo novo.
- Estoque fornece `internal.open_returned_inventory_cycle(p_company_id uuid, p_item_id uuid, p_sale_id uuid, p_expected_item_version integer, p_return_date date, p_actor_user_id uuid) returns integer`. É uma função interna sem exposição ao cliente. Valida empresa, unidade, venda de origem, versão, data e estado sold. Usa o custo total previamente registrado na linha da venda como base do novo ciclo, verificando a referência composta existente entre empresa, venda e item. Garante um único ciclo por devolução da mesma linha. Retorna o novo número de ciclo. A RPC de venda valida que a linha devolvida pertence ao ciclo vendido vigente e chama o helper na mesma transação do evento de ajuste.
- Estoque fornece `internal.get_inventory_cycle_cost(p_company_id uuid, p_item_id uuid) returns table (cycle_number integer, cycle_entry_date date, base_cost_cents bigint, direct_cost_cents bigint, direct_cost_entry_count integer, total_cost_cents bigint)`. No ciclo 1 preserva os valores atuais. Nos demais usa o custo base do snapshot e soma só gastos diretos do ciclo corrente. Base desconhecida mantém total desconhecido. Preserve centavos exatos e limites existentes. Consumidores de Vendas e Trocas usam a função e preservam a semântica da origem de custo.
- Estoque reaproveita EST-03 para avaliação e custos. Um descarte permitido registra motivo, data e custo remanescente em evento append-only com perda gerencial de D-14 e zero movimento de caixa. O comando de descarte terá `record_inventory_disposal` como tipo de idempotência. Antigravity inclui esse tipo nas funções compartilhadas de reconciliação e abandono.
- Vendas mantém a original imutável e substitui a restrição de venda única por unidade pela restrição `(company_id, item_id, item_cycle_number)`, com ciclo 1 para dados anteriores. O mesmo ciclo só sai uma vez. A devolução de uma venda anterior exige o ciclo correspondente e não se confunde com nova revenda.
- Vendas registra cancelamento de saldo, ajuste gerencial e reembolso efetivo de forma rastreável. Capacidade de receber e saldo visível consideram cancelamentos compensatórios. Reembolso consome o valor pago pela origem sob lock, reaproveitando a referência do sinal convertido. Caixa captura saída efetiva com origem de reembolso de venda. Custos e taxas efetivas não são revertidos automaticamente. Reuse FND-03 para recuperação após perda de resposta.
- Antigravity revisa consultas de Trocas que hoje associam venda por unidade. O histórico de um item com revenda precisa atravessar os ciclos sem duplicar nós, caixa ou lucro. Revenda usa custo do ciclo e preserva linhagem. Coordenar qualquer dependência nova no contrato antes de mudar um arquivo de outro lead.

## Validação mínima

- CA-16 com kit parcial, duas tentativas concorrentes, devolução em avaliação, reparo, retorno e revenda, preservando venda, custo e demais unidades originais.
- CA-36 com venda em um mês, sinal anterior, saldo a cancelar, estorno em outro mês e pagamentos e reembolsos em datas efetivas distintas. Conferir taxa efetiva, saldo e teto cumulativo sem inventar caixa.
- Testar custo nulo e zero confirmado, descarte conhecido e desconhecido, tentativa de descarte incompatível, datas no fuso da empresa e resolução da disponibilidade após avaliação.
- Vendas e Trocas com dois ciclos da mesma unidade. Testar a concorrência entre reembolso, recebimento, devolução e revenda. Conferir RLS, upgrade aditivo desde `001800`, rollback, idempotência, e o fluxo real em Chromium após perda de resposta.
