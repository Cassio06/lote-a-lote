# INI-01 · Indicadores do Início

Executor: Claude Sonnet. Revisão, publicação e CI: Claude Opus.

## Objetivo

Abrir o app e ver em poucos segundos como a empresa está: dinheiro em caixa, valor em estoque, reserva de imposto e limite do MEI. Sem banco novo: só leituras que já existem.

## Regras

1. Uma faixa de até **4 indicadores** no topo do Início, compacta (2 × 2 no celular, 4 em linha a partir de 1024 px):
   - **Caixa:** saldo atual da empresa e, embaixo, "Livre: R$ X" quando houver dinheiro em caixinhas (FIN-04, `query_cash_boxes`, campo `balances.free`). Use a mesma fonte de saldo que o Financeiro já mostra; não recalcule no cliente.
   - **Estoque:** valor de custo das unidades disponíveis em estoque e quantidade de unidades, da leitura que o Estoque/Início já usam. Se não houver leitura pronta com esse total, use a que existir mais próxima e registre a limitação; não crie RPC.
   - **Reserva de imposto:** saldo da caixinha `tax_reserve` e "Falta guardar: R$ X" do ano (`query_cash_boxes`, `missing`). Sem percentual cadastrado, mostrar "Configure a reserva" com link para o Financeiro.
   - **Limite do MEI:** percentual usado e restante (`query_fiscal_revenue`). Sem regime ou limite cadastrado, mostrar "Configure o limite" com link para o Financeiro. A cor segue a faixa de aviso (normal, atenção, perto, atingido).
2. Cada indicador é um link para a tela onde o número é explicado (Financeiro, Estoque).
3. Cada indicador carrega e falha de forma independente: se uma leitura falhar, só aquele cartão mostra "Não foi possível carregar" com "Tentar de novo"; sessão expirada segue o fluxo que o app já usa.
4. Não muda nada do que o Início já mostra hoje (lucro do mês da D-28, avisos do MEI, obrigações etc.); a faixa entra acima, sem empurrar os avisos para longe no celular (no máximo ~180 px de altura em 320 px).
5. Valores em reais formatados como no resto do app, sem casas decimais quando for maior que R$ 1.000 se o app já tiver esse padrão; senão, o padrão do app.
6. Visual D-26 (tema escuro), pt-BR simples, acessível (cada cartão com rótulo legível por leitor de tela). Use as skills de frontend do repositório (`.claude/skills/`) que se aplicarem.

## Pronto quando

- Unitários: os 4 cartões com dados, estados "Configure…", falha isolada de um cartão, links, sessão expirada.
- Verificação visual no navegador em 320, 768 e 1280 px sem estouro horizontal (Brave headless em `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe`, perfil temporário, fora de `dist/`).
- `npm run lint`, typecheck, `npm test` e `npm run build` verdes. CHANGELOG atualizado.
