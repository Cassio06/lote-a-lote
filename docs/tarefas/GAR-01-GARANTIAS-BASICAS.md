# GAR-01 · Garantias básicas por venda (D-12)

**Base:** `feat/bi04-fechamento`. **Executor:** Codex `gpt-6.3-astra`, high. **Revisão:** Claude Opus.
**Decisão:** D-12, aprovada em 12/12/2026: prazo manual por venda, vencimento, alerta antes do vencimento e registro de atendimento. Cobrança e integração com fabricante ficam fora.

## Regras

1. A garantia pertence à venda (direta ou convertida de reserva) e cobre as unidades dela. Peças entregues numa troca ficam fora desta versão; diga isso na tela se a jornada passar por lá.
2. Três estados distintos: **não informada** (padrão, inclusive nas vendas que já existem), **sem garantia** (escolha explícita) e **com garantia**.
3. Com garantia: prazo em dias ou meses, inteiro e maior que zero. O início é a data de entrega da venda. O vencimento é calculado no banco, inclusive no fim de mês (31/01 + 1 mês = 28 ou 29/02), e vale até o fim do dia no fuso da empresa. Termos em texto livre opcional.
4. A garantia pode ser informada depois da venda, na ficha, sem alterar o comando de venda. Corrigir cria uma nova versão com motivo; a anterior continua no histórico.
5. Unidade devolvida (NEG-04) deixa de estar coberta. Com todas devolvidas, a garantia aparece como encerrada por devolução e não gera alerta.
6. Atendimento: data, unidade coberta, descrição do problema, situação (aberto ou encerrado) e desfecho em texto. É append-only, com evento de encerramento próprio. Atendimento fora do prazo é permitido e fica marcado como fora da garantia. Registrar atendimento não mexe em caixa, estoque, custo nem lucro; a tela orienta a usar devolução ou despesa quando houver efeito.
7. Alerta: garantias que vencem nos próximos 30 dias e atendimentos abertos, calculados na leitura, sem job.

## Entrega

- Migration nova com tabelas, constraints, RLS e RPCs nos padrões do projeto: `security invoker` quando possível, `search_path = pg_catalog`, guardas 42501, grants só para `authenticated`, comandos idempotentes e recuperáveis, conflito de versão tratado.
- Serviço tipado, bloco de garantia na ficha da venda e lista com filtros (vencendo, vigentes, vencidas, atendimento aberto), com link para a venda. Siga a navegação e o padrão visual D-21 e use as skills do projeto. Celular e teclado incluídos.
- Comando pendente por resposta perdida segue o padrão das vendas.

**Fora do escopo:** cobrança, fabricante, anexos, notificações externas, garantia recebida do fornecedor e importação de garantias das planilhas.

## Provas

- **Unitárias e integração:** três estados, fim de mês e ano bissexto, fuso, correção com versão, devolução parcial e total, atendimento dentro e fora do prazo, reenvio idempotente, duas sessões concorrentes, isolamento entre empresas e papel sem permissão.
- **E2E novo** (`scripts/verify-gar01-app-supabase-e2e.mjs`), incluído no `ci-supabase.yml`: vender, informar garantia, ver o alerta, registrar e encerrar atendimento, recarregar, e o mesmo fluxo em largura de celular.
- E2E de NEG-02 e NEG-04 sem regressão; `npx tsc -b`, `npx eslint .`, `npx vitest run src` e `npm run build`.
