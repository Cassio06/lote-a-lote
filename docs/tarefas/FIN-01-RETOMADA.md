# Próxima entrega — Financeiro de compras

O escopo e a decisão de trabalho da [FIN-01](FIN-01.md) continuam vigentes. A próxima entrega consolida o código local de compra com frete, obrigações, pagamentos parciais, gastos diretos já atribuídos e caixa efetivo. A MIG-01 permanece preservada no seu checkout.

## Contrato de integração

As fontes de tipos são `src/finance/types.ts`, `src/domain/finance.ts`, `src/domain/contracts.ts` e `src/acquisitions/types.ts` do checkpoint de backend. Antigravity publica um SHA com esses arquivos e a interface parcial existente, com autoria preservada. Codex confirma o contrato para o Claude. Ajustes de precisão ou campos descobertos antes do checkpoint atualizam as fontes e o registro da revisão no SHA.

- `queryOverview(companyId, query?)` fornece totais de caixa da empresa e do recorte, obrigações, movimentos e custos diretos elegíveis. Exibir o recorte e a data efetiva corretamente. Sem saldo inicial reconciliado, mostrar o líquido dos movimentos registrados.
- `getObligationDetail(companyId, obligationId)` fornece saldo, status, origem, versões e liquidações. `createObligation(input)` abre a obrigação, opcionalmente com pagamento inicial. `recordSettlement(input)` recebe valor exato, data efetiva e a versão que a pessoa revisou. Tratar datas ausentes e centavos sem formatação que altere valores.
- `FinanceResult<T>` separa êxito e erro tipado. Tratar `session_expired`, `forbidden`, `validation`, `duplicate_link`, `idempotency_conflict`, `command_abandoned`, `version_conflict`, `not_found`, `network` e `unknown`. Para conflito de versão, recarregar e exigir nova revisão. Após erro incerto, usar a chave original e `checkCommandResult`. `in_progress` continua aguardando. `not_found` isolado não prova ausência definitiva. Retentar o mesmo conteúdo ou resolver pelo fluxo de abandono existente antes de liberar nova confirmação.
- Antigravity possui `supabase/**`, `src/finance/**`, domínio, serviços, tipos de aquisições/estoque, integração e testes de banco. Mantém `src/App.tsx`, `src/app/navigation.ts` e `src/components/Icons.tsx` nesta entrega. Claude possui `src/components/finance/**` e testes de componente associados após receber a base. Ajuste na interface de aquisição exige combinar um arquivo e transferir sua edição explicitamente. Preservar todo o diff parcial nos checkouts originais.
- O Antigravity estabiliza o contrato em `feat/fin-01`. A análise do Claude começa em checkout separado e pode ler a interface parcial em modo somente leitura. A implementação do Claude parte do SHA combinado em `feat/fin-01-frontend`. Antigravity integra a contribuição na branch `feat/fin-01` e reexecuta CI. Codex revisa base e SHA integrado de forma incremental. Cássio autoriza o aceite e a integração estável.

## Aceite integrado

1. Frete adicional de R$ 50 sobre R$ 1.000 resulta em base distribuível de R$ 1.050, com valores separados. Cubra frete incluído, zero, vazio e compra legada. Pagamento altera saldo e caixa na data efetiva e preserva custo. Gasto direto já atribuído fica vinculado uma vez.
2. Supabase efêmero com dados sintéticos confirma rollback, duas liquidações parciais, concorrência, reenvio idêntico, tentativa divergente e isolamento entre empresas. Confira precisão de totais acumulados na fronteira de centavos e que o escopo do usuário revogado seja bloqueado.
3. Em desktop e até 320 px, exercitar compra, tela financeira, estados vazio/erro, revisão vinculada à versão, reenvio ou retomada após resposta incerta e detalhe com origem. Verificar foco, teclado, tema e overflow. Informar emulação e pendência de dispositivo real.
4. Entregar SHAs dos dois leads, SHA integrado verificado e testes do SHA com resultados e limites. O parecer do Codex considera segurança, dados, regras, regressões e telas nos cenários alterados.
