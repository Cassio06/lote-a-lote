# MVP-01 · Jornada compra → troca com volta → venda da recebida → Painel

**Branch:** `test/mvp01-jornada-compra-troca-venda`, criada a partir de `test/mvp01-ca46-retorno-painel` (`1bcfef5`).
**Critérios:** MVP-01 (fluxo completo de compra, troca e venda), CA-51 e §4 do documento mestre (troca 1:1 e lucro no mês da revenda), CA-46 (Painel com recorte).

## Lacuna

Cada etapa já tem prova isolada: a compra pela interface em `verify-fin01`, a troca em `verify-neg03` (CA-51, 320 px), a venda em `verify-neg02` e o Painel em `verify-bi01`. Nenhum script encadeia as quatro etapas sobre a mesma unidade, dentro do App.

## Cenário (valores do CA-51, independentes do cálculo do App)

Use uma única empresa sintética, com dados criados só pela interface do App. O banco serve apenas para conferir, sem seed de aquisições, trocas ou vendas.

1. **Compra (mês M1):** em "Nova aquisição", registre uma placa (categoria GPU) com custo de **R$ 1.000,00**, paga em M1. Siga o fluxo de `verify-fin01`.
2. **Troca 1:1 com volta (mês M1):** em Estoque, use "Trocar unidade" na placa comprada. Entregue a placa e receba outra placa (GPU) mais **R$ 300,00** de volta, recebidos na data efetiva D1 dentro de M1. Siga o fluxo CA-51 de `verify-neg03`.
3. **Venda (mês M2 ≠ M1):** venda a placa **recebida** por **R$ 900,00** à vista, sem taxa nem despesa. Siga `verify-neg02`.
4. **Painel (móvel, 320 ou 390 px):** aplique o recorte mínimo: competência M2 e categoria GPU. Abra um ranking e volte, mantendo as asserções de foco e filtro já provadas em CA-46.

Escolha M1 e M2 pelas datas que o App aceita (por exemplo, M2 = mês atual e M1 = mês anterior, se compra e troca aceitarem datas retroativas). Se o App não aceitar a combinação de datas, relate antes de improvisar.

## Asserções obrigatórias

As constantes esperadas vêm escritas no script, nunca lidas do App.

- **Linhagem (banco):** a unidade vendida é a recebida na troca. A troca liga a unidade entregue, que é a comprada, à recebida. A unidade comprada sai do estoque pela troca, não por venda. Há exatamente uma troca e uma venda.
- **Custo reconhecido uma vez:** a soma do custo atribuído e reconhecido na cadeia é R$ 1.000,00. A recebida carrega **R$ 700,00** (1.000 − 300). Nenhum outro lançamento de custo existe para as duas unidades.
- **Caixa por data efetiva:** há exatamente uma entrada de **R$ 300,00** em D1 (a volta), uma entrada de **R$ 900,00** na data da venda e uma saída de **R$ 1.000,00** na data do pagamento da compra. O valor integral da troca nunca entra no caixa.
- **Lucro por competência:** o lucro realizado é **R$ 200,00** em M2 e **R$ 0,00** (ou ausente) em M1. Confira no banco ou pelo RPC de leitura e também na tela do Painel com recorte M2 + GPU.
- **Painel:** o valor exibido em M2 + GPU é R$ 200,00. Depois de abrir e fechar um ranking, a volta preserva a competência, a categoria e o foco em `#conteudo-principal`, como em CA-46. Restaurar a rolagem ou o cartão não entra.
- **Console:** zero erros inesperados.

## Entrega

- Novo script `scripts/verify-mvp01-jornada-app-supabase-e2e.mjs`. Copie ou importe os helpers dos scripts existentes. Se a duplicação for grande, um helper compartilhado só para scripts é aceitável. Não mexa nos outros scripts além do necessário.
- Nova etapa em `.github/workflows/ci-supabase.yml`, logo após a do CA-17, com as mesmas variáveis.
- Não mude código da aplicação. Se a jornada expuser defeito real, por exemplo lucro na competência errada, custo duplicado ou volta fora da data efetiva, pare e relate o passo, o esperado e o obtido.

## Pronto quando

- `node --check` e `npx eslint` no script passam.
- O script roda verde em Supabase local descartável, com stack próprio, e o stack é encerrado ao final.
- Um commit `test(mvp-01): ...` com corpo descrevendo o cenário, os números esperados, os testes rodados e as limitações.
