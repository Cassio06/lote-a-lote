# Hardware Manager — Documento mestre do projeto

**Versão:** 0.3.7 · decisões do MVP aprovadas
**Data:** 11/12/2026  
**Produto:** gestão de uma empresa de revenda de hardware  
**Product Owner:** Cássio Filipe Meireles de Carvalho Braga  
**Liderança técnica e revisão:** Codex  
**Backend e integração:** Antigravity\
**Frontend e UX:** Claude Code

> Este documento é a referência de requisitos do projeto. As decisões aprovadas estão descritas nas seções correspondentes e no [registro de decisões](docs/DECISOES.md). Cássio valida as propostas da seção 16 antes da implementação. Mudanças aprovadas recebem nova versão e registro.

---

## 1. Visão, objetivos e escopo

### 1.1 Problema

O negócio adquire computadores completos, kits, lotes e componentes isolados para revenda. Uma negociação pode originar vários itens vendidos separadamente, peças reservadas, pagamentos parciais, manutenções e trocas sucessivas. O controle manual dificulta saber quanto capital está investido, quanto já foi recuperado, quanto ainda está a receber, quanto foi efetivamente lucrado e quando é necessário reduzir preços.

### 1.2 Objetivo do produto

Centralizar toda a operação em um sistema simples, confiável e rastreável que acompanhe cada peça desde a aquisição até a venda ou outra destinação, vinculando custos, condições, manutenções, negociações, pagamentos, garantias e indicadores.

### 1.3 Objetivos específicos

- Saber a origem e o histórico de qualquer unidade física do estoque.
- Registrar o custo real de cada compra e distribuir custos entre componentes sem alterar o total.
- Acompanhar a recuperação de capital e a rentabilidade de cada aquisição, inclusive em cadeias de trocas.
- Diferenciar estoque disponível, reservado, em manutenção, vendido e descartado.
- Registrar despesas, recebimentos, repasses, valores pendentes e garantias.
- Descobrir produtos de baixo giro e quanto capital está imobilizado.
- Identificar os meses, produtos, categorias e aquisições de melhor desempenho; orientar compras futuras com dados reais de venda, lucro, retorno e velocidade de recuperação.
- Operar pelo computador e pelo celular usando os mesmos dados.
- Evitar perda, duplicação ou divergência de registros financeiros.
- Importar seletivamente o histórico das planilhas existentes, evitando recadastro manual e duplicação de registros.
- Possibilitar expansão comercial futura sem exigir, agora, uma plataforma SaaS completa.

### 1.4 Usuários e limites

Inicialmente, um proprietário administra a própria empresa, autenticado em uma conta privada. O modelo de dados deverá permitir isolamento por empresa desde o início, sem exigir suporte imediato a equipes ou assinaturas.

O MVP é um controle gerencial, não um sistema contábil fiscal certificado. Emissão de nota fiscal, cálculo de tributos, integração bancária, integração com marketplaces, IA de precificação, multiempresa comercial, cobrança de assinaturas e aplicativo móvel nativo ficam fora do MVP. Não presumir isenção ou obrigações legais; o sistema armazena informações úteis para prestação de contas.

### 1.5 Prioridades

| Prioridade | Escopo |
|---|---|
| P0 — MVP | Autenticação, aquisições e componentes, estoque, avarias, manutenção, vendas, reservas, pagamentos, trocas, dashboard financeiro, inteligência comercial com rankings e histórico mensal, alertas internos, interface desktop e responsiva, sincronização, importação assistida de planilhas legadas e exportação |
| P1 — Evolução | Notificações fora do aplicativo, garantias avançadas, gestão de clientes, fotos e documentos ampliados, relatórios analíticos avançados, importação genérica avançada, simulador de compra, gerador de anúncios, gestão de caixas |
| P2 — Futuro | App nativo se necessário, operação offline com reconciliação, integrações, usuários e permissões avançadas, SaaS |

Garantias básicas e fotos de evidências podem ser antecipadas no P0 quando não comprometerem a fundação. O Product Owner confirma a prioridade.

---

## 2. Terminologia e princípios de negócio

| Termo | Definição |
|---|---|
| Aquisição / lote de origem | Negociação que traz um PC, kit, lote ou peça ao negócio |
| Item | Unidade física individual com identificador próprio, mesmo quando modelos são iguais |
| Custo de aquisição | Valor da negociação, mais custos diretamente atribuídos conforme política aprovada |
| Custo atribuído | Parcela do custo distribuída a um item; não é seu preço de mercado |
| Preço anunciado | Preço pedido atualmente, editável e com histórico |
| Preço mínimo | Referência de negociação definida pelo proprietário, não valor garantido |
| Reserva | Compromisso temporário que pode conter sinal, sem ser venda concluída |
| Venda | Negociação de saída concluída; pode ter recebimentos pendentes |
| Troca | Uma negociação que contém ativos de saída, entrada e, eventualmente, dinheiro |
| Valor a receber | Saldo de uma negociação concluída que ainda não ingressou no caixa |
| Recuperação de capital | Entradas de caixa atribuídas à operação, líquidas das saídas posteriores, comparadas ao desembolso inicial |
| Lucro realizado | Receita gerencial reconhecida menos custo das unidades vendidas e despesas atribuíveis; não é saldo de caixa |
| Lucro projetado | Estimativa condicionada a preços de venda futuros, separada do lucro realizado |
| Giro | Tempo entre entrada em estoque e saída efetiva; expressar dias e período de análise |
| Patrimônio | Métrica gerencial distinguindo dinheiro, estoque a custo, estoque a valor estimado e recebíveis; evitar dupla contagem |

Regras gerais:

- Não confundir preço anunciado, valor estimado de liquidação, custo e preço efetivo de venda.
- Não confundir lucro, fluxo de caixa, recebível e retorno de investimento.
- Nunca duplicar dinheiro ou estoque ao registrar uma cadeia de trocas.
- Preservar a história: não sobrescrever transações concluídas silenciosamente.
- Permitir revisão explícita do registro com trilha de auditoria.
- Valores monetários em centavos inteiros de BRL ou tipo decimal exato, nunca ponto flutuante binário para dinheiro.
- Datas de eventos registradas com fuso definido; padrão de exibição America/Sao_Paulo, formato brasileiro.
- Calcular indicadores de uma fonte de dados única e consistente. Não manter totais manuais redundantes divergentes.

---

## 3. Fluxos operacionais

### 3.1 Aquisição de PC, kit, lote ou peça única — RF-01

1. Informar data, título da operação, tipo, vendedor opcional, valor total, forma de pagamento, observações e despesas iniciais.
2. Cadastrar componentes ou unidades físicas recebidas: categoria, marca, modelo, especificações e estado.
3. Atribuir a cada unidade uma fração do custo da aquisição. Permitir alocação por valores manuais ou proporcional a estimativas de revenda, com ajuste de arredondamento determinístico.
4. Registrar avarias e necessidade de manutenção antes de anunciar.
5. Confirmar a entrada e permitir consulta ao lote e aos itens relacionados.

Se o custo ainda não estiver distribuído, sinalizar o lote como pendente de alocação; não exibir lucro individual como definitivo. A soma das parcelas deve bater exatamente com o custo distribuível. Peças idênticas podem ser cadastradas em grupo, mas cada unidade recebe identidade própria.

Registrar aquisição paga à vista ou a prazo; valor da compra e desembolso efetivo podem ocorrer em datas diferentes. Pagamento parcial ou troca como meio de aquisição exige a mesma consistência do controle de vendas.

### 3.2 Estoque e histórico — RF-02

Cada item deverá dispor de:

- Identificador/SKU interno único por empresa, categoria e título.
- Marca, modelo, especificações livres ou campos por categoria, número de série opcional, acessórios, caixa e nota fiscal (indicadores opcionais).
- Origem e data real de entrada. Não exigir número de série de componentes que não o possuem.
- Condição: novo/lacrado, novo aberto, seminovo, usado, com defeito ou outra categoria aprovada.
- Situação operacional: disponível, reservado, aguardando avaliação, em manutenção, vendido, devolvido para avaliação, trocado, descartado.
- Localização física opcional, custo atribuído, preço anunciado, preço mínimo e valor estimado de liquidação.
- Histórico de preço e de movimentações; fotos privadas quando habilitadas.
- Estado atual e tempo em estoque.

A busca deve encontrar termos por modelo, marca, categoria e SKU. Filtros por origem, condição, situação, idade e faixa de valor. Exibir quantidades físicas e disponíveis separadamente. Remover de disponível um item reservado, mas não de estoque físico. Ao receber devolução, reabrir após avaliação e registrar o novo ciclo, preservando o anterior.

Regras de transição: entrada -> avaliação/disponível -> manutenção ou reserva -> disponível ou saída. Proibir venda/troca de item já vendido, trocado ou descartado. Manutenção concluída não equivale a saída. Descarte exige motivo, data e ajuste financeiro.

### 3.3 Inspeção, avarias e manutenção — RF-03

O histórico do item deve permitir registrar:

- Avaria estética e/ou funcional, descrição, gravidade, data, fotos e efeito na precificação.
- Inspeção inicial, testado/não testado, resultado aprovado/reprovado/inconclusivo.
- Registro de abertura física (sim, não, ainda não avaliado), motivo, data, executor e observações.
- Limpeza, troca de pasta térmica, thermal pads, reparos, troca de peças internas e outros serviços.
- Testes realizados (nome, duração documentada, resultado, temperatura quando aplicável e observações).
- Custo de materiais, serviço externo, frete e outras despesas reais.
- Estado antes/depois e eventuais limitações de garantia informadas pelo vendedor/fabricante.
- Evidências e relação com despesas, sem duplicar custos.

Avarias podem ser resolvidas, permanecer ou ser reclassificadas. Nunca apagar a inspeção original ao atualizar o estado. Não exigir abertura física ou testes específicos para registrar uma peça.

### 3.4 Reserva, sinal e negociação — RF-04

- Registrar cliente opcional, item(ns), valor combinado, validade, sinal, forma de pagamento, observações e status.
- Bloquear item reservado para outro comprador ou exigir cancelamento explícito da reserva anterior.
- Permitir sinal, complementos e parcelamento, com data de cada recebimento.
- Sinal anterior à entrega é entrada de caixa vinculada à reserva, não receita nem lucro de uma venda concluída.
- Na conclusão, vincular pagamentos existentes à venda sem criar entradas duplicadas.
- Expiração da reserva libera o estoque após tratamento explícito de eventual sinal.
- Cancelamento com devolução registra saída de caixa e mantém histórico. Sinal retido só pode ser registrado com fundamento e confirmação, sem política automática presumida.
- Pendências (reserva expirada, parcela vencida) deverão ser visíveis.

### 3.5 Venda — RF-05

Registrar uma ou mais unidades, valores brutos por item, desconto, taxas, frete suportado pelo negócio, data da entrega/saída, cliente opcional, canal de venda, forma de pagamento, pagamentos efetivos e saldo.

- Preço de anúncio é referência, não receita.
- Uma venda em grupo deve distribuir o preço total por unidade, com soma exata.
- Se houver taxa ou desconto, armazenar valor bruto e valores separados; calcular receita líquida sem contá-los duas vezes.
- Venda concluída quando a saída/entrega e o reconhecimento gerencial são confirmados, mesmo que haja valores a receber.
- Recebimento posterior altera caixa e recebível, não duplica receita.
- Cancelamento antes da conclusão: liberar os itens e tratar sinais.
- Devolução/estorno após conclusão: criar eventos de reversão auditáveis, com tratamento de caixa, estoque, receita, custo e garantia.
- Venda a prazo, retirada e pagamentos múltiplos devem funcionar sem forçar a conclusão financeira imediata.
- O gasto da compra pertence ao mês da aquisição. O lucro de cada venda entra no mês da venda, usando o custo atribuído às unidades vendidas. Vendas de peças de um mesmo PC em meses diferentes contribuem para seus respectivos meses e para o lucro acumulado da aquisição. O caixa segue as datas dos pagamentos efetivos.

### 3.6 Troca e bonificação — RF-06

Registrar em uma única negociação:

- Itens entregues (uma ou várias unidades).
- Itens recebidos com condição, valores acordados e origem vinculada.
- Dinheiro recebido ou pago como volta (zero permitido), taxas e eventuais pendências.
- Data, contraparte, condição, anotações e evidências.
- Valores atribuídos às partes, confirmados pelo proprietário.

Quando a troca for de uma unidade por outra, o lucro da cadeia entra no mês da revenda da unidade recebida. A volta recebida contribui para a recuperação de capital na data do recebimento e entra uma vez no cálculo do lucro da revenda. O relatório mostra separadamente o lucro no mês e a data de recuperação do investimento. Se houver várias unidades recebidas, a divisão do custo e da volta e a apropriação em vendas de meses diferentes dependem da aprovação de D-07.

Para conferir os valores acordados, a proposta é somar os ativos recebidos ao dinheiro a receber e reconciliar esse total com os ativos entregues mais o dinheiro a pagar, antes de despesas separadas. Os valores acordados identificam as contrapartidas da negociação e ficam disponíveis para a conferência.

A negociação deve ocorrer atomicamente: retirar entregues, incorporar recebidos, registrar dinheiro e vínculos de origem juntos ou nada. Registrar separadamente a parte monetária, sem lançar o valor integral da troca no caixa. Itens recebidos ficam em estoque; seus custos atribuídos permitem apuração de vendas seguintes.

Para rastreabilidade de lotes, os novos itens herdam vínculos e frações dos lotes de origem que financiaram a troca; não tratar a entrada como compra externa independente para a análise consolidada do lote. Para a primeira entrega, é admissível restringir a troca a itens provenientes de um mesmo lote, desde que a limitação esteja clara na interface. O suporte a várias origens exigirá valores de alocação explícitos aprovados e invariantes, sem atribuir 100% do mesmo ativo a mais de um lote.

### 3.7 Garantias — RF-07

Registrar tipo de garantia (vendedor ou fabricante, conforme aplicável), data de início, data de término informada, condições, protocolo de atendimento, documento, estado do processo, devolução/troca/reparo e despesas. Permitir alertas configuráveis de vencimento. Não calcular automaticamente direitos ou prazos legais sem regra verificada; o proprietário valida os termos cadastrados.

### 3.8 Financeiro — RF-08

- Lançamentos de entrada e saída com tipo, valor, data, descrição, referência e status de conciliação.
- Aquisições, pagamentos, despesas, taxas, reembolsos, recebíveis e aportes/retiradas.
- Distinguir lançamento esperado de realizado.
- Associar gastos à aquisição, item ou operação quando possível; despesas gerais não devem ser automaticamente debitadas de uma peça arbitrária.
- Exibir totais por período e por origem, projeção de caixa identificada como projeção e saldos pendentes.
- Exportação de transações e estoque em CSV.
- Em etapa P1, permitir mais de uma conta/caixa (empresa, reinvestimento, pessoal, reserva). Transferências internas não geram receita/despesa empresarial.
- Em P1, distribuição sugerida de lucro, inicialmente 50% para caixa pessoal e 50% para reinvestimento, configurável. Sem movimentação automática nem distribuição quando não houver caixa disponível. Aportes e retiradas do proprietário não são lucro operacional.

### 3.9 Alertas — RF-09

Proposta padrão, configurável por categoria:

| Dias em estoque | Classificação |
|---|---|
| 0–15 | Saudável |
| 16–30 | Atenção |
| 31–45 | Parado |
| 46 ou mais | Crítico |

- Calcular a idade por data de entrada real até a data de saída; para item ativo, até hoje no fuso da empresa.
- Considerar itens reservados e em manutenção em relatórios físicos; permitir políticas de alerta específicas para essas situações.
- Exibir capital a custo e valor estimado de venda dos itens parados, separadamente.
- Permitir limites diferentes para GPU, monitores, SSD, RAM, placas-mãe, fontes etc.
- Aviso interno persistido e deduplicado por item/faixa/ciclo, com estado lido e possibilidade de adiar ou resolver. Ao vender, resolver o alerta de estoque ativo.
- No MVP, verificar alertas ao acessar o app e em rotina de backend quando disponível. Verificar rotina programada e configurações antes de declarar alertas em segundo plano implementados.
- Notificação externa (web push ou outro canal) em P1, mediante consentimento e capacidades reais do dispositivo/navegador. Não prometer aviso com app fechado sem testar backend, permissões e entrega.

---

### 3.10 Importação assistida e migração de dados das planilhas — RF-10 (P0)

O proprietário solicitou explicitamente que seja possível transferir informações das suas planilhas para o aplicativo. O MVP deve aceitar arquivos Excel (.xlsx) diretamente, sem exigir conversão manual em CSV. Também deve oferecer importação CSV e seleção múltipla de arquivos; aceitar ZIP com arquivos Excel/CSV poderá ser implementado como conveniência, após avaliação de segurança e viabilidade. Não é necessário integrar ou sincronizar arquivos Excel continuamente no MVP.

#### 3.10.1 Diagnóstico dos arquivos legados

Fonte analisada: arquivo fornecido pelo Product Owner "Lucros Vendas-20261211T033057Z-1-001.zip". Nenhuma planilha foi editada.

- 10 planilhas mensais de março a dezembro de 2026, com aba "Planilha de Lucro por Venda".
- Planilha_Lucros.xlsx: modelo-base, sem registros preenchidos na tabela de produtos.
- Patrimonio_Evolutivo.xlsx: abas Dashboard, Histórico Mensal, Matriz por Categorias e Guia & Metas.
- Nas 10 planilhas mensais foram identificadas 72 linhas candidatas com dados de produtos (não equivale a 72 transações nem a 72 unidades vendidas), das quais 63 têm os quatro campos básicos preenchidos (produto, custo, quantidade e preço unitário) e 9 não os têm. Entre as candidatas há 4 custos explicitamente zerados e 2 descrições armazenadas como números; esses grupos podem se sobrepor à contagem de campos preenchidos.
- O cabeçalho das vendas está na linha 7 dos arquivos fornecidos, mas a quantidade de linhas reservadas muda: a linha TOTAL está na 18 em vários arquivos e na 38 em outros. A detecção deve ser semântica, não depender de um intervalo fixo.
- Há fórmulas de quantidade × custo/preço, linhas de total, seção de custos variáveis da venda (comissão, impostos, frete, outros, valores e percentuais) e relatório final. Não importar fórmulas ou subtotais como novas vendas. Há pelo menos um valor de custo total digitado diretamente, que deve ser comparado com o cálculo independente.
- Há registros com nomes de PCs completos ou kits, produtos potencialmente relacionados a trocas e linhas com preço/custo, mas sem quantidade. Esses dados não comprovam por si só venda concluída, quantidade ou fluxo efetivo de caixa.
- No histórico patrimonial existem três períodos preenchidos (maio, outubro e novembro de 2026), além de períodos futuros/em branco; as planilhas também oferecem categorias de ativos empresariais e pessoais, metas e projeções.

#### 3.10.2 Mapeamento inicial do layout legado de vendas

| Campo Excel | Interpretação no aplicativo |
|---|---|
| B — Produto Vendido | Descrição original do registro histórico (categoria/modelo sugeridos, corrigíveis) |
| C — Custo Mercadoria Vendida Unitária | Custo unitário informado; zero explícito deve ser confirmado, ausência é desconhecida |
| D — Quantidade Vendida | Quantidade inteira de unidades ou conjuntos, conforme significado confirmado |
| E — Custos Total por Item | Total de custo de conferência; recalcular C × D; divergência exige revisão |
| F — Preço de Venda Unitário | Preço unitário informado; confirmar se é preço efetivo ou valor recuperado parcial |
| G — Preço de Venda por Item | Total de receita de conferência; recalcular D × F; divergência exige revisão |
| Nome do arquivo (mês/ano) | Período de competência sugerido, nunca data exata inventada |
| Custos variáveis (R$ e %) | Despesas do período ou de uma negociação, após confirmação de escopo e base |
| TOTAL / RELATÓRIO FINAL | Controles para reconciliação; não são registros transacionais |

Para comissão/impostos definidos como percentual, apresentar a base e a fórmula simples esperada conforme layout, comparar com o resultado disponível e permitir confirmação. Um valor em reais e um percentual da mesma despesa não devem gerar dois lançamentos. Distinguir impacto gerencial de desembolso; não presumir que comissão ou despesa já foi paga.

#### 3.10.3 Fluxo da interface de importação

1. Tela "Importar dados": selecionar um ou vários .xlsx/.csv; o arquivo original fica intacto. Identificar arquivos e abas compatíveis e oferecer escolha do que importar.
2. Detectar tipo/layout (vendas históricas, estoque inicial ou patrimônio histórico); para formatos desconhecidos, permitir mapeamento manual de colunas no formato suportado ou oferecer um modelo de CSV.
3. Identificar cabeçalhos, linhas úteis, totais, fórmulas e seções de despesas; mostrar período sugerido e permitir corrigir.
4. Carregar em área temporária de preparação, sem alterar estoque, caixa, faturamento ou indicadores de produção até o aceite.
5. Exibir prévia editável por linha, com referência de arquivo/aba/linha, campos reconhecidos, valores calculados, avisos e eventuais duplicatas.
6. Permitir selecionar/desmarcar registros, editar campos, vincular a uma aquisição/negociação existente, classificar como venda histórica, estoque inicial, operação em andamento, pendência ou ignorado.
7. Mostrar resumo: quantidade de linhas válidas/pendentes/ignoradas, custos e receitas reconciliados, despesas, possíveis divergências e efeitos pretendidos. Nenhuma operação legada será apresentada como pronta só porque a fórmula retorna zero.
8. Confirmar explicitamente os registros selecionados; importar atomicamente por lote lógico ou com transações individuais e relatório completo de êxitos/falhas. Permitir repetir após falha sem duplicar.
9. Exibir relatório de importação, histórico de lotes e pendências tratáveis, com opção de exportar resultados/erros. Permitir desfazer com segurança por evento compensatório ou exclusão autorizada de registros ainda não efetivados; nunca remover em cascata registros que já tenham gerado vendas ou outras dependências.

#### 3.10.4 Regras de consistência do histórico e corte de migração

- **A importação não pode criar caixa fictício.** As planilhas mensais não comprovam o momento ou meio de pagamento, a data de compra ou a data exata de venda. Registrar o período conhecido (granularidade mês), valores fornecidos e proveniência; permitir completar datas manualmente. Não marcar automaticamente como pago ou recebido, não criar movimentações de caixa atuais, obrigações, reservas ou garantias presumidas.
- Separar os registros legados confirmados das transações operacionais detalhadas. Proposta: entidade de histórico legado com natureza explícita, competência mensal e campos desconhecidos nulos. Exibir na análise histórica mensal, separadamente dos dados operacionais, com opção de visão combinada controlada quando conciliada. Somente reconhecer como venda histórica após confirmação; não transformar linhas em várias unidades físicas fictícias ou aquisições artificiais. Os dados legados sem data de entrada/saída exata não entram no cálculo de giro nem na idade do estoque.
- Uma linha com custo R$ 0 pode ser correta, mas pode representar um componente cuja compra foi contabilizada em um lote anterior. Preservar a informação original, sinalizar e pedir confirmação ou vínculo; não induzir lucro inflado, nem imputar um custo por estimativa silenciosa.
- Quantidade vazia não significa 0 ou 1; não preencher automaticamente. Uma linha que registra o valor já recuperado de um PC ainda não encerrado (por exemplo, PC 2080 SUPER em dezembro) deve permanecer em revisão ou ser vinculada à aquisição aberta real, não registrada como venda total concluída sem confirmação.
- Se uma linha for um kit ou PC, manter a descrição agregada quando não houver componentes detalhados; permitir associar/desmembrar com entrada manual posterior. Em quantidades maiores que 1 não inventar datas, seriais ou itens físicos passados.
- Preservar o nome original mesmo quando armazenado como número. Converter para texto somente como normalização transparente, deixando o usuário identificar corretamente o produto.
- Definir data de corte operacional: histórico anterior à migração e lançamentos novos posteriores. Definir saldo inicial de caixa, estoque físico atual e valores a receber/a pagar como fotografia conciliada e confirmada, sem recriar recebimentos já incorporados no saldo. Não somar o valor do estoque legado duas vezes ao estoque atual.
- Importação de estoque ativo é um fluxo separado, a partir de linhas escolhidas ou do modelo CSV; exige identificação, quantidade real e condição/status. Custos e datas de entrada desconhecidos ficam sinalizados, e os respectivos indicadores indisponíveis até complemento. Usar identidade por unidade e permitir reconhecer produtos já cadastrados.
- A origem e o histórico dos dados devem ser preservados de forma transparente: nome do arquivo, hash do conteúdo, aba, número da linha, versão do mapeamento, responsável, data de importação e resultado da validação. Não usar hash ou igualdade de valores como prova de que vendas legítimas repetidas são uma única venda.
- Deduplicação: reenvio de um mesmo arquivo/linha já efetivados não cria novo registro; para versão modificada, arquivo renomeado ou outra planilha com linhas semelhantes, detectar possíveis conflitos e solicitar decisão de vincular, corrigir ou importar como ocorrência distinta. Não sobrescrever histórico ou registros editados incondicionalmente.
- Valores monetários em centavos/decimal exato, formatos pt-BR e datas Excel tratados de forma determinística; apresentar divergências de cálculo e arredondamento. Distinguir vazio de zero. Não executar macros, links externos, fórmulas arbitrárias ou conteúdo ativo. Fórmulas em campos de entrada exigem conferência; resultados em cache são referências, não fonte financeira autoritativa.
- Limitar tipos, tamanhos, número de linhas/arquivos e profundidade de ZIP (se suportado); rejeitar arquivos inválidos, ZIP malicioso e caminhos de extração não autorizados; transportar e armazenar com acesso privado. Importações exigem autenticação/autorização de empresa e o mesmo conjunto de garantias de consistência das operações normais.

#### 3.10.5 Importação patrimonial opcional

Oferecer a escolha de importar apenas o histórico patrimonial. Da aba "Histórico Mensal", mapear a data e o período registrados, Dinheiro + Estoque, Computador (PC), Notebook, Celular, Outros Bens e Observações. Recalcular totais e variações somente para períodos com valores suficientes, sem importar linhas de template vazias. Permitir selecionar os componentes que o proprietário deseja conservar.

A aba "Matriz por Categorias" permite separar dinheiro/caixa e estoque em períodos com detalhamento, mas deve ser conciliada com o agregado "Dinheiro + Estoque", não adicionada novamente. Subtotais e total patrimonial são referências de conferência, não ativos adicionais; períodos projetados não são saldos reais.

Armazenar as fotografias históricas em módulo separado e acesso privado, classificando empresarial, pessoal ou agregado não discriminado. Proibir que PC de uso próprio, notebook, celular e outros bens pessoais sejam contabilizados como estoque disponível para revenda ou receita/lucro da empresa. O proprietário escolhe se deseja exibir dados pessoais no app. MVP: importação e consulta histórica opcional; dashboards patrimoniais avançados, metas e integração automática com posição operacional ficam para evolução.

#### 3.10.6 Entregáveis específicos

- Importador de layout mensal conhecido, importador patrimonial opcional e modelo CSV para estoque inicial.
- Assistente de mapeamento, validação, seleção e prévia com edição de pendências.
- Registro histórico conciliado com fonte e granularidade de datas; mecanismo de corte e saldos iniciais.
- Testes com fixtures anonimizadas que reproduzam os layouts fornecidos, casos incompletos, custos zerados, nomes numéricos, totais variáveis, pagamentos desconhecidos e duplicatas.
- Guia de migração que descreva o que é importado, o que requer confirmação, como reconciliar e como corrigir.
- Nenhum arquivo real com dados privados em repositório, fixtures públicas ou logs. O ZIP fornecido poderá ser usado de forma privada para o teste de aceite autorizado pelo Product Owner.

---

### 3.11 Inteligência comercial, dashboard e relatórios — RF-11 (P0)

O proprietário solicitou um aplicativo completo e intuitivo que não apenas registre operações, mas transforme dados em informações úteis para decidir o que comprar, vender e manter no estoque. Indicadores fundamentais e rankings fazem parte do MVP; não deixar o dashboard como tela meramente decorativa ou com dados estáticos.

#### 3.11.1 Visão geral e indicadores essenciais

- Lucro gerencial realizado do mês atual, do ano e do período selecionado; receita, custo reconhecido, despesas diretas, despesas gerais registradas e resultado líquido gerencial quando os dados permitirem.
- Melhor mês histórico por lucro realizado comparável (mês/ano e valor) e comparação com o mês atual; distinguir período fechado, mês em andamento, meses sem registros e cobertura incompleta.
- Evolução mensal de receita, custo, lucro, margem, quantidade vendida e aquisições encerradas. Permitir comparar meses e selecionar intervalo personalizado.
- Capital em estoque a custo, valor anunciado, valor provável de liquidação confirmado, capital imobilizado por faixa de idade e itens em manutenção/reservados.
- Caixa real, entradas/saídas, recebíveis, contas a pagar, sinais e previsões em áreas separadas. Exibir as definições para evitar interpretação incorreta.
- Tempo médio e mediano de venda, quantidade de itens vendidos, tempo médio de recuperação de capital e quantidade de operações abertas/encerradas.
- Visão rápida das melhores e piores compras, produtos com melhor saída, maior lucro e estoque que merece atenção.
- Dashboard com atalhos para registrar compra, reserva, venda, troca, despesa e manutenção; ao selecionar indicador, navegar diretamente para registros que o compõem, com filtros coerentes.
- Resumo visual claro: cartões de indicadores, séries mensais, comparações por categoria, rankings e alertas acionáveis. Não criar gráfico quando uma tabela facilita a leitura.

#### 3.11.2 Rankings de produtos e categorias

| Relatório | Cálculo/ordenação | Condições |
|---|---|---|
| Mais vendidos | Soma da quantidade de unidades/conjuntos efetivamente vendidos no período | Excluir reservas, cancelamentos e entradas; separar saídas em troca de vendas comerciais; indicar unidade de contagem e devoluções |
| Giro mais rápido | Mediana e média dos dias entre entrada conhecida e venda final, menor primeiro | Excluir datas ausentes ou aproximadas; informar tamanho da amostra e período |
| Maior percentual de venda (sell-through) | Unidades elegíveis efetivamente vendidas no período / unidades elegíveis em estoque no início + entradas elegíveis no período, × 100 | Definir coorte, período, devoluções, transferências internas e deduplicação por ciclo; quando denominador ou coorte não forem confiáveis, não calcular |
| Maior lucro total | Soma do lucro gerencial realizado atribuível ao grupo no período | Não contar mesma unidade/negociação duas vezes; exibir quantidade e custo/receita |
| Maior lucro médio por unidade | Soma do lucro atribuível / unidades vendidas elegíveis | Mostrar amostra; não confundir quantidade com número de negociações |
| Maior margem | Soma do lucro / soma da receita líquida elegível × 100 | Margem ponderada pelo valor da receita; denominador > 0 |
| Melhor ROI | Soma do lucro / soma do custo total pertinente × 100 | Denominador positivo; custos incompletos impedem comparação definitiva |
| Menor desempenho | Lucro negativo/baixo, giro lento, estoque parado e baixo sell-through | Mostrar razão concreta e separar prejuízo efetivo de projeção |

Permitir agrupar por categoria, marca, modelo normalizado e condição. Manter unidades físicas identificadas e descrição original; variantes significativas (ex.: VRAM, capacidade, revisão, condição) não podem ser agrupadas indiscriminadamente. Fornecer aliases e classificação manual, especialmente para planilhas legadas, sem perder o dado original.

Cada ranking informa período, métrica de ordenação, unidade, total de registros elegíveis, registros excluídos e tamanho da amostra por modelo. Uma venda isolada não deve ser apresentada como prova de demanda recorrente; mostrar aviso de amostra pequena e filtro configurável de quantidade mínima. Critério de desempate determinístico; se houver empate em recorde histórico, indicar os meses empatados.

#### 3.11.3 Análise das aquisições e lotes

A tela de "Desempenho das aquisições" deve oferecer:

- Melhor compra por lucro absoluto realizado, melhor compra por ROI gerencial, por rapidez de recuperação líquida de caixa e por velocidade de encerramento.
- Piores negócios, prejuízos realizados, maior capital remanescente e operações que ainda não recuperaram o investimento.
- Comparação de PC completo, kit, lote e peça avulsa; agrupamento por tipo, categoria, canal ou contraparte quando presente.
- Para cada aquisição: custo contratado, desembolso efetivo, receita/resultado realizado, recuperação de caixa líquida, percentual recuperado, custo remanescente, recebíveis, dias até recuperação e até encerramento, incluindo a linhagem de trocas.
- Rankings de rentabilidade definitiva priorizam lotes financeiramente encerrados com custo completo. Oferecer visão separada para lotes em andamento e projeções; nunca comparar uma projeção com lucro fechado como se fossem equivalentes.
- Não declarar o lote melhor porque possui maior venda bruta; apresentar simultaneamente lucro, ROI, prazo e capital investido. Permitir abrir o detalhe com itens, eventos e cálculo de cada métrica.
- Identificar itens que mais contribuem para o retorno de cada lote. Quando custo não alocado impedir lucro individual, informar isso em vez de inventar custo.

#### 3.11.4 Regras de cálculo, comparabilidade e qualidade dos dados

- Usar a política de reconhecimento de venda/troca da seção 4, por competência do evento confirmado no fuso da empresa. Excluir reservas e propostas não concluídas de receita/lucro. Ajustar cancelamentos e devoluções com eventos de reversão rastreáveis. Mostrar separação de caixa recebido e lucro gerencial.
- "Lucro do mês": somar receitas líquidas reconhecidas menos custos correspondentes e despesas diretamente atribuíveis no mês. Exibir resultado operacional depois das despesas gerais registradas separadamente se a política e a cobertura desses gastos forem suficientes. Não chamar margem bruta de líquida ou rentabilidade gerencial de lucro fiscal.
- Para melhor mês, comparar o mesmo conceito de lucro, mesma moeda e períodos com cobertura compatível. Oferecer recorde entre meses completos e indicador de recorde do mês atual ainda parcial; em comparações, distinguir mês em andamento de mês fechado. Comparação parcial a parcial só quando existir granularidade diária suficiente; não inventar datas a partir de planilha mensal.
- Dados legados confirmados entram em visão histórica mensal segundo a RF-10. Oferecer seletor "Histórico legado", "Operações do aplicativo" e "Consolidado conciliado"; a visão consolidada só inclui registros sem sobreposição e com período suficientemente coberto. Informar cobertura, data de corte e valores/custos pendentes; não transformar lacunas em zeros, nem recontar históricos já associados a transações detalhadas.
- Dias de giro requerem entrada e saída reais; exclua registros sem datas exatas e identifique o motivo. Exibir número de observações para média e mediana. Tempo em estoque ativo não é tempo de produto já vendido.
- Custos/receitas ausentes, denominadores zero, ausência de vendas ou coorte indefinida devem produzir estado "não disponível" ou métrica parcial explicitamente sinalizada, nunca 0%/lucro zero falso. Valores negativos válidos devem aparecer como prejuízo.
- Consultas, gráficos, rankings, exportações e detalhamento devem usar as mesmas fontes e regras. Calcular com precisão monetária no backend ou camada de domínio testada; não duplicar fórmulas independentes em cada componente visual.
- Filtros globais: intervalo, mês/ano, categoria, marca/modelo, condição, tipo/status da negociação ou aquisição, origem e origem do dado. Cada filtro se aplica apenas onde fizer sentido e seu efeito deve ser visível.
- Prever importação histórica e relatórios de patrimônio segundo RF-10, sem somar ativos pessoais/estoque ao caixa nem contar a mesma fotografia como receita.

#### 3.11.5 Entregáveis da primeira versão e evolução

P0: painel principal, evolução mensal, melhores meses, rankings de vendas/giro/lucro/ROI, aquisições melhores e piores com filtros, alertas de capital parado, drill-down de origem dos cálculos, exportação de relatórios e qualidade explícita dos dados.

P1: análises de sazonalidade com amostra suficiente, metas, acompanhamento de carteira, simulador de aquisição a partir de parâmetros informados, previsões gerenciais claramente identificadas e recomendações explicáveis de reprecificação. Não afirmar que resultados históricos garantem desempenho futuro.

---

## 4. Regras financeiras detalhadas (proposta para aceite)

### 4.1 Alocação do custo

Custo distribuível da aquisição = valor pago/contratado na negociação + custos diretos de entrada autorizados.

Exemplo fictício: PC comprado por R$ 3.500, com despesas de entrada de R$ 100. A soma dos custos atribuídos aos componentes deve totalizar R$ 3.600.

Alocação manual permite valores individuais julgados pelo proprietário. Alocação proporcional usa:

`custo_item = custo_distribuível × peso_item / soma_dos_pesos`

Peso pode ser valor estimado de revenda. Deve ser positivo, salvo exceção explícita; arredondar centavos com método determinístico, distribuindo o resíduo. Sem alocação válida, não finalizar métricas de lucro por item. Após saídas concluídas, alterações de custo exigem ajuste/reprocessamento auditável; não mudar resultados históricos silenciosamente.

### 4.2 Resultado por item

- Receita bruta: valor efetivo de venda ou valor acordado de saída na troca.
- Receita líquida: receita bruta menos descontos, taxas e despesas de venda efetivamente suportadas, quando não já abatidos do valor registrado.
- Custo da unidade: parcela de aquisição + custos diretos de manutenção incorporados conforme política aprovada.
- Lucro gerencial realizado = receita líquida − custo da unidade − demais despesas diretas ainda não incluídas.
- Margem sobre receita líquida = lucro / receita líquida × 100, se denominador positivo.
- Retorno sobre custo (ROI) = lucro / custo total pertinente × 100, se denominador positivo.

Exemplo: custo atribuído R$ 600, manutenção direta R$ 50, venda R$ 900, taxa R$ 30. Receita líquida R$ 870, custo R$ 650, lucro R$ 220, margem ≈ 25,29% e ROI ≈ 33,85%. Uma despesa entra no cálculo uma única vez e também tem seu próprio registro de caixa.

Despesas de períodos anteriores devem seguir a política de apropriação confirmada. Não tratar resultado gerencial como apuração fiscal.

### 4.3 Resultado por aquisição e cadeia de trocas

Apresentar, separadamente:

1. Custo original do lote e desembolso inicial efetivo.
2. Receitas líquidas reconhecidas de saídas e custos correspondentes, inclusive trocas.
3. Lucro realizado acumulado dos eventos da cadeia, com alocação por origem.
4. Entradas e saídas efetivas de caixa posteriores, incluindo sinais, voltas, taxas e devoluções.
5. Valor a receber de vendas concluídas e valores de reserva.
6. Custo remanescente de estoque e valor de revenda estimado.
7. Retorno projetado com premissas explícitas e não tratado como realizado.
8. Recuperação líquida de caixa, data da recuperação do investimento e data do encerramento do lote.

Para um lote integralmente pago, com custo inicial de R$ 3.500, recuperação líquida posterior de R$ 4.030 equivale a 115,14% do desembolso inicial, e excedente de caixa de R$ 530 antes de outras saídas não registradas. Isso não é necessariamente lucro realizado, em especial se há sinal e itens em estoque.

Definir recuperação líquida como recebimentos efetivos posteriores atribuídos ao lote menos pagamentos/despesas posteriores atribuídos. Comparar com desembolso inicial efetivo com indicação de obrigações da aquisição ainda pendentes. Se o desembolso inicial é zero, mostrar percentual indisponível até que exista denominador válido. Mostrar também custo contratado para não esconder dívida ou compras a prazo.

Tempo de recuperação: primeira data em que fluxos acumulados cobrem o custo inicial efetivamente desembolsado, com indicação de eventual queda posterior. Tempo de conclusão: da aquisição até que todos os itens e descendentes tenham saída final e pendências sejam liquidadas. Se houver estoque ou pendência, apresentar lote aberto; se houve saída total física mas pagamentos ainda pendentes, distinguir encerramento operacional de financeiro.

### 4.4 Exemplo de teste: troca encadeada

O exemplo a seguir preserva a simulação original do resultado total e do caixa. Os valores intermediários de lucro ilustram a proposta anterior de reconhecimento na troca. O teste do lucro intermediário para várias unidades será atualizado após o aceite da apropriação em D-07.

Exemplo com valores hipotéticos:

- GPU A + fonte A: custo atribuído combinado de R$ 1.500.
- Troca por GPU B avaliada em R$ 1.600 + fonte B avaliada em R$ 200 + R$ 550 de volta recebida.
- Valor de saída reconhecido: R$ 2.350; lucro gerencial da troca R$ 850 antes de despesas.
- Entrada no estoque: GPU B custo R$ 1.600 e fonte B custo R$ 200. Entrada monetária: só R$ 550.
- Venda posterior da GPU B por R$ 1.700: lucro gerencial adicional R$ 100; caixa entra R$ 1.700.
- Fonte B continua em estoque: custo R$ 200; valor estimado de liquidação R$ 200–250.
- Lucro gerencial acumulado reconhecido: R$ 950. Caixa recuperado bruto: R$ 2.250, sem registrar R$ 2.350 como recebimento monetário.
- Quando a fonte B for vendida por R$ 225, acrescenta R$ 25 de lucro e R$ 225 de caixa.
- Resultado total fechado: R$ 975 = R$ 550 + R$ 1.700 + R$ 225 − R$ 1.500, sem despesas adicionais.

Se um item estiver reservado com sinal de R$ 500 e saldo de R$ 1.000, registrar entrada de R$ 500, item reservado e saldo da negociação, não venda de R$ 1.500 nem lucro antes da conclusão. Na conclusão da venda, reconhecer R$ 1.500 de receita bruta uma única vez e vincular o sinal já recebido.

### 4.5 Indicadores

- Capital em estoque a custo (por situação e categoria).
- Potencial de venda a preços anunciados e a preços estimados de liquidação, em campos separados.
- Caixa real por conta e recebíveis/obrigações em aberto.
- Lucro realizado por período e aquisição; projeção separada.
- Estoque parado por faixa de idade e capital imobilizado.
- Prazo médio/mediano de venda dos itens com saída final concluída no período, dias em estoque dos itens ainda ativos e tempo de recuperação dos lotes.
- Taxa de conversão de aquisições em dinheiro e quantidade de operações encerradas.
- Indicadores sem dados suficientes exibem “não disponível”; não preencher com números fictícios.
- As definições, rankings, filtros e comparações de inteligência comercial são detalhados na RF-11; métricas de caixa, lucro, margem, ROI e giro devem reconciliar com os mesmos registros de origem.

---

## 5. Interface e navegação

Visual proposto: moderno, limpo, profissional, densidade de informação moderada, com tema claro/escuro opcional e acentos discretos. Não copiar interface proprietária. Desktop-first para trabalho diário; formulários e tabelas também responsivos desde a fundação.

| Tela | Conteúdo mínimo |
|---|---|
| Login | Entrada privada, recuperação de acesso, estado de sessão |
| Dashboard | Lucro do mês, melhor mês, receita, margem, caixa, capital, giro, tendência, rankings, alertas e atalhos |
| Inteligência comercial | Rankings de produtos/categorias, evolução mensal, lucro total e unitário, margem, ROI e giro com filtros e amostras |
| Desempenho de aquisições | Melhores/piores lotes, recuperação do investimento, resultado fechado/aberto e acesso ao detalhe |
| Aquisições | Lista de lotes, status, valores, custo, recuperação, tempo, detalhe |
| Nova aquisição | Formulário PC/kit/lote/avulso, componentes, custos e validação |
| Detalhe da aquisição | Linha do tempo, itens e descendentes, caixa, lucro e projeção |
| Estoque | Busca, filtros, ordenação, idade, preço, situação, origem |
| Detalhe de item | Dados, avarias, abertura, testes, manutenção, custos, movimentações |
| Reservas | Validade, sinal, saldo, cancelamento e conversão |
| Vendas | Nova venda, parcelas, descontos, taxas, histórico |
| Trocas | Itens entregues/recebidos, volta, alocação, confirmação |
| Financeiro | Fluxo real, recebíveis, despesas, filtros, exportação |
| Importar dados | Excel/CSV, seleção de arquivo e aba, mapeamento, prévia, validação, confirmação, histórico e erros |
| Histórico patrimonial (opcional) | Fotografias de períodos importados; ativos empresariais e pessoais separados |
| Garantias | Cadastro, histórico de suporte e vencimentos |
| Alertas | Filtros por status, idade, categoria e tratamento |
| Configurações | Empresa, moeda, fuso, limites de estoque, preferências |

Usabilidade obrigatória: salvar com feedback e validações; estado vazio com ação apropriada; carregamento e erros recuperáveis; filtros preservados durante navegação quando razoável; confirmação de ações que alteram resultados financeiros; navegação por teclado e contraste suficiente. Valores em R$, datas brasileiras e terminologia em português. Não usar somente cor como indicador de status.

### 5.1 Design e experiência de uso

- Adotar identidade visual original e design system documentado: tipografia legível, contraste, espaçamento, cores semânticas (ganho/perda/atenção), ícones consistentes, componentes reutilizáveis e temas coerentes. Visual profissional, sem poluição nem efeitos decorativos que prejudiquem o trabalho.
- Desktop: menu lateral organizado por visão geral, operações, estoque, financeiro, inteligência comercial e configurações; cabeçalho contextual com busca e alertas. Celular: navegação compacta acessível, cards/tabelas responsivas e formulários sem cortes horizontais.
- Priorizar fluxos rápidos do dia a dia: poucos campos obrigatórios, padrões seguros, cadastro progressivo de informações adicionais, preenchimento inteligente a partir de modelos já cadastrados sem presumir dados de condição/custo, ação clara para concluir e revisar antes de registrar dinheiro ou estoque.
- Usar feedback de sucesso/erro, estados vazios úteis, carregamento, confirmação, atalhos e busca. Preservar entradas em erro recuperável; evitar formulários longos de uma única etapa quando a tarefa exige várias peças.
- Dashboard e relatórios com hierarquia visual: primeiro indicadores decisórios, depois evolução, desempenho e alertas. Rótulos em português, moeda BRL, legendas de cálculo, filtros visíveis, amostras e informações ausentes explícitas. Cards/gráficos devem vincular ao detalhe equivalente, não ser enfeites.
- Criar wireframes básicos e validar com o Product Owner os fluxos de compra, venda, troca, estoque, importação e dashboard antes de investir em acabamento. Nas revisões, usar testes com dados fictícios e screenshots desktop/mobile; não aprovar apenas porque a interface parece bonita.
- Ao disponibilizar dados reais, remover placeholders, rotas falsas, botões sem ação e dados demonstrativos em produção. Documentar claramente o que ainda não foi entregue.

### Exemplo conceitual de detalhe de aquisição

- Cabeçalho: nome, tipo, data, status, custo total e idade.
- Resumo: recuperação de caixa, lucro realizado, recebíveis, estoque remanescente a custo.
- Tabela: item/origem, condição, custo, anúncio, preço efetivo, dias, situação.
- Histórico: entradas, inspeções, despesas, reservas, vendas e trocas.
- Ações: cadastrar componente, registrar despesa, reservar, vender, trocar, exportar.
- Gráfico de recuperação acumulada de capital quando houver eventos suficientes.

---

## 6. Modelo de dados conceitual

Não é um schema SQL final. Codex revisa nomes, cardinalidades, invariantes, índices e migrations; Antigravity escreve o schema após aprovação. Cada tabela operacional deverá ter escopo de empresa ou vínculo que permita verificar esse escopo, identificadores estáveis e timestamps adequados.

| Entidade | Principais campos ou relações |
|---|---|
| organizations | id, nome, moeda, fuso, configurações |
| memberships | organization_id, user_id, role; inicialmente proprietário |
| counterparties | fornecedor/cliente opcional, apelido/nome e contato mínimo necessário |
| acquisitions | id, organization_id, tipo, descrição, contraparte, data, preço contratado, situação |
| inventory_items | id, SKU, origem imediata, categoria, marca, modelo, serial opcional, condição, estado, data de entrada, preços |
| item_origin_allocations | item_id, acquisition_id, participação/custo atribuível; permite rastreabilidade sem duplicar totais |
| item_cost_entries | item_id, origem do custo, valor, evento, data; distinguir custo da entrada de caixa |
| item_inspections | item_id, data, avaria, gravidade, resultado, observações |
| maintenance_events | item_id, serviço, abertura, evidências, data, resultado, vínculo com custos |
| item_movements | item_id, tipo evento, estado anterior/novo, negociação, data |
| price_history | item_id, tipo de preço, valor, data e motivo |
| reservations / reservation_items | reserva, status, validade, itens, valores combinados |
| deals | venda/compra/troca/devolução, contraparte, data, status, referência a reserva |
| deal_lines | deal_id, item_id, direção entrada/saída, valor acordado, ajustes |
| settlements | deal_id ou reservation_id, valor esperado, vencimento, forma, situação; reconciliação do saldo |
| cash_entries | valor monetário, direção, categoria, data efetiva, conta, referência única |
| expenses | tipo, valor, data, item/lote/deal opcional e referência a pagamento |
| warranties | item/deal, tipo, início, fim informado, condições |
| warranty_events | warranty_id, atendimento, despesa, resolução |
| attachments | entidade relacionada, caminho privado, tipo, tamanho, data |
| stock_alert_rules | empresa/categoria, limites, estado, preferências |
| alerts | item, regra/faixa, ciclo, status, geração, tratamento |
| audit_events | ator, entidade, operação, data, delta seguro e motivo |
| import_batches | empresa, arquivo/hash, layout, período sugerido, estado, versão de mapeamento, responsável |
| import_rows | lote de importação, aba/linha, valores originais e normalizados necessários, validação, decisão, destino e identificador idempotente |
| legacy_sales_records | origem da importação, período/granularidade, descrição, quantidade, custo/preço, ajustes, estado de conferência, vínculo opcional a operação real |
| legacy_period_expenses | período, despesa, base/percentual informado, valor conferido e proveniência; sem lançamento atual presumido |
| asset_snapshots / asset_snapshot_lines | data/período, categoria, valor, classificação pessoal/empresarial/agregada, natureza real/projetada, origem |

Observações:

- Decidir se aquisições e deals serão duas entidades ligadas 1:1 ou se um agregado de negociação cobre ambos; não duplicar valores econômicos como fontes independentes.
- Acoplar entrada do item e criação de seus custos/vínculos a uma transação de negócio.
- Reservas, vendas e trocas com várias unidades exigem linhas individualizadas.
- Restringir o vínculo de pagamentos de modo que a conversão de reserva em venda reaproveite o mesmo registro.
- Vínculos de origem precisam somar 100% quando identificados, e a divisão de centavos deve ser determinística. Itens com alocação incompleta ficam sinalizados.
- Uma troca deve ser atômica e manter vínculo de origem; impedir ciclos de descendência inconsistentes e vendas duplicadas.
- Não confiar apenas na UI para garantir invariantes; combinar constraints, lógica transacional, controle de concorrência e testes.
- Identificadores internos independem de nomes, números de série ou modelo.
- As importações devem preservar identidade de proveniência e unicidade da efetivação, manter staging separado de dados efetivos e não somar histórico legado, registros detalhados e saldos de abertura em duplicidade.
- Índices iniciais para empresa + estado, empresa + data, origem, operações pendentes, alertas e chaves estrangeiras consultadas.

### Relações essenciais

- Empresa 1:N aquisições, itens, negociações e lançamentos.
- Aquisição 1:N itens iniciais; itens descendentes vinculam-se através de alocações de origem e trocas.
- Item 1:N inspeções, manutenções, movimentações e preços históricos.
- Negociação 1:N linhas, obrigações e pagamentos.
- Reserva N:M itens via linhas; uma reserva ativa por unidade.
- Item 1:N alertas ao longo de ciclos de estoque.

---

## 7. Arquitetura tecnológica proposta

| Camada | Proposta | Motivo |
|---|---|---|
| Frontend | React + TypeScript + Vite | Interface web e tipagem consistente; avaliar versões compatíveis |
| Estilo | Tailwind CSS e componentes acessíveis | Consistência e responsividade |
| Estado | Estado local para UI; biblioteca de cache de consultas, a definir | Evitar duplicar o banco de dados no cliente |
| Backend | Supabase com PostgreSQL e funções transacionais quando apropriado | Persistência central e relações financeiras |
| Autenticação | Supabase Auth, acesso privado | Identidade central entre dispositivos |
| Segurança | Políticas de acesso por empresa, incluindo RLS onde aplicável | Isolamento de dados e autorização no servidor |
| Arquivos | Armazenamento privado, metadados no banco | Fotos/documentos de produtos sem URL pública permanente |
| Sincronização | Atualizações em tempo real quando habilitadas + invalidação/reconsulta | Manter os dispositivos alinhados; não depender só de eventos |
| Notificações | Alertas persistidos no backend; rotina programada e web push avaliados | Avisos para estoque, reservas e vencimentos |
| Deploy | Hospedagem HTTPS de frontend e backend gerenciado, a definir | Disponibilidade de PC/celular |
| Testes | Unitários, integração real e E2E, ferramentas a validar | Segurança e integridade dos fluxos |
| Versionamento | Git, preferencialmente repositório privado no GitHub | Revisões rastreáveis e recuperação |

Não escolher versões específicas sem conferir compatibilidade e documentação oficial. Não instalar dependências duplicadas nem adicionar um backend alternativo sem justificativa. Preferir arquitetura modular e monólito bem dividido; microserviços e filas complexas não são requisitos do MVP.

### Organização lógica proposta

- UI: páginas, componentes e formulários.
- Aplicação: use cases (comprar, alocar, reservar, vender, trocar, estornar).
- Domínio: tipos, cálculos, políticas e invariantes puras.
- Infraestrutura: consultas, autenticação, storage e adaptadores.
- Banco: migrations, políticas, funções, constraints e índices.
- Testes: unidade, integração, ponta a ponta.
- Documentação: decisões registradas, requisitos, tarefas e guias.

A organização de pastas exata será proposta pelo Codex após inspecionar o repositório existente (se houver) e implementada pelo Antigravity.

### Multiplataforma

Uma PWA com backend compartilhado é a recomendação inicial. A primeira versão prioriza desktop Windows via navegador/instalação quando suportada, com layout responsivo e possibilidade de instalação no celular posteriormente. Não criar duas bases de código no MVP.

- Fonte única da verdade: backend persistente; dados financeiros não dependem de armazenamento local.
- Em dois dispositivos, mudanças confirmadas devem aparecer após evento/reconsulta ou atualização manual, mesmo se o evento em tempo real falhar.
- Tratar latência, expiração de sessão, reconexão, erros de rede e concorrência; nenhuma alteração deve se perder silenciosamente.
- Evitar cache de dados sensíveis em service worker. Offline no MVP: estados claros, sem prometer escrita ou sincronização desconectada; se faltar rede, impedir confirmação de transações de risco ou oferecer recuperação explícita.
- Suporte a instalação e push varia por plataforma. Testar no PC e no celular real antes de marcar como concluído.

---

## 8. Requisitos não funcionais e segurança

| ID | Requisito / evidência |
|---|---|
| RNF-01 | Aplicação autenticada e privada; nenhum usuário não autorizado acessa dados ou arquivos. Testes de acesso cruzado entre duas empresas de teste. |
| RNF-02 | Autorização no backend para dados e operações, incluindo funções, policies e storage; não basta ocultar botões. |
| RNF-03 | Credenciais privilegiadas e tokens privados nunca no bundle, logs ou Git; usar variáveis de ambiente e exemplo sem segredos. |
| RNF-04 | Operações financeiras e de estoque críticas atômicas e idempotentes; corrida de duas vendas para a mesma unidade rejeitada corretamente. |
| RNF-05 | Trilha de auditoria e correções por estorno/evento; política de retenção e minimização de dados pessoais aprovada. |
| RNF-06 | Exportação validada, estratégia de backup e teste periódico de restauração em ambiente separado. |
| RNF-07 | Layout utilizável em desktop e celular, navegação por teclado, contraste, rótulos e estados de erro. |
| RNF-08 | Consultas paginadas quando necessário, filtros indexados, metas de desempenho discutidas a partir de volume real. |
| RNF-09 | Ambiente de desenvolvimento/testes distinto de produção; dados de teste fictícios; nenhum teste destrutivo em produção. |
| RNF-10 | Código tipado, analisável, organizado por domínio, documentação de setup e comandos reproduzíveis. |
| RNF-11 | Tratamento de concorrência e reconexão; exibir conflito em vez de sobrescrever silenciosamente dados relevantes. |
| RNF-12 | Controle de upload por tamanho e tipos aceitos, caminhos não públicos, acesso e exclusão autorizados. |
| RNF-13 | Importações seguras, seletivas e idempotentes, tratamento de planilha como dados não confiáveis, prévia sem efeitos financeiros, trilha de origem e reconciliação. |
| RNF-14 | Relatórios reconciliáveis com suas fontes; cálculos únicos e testados, cobertura e período explícitos, filtros consistentes e consultas eficientes. |
| RNF-15 | Design consistente e navegação intuitiva: componentes acessíveis, ações reais, estados de erro/vazio/carregamento, testes de fluxo em desktop e celular. |

O projeto deve registrar apenas dados de clientes necessários ao negócio, limitar exposição, prever exportação e exclusão conforme política definida e evitar armazenamento desnecessário de documentos pessoais. Revisão das práticas de privacidade será uma tarefa antes da entrada em produção.

---

## 9. Critérios de aceitação e cenários mínimos de teste

| ID | Cenário | Resultado esperado |
|---|---|---|
| CA-01 | Comprar lote de R$ 3.500 e cadastrar 7 peças | 7 IDs distintos; soma de custos R$ 3.500; lote navegável |
| CA-02 | Dividir 100 centavos igualmente entre 3 peças | 34/33/33 conforme ordem determinística; soma exata |
| CA-03 | Alterar preço anunciado | Histórico registrado; lucro realizado inalterado |
| CA-04 | Inspecionar GPU e registrar abertura/limpeza de R$ 50 | Evento e custo atribuídos uma única vez |
| CA-05 | Reservar item com sinal R$ 500 de R$ 1.500 | Caixa +500; item reservado; venda ainda não reconhecida |
| CA-06 | Concluir reserva e receber R$ 1.000 | Receita bruta 1.500, caixa total 1.500, um único item vendido |
| CA-07 | Cancelar reserva e devolver sinal | Caixa líquido zero; item disponível; histórico preservado |
| CA-08 | Venda custo R$ 600, manutenção R$ 50, preço R$ 900, taxa R$ 30 | Lucro R$ 220; receita líquida R$ 870; cálculo consistente |
| CA-09 | Troca e revenda do exemplo da seção 4 | Caixa de R$ 2.250 antes da última venda, fonte ainda em estoque e lucro total de R$ 975 ao fechar a cadeia. O lucro intermediário segue a regra de D-07 após sua aprovação |
| CA-10 | Tentar concluir troca com erro ao inserir item recebido | Nenhuma parte persiste indevidamente; estoque original preservado |
| CA-11 | Duas vendas simultâneas para a mesma GPU | Uma única conclusão; segunda retorna conflito sem caixa duplicado |
| CA-12 | Repetir requisição de pagamento por falha de rede | Apenas um pagamento persistido |
| CA-13 | Item chega a 16, 31 e 46 dias | Faixas corretas, deduplicação e alerta resolvido na saída |
| CA-14 | Item sem data válida ou custo pendente | Indicador indisponível/sinalizado, sem cálculo fictício |
| CA-15 | Venda a prazo, entrega hoje, pagamento amanhã | Receita reconhecida uma vez; caixa e recebível atualizados ao pagar |
| CA-16 | Devolução após venda | Reversão auditável e reintegração após avaliação, sem alterar evento original |
| CA-17 | Editar item no PC e observar celular autenticado | Dados atualizados; reconexão reconsulta o estado correto |
| CA-18 | Usuário A tenta acessar registros/arquivos de B | Backend bloqueia acesso, inclusive tentativas diretas |
| CA-19 | Exportar dados e restaurar backup de teste | Valores, relações e quantidade de registros preservados |
| CA-20 | Tela de venda no celular e desktop | Formulário legível, sem ações inacessíveis ou perda de valores |
| CA-21 | Pagar compra em duas etapas | Custo contratado permanece estável; pagamentos e obrigação refletidos |
| CA-22 | Venda em kit com desconto distribuído | Soma dos valores por item igual ao combinado; nenhuma taxa duplicada |
| CA-23 | Transferir dinheiro entre caixas em etapa P1 | Saldo de cada caixa muda; lucro empresarial e caixa consolidado não mudam |
| CA-24 | Importar planilhas mensais com TOTAL na linha 18 e 38 | Identificar cabeçalhos e dados; excluir linhas em branco, fórmulas, títulos e subtotais da lista transacional |
| CA-25 | Poupar o usuário de recadastro importando arquivo XLSX | Prévia apresenta campos corretamente mapeados e permite selecionar apenas linhas desejadas; antes da confirmação nenhum dado efetivo muda |
| CA-26 | Importar linha com quantidade vazia, custo zero ou nome numérico | Sinalizar e preservar original; exigir confirmação/correção, sem presumir venda, custo ou quantidade |
| CA-27 | Reimportar exatamente o mesmo arquivo já confirmado | Nenhum registro duplicado; relatório identifica registros já processados |
| CA-28 | Importar arquivo modificado com linha semelhante a existente | Expor conflito e pedir decisão; não sobrescrever nem mesclar automaticamente |
| CA-29 | Importar venda legada com mês conhecido sem data de recebimento | Preservar competência mensal; não inserir data exata, lançamento de caixa, estoque fictício nem tempo de giro |
| CA-30 | Importar despesa com percentual e valor calculado | Conferir base/valor, registrar uma vez após aceite; não somar relatório final como despesa |
| CA-31 | Importar lote de estoque atual e saldo inicial conciliados | Criar unidades reais selecionadas; preservar valores desconhecidos e não somar vendas anteriores no caixa inicial |
| CA-32 | Importar histórico patrimonial de planilha com períodos preenchidos, vazios e projeções | Preservar fotografias reais escolhidas e classificação; excluir vazios, separar projeções e não duplicar agregado/subtotal ou bens pessoais no estoque empresarial |
| CA-33 | Falha durante importação confirmada ou reenvio de requisição | Resultado auditável, transações consistentes e reprocessamento sem duplicação |
| CA-34 | Arquivo inválido, macro, fórmula de origem arbitrária ou ZIP inseguro (se suportado) | Não executar conteúdo; rejeitar/isolar conteúdo inválido sem exposição de outros dados |
| CA-35 | Conferir privadamente os arquivos legados fornecidos, com autorização | Identificar 72 linhas candidatas, 9 incompletas e modelo vazio; revisar divergências sem efetivar automaticamente |
| CA-36 | Vendas e estornos reconhecidos em dois meses com sinal e recebimento em datas diferentes | Resultado mensal correto por competência; caixa separado; sinal não vira lucro; reversão rastreável |
| CA-37 | Meses completos, mês atual parcial, mês sem informação e empate de recorde | Melhor mês comparável identificado, rótulos de cobertura e empate, sem deduzir zero de lacuna |
| CA-38 | Modelo A com duas vendas e B com quatro unidades, incluindo troca, reserva e devolução | Ranking de vendas conta unidades elegíveis uma vez; diferencia trocas, reservas e devoluções |
| CA-39 | Itens com giros de 2, 5 e 20 dias e um legado sem datas | Média e mediana corretas apenas dos três itens elegíveis; amostra e exclusão visíveis |
| CA-40 | Grupo com receitas/custos diferentes | Lucro total, médio unitário, margem ponderada e ROI calculados a partir dos valores agregados, não média simples de percentuais |
| CA-41 | Dois lotes fechados com lucro/ROI diferentes e um lote aberto com projeção maior | Ranking selecionável por lucro, ROI ou prazo; projeção separada; detalhe acessível |
| CA-42 | Filtrar período, categoria, condição e origem do dado | Dashboard, ranking, gráfico, detalhe e exportação reconciliam com o conjunto elegível |
| CA-43 | Histórico legado sobreposto a operação detalhada | Consolidado não duplica vendas/custos; registros sem datas não entram em giro |
| CA-44 | Estoque de 10 unidades no início, 5 novas entradas elegíveis e 9 unidades vendidas da coorte | Sell-through de 60%; denominador, coorte e regras de devolução explícitos; identidade por ciclo evita duplicação |
| CA-45 | Custos pendentes, grupo sem venda ou ROI com custo zero | Métrica indisponível/parcial sinalizada; lucro negativo válido não mascarado |
| CA-46 | Abrir dashboard com registros reais de teste, usar atalhos e acessar detalhe de um ranking no desktop e no celular | Ações funcionais, navegação intuitiva, dados corretos e acessibilidade; sem placeholders apresentados como recursos prontos |
| CA-47 | Inicialização do projeto no GitHub | Repositório privado correto, documentos e estrutura aprovados, commit inicial descritivo, link e confirmação do estado |
| CA-48 | Tarefa com dois incrementos e revisão corretiva | Commits coerentes e descritivos que identificam mudanças, motivo, tarefa e testes; branch e revisão corretas |
| CA-49 | Revisar tentativa de integrar alterações com testes críticos falhando | Não promover checkpoint para main/versão estável; registrar falha e prompt de correção |
| CA-50 | Vender peças de um mesmo PC com lucros de R$ 500 e R$ 1.000 em meses diferentes | Cada mês mostra seu lucro, a aquisição acumula R$ 1.500 e cada peça vendida usa seu custo atribuído uma vez |
| CA-51 | Trocar uma placa com custo de R$ 1.000 por outra mais R$ 300 recebidos. Revender a placa recebida por R$ 900 à vista em outro mês | A volta recupera R$ 300 quando recebida. A revenda recupera os R$ 700 restantes e registra R$ 200 de lucro no mês da venda, sem despesas adicionais |

### Estratégia

- Testes unitários: fórmulas, alocação de centavos, datas, status, margem/ROI, valores ausentes.
- Integração: banco real de teste, constraints, políticas de acesso, transações, troca, reserva e pagamentos.
- E2E: login, fluxo completo compra → inspeção → reserva/venda/troca → dashboard, desktop e viewport móvel.
- Segurança: autorização negativa, upload privado, verificação de segredos, dependências e configurações.
- Regressão: criar caso de teste para erros encontrados pelo revisor; implementação do teste pelo Antigravity.
- Critérios devem ter rastreabilidade de requisitos para casos de teste e evidências. Falha preexistente deve ser identificada, não omitida.

---

## 10. Roadmap e entregas incrementais

| Fase | Entrega e dependências | Porta de aprovação |
|---|---|---|
| 0 — Planejamento | Codex valida o acesso GitHub, cria/organiza repositório privado, versiona documentação inicial, revisa documento, arquitetura, decisões financeiras, backlog e regras de colaboração | CA-47; Product Owner confirma decisões; Codex aprova plano |
| 1 — Fundação | Repositório, TypeScript, UI responsiva básica, qualidade, ambiente de teste, autenticação e escopo por empresa | Setup reproduzível, build, testes iniciais, acesso isolado |
| 2 — Aquisições e estoque | Lotes, itens, custo, busca, estados, detalhe, inspeções, abertura e manutenção | CA-01 a 04; invariantes, edição/auditoria |
| 3 — Negociações e financeiro | Reservas, sinais, vendas, taxas, recebíveis, trocas, estornos, caixa e origem | CA-05 a 12, 15, 16, 21, 22 |
| 4 — Inteligência comercial, alertas e migração | Dashboard, lucro mensal e recordes, evolução, rankings de produtos e aquisições, recuperação, giro, alertas internos, garantias básicas, importação legada, patrimônio opcional e exportação | CA-13, 14, CA-24 a 46, consistência financeira, qualidade dos relatórios e reconciliação |
| 5 — Sincronização e entrega MVP | Validar PWA, instalação quando suportada, responsividade, sessão, PC/celular, deploy privado, backups | CA-17 a 20, restauração e teste de usuário |
| 6 — Evolução | Web push testado, clientes, caixas e distribuição, simulador, anúncios, relatórios avançados | Critérios específicos, CA-23 quando pertinente |

Em todas as fases: checkpoints Git revisáveis, commits descritivos e controle de versão conforme CA-48/49 e seção 12.

A capacidade de importação, granularidade de datas históricas e separação de saldos iniciais devem ser consideradas na modelagem da Fase 1; o importador será entregue antes da entrada em produção. A capacidade de sincronização, autorização por empresa e design responsivo deve ser preparada na Fase 1; a Fase 5 é validação completa, não uma migração de arquitetura. Cada fase será dividida em pequenas tarefas testáveis, preferencialmente um conjunto de mudanças coerentes por vez.

---

## 11. Governança: papéis e autoridade

| Papel | Autoridade |
|---|---|
| Cássio — Product Owner | Define prioridades, regras de negócio, aprova decisões e aceita o produto |
| Codex — CTO, arquiteto e auditor | Supervisiona uma frente técnica por vez, define contratos e critérios, distribui tarefas, revisa o resultado integrado e testa pontos críticos |
| Antigravity — Backend Lead | Implementa backend, dados, regras financeiras, importação, exportação e sincronização. Integra os incrementos e mantém testes de domínio e integração, GitHub, checkpoints e documentação operacional |
| Claude Code — Frontend Lead | Implementa interfaces React, identidade visual, relatórios visuais, UX, acessibilidade, responsividade e testes de interface, dentro dos contratos definidos |

Restrições:

- Codex trabalha em planejamento, auditoria independente, documentação e governança Git. Pode registrar checkpoints de mudanças escritas pelos leads, após revisar e identificar seu estado, preservando a autoria.
- Se o limite de uso do Antigravity bloquear a entrega, Cássio autoriza o Codex a assumir temporariamente a implementação e integração daquela tarefa na branch de trabalho, com autoria preservada, uma frente por vez e revisão independente dos trechos que o Codex escreveu.
- Decisões de produto ou arquitetura relevantes seguem a aprovação de Cássio. Claude reporta necessidades de mudança em regra financeira, contrato ou banco ao Codex e ao Antigravity. Antigravity decide detalhes operacionais reversíveis dentro do escopo aprovado.
- Não exigir acesso automático entre plataformas. O Product Owner compartilha o mesmo repositório, a tarefa e o commit/PR e leva o feedback de uma IA à outra, a menos que uma integração autorizada seja configurada.
- Nenhuma IA pode aprovar por conta própria sua própria implementação, ocultar falhas ou declarar verificação que não executou.
- Autorização explícita: o Codex pode criar o repositório privado no GitHub autorizado, organizar documentação e realizar commits/pushes rotineiros de documentação e checkpoints nas branches previstas, sem publicar dados privados. Não há autorização para tornar o repositório público, alterar acesso de terceiros, contratar serviços, fazer force-push, reescrever histórico compartilhado, destruir dados ou realizar deploy de produção. Merge na main/versão estável exige aprovação técnica e política de integração aprovada pelo Product Owner.
- Não usar dados de produção em prompts ou testes sem necessidade e autorização; utilizar exemplos fictícios.
- Respeitar instruções de projeto existentes e evitar refatorações não solicitadas.
- Alterações aprovadas no documento recebem nova versão e registro da decisão.

---

## 12. Processo de colaboração e versionamento

1. Product Owner define demanda.
2. Codex lê documento mestre, decisões, código atual e estado do projeto.
3. Codex emite tarefa com escopo, dependências, arquitetura, critérios e prompt completo.
4. Fixar tipos, entradas, saídas, erros, base e arquivos de cada lead. Com as fronteiras definidas, Antigravity e Claude podem trabalhar em paralelo, em branches ou worktrees separados, e testar seus incrementos.
5. Antigravity integra em branch de trabalho, executa o conjunto pertinente de testes e registra o SHA integrado ou PR com arquivos, decisões, resultados e limitações.
6. Codex revisa a diferença contra a base correta, examina implementação e testes, executa verificações seguras no ambiente de dev/teste.
7. Codex emite parecer aprovado, aprovado com observações não bloqueantes, ou mudanças exigidas. Não considerar teste não executado como aprovado.
8. O lead responsável corrige e registra novo commit. Antigravity integra, e Codex reavalia as correções e regressões pertinentes.
9. Product Owner valida o comportamento no uso real e autoriza integração conforme o fluxo do repositório.
10. Atualizar status e decisões. Só iniciar tarefa dependente após o aceite técnico.

### 12.1 Inicialização do GitHub pelo Codex (autorizada)

- Confirmar acesso autenticado e conta/organização autorizada, verificar se existe repositório dedicado e evitar duplicata ou alteração de projeto não relacionado. Nome provisório recomendado: hardware-manager; se indisponível ou ambíguo, apresentar alternativas sem inventar proprietário. Criar repositório privado no GitHub e verificar visibilidade, URL, branch principal e autorização. Se o acesso não permitir criação, registrar o bloqueio concreto; não afirmar que criou.
- Inicializar apenas documentação e estrutura necessária ao planejamento, sem código de aplicação. Preparar README.md profissional em português com descrição, objetivos, status real, mapa da documentação, roadmap e instruções de colaboração; não inventar screenshots, badges de build ou funcionalidades prontas.
- Organizar documentação de requisitos, decisões, backlog, revisões e operação. Criar CONTRIBUTING.md (fluxo de contribuições e revisão), CHANGELOG.md (mudanças relevantes por marco), .gitignore adequado e, quando tecnologia for definida, instruções de configuração e .env.example sem segredos. Templates de issue/PR e labels por prioridade/domínio, quando úteis e suportados.
- Proteger dados: não versionar planilhas reais/ZIP, backups, fotos de clientes, tokens, chaves, credenciais, arquivos de ambiente preenchidos ou artefatos gerados desnecessários; verificar o diff e os arquivos rastreados antes de cada push. Não copiar o documento com detalhes privados para repositório público.
- Registrar commit inicial de documentação e informar SHA, URL do repositório e branch. Tornar a main uma referência estável, com branches curtas por tarefa, revisão obrigatória conforme capacidade da conta e política acordada.
- A estrutura de pastas de código, infraestrutura e testes será planejada por Codex e criada pelo Antigravity na fase de fundação; não criar dezenas de pastas vazias ou scaffolds falsos.

Estrutura inicial ilustrativa (documentação; código será implementado posteriormente):

```text
hardware-manager/
├── README.md
├── DOCUMENTO_MESTRE.md
├── PROMPT_CODEX.md
├── CONTRIBUTING.md
├── CHANGELOG.md
├── .gitignore
├── docs/
│   ├── DECISOES.md
│   ├── BACKLOG.md
│   ├── REVISOES.md
│   └── GUIA_OPERACAO.md
└── .github/
    ├── ISSUE_TEMPLATE/
    └── pull_request_template.md
```

### 12.2 Checkpoints e convenções de commits (save points)

Use o Git continuamente para preservar o histórico e viabilizar recuperação. Codex supervisiona a cadência. Antigravity e Claude registram seus incrementos com autoria real. Antigravity integra os checkpoints. Quando necessário, Codex pode registrar o diff existente, preservando código e autoria. Separe mudanças por tarefa e preserve as alterações locais do proprietário.

- Criar commits ao terminar unidade coerente e verificável: fundação, estrutura de dados, funcionalidade, melhoria de interface, teste, correção, documentação, migration ou incremento intermediário significativo. Antes de mudança de risco, preservar o estado estável anterior.
- Não gerar commits vazios, arbitrários por cronômetro ou um commit gigantesco com dezenas de funcionalidades. Se houver trabalho incompleto que necessita de save point, usar branch de trabalho/checkpoint explicitamente identificada; indicar pendências/testes falhos, não marcar como estável nem integrar à main.
- Antes de commit: verificar branch/base, status, diff, escopo, arquivos e credenciais, validar o que for possível; selecionar somente mudanças relacionadas. Após commit: registrar SHA, título, resumo/escopo, estado dos testes, branch e próximo passo. Após push autorizado, verificar o resultado; se falhar, informar que o checkpoint está somente local.
- Títulos seguindo convenção simples: feat, fix, docs, refactor, test, chore, style, perf, ci, build; escopo em parênteses quando útil. Mensagem em português, objetiva. Corpo obrigatório para mudança funcional ou checkpoint: o que mudou, motivo/contexto, testes realmente executados e resultados, pendências/limitações, ID da tarefa/issue; mencionar migrations, compatibilidade, requisitos ou mudanças relevantes de interface.
- Exemplo (meramente ilustrativo, não indica implementação existente):

```text
feat(estoque): registra avarias e histórico de manutenção

- Adiciona cadastro de avarias estéticas e funcionais por unidade física.
- Vincula serviços, fotos privadas e custos de manutenção ao item.
- Preserva histórico e origem da aquisição ao atualizar a condição.

Motivo: atender RF-03 e reduzir perda de rastreabilidade.
Tarefa: EST-03 | Aceite: CA-04.
Testes: [registrar comandos e resultados reais].
Pendências: [registrar somente se existirem].
```

- Outros exemplos de títulos: docs(projeto): define arquitetura e regras; feat(dashboard): exibe lucro mensal e melhor mês; fix(trocas): impede duplicação de saldo no reenvio; test(financeiro): cobre sinal parcial e conversão de reserva.
- Mantenha a main estável. Use feat/<tarefa>, fix/<tarefa>, docs/<tarefa> e, se necessário, checkpoint/<tarefa>. Em paralelo, separe branches por responsabilidade. Antes da revisão, identifique o commit base e o alvo. PR inclui objetivo, mudanças, critérios, testes, capturas pertinentes, riscos e vínculo com a tarefa. Codex registra o parecer e atribui correções ao lead responsável.
- Após aceite técnico e integração conforme autorização, atualizar changelog/backlog, registrar marco e usar tags de versão (ex.: v0.1.0) somente para entregas verificadas; padrão semântico de versões conforme necessidade. Nunca mascarar falha, reescrever histórico compartilhado, forçar push ou misturar credenciais/dados reais em commits.
- Orientar recuperação por commits/tags anteriores e reversões controladas; não executar reset destrutivo. Manter histórico existente e mudanças não relacionadas intactos.
- Se as duas IAs não compartilharem a mesma sessão/disco, ambas devem trabalhar sobre a mesma branch/base via repositório, e o usuário faz a ponte das instruções/revisões. Não alegar integração automática inexistente.

### 12.3 Documentação e acompanhamento

Use branches de escopo definido, commits descritivos e PR com checklist. Registre a base comum e o SHA do contrato. Atualize backlog, pareceres e changelog nos marcos significativos.

### Artefatos de acompanhamento (inicializar os pertinentes no primeiro commit; evoluir conforme aceite do plano)

- README.md — visão, status, navegação e execução do projeto.
- CONTRIBUTING.md — responsabilidades, processo de revisão e convenções Git.
- CHANGELOG.md — alterações relevantes, marcos e versões efetivamente entregues.
- DOCUMENTO_MESTRE.md — requisitos, regras e critérios versionados.
- docs/DECISOES.md — decisões de arquitetura/negócio, alternativas, motivação, aprovação e data.
- docs/BACKLOG.md — tarefas com IDs, dependências, prioridade e status.
- docs/REVISOES.md — revisões, commits, findings, verificações e resolução.
- docs/GUIA_OPERACAO.md — fluxos do usuário, exportação e restauração.
- Arquivos de instruções específicos dos agentes, se úteis e aprovados, devem refletir este contrato; nenhuma duplicação divergente de requisitos.

---

## 13. Modelos de comunicação

### 13.1 Prompt de implementação para o lead responsável

- ID e título da tarefa:
- Objetivo e necessidade de negócio:
- Base do repositório (branch/commit):
- Referências de requisitos e decisões:
- Escopo incluído:
- Escopo excluído (não refatorar o restante):
- Solução técnica proposta:
- Arquivos/módulos envolvidos (após inspeção; não inventar arquivos existentes):
- Regras e invariantes:
- Estados, erros, concorrência e autorização:
- Critérios de aceite e dados de teste:
- Testes obrigatórios e comandos documentados:
- Entregáveis (código, testes, migrations/documentação quando aplicável):
- Resposta esperada (resumo, arquivos, resultados de testes, limitações, commit/PR).

Incluir instrução: se encontrar uma decisão significativa não resolvida, descrever o bloqueio e não inventar política financeira, não contornar autorização e não concluir a tarefa parcialmente como se estivesse acabada.

### 13.2 Relatório de revisão do Codex

- Tarefa / base / commit revisado:
- Parecer: APROVADO | APROVADO COM OBSERVAÇÕES | MUDANÇAS EXIGIDAS | BLOQUEADO.
- Escopo inspecionado e arquivos:
- Achados ordenados por severidade:
  - P0 crítico: risco de segurança, duplicação/perda financeira, corrupção de dados, exposição.
  - P1 importante: regra obrigatória violada, comportamento incorreto relevante, regressão, ausência de garantia essencial.
  - P2 melhoria: qualidade, usabilidade, manutenção ou dívida técnica não bloqueante quando justificada.
  - Cada achado: arquivo/linha se comprovável, comportamento observado, como reproduzir, impacto, resultado esperado e instrução de correção.
- Requisitos e testes cobertos:
- Comandos realmente executados e resultados:
- Testes não executados e motivo:
- Riscos residuais:
- Prompt de correção para Antigravity (quando necessário):
- Recomendação de próxima tarefa, apenas quando aplicável.

### 13.3 Critério de pronto (Definition of Done)

- Escopo e critérios de aceite atendidos.
- Código, UI, persistência e validações implementados, sem placeholder enganoso.
- Casos críticos e regressões cobertos por testes pertinentes.
- Build, análise estática e testes relevantes executados no ambiente apropriado.
- Migrações e documentação atualizadas, quando pertinentes.
- Sem findings P0/P1 pendentes.
- Evidências, commit e limitações registrados.
- Mensagem Git descreve corretamente as mudanças, motivação e testes; checkpoint estável somente após aceite.
- Aprovação do Codex e, quando necessário, validação do Product Owner.

---

## 14. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Confundir lucro com caixa recuperado | Métricas e nomes distintos; exemplos e testes |
| Duplicação de receita/estoque em trocas | Uma negociação atômica, linhas de origem e registros monetários distintos |
| Custo estimado tratado como fato | Custo atribuído explícito e valores projetados identificados |
| Vendas simultâneas e duplo clique | Invariantes de estoque, controle de concorrência e idempotência |
| Perda de conexão em uma gravação | Reconsulta pelo identificador da operação e mensagem de conflito |
| Exposição de dados ou fotos | Autorização no backend, políticas privadas e testes negativos |
| Duas IAs em desacordo | Um documento versionado, pequenas tarefas, commit fixo e revisão |
| Escopo expandindo cedo | MVP priorizado, evolução por fases, decisões aprovadas |
| Notificação que só funciona no PC | Testar plano de entrega por plataforma; alertas persistidos primeiro |
| Alteração posterior de regras financeiras | Versionar regras e mudanças/estornos; testar histórico |
| Dependência de provedor | Postgres e exportação; documentar restauração e limites do plano contratado |
| Migração duplicar faturamento, caixa ou estoque | Staging, prévia, origem, corte de migração, histórico legado separado e conciliação |
| Rankings enganosos por amostra pequena/meses incompletos | Mesma fórmula, cobertura, coorte, filtros e tamanho da amostra; dados ausentes separados de zero |
| Histórico Git pouco útil ou integração de código incompleto | Commits por incremento, mensagens com motivação/testes, branches de trabalho e main estável com gate de revisão |
| Planilha incompleta ou fórmula divergente | Recalcular valores conhecidos, preservar dados brutos necessários e exigir revisão de pendências; não inventar datas ou custos |

---

## 15. Evolução e indicadores de sucesso

Após o MVP, medir a utilidade real para Cássio:

- Tempo necessário para registrar compra/lote e venda.
- Percentual de estoque com custo, origem e estado completos.
- Diferenças entre caixa registrado e caixa conciliado.
- Capacidade de localizar itens parados e recuperar capital.
- Precisão da rentabilidade de operações fechadas, verificadas com casos reais.
- Utilização no PC e celular sem retrabalho.

Possíveis incrementos: simulador de proposta de compra com margem-alvo, histórico de preços efetivos, gerador de anúncio (sem publicar automaticamente), importação genérica de novos layouts e dashboards patrimoniais avançados, gestão de múltiplos caixas, relatórios de garantias, app nativo caso a PWA não satisfaça requisitos e produto comercial multiempresa. Não iniciar esses itens antes de validar o núcleo.

---

## 16. Decisões pendentes de aprovação do Product Owner

| ID | Decisão | Proposta inicial |
|---|---|---|
| D-01 | Nome e identidade visual | Hardware Manager (provisório), visual limpo profissional |
| D-02 | Plataforma inicial — formato aprovado | Acesso online pelo navegador, com o mesmo login e dados sincronizados no Galaxy S25 Ultra, no PC atual e no notebook |
| D-03 | Stack | React + TypeScript + Vite + Tailwind + Supabase/Postgres, após revisão de viabilidade |
| D-04 | Custos de lote — aprovado | Alocação manual ou proporcional com ajuste exato em centavos. O cadastro aceita alocação pendente e o lucro da peça fica indisponível até a atribuição do custo. |
| D-05 | Despesas diretas — parcialmente aprovado | Gastos diretos com testes e reparos pré-venda entram uma única vez no custo da unidade. Fretes, gastos compartilhados e a classificação das despesas de venda, gerais e pós-venda permanecem pendentes |
| D-06 | Reconhecimento de venda — parcialmente aprovado | Lucro no mês da venda, com datas dos pagamentos separadas. Validar entrega/saída confirmada como marco de conclusão |
| D-07 | Trocas — parcialmente aprovada | Várias unidades em uma mesma negociação. Lucro no mês da revenda na troca de uma unidade por outra, com a recuperação de capital exibida separadamente. Aprovar rateio e atribuição de origem nas trocas múltiplas |
| D-08 | Alertas | 16/31/46 dias, limites por categoria, aviso interno MVP e push em etapa posterior |
| D-09 | Privacidade e autenticação | Somente proprietário inicialmente, isolamento por empresa, repositório privado |
| D-10 | Gestão de caixas | P1; sugestão 50/50 configurável, sem transferências automáticas |
| D-11 | Migração de planilhas existentes — aprovado em 12/12/2026 | Passagem única: tudo o que está nas planilhas até o corte entra no app, e depois só o app é usado. Histórico mensal separado, ausentes nulos, custo zero confirmado e saldos de abertura à parte. O mês do corte é de transição. A data e os saldos reais são aprovados na MIG-05 |
| D-12 | Garantias — aprovado em 12/12/2026 | Versão básica no MVP (GAR-01): prazo manual por venda, vencimento, alerta e registro de atendimento; avançado após o MVP |
| D-13 | Hospedagem/custos — aprovado em 12/12/2026 | Cloudflare Pages e Supabase São Paulo no plano Free (teto de R$ 0); backup próprio diário criptografado no R2, retenção de 30 dias, RPO de 24 h e RTO de 4 h. Deploy e contas dependem de autorização na execução |
| D-14 | Estorno e perdas | Eventos compensatórios e tratamento explícito de devoluções/descarte |
| D-15 | Notificações fechadas | Definir canal, dispositivos e frequência; testar entrega real no P1 |
| D-16 | Fotos e documentos | Fotos privadas essenciais; volume/limites a validar para não encarecer o MVP |
| D-17 | Histórico patrimonial — aprovado em 12/12/2026 | Fotografias históricas (MIG-04) após o MVP; evolução a partir do corte; bens pessoais fora da posição da empresa |
| D-18 | Despesas legadas e registros incompletos — aprovado em 12/12/2026 | Despesas antigas sem vínculo entram como despesas gerais do mês, sem abater o lucro das peças; não presumir pagamento ou lançamento de caixa |
| D-19 | Inteligência comercial — aprovado em 12/12/2026 | Lucro e resultado após despesas gerais separados; mês fechado só após conferência confirmada; recordes só com meses fechados; mínimo de 3 unidades, ajustável, em rankings de médias e percentuais |
| D-20 | Controle GitHub (requisito/ação autorizada) | Codex cria repositório privado, documentação, branches e checkpoints constantes; hardware-manager é nome provisório; validar conta/destino, política de integração e versões |
| D-21 | Identidade visual e experiência | Interface intuitiva, design system, dashboard e wireframes desktop/mobile; validar direção visual com proprietário |

---

## 17. Primeira missão do Codex

Sem escrever código da aplicação:

1. Ler integralmente este documento. Verificar conta/destino GitHub autorizado e existência de repositório do projeto; criar e organizar repositório privado conforme seção 12.1 quando inexistente, registrar commit inicial de documentação e informar URL, branch e SHA. Se houver limitação concreta de acesso, explicar e continuar o planejamento independente.
2. Listar ambiguidades, riscos e contradições, especialmente em finanças, trocas, pagamentos, importação, inteligência comercial, comparabilidade e isolamento de dados.
3. Revisar a proposta tecnológica; conferir documentação atual quando necessário e identificar dependências de configuração/custos.
4. Propor arquitetura e modelo relacional revisado, explicitando regras de consistência e concorrência.
5. Consolidar decisões pendentes em perguntas objetivas ao Product Owner; separar decisões imprescindíveis das reversíveis.
6. Elaborar backlog incremental com IDs, dependências, aceite e verificações por tarefa.
7. Só depois do aceite do planejamento, produzir prompt da primeira tarefa para Antigravity (fundação, sem implementar a aplicação no Codex).
8. Estabelecer cadência de checkpoints, convenções de commit e PR, identificação de base/commit revisado, gate de integração, rastreabilidade e atualização de backlog/changelog.

A primeira implementação não deve começar enquanto as decisões que afetam o núcleo financeiro e a arquitetura estiverem abertas.

---

## 18. Registro de versões

| Versão | Data | Autor / aprovação | Mudança |
|---|---|---|---|
| 0.1.0 | 11/12/2026 | Proposta elaborada para Cássio; pendente de aprovação | Visão, escopo, requisitos, regras, arquitetura conceitual, testes, roadmap, governança |
| 0.2.0 | 11/12/2026 | Requisito de importação solicitado pelo Product Owner; implementação e decisões específicas pendentes | RF-10, análise de layout real, importação XLSX/CSV seletiva, migração reconciliada, histórico patrimonial opcional, modelo conceitual, segurança e critérios CA-24 a CA-35 |
| 0.3.0 | 11/12/2026 | Requisitos de inteligência comercial, qualidade de interface e organização GitHub solicitados pelo Product Owner | RF-11; dashboards, rankings, aquisição, UX, governança Git, criação de repositório pelo Codex, checkpoints e critérios CA-36 a CA-49 |
| 0.3.1 | 11/12/2026 | Decisões de acesso, vendas e trocas confirmadas por Cássio | Dispositivos de aceite, lucro por mês de venda, recuperação de capital, troca com várias unidades e cenários CA-50/51 |
| 0.3.2 | 11/12/2026 | Equipe redefinida por Cássio | Codex como CTO, Antigravity em backend e integração e Claude Code em frontend. Contratos e escopo de arquivos para trabalho paralelo |
| 0.3.3 | 11/12/2026 | Contingência autorizada por Cássio | Codex pode implementar e integrar o escopo do Antigravity quando a cota deste bloquear a entrega, com revisão independente |
| 0.3.4 | 12/12/2026 | D-13 aprovada por Cássio | Hospedagem no Cloudflare Pages e no Supabase São Paulo, plano Pro antes dos dados reais, cópia diária, retenção de 30 dias e RPO de 24 h |
| 0.3.5 | 12/12/2026 | D-11, D-17, D-18 e D-23 aprovadas por Cássio | Migração única sem sobreposição, despesas antigas como gerais do mês, posição líquida com total condicionado à cobertura, fotografias patrimoniais após o MVP e sem bens pessoais |
| 0.3.6 | 12/12/2026 | Decisões de integração, aceite, custo e escopo aprovadas por Cássio | D-20 (PR único com revisão do Claude), F0-02 aceito, D-13 com custo zero (Free, backup próprio no R2, RTO de 4 h), GAR-01 básico no MVP; EST-04, volta exata ao cartão do Painel e exportação completa após o MVP |
| 0.3.7 | 12/12/2026 | D-19 aprovada e Codex de volta à execução | Critérios de mês fechado e de amostra; Claude coordena e revisa, Codex implementa em worktree próprio |

**Próximo marco:** validar as decisões pendentes de fundação com Cássio.
