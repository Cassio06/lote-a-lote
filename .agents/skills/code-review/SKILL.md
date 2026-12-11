---
name: code-review
description: Revisa diffs, commits e PRs do Hardware Manager com foco em bugs, regressões, controles de segurança, integridade de dados, arquitetura e critérios de aceite. Use quando houver uma entrega ou correção pronta para parecer independente.
---

# Revisão incremental

1. Fixe a base e o SHA entregue. Leia o relatório do lead responsável, o diff e os contratos diretamente afetados. Confronte a mudança com os critérios da tarefa e as decisões pertinentes.
2. Priorize perda ou duplicação de dados, autorização e isolamento por empresa, valores financeiros, migrações, concorrência, retries e regressões de uso. Quando houver impacto financeiro, aplique também `financial-integrity`.
3. Reexecute verificações defensivas e não destrutivas nos pontos críticos. Use ambientes locais ou efêmeros e dados sintéticos. Para alterações de banco ou de autorização, verifique também as evidências de integração pertinentes no SHA avaliado.
4. Liste achados por prioridade com arquivo e linha, impacto, evidência e condição de correção. Registre os testes e as limitações no [parecer](../../../docs/REVISOES.md). P0/P1 ou evidência crítica insuficiente bloqueiam o aceite. Em nova rodada, revise o diff corrigido e confira o SHA final.
