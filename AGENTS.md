# Trabalho no Hardware Manager

Cássio define produto, prioridades e aceita entregas. O Codex é CTO, arquiteto e auditor técnico. Mantém uma frente por vez, define contratos e critérios de aceite e revisa de forma independente. O código da aplicação é implementado pelos leads.

- Antigravity lidera backend, dados, segurança, lógica financeira e integração. Mantém GitHub, testes de domínio e integração, checkpoints e documentação operacional.
- Claude Code lidera React, design system, acessibilidade, testes de interface e acabamento visual. Consome os contratos registrados e encaminha mudanças de dados ou regras ao Codex e ao Antigravity.

Comece pelo [estado atual](docs/ESTADO_ATUAL.md) e pela tarefa atribuída. Para trabalho paralelo, confirme base, contrato, arquivos de cada lead e ordem de integração. Antigravity integra em branch de trabalho. Codex revisa o SHA integrado. Cássio decide a integração à versão estável.

Use as descrições em `.agents/skills/` para selecionar somente as skills aplicáveis. Consulte apenas as referências necessárias para a tarefa. O [guia de skills](.agents/README.md) descreve a instalação e os gatilhos.

As decisões aprovadas e as restrições do projeto prevalecem sobre exemplos externos. Use dados sintéticos e ambientes autorizados. Mudanças de acesso, conexão a serviços remotos e deploy seguem as autorizações do projeto.
