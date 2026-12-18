# MENU-01 · Menu enxuto

Executor: Claude Sonnet. Revisão, publicação e CI: Claude Opus.

## Objetivo

Reduzir o menu de 10 para 7 itens sem apagar nenhuma tela. Telas parecidas passam a ser abas dentro de outra. Só frontend: sem banco, sem RPC nova, sem mudança em serviço.

## Regras

1. Menu principal (`src/app/navigation.ts`), nesta ordem: **Início, Estoque, Aquisições, Vendas, Financeiro, Inteligência, Importação**.
2. **Vendas** ganha abas no topo: "Vendas", "Reservas", "Trocas". Cada aba mostra a tela que existe hoje, sem mudar comportamento.
3. **Estoque** ganha abas: "Estoque" e "Alertas" (a tela de Alertas atual).
4. Os ids antigos (`reservas`, `trocas`, `alertas`) continuam aceitos em toda chamada interna de navegação (botões e links que hoje levam a essas telas, avisos do Início etc.): abrem o item pai com a aba certa já selecionada. Procure todas as chamadas no código e cubra com teste.
5. Celular: barra de baixo com **Início, Estoque, Vendas, Financeiro**; "Mais" com Aquisições, Inteligência e Importação. Abas de Vendas e Estoque roláveis na horizontal se não couberem, sem estourar a largura em 320 px.
6. A aba escolhida aparece no título/rota que o app já usa (se houver hash ou estado de URL, mantenha compatível com os ids antigos).
7. Acessibilidade: abas com `role="tablist"`/`tab`/`tabpanel`, setas do teclado, foco visível. Visual D-26 (tema escuro), pt-BR simples. Use as skills de frontend do repositório (`.claude/skills/`) que se aplicarem.

## Pronto quando

- Unitários: 7 itens no menu, ordem; abas de Vendas e Estoque; navegação pelos ids antigos abre o pai e a aba; barra do celular e "Mais".
- Testes existentes que esperam 10 itens ou os ids no menu atualizados no mesmo commit, sem apagar cobertura das telas.
- Verificação visual no navegador em 320, 768 e 1280 px sem estouro horizontal (Brave headless em `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe` com perfil temporário; não use `dist/`, que o build apaga).
- `npm run lint`, typecheck, `npm test` e `npm run build` verdes. CHANGELOG atualizado.
