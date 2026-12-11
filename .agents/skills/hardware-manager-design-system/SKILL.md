---
name: hardware-manager-design-system
description: Aplica a identidade visual do Hardware Manager ao criar telas, componentes ou tokens e ao manter os temas claro e escuro.
---

Em [D-21](../../../docs/DECISOES.md), preserve grafite no tema escuro, cobalto nas ações, verde para ganhos e âmbar para atenção. Use os tokens `--hm-*` e a tipografia de sistema de [src/index.css](../../../src/index.css). Preserve os modos Sistema, Claro e Escuro e os padrões que já funcionam no aplicativo.

- Antes de criar um componente, procure o equivalente no fluxo mais próximo. Reaproveite hierarquia de ações, campos, foco, espaçamento e tratamento de erro.
- Use números tabulares e alinhamento consistente em colunas monetárias. Combine cor com rótulo ou ícone em estados que precisam ser entendidos sem cor.
- Use português direto e rótulos de negócio. Mostre proveniência, pendências e ações úteis quando relevantes. Valide contraste e foco nos dois temas.
