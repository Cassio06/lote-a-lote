# Trabalho no Hardware Manager

Cássio define produto, prioridades e aceita entregas. O Codex é CTO, arquiteto e auditor técnico. Mantém uma frente por vez, define contratos e critérios de aceite e revisa de forma independente. Os leads implementam o código na rotina.

- Antigravity lidera backend, dados, segurança, lógica financeira e integração. Mantém GitHub, testes de domínio e integração, checkpoints e documentação operacional.
- Claude Code lidera React, design system, acessibilidade, testes de interface e acabamento visual. Também apoia Antigravity em tarefas técnicas, incluindo integração e testes de ponta a ponta, com arquivos e critérios de aceite definidos. Consome os contratos registrados e encaminha mudanças de dados ou regras ao Codex e ao Antigravity.

Quando o limite de uso bloquear o Antigravity, Cássio autoriza o Codex a assumir temporariamente a implementação, os testes e a integração da tarefa atribuída a ele. Retome do checkpoint existente, confirme que a outra sessão deixou de editar o checkout e registre a autoria real. Reserve o aceite do código escrito pelo Codex para revisão independente.

Comece pelo [estado atual](docs/ESTADO_ATUAL.md) e pela tarefa atribuída. Para trabalho paralelo, confirme base, contrato, arquivos de cada lead e ordem de integração. Antigravity integra em branch de trabalho. Codex revisa o SHA integrado. Cássio decide a integração à versão estável.

Use as descrições em `.agents/skills/` para selecionar somente as skills aplicáveis. Consulte apenas as referências necessárias para a tarefa. O [guia de skills](.agents/README.md) descreve a instalação e os gatilhos.

As decisões aprovadas e as restrições do projeto prevalecem sobre exemplos externos. Use dados sintéticos e ambientes autorizados. Mudanças de acesso, conexão a serviços remotos e deploy seguem as autorizações do projeto.
