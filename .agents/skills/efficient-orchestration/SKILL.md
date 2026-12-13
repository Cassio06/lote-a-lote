---
name: efficient-orchestration
description: Agrupa entregas e devolutivas do Hardware Manager entre Codex, Antigravity e Claude Code. Use ao planejar uma tarefa, delegar implementação ou encaminhar correções após revisão.
---

# Orquestração eficiente

1. Identifique a tarefa, a base Git, os requisitos aplicáveis e os critérios de aceite. Consulte as decisões pertinentes antes de abrir trabalho dependente de uma definição pendente.
2. Agrupe mudanças relacionadas por lead. Indique base, contrato, arquivos, cenários de teste e evidências. Antigravity cuida do backend e integra. Claude Code cuida do frontend e dos testes de interface. Codex coordena uma frente por vez.
3. Peça branch e SHA, resumo do diff, verificações executadas com resultados e pendências. Use essa evidência como ponto de partida para a revisão independente do Codex. Amplie a verificação conforme o risco.

Se a cota bloquear o Antigravity, o Codex pode assumir a tarefa conforme AGENTS.md. Confirme que o checkout foi liberado, preserve o checkpoint e registre o autor da implementação e quem fará a revisão independente.
4. Reúna achados em uma devolutiva priorizada. Encaminhe ao Cássio decisões de negócio ou arquitetura relevante. Retome pelo [backlog](../../../docs/BACKLOG.md) e pelos [pareceres](../../../docs/REVISOES.md) quando faltar contexto.

Consulte o [processo de contribuição](../../../CONTRIBUTING.md) apenas se precisar decidir sobre revisão ou integração.
