# FOR-01 · Fornecedores e procedência das compras

Decisão D-35. Executor: Codex. Revisão, publicação e CI: Claude.

## Objetivo

Saber de quem cada compra veio, sem cadastro duplicado, e guardar a procedência das compras de pessoa física e de usados. Hoje a compra só tem um nome solto na conta a pagar.

## Regras

1. **Fornecedor** (`suppliers`): nome (1–160), tipo `person` (pessoa física) ou `company` (empresa), CPF ou CNPJ opcional (só dígitos, com dígitos verificadores válidos para o tipo), telefone opcional (até 30), cidade opcional (até 80), observação opcional (até 500), arquivado sim/não, `version`. RLS forçada, leitura do dono, escrita por RPC security definer idempotente (`manage_suppliers`: criar, editar com versão, arquivar/reativar). Nada é apagado.
2. **Sem duplicidade:** CPF/CNPJ único por empresa quando informado (o servidor recusa e devolve o fornecedor existente). Antes de criar, a tela mostra fornecedores com nome parecido (comparação sem acento, sem caixa e sem espaços repetidos) e pergunta "É um destes?".
3. **Compra ligada ao fornecedor:** coluna opcional `supplier_id` em `acquisitions`. O cadastro de compra ganha o campo "Fornecedor" (buscar existente ou criar rápido só com nome e tipo), opcional. O fornecedor da compra pode ser trocado depois por RPC idempotente, sem mexer em valores, custos, contas a pagar, estoque ou fechamentos. Compras antigas ficam sem fornecedor.
4. **Procedência:** campo opcional `provenance_note` (até 1000) na compra, com o texto de ajuda "Como você comprou: de quem, recibo, nota, conversa, número de série. Comprovante de Pix não substitui nota fiscal." Editável depois pela mesma RPC do item 3.
5. **Aproveitar o histórico:** lista "Nomes usados em compras antigas" com os `counterparty_name` distintos das contas a pagar de fornecedor de compras sem `supplier_id`; botão "Criar e ligar" cria o fornecedor (ou usa o parecido escolhido) e liga as compras daquele nome. Nada é feito automaticamente.
6. **Ficha do fornecedor:** total comprado, número de compras, última compra e lista das compras (com link).
7. CPF/CNPJ aparecem mascarados nas listas (ex.: `***.456.789-**`) e completos só na ficha. Não entram em CSV nem em logs.

## Tela

- Compras: aba "Fornecedores" dentro da tela de Compras (sem item novo de menu), com busca, novo fornecedor, ficha, arquivar, e a lista de nomes antigos.
- Cadastro e detalhe da compra: campo "Fornecedor" e "Procedência".
- Visual D-26, 320 px para cima, pt-BR simples.

## Restrições

- Migration aditiva depois de `20261217120000`; guardas de patch normalizam `\r\n`; comandos novos entram em `get_idempotent_command_result` e `abandon_idempotent_command` usando como âncora o trecho já existente na base.
- Se testes ou roteiros existentes comparam listas exatas de campos de compra ou comandos, atualize-os no mesmo commit.
- Dados sintéticos (CPF/CNPJ de teste gerados com dígito válido, nunca reais). Branch `feat/for01-fornecedores`, commit sem push.

## Pronto quando

- Integração: RLS entre empresas; CPF/CNPJ inválido recusado; duplicado recusado com o existente devolvido; editar com versão antiga recusado; ligar/trocar fornecedor e procedência sem mudar valores nem fechamento; "Criar e ligar" liga só as compras daquele nome; arquivado some da busca do cadastro mas continua nas compras antigas.
- Unitários: validação de CPF/CNPJ, normalização de nome, sugestão de parecidos, máscara.
- Jornada no navegador em 320, 768 e 1280 px. Lint, typecheck, `npm test`, build e integrações afetadas verdes. CHANGELOG atualizado.
