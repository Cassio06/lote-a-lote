# Contribuição e integração

Cássio aprova decisões de negócio e arquitetura e autoriza integrações. O Antigravity conduz a investigação preliminar, o diagnóstico, a implementação, a refatoração, os testes, a documentação técnica e os commits operacionais. O Codex define arquitetura e planejamento, valida requisitos, supervisiona o Git e faz a revisão independente.

## Ciclo de uma tarefa

1. O Codex agrupa incrementos relacionados em um prompt com base Git, requisitos, limites e critérios de aceitação. Cássio aprova decisões relevantes de produto ou arquitetura.
2. O Antigravity decide os detalhes técnicos rotineiros e reversíveis dentro do escopo. Entrega um checkpoint coerente com SHA, resumo, testes executados, evidências e limitações.
3. O Codex usa esse relatório como ponto de partida e concentra a revisão no diff, nas dependências relevantes e nas seções pertinentes do documento mestre. Prioriza segurança, integridade de dados e valores, arquitetura, regras de negócio e regressões. Reexecuta as verificações necessárias para os pontos críticos e amplia a cobertura conforme o risco.
4. O parecer cita a tarefa e o SHA revisado. O Codex agrupa achados relevantes em uma devolutiva. Achados P0/P1 exigem correção e nova revisão do diff afetado antes da integração.
5. Cássio autoriza a integração após o aceite pertinente. O Codex mantém no backlog e no registro de revisão um resumo conciso do estado e das pendências. O Antigravity atualiza a documentação técnica e os checkpoints da implementação.

## Checkpoints

- Use `feat/<tarefa>`, `fix/<tarefa>` ou `docs/<tarefa>`. Use `checkpoint/<tarefa>` para trabalho incompleto que precise de um ponto de recuperação, com pendências explícitas.
- Registre um commit por incremento coerente e revisável, antes de mudanças arriscadas quando houver um estado a preservar. Mantenha autores reais e reaproveite commits já feitos pelo Antigravity.
- Escreva o título em português com prefixo como `feat`, `fix`, `docs`, `refactor`, `test` ou `chore`. Em mudança funcional ou checkpoint, detalhe o que mudou, o motivo, a tarefa, os testes reais e seus resultados. Inclua limitações, alterações de schema, arquitetura ou interface quando pertinentes.
- Antes de registrar ou publicar, confira branch, status, diff, autoria, escopo e arquivos rastreados. Preserve mudanças do proprietário. Dê atenção especial a segredos e dados reais em changesets, fixtures, evidências e logs.
- Registre branch, SHA, parecer e estado da publicação. Verifique a referência remota após o push. Se falhar, reporte o motivo e se o commit ficou local.

## Critério de integração

O primeiro commit da `main` estabelece a referência documental autorizada. Para as próximas integrações, a proposta em D-20 exige PR com aceite técnico do Codex, autorização de Cássio e verificações pertinentes aprovadas no SHA final. A configuração de regras no GitHub depende da aprovação da política e da capacidade da conta.

Falhas críticas ou importantes bloqueiam a integração. Preserve o histórico compartilhado sem force-push. Use reversões auditáveis para correções já publicadas. Alterações de acesso e deploy dependem de autorização específica.

Dados de teste devem ser sintéticos ou anonimizados de forma verificável. Planilhas financeiras, fotos, backups, credenciais e dados de clientes ficam fora do Git e das evidências de PR. Fixtures tabulares de teste devem ter origem demonstrável e inclusão deliberada, pois o Git ignora formatos de importação por padrão.
