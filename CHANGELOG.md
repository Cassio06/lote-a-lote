# Changelog

## Em planejamento

### Estornos, devoluções e descarte · 11/12/2026

- NEG-04 recebeu aceite técnico em `feat/neg-04`, SHA `c17427e`. Ajustes pós-venda preservam a venda original. Devoluções abrem um ciclo em avaliação, com custo rastreável. Reembolsos efetivos, recuperação de encargos e perdas por descarte aparecem nos recortes próprios de caixa e resultado gerencial.

### Confirmação e histórico de importações · 11/12/2026

- MIG-02 recebeu aceite técnico em `feat/mig-02`, SHA `4a059bd`. A confirmação grava apenas os registros legados selecionados, preserva a origem por arquivo, aba e linha, diferencia duplicidade e similaridade e permite consultar lotes após recarga. Os testes integrados confirmaram que a operação não gera lançamentos de caixa nem estoque. A conciliação e a abertura ficam para MIG-03.

### Prévia de planilhas · 11/12/2026

- MIG-01 recebeu aceite técnico em `feat/mig-01-integracao`, SHA `4fe471c`. O App prepara arquivos XLSX e CSV no navegador, permite conferir o mapeamento e selecionar linhas e mantém a origem dos dados. O E2E verificou a prévia sem chamadas à rede ou alterações no PostgreSQL. A gravação do histórico segue na MIG-02.

### Trocas e base visual · 11/12/2026

- NEG-03 recebeu aceite técnico em `feat/neg-03`, SHA `90f16bd`. A entrega inclui trocas encadeadas, rateio proporcional com ajuste manual, volta recebida na data efetiva e lucro por mês de revenda. O App integrado também inclui a base grafite/índigo e os ajustes de foco e contraste nos formulários. Cenários pendentes de decisão permanecem condicionados a D-07/D-22.

### Vendas e recebíveis · 11/12/2026

- NEG-02 recebeu aceite técnico na branch `feat/neg-02`, SHA `bd43660`. Inclui venda direta e por kit, conversão de reserva, recebimentos e encargos. A validação em Supabase real confirmou datas efetivas, saldo de parcelas e recuperação após perda de resposta sem caixa duplicado.

### Reservas e sinais · 11/12/2026

- NEG-01 recebeu aceite técnico em `31a8b3d`. Reservas retiram unidades do estoque disponível, sinais e devoluções aparecem no caixa, e a liberação exige tratar sinal pendente. A validação do App com Supabase confirmou a recuperação após perda da resposta.

### Contas a pagar e caixa efetivo · 11/12/2026

- FIN-01 recebeu aceite técnico em `5bb28f5`. Compras distinguem frete incluído, adicional e ausente. Obrigações, despesas e pagamentos parciais geram movimentos só na data efetiva. A confirmação protege contra reenvio e a busca paginada permite liquidar custos diretos antigos. A validação independente incluiu o App conectado ao Supabase efêmero.

### Equipe de desenvolvimento e ferramentas de frontend · 11/12/2026

- Claude Code assume o frontend. Antigravity lidera backend e integração. Codex define contratos e revisa o resultado integrado. O [estado atual](docs/ESTADO_ATUAL.md) registra responsáveis, checkpoints e retomada.
- O ambiente de frontend do Claude Code tem cinco skills oficiais e cinco específicas do projeto. As entradas do Claude reaproveitam o conteúdo compartilhado. Playwright CLI 0.1.26 e Chromium foram exercitados em sessão local.

### Inspeção, avarias e manutenção · 11/12/2026

- EST-03 recebeu aceite técnico na branch de trabalho. Inspeções, avarias, testes e reparos ficam no histórico da peça. Gastos diretos pré-venda entram uma única vez no custo total. A revisão confirmou validação de dados, precisão monetária e concorrência.

### Consulta de estoque e histórico de preços · 11/12/2026

- EST-02 recebeu aceite técnico na branch de trabalho. A entrega inclui busca, filtros, totais de estoque físico e disponível, detalhe com origem navegável e alteração auditável de preço anunciado. A revisão confirmou a proteção contra sobrescrita concorrente e a distinção entre datas válidas e idade indisponível.

### Aquisições e alocação de custos · 11/12/2026

- EST-01 recebeu aceite técnico na branch de trabalho. O cadastro de aquisições registra unidades físicas e sua origem, permite alocação manual ou proporcional em centavos ou registro pendente, e recupera confirmações de resultado incerto. A validação nos aparelhos físicos e a integração à `main` estão pendentes.

### Protótipo das jornadas · 11/12/2026

- A UX-01 recebeu aceite técnico no SHA `79e8ed5` após a verificação de navegação, filtros, importação seletiva, vínculos e caixa no protótipo. A validação das jornadas por Cássio e a decisão sobre alocação de custo dos lotes antecedem a implementação de compras e estoque.

### Ferramentas de agentes · 11/12/2026

- Configuradas seis skills oficiais com revisões fixadas e cinco skills do projeto para Codex e Antigravity. O [guia de uso](.agents/README.md) documenta os gatilhos e a restauração local, incluindo Playwright CLI e Chromium.

### Início da fundação · 11/12/2026

- Cássio aprovou a direção visual e autorizou o primeiro incremento de fundação em branch de trabalho.
- O Antigravity implementou a base local em React, TypeScript, Vite e Tailwind, com navegação responsiva e controle de tema. O Codex verificou instalação limpa, lint, tipos, nove testes e build. FND-01 foi aprovada tecnicamente com uma observação não bloqueante na branch de trabalho.

### Esclarecimentos de uso e troca · 11/12/2026

- Aprovado o acesso pelo navegador com um login e dados sincronizados no Galaxy S25 Ultra, no PC atual e no notebook, com internet para confirmar operações.
- Confirmadas trocas com várias peças entregues e recebidas em uma negociação. O gasto da compra pertence ao mês da compra. Na troca de uma peça por outra, o lucro final pertence ao mês de revenda. A apuração de vendas em meses diferentes e a atribuição por lote aguardam validação.
- Documento mestre v0.3.1 registra a apuração mensal por peças vendidas, o lucro da troca de uma unidade por outra no mês da revenda e a recuperação do investimento em métrica separada. Acrescentados CA-50 e CA-51.

### Marco documental inicial · 11/12/2026

- Preservada a versão 0.3.0 do documento mestre fornecido pelo proprietário.
- Registrados arquitetura proposta, decisões pendentes, backlog, critérios de revisão e guia inicial de operação.
- Preparados README, processo de contribuição, templates de issue e PR e exclusões de dados locais.

O marco inicia a Fase 0. A numeração do documento mestre identifica revisões dos requisitos. Versões da aplicação serão registradas após entregas verificadas.
