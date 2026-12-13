---
name: visual-quality-review
description: Revisa visualmente interfaces do Hardware Manager com screenshots e validação no navegador de alinhamento, acessibilidade, ergonomia e acabamento.
---

Identifique o SHA e a jornada alterada. Exercite a interface em ambiente local autorizado com dados sintéticos. Use o Playwright fixado em [Agent Skills](../../README.md) e as larguras pertinentes ao fluxo.

- Para cada achado, registre tela, largura, tema, ação, impacto e evidência. Priorize conteúdo cortado, toque acidental, salto de layout, contraste, ordem de foco, erro invisível e rotas ou ações inacessíveis.
- Capture os estados que mudaram, incluindo vazio ou erro quando pertinentes. Confira texto e semântica via snapshot, teclado, foco visível e nome dos controles. Compare espaçamento, alinhamento, hierarquia e consistência com telas próximas.
- Guarde capturas sem informações privadas e fora do Git por padrão. Distinga observação visual, teste funcional e verificação em dispositivo físico.
