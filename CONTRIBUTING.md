# Contribuição e integração

Cássio aprova decisões de negócio e arquitetura e autoriza integrações. O Antigravity implementa funcionalidades, correções, migrations e testes. O Codex especifica, faz a revisão independente, executa verificações seguras e mantém a documentação e os checkpoints do Git.

## Ciclo de uma tarefa

1. O Codex identifica tarefa, requisitos, decisões aprovadas, base Git, escopo, cenário de teste e critérios de aceitação. Registra o prompt de implementação após a aprovação pertinente.
2. O Antigravity abre uma branch a partir da base combinada e registra incrementos coerentes. Entrega SHA ou PR com testes executados, resultados, limitações e evidências de interface quando aplicável.
3. O Codex compara base e alvo, revisa código, dados, segurança, comportamento, acessibilidade e testes conforme o escopo. Reexecuta as verificações pertinentes em ambiente de desenvolvimento/testes e registra comando, resultado e lacunas.
4. O parecer cita a tarefa e o SHA revisado. Achados P0/P1 exigem correção e nova revisão. Um novo SHA precisa de revisão do diff adicional e das verificações afetadas antes de integrar.
5. Cássio valida o comportamento e autoriza a integração conforme a política aprovada. O Codex registra o marco no backlog, no changelog e nas revisões.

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
