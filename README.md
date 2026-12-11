# Hardware Manager

Gestão da revenda de hardware, da compra de um PC, kit ou lote à saída de cada peça e à apuração do resultado da operação.

**Status — início da fundação.** FND-01 autorizada para preparação local e interface responsiva mínima. Cássio confirmou o formato de acesso, a apuração mensal de vendas, parte das regras de troca e a direção visual. O documento mestre v0.3.1 e as decisões pendentes continuam como referência.

## Escopo do MVP

| Área | Entrega prevista |
|---|---|
| Aquisições e estoque | Origem de cada unidade, alocação de custos, avarias, manutenção, testes, preços e alertas |
| Negociações e financeiro | Reservas e sinais, vendas à vista e a prazo, trocas encadeadas, recebíveis, caixa e reversões auditáveis |
| Inteligência comercial | Lucro mensal, recordes, faturamento, margens, ROI, giro, rankings de produtos e lotes, recuperação de capital e evolução patrimonial |
| Migração e exportação | Importação seletiva de XLSX e CSV, histórico mensal, posição inicial conciliada, fotografias patrimoniais opcionais e exportação |
| Experiência e acesso | Interface em português para PC e celular, sessão privada, sincronização e detalhamento dos cálculos |

Garantias básicas e fotos privadas têm prioridade pendente de validação. A entrega inicial tem foco gerencial. O documento mestre define os limites do MVP e as evoluções posteriores.

## Documentação

| Documento | Conteúdo |
|---|---|
| [Documento mestre](DOCUMENTO_MESTRE.md) | Requisitos oficiais, critérios de aceitação e decisões pendentes |
| [Arquitetura proposta](docs/ARQUITETURA.md) | Viabilidade, desenho relacional, invariantes e riscos |
| [Decisões](docs/DECISOES.md) | Propostas para aprovação, responsáveis e momento da decisão |
| [Backlog](docs/BACKLOG.md) | Tarefas, dependências, aceites e evidências esperadas |
| [Revisões](docs/REVISOES.md) | Pareceres, verificações e checkpoints |
| [Guia de operação](docs/GUIA_OPERACAO.md) | Preparação da migração, conciliação, uso e recuperação |
| [Contribuição](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | Fluxo de trabalho, revisão e histórico por marco |

## Roadmap

1. Aprovar as decisões de arquitetura e do núcleo financeiro.
2. Montar ambiente local reproduzível, autenticação privada e fundação responsiva.
3. Entregar aquisições, estoque, inspeções e manutenção.
4. Entregar reservas, vendas, trocas, recebimentos, despesas e reversões.
5. Entregar relatórios, alertas e migração de dados com reconciliação.
6. Validar o fluxo integrado, sincronização PC/celular e restauração em ambiente separado.

Cássio decide as regras de produto e autoriza a integração. O Antigravity implementa e corrige. O Codex planeja, acompanha o Git, revisa e verifica a entrega de forma independente. As instruções de execução e configuração serão acrescentadas na fundação.
