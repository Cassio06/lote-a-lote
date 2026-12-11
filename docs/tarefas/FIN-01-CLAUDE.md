# Prompt inicial — Claude Code

## Análise em Opus 5.5 High

Atue como Frontend Lead na primeira metade da FIN-01. Leia AGENTS.md, D-21 e [entrega e contrato](FIN-01-RETOMADA.md). Use as skills `hardware-manager-design-system`, `responsive-design` e `visual-quality-review` conforme a necessidade. Leia o frontend já aprovado a partir de `0fe667564fd27706453fbfbdeff7f9861d84862a`, priorizando aquisições, estoque, navegação e estilos. Inspecione o diff parcial de FIN-01 em `C:/Users/cassi/hardware-manager` em modo somente leitura. O Antigravity pode estar consolidando esse checkout. Registre quando uma observação é sobre o rascunho local.

- Analise telas e componentes atuais, incluindo consistência visual, legibilidade, navegação, acessibilidade, revisão antes de pagar, falhas/reconexão e os tamanhos de PC, notebook e S25 Ultra. Use Chromium local com dados sintéticos se houver ambiente apropriado. Registre o que foi visto em execução ou por inspeção.
- Decida os ajustes de UX para FIN-01. Classifique demais sugestões por impacto e dependência. Para cada ajuste escolhido, especifique estado afetado, arquivos UI, comportamento observável e teste. Dê prioridade à compreensão de caixa, valores previstos e resultado pendente. Preserve direção visual e selecione um incremento pequeno o suficiente para revisar junto com FIN-01.
- Entregue somente o parecer de análise e retorne ao Codex, sem editar a aplicação. Se notar necessidade de mudar contrato ou regra de negócio, apresente a evidência e a interface desejada para alinhamento.

## Implementação em Sonnet 5.5 High

Use o parecer de Opus e o SHA de backend/contrato confirmados pelo Codex. Abra `feat/fin-01-frontend` na base combinada, em worktree separado. Reaproveite os componentes parciais, principalmente os de obrigação e caixa. Execute os ajustes de FIN-01 selecionados no parecer e confirme a lista de arquivos antes de editar.

- Trabalhe em `src/components/finance/**` e nos testes de interface correspondentes. Encaminhe mudanças no shell, ícones compartilhados, adapters e tipos ao Antigravity quando estiverem sob responsabilidade dele.
- Mantenha os tipos, os centavos, a competência, a liquidação em data própria, a versão revisada e a reconciliação existentes. Sem novos cálculos financeiros na camada visual. Use fixtures apenas nos testes.
- Execute lint e tipos, os testes de UI pertinentes e Playwright com viewport desktop e a 320 e 390 px. Verifique formulário/revisão, lista e detalhe, teclado, erro recuperável, estado de resultado incerto e recarga. Declare a evidência obtida, o que foi emulado e o que dependeu de backend integrado.
- Entregue o SHA do frontend, patch restrito, testes e limitações para o Antigravity integrar e o Codex revisar.
