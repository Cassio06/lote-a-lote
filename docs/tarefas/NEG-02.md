# NEG-02 · Vendas, conversão de reserva e recebíveis

Base técnica `31a8b3df2cc448da567c342dbe747aa1ce9249b5` em `origin/feat/neg-01`. Escopo RF-05 e CA-06/08/11/15/20/22/50 do [documento mestre](../../DOCUMENTO_MESTRE.md). Esta etapa entrega a primeira venda completa. Trocas, estornos e devoluções pós-venda seguem NEG-03 e NEG-04.

## Regras de trabalho

- A venda é reconhecida quando a entrega ou saída é confirmada. A competência da compra e a data de cada pagamento efetivo ficam próprias. Preço de anúncio é referência. No detalhe da venda, separar bruto, desconto, valor cobrado do cliente, taxa, frete suportado, receita líquida, custo e lucro. Previsão de parcela informa o vencimento e não gera caixa.
- O valor cobrado após desconto determina o recebível. Taxas e frete suportados reduzem a receita líquida uma vez. Pagamentos desses encargos afetam o caixa quando ocorrerem. Se a taxa for descontada no próprio recebimento, registrar as componentes vinculadas e garantir que o líquido do caixa seja a entrada real. Evitar dupla cobrança de taxa ou valor duplicado de venda.
- Gravar por unidade o valor bruto, desconto, despesas atribuídas, custo-base e custo direto vigentes no momento da venda, com origem. O rateio deve fechar em centavos com desempate determinístico. Custo desconhecido fica nulo e mantém o lucro indisponível, sem bloquear venda, receita ou recebimento. Expor vínculos que permitirão calcular lucro por aquisição em BI-01.
- Converter reserva vigente e ativa inteira neste incremento. Conferir versão, conjunto de unidades e sinais líquidos de devoluções. Consumir a reserva uma vez e carregar referências aos pagamentos anteriores. Se a venda ficar abaixo do sinal líquido, exigir tratamento explícito do excedente antes de converter. O sinal só entrou no caixa na data original. Reservas vencidas continuam sob o tratamento da NEG-01. A venda direta exige unidade disponível.
- Usar a mesma trilha de caixa de FIN-01 e NEG-01. Preservar o histórico de reservas e a origem por peça. Aplicar autorização por empresa, transação única e chaves idempotentes comprováveis, inclusive resultado incerto após recarga.

## Contrato e divisão de arquivos

| Operação | Entrada a revisar | Resultado esperado |
| --- | --- | --- |
| Consultar vendas, detalhe e elegibilidade | Empresa, filtros/paginação ou IDs | Unidades e reservas elegíveis com versões e origem. Detalhe navegável com venda, preços, encargos, recebíveis e liquidações vindos do servidor. |
| Confirmar venda | Empresa, chave, data de entrega, unidades/versões, valores e, na conversão, reserva/versão; pagamento inicial e previsões explícitos quando presentes | Venda, linhas financeiras, saídas físicas, recebíveis e vínculo ao sinal em transação única. Pagamento inicial cria caixa por valor e data efetivos. |
| Receber ou liquidar encargo | Empresa, chave, venda/versão, vínculo ao saldo, valor/data, meio opcional | Atualiza saldo e cria movimentos efetivos rastreáveis. Valida limite no servidor, inclusive sob concorrência. |
| Reconciliar | Empresa, comando e chave | Preservar a chave opaca, o fluxo de recibo ou abandono definitivo e a distinção de sessão expirada, indisponível, versão, validação, rede e resultado incerto. |

- Antigravity publica primeiro os tipos e a interface da seção em `src/sales/types.ts`. O checkpoint só define contrato compilável e semânticas, com documentação do nome final e das fontes reaproveitadas de reservas, estoque e financeiro. Antigravity possui domínio, migrations, serviços, testes de banco e integração App/Financeiro. Claude Sonnet 5.5 High possui `src/components/sales/**` e testes de interface a partir do contrato confirmado, em worktree separado.
- Codex confirma o checkpoint e distribui as duas frentes. Antigravity integra nas branches de trabalho, com autores, CI, Supabase efêmero e App real. Após integrar, Codex valida e Cássio confere a jornada no aparelho.

## Critérios de aceite

1. Venda de R$ 900 com taxa de R$ 30, custo-base de R$ 600 e reparo de R$ 50 resulta em receita líquida de R$ 870 e lucro de R$ 220. Exercitar taxa retida no recebimento e taxa liquidada em separado. Em venda a prazo, receita e recebimento de meses diferentes mantêm seus períodos e efeitos.
2. Reserva de R$ 1.500 com sinal de R$ 500 converte uma vez, reconhece a receita na entrega, deixa R$ 1.000 a receber e preserva a entrada de R$ 500 original. Após receber o restante, caixa acumulado de R$ 1.500 e saldo zero. Cubra devolução prévia parcial do sinal, confirmação duplicada e conflito de versão.
3. Kit fecha descontos e encargos até o último centavo, com origem por unidade. Peças do mesmo PC podem realizar resultados de R$ 500 e R$ 1.000 em meses distintos, totalizando R$ 1.500. Custo ausente é sinalizado, inclusive quando parte do kit tem custo conhecido.
4. Duas vendas da mesma unidade têm uma vencedora. Falha, reconsulta, resposta perdida e reenvio conservam consistência, sem repetição de receita, caixa, linha ou saída. Teste sobrepagamento, versão obsoleta, duas empresas e vínculo revogado no Supabase real.
5. Exercitar venda simples, kit, conversão, recebimento e retentativa no App em 320 px e desktop, com dados sintéticos, teclado e foco. Publicar SHA, CI e as limitações da validação.
