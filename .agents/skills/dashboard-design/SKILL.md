---
name: dashboard-design
description: Projeta dashboards, gráficos, rankings e relatórios financeiros do Hardware Manager com noção de período, cobertura e origem dos dados.
---

Consulte RF-11, a seção 4.5 e os critérios de aceite BI pertinentes no [documento mestre](../../../DOCUMENTO_MESTRE.md). Use os contratos de métricas revisados pelo Codex e os dados entregues pelo Antigravity.

- Separe lucro gerencial de caixa, realizado de projeção, legado de operação atual e meses parciais de fechados. Preserve competência, status da fonte, cobertura e filtros na passagem de cartão ou gráfico ao detalhe.
- Trate valor indisponível, valor zero, período sem vendas e resultado negativo como estados distintos. Use BRL e percentuais com os formatadores existentes. Não derive um indicador financeiro novo na camada visual.
- Para margem, ROI, giro e rankings, mostre período, base e tamanho de amostra quando fornecidos. Inclua resumo acessível ou tabela equivalente para gráficos. Teste reconciliação entre tela, origem e exportação com fixtures sintéticas.
