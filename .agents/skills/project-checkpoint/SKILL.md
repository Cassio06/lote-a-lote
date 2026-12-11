---
name: project-checkpoint
description: Registra checkpoints Git auditáveis do Hardware Manager. Use ao preparar commits, branches, pushes, pareceres ou atualizações de changelog vinculados a uma entrega.
---

# Checkpoint do projeto

1. Identifique tarefa, branch e SHA de base. Antes do commit, confira diff, autoria e escopo. Preserve alterações do proprietário e exclua credenciais, dados reais, evidências sensíveis e artefatos locais.
2. Separe incrementos coerentes em branches de trabalho. O Antigravity registra commits operacionais. Reuse commits existentes e preserve os autores reais. Trabalho incompleto fica identificado na branch e no checkpoint.
3. Use prefixo e título em português. Registre motivo, requisito, verificações executadas e resultados. Inclua limitações e mudanças relevantes de banco, arquitetura ou interface.
4. Registre branch, SHA, parecer e resultado do push. Confirme a referência remota e atualize backlog, revisão e changelog quando o marco alterar seu estado.

Siga o [guia de contribuição](../../../CONTRIBUTING.md). A integração na `main` depende da autorização de Cássio e do parecer sobre o SHA final. Preserve o histórico compartilhado.
