# FND-01 · Fundação local e interface responsiva

## Instruções para o Antigravity

Implemente o primeiro incremento do Hardware Manager, um sistema privado de gestão de revenda de hardware. Cássio aprovou iniciar pela fundação e aprovou a direção visual. A entrega precisa ser reproduzível no Windows e demonstrar como a aplicação se adapta a PC, notebook e celular. O Codex fará a revisão independente.

- **Repositório privado** [Cassio06/hardware-manager](https://github.com/Cassio06/hardware-manager)
- **Base de trabalho** `462d0ff740320ab5202f69dfecc8470000451ae3`, na branch `docs/dispositivos-e-trocas`
- **Branch da tarefa** `feat/fnd-01`

Inspecione `git status`, os arquivos de instrução e a branch antes de editar. Se for a primeira execução da tarefa, atualize a referência remota da base e crie a branch a partir do SHA indicado. Se a branch da tarefa já contiver trabalho, preserve-o e informe o SHA existente. Integração, deploy e mudança de acesso ficam sob autorização de Cássio.

## Escopo

1. Crie a base web no repositório existente com React, TypeScript em modo estrito, Vite e Tailwind. Use npm e mantenha um lockfile. O PC atual tem Node `26.13.1` e npm `11.20.0`. Verifique uma combinação suportada e documente as versões usadas e os pré-requisitos reais. Use uma estrutura de arquivos simples, com módulos somente quando houver responsabilidade concreta. [Node.js LTS](https://nodejs.org/en/about/previous-releases) · [Vite](https://vite.dev/guide/) · [Tailwind com Vite](https://tailwindcss.com/docs/installation/using-vite).
2. Entregue uma tela real de entrada em português, com nome do produto, título claro, estado inicial honesto e controle de tema `Sistema`, `Claro` e `Escuro`. O tema padrão acompanha o aparelho e a escolha manual persiste localmente. Guarde apenas preferências de interface. O comportamento continua utilizável se o armazenamento local estiver indisponível.
3. Aplique a direção visual registrada em [D-21](../DECISOES.md). Use superfícies grafite no modo escuro, azul cobalto para ações, verde para ganhos e âmbar para atenção. Garanta contraste, foco visível e rótulos compreensíveis sem depender só de cor. Use o espaço horizontal no PC e áreas confortáveis ao toque no celular. A navegação lateral e inferior cresce junto com os destinos reais.
4. Acrescente ao README as instruções para instalar, iniciar, verificar e compilar em Windows. Inclua configuração de exemplo apenas para variáveis efetivamente usadas, com valores públicos ou demonstrativos inofensivos. O ambiente local deve funcionar sem conta externa, chaves ou dados reais.
5. Entregue um teste de comportamento da interface, por exemplo alternar o tema e restaurar a preferência. Use o menor conjunto de ferramentas que cubra a regressão e documente os comandos.

**Limite da entrega.** Autenticação e sessão ficam em FND-02. Schema, migrations e autorização no banco ficam em FND-03. Dashboard financeiro, estoque, compras, trocas, importador, sincronização entre dispositivos e instalação PWA são tarefas futuras. A tela inicial deve refletir o estado disponível, com os controles e destinos que funcionam. O projeto começa sem planilhas, registros demonstrativos, cards de lucro preenchidos ou chamadas a serviços externos.

## Critérios de aceite

| Critério | Evidência esperada |
|---|---|
| FND-01.1 · Ambiente reproduzível · RNF-09/10 | `npm ci` funciona em cópia limpa usando o lockfile. `npm run dev` abre a tela inicial e o README permite repetir o fluxo. |
| FND-01.2 · Validação automatizada · RNF-10 | `npm run lint`, `npm run typecheck`, `npm test` em modo não interativo e `npm run build` executados com resultados registrados. O build e o carregamento da tela funcionam sem credenciais. |
| FND-01.3 · Interface responsiva · RNF-07/15 | Capturas de tela em desktop e celular, com viewport registrada. Conferir pelo menos 1280 px e 390 px de largura e uma largura estreita de 320 px para verificar que o conteúdo reflui. Testar tema, foco visível, teclado e toque ou emulação. Registrar quais dispositivos foram realmente verificados. |
| FND-01.4 · Integridade do Git · RNF-03 e CA-48 | Commits coerentes em `feat/fnd-01`, preservando a base e os arquivos do proprietário. Índice e diff sem segredos, dados reais, artefatos de build ou mudanças alheias à tarefa. |

## Devolutiva esperada

Envie resumo, arquivos alterados, versão das ferramentas, comandos com resultados, evidências da interface, falhas ou limitações, base e SHA final. Cada commit funcional deve indicar o que mudou, por que, a tarefa e as verificações realmente executadas. Se publicar a branch, confirme o SHA remoto e informe o resultado do push. Caso use PR para a revisão da tarefa, compare com a branch documental que contém a base, enquanto a `main` ainda estiver no marco inicial.

Se encontrar uma decisão de arquitetura ou negócio em aberto, descreva o bloqueio e preserve o escopo desta tarefa. Para requisitos e governança, leia o [documento mestre](../../DOCUMENTO_MESTRE.md), o [backlog](../BACKLOG.md) e o [guia de contribuição](../../CONTRIBUTING.md).
