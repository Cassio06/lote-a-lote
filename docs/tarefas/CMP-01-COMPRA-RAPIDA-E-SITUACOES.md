# CMP-01 · Compra rápida e novas situações da unidade

Decisão D-39. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Cadastrar a compra de uma peça só em uma tela curta e marcar unidades que estão em teste ou que Cássio pegou para uso próprio, sem misturar isso com venda, despesa ou estoque à venda.

## Regras

1. **Compra rápida** (uma unidade): botão "Compra rápida" ao lado de "Nova compra", em uma tela só, com: título, categoria, condição, custo (R$), data, fornecedor (FOR-01, opcional), pagamento ("Pago agora" com forma, ou "A pagar" com vencimento) e "Mais detalhes" recolhido (frete, observação, procedência, preço anunciado). Usa por baixo o mesmo comando de criação de compra que o assistente atual usa (`create_acquisition_with_provenance`/`create_acquisition_with_items`), com tipo de compra individual, rateio direto e um item, sem RPC nova de criação. O assistente de 3 passos continua para lotes.
2. **Situações novas da unidade** em `inventory_items.operational_status`: `in_testing` "Em teste" e `own_use` "Uso próprio". Ajuste a restrição e todas as listas de situação nas funções, leitores e na tela (inclusive filtros do Estoque, alertas de unidade parada, BI-01/BI-03/BI-04 e exportações) para reconhecer as duas.
3. **Em teste:** vale como "Em manutenção" em todos os cálculos (não está à venda, continua no valor do estoque pelo custo). Transições: disponível/aguardando inspeção/em manutenção ↔ em teste.
4. **Uso próprio:** a unidade sai do estoque à venda e do valor do estoque pelo custo; não é venda, não é despesa, não muda caixa. Nos cálculos de lote (BI-03, D-28) e de estoque, trate exatamente como `discarded` (descartada) já é tratada hoje. Na tela de Retiradas e aportes (FIN-02), mostre à parte, por mês, "Retirado em produto: R$ X (custo)" com a lista das unidades, sem somar ao total retirado em dinheiro. Pode voltar para disponível com motivo obrigatório (estorno), e o histórico fica.
5. Mudança de situação por RPC idempotente com versão da unidade, data e motivo (obrigatório para uso próprio e para a volta), gravando no histórico de eventos que a unidade já tem. Unidade reservada, vendida, trocada ou descartada não muda por esse caminho.
6. Ficha da unidade e lista do Estoque: ação "Mudar situação" com as opções permitidas para a situação atual.

## Restrições

- Migration aditiva com timestamp `20261217150000` (depois do GAR-02, `20261217140000`, que pode ainda não estar na main). Guardas de patch normalizam `\r\n`. Comandos novos entram em `get_idempotent_command_result` e `abandon_idempotent_command` usando como âncora `'manage_mei_obligations', 'correct_sale_invoice', 'manage_fiscal_settings',` (verifique quantas vezes aparece na base e confira o número exato na guarda).
- Se testes ou roteiros existentes comparam listas exatas de situações, campos ou comandos, atualize-os no mesmo commit.
- Outras frentes em paralelo: INI-01 (Início), GAR-02 (garantias). Não mexa em `src/components/dashboard/` nem em garantias.
- Dados sintéticos. Commit sem push.

## Pronto quando

- Integração: compra rápida paga e a pagar (caixa e contas a pagar como no assistente), com e sem fornecedor; transições permitidas e recusadas; em teste mantém o valor do estoque; uso próprio tira do estoque e do valor, não muda caixa nem lucro por peça, e o lote se comporta como com unidade descartada; volta com motivo; RLS entre empresas.
- Unitários da tela (compra rápida, ação de situação, linha "Retirado em produto").
- Jornada no navegador em 320, 768 e 1280 px. Lint, typecheck, `npm test`, build e integrações afetadas verdes. CHANGELOG atualizado.
