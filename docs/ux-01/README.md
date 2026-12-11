# UX-01 · Wireframes navegáveis das jornadas do Hardware Manager

Protótipo visual de baixa/média fidelidade, **local e independente**, construído para validação das seis jornadas principais por Cássio antes do início de `EST-01`.

> **Aviso de escopo e integridade:** todos os números, nomes, lotes, itens e planilhas exibidos neste protótipo são **exemplos sintéticos**. Nenhuma regra financeira entra em vigor por aparecer no protótipo. O protótipo não altera `src/`, não adiciona dependências de aplicação, não se conecta a banco, autenticação, rede ou planilhas reais.

## Como abrir localmente

Abra o arquivo [`index.html`](index.html) diretamente no navegador (funciona via `file://` sem servidor nem build) ou sirva a pasta localmente para inspeção em largura de desktop, notebook e celular.

- **Tema visual (D-21):** alterne entre **Sistema**, **Claro** e **Escuro (grafite)** na barra lateral (PC/notebook) ou no botão **Tema** / menu **Mais** (celular).
- **Estados críticos:** use o seletor **Simular estado da tela** (`Normal`, `Estado vazio`, `Carregando…`, `Erro recuperável`) para testar todos os estados exigidos em qualquer jornada.

## Mapa das seis jornadas e requisitos cobertos

| Jornada | Rotas no protótipo | Requisitos e critérios cobertos |
|---|---|---|
| 1. Aquisição e estoque | `#aquisicoes`, `#aquisicao-nova`, `#aquisicao-detalhe/<id>`, `#estoque`, `#item-detalhe/<id>` | RF-01, RF-02, RF-03, Seção 5/5.1. Cadastro em 3 etapas (PC/kit/lote/avulso), revisão antes de confirmar, custo conhecido, custo desconhecido (ausente ≠ zero) e alocação pendente; exemplo de divisão 34/33/33 centavos; estoque físico vs disponível separados, busca, filtros, status textuais, origem e histórico de preços/movimentações. |
| 2. Vendas e reservas | `#vendas`, `#venda-nova` | RF-04, RF-05, D-06, D-14. Separação explícita entre venda concluída (competência) e reserva com sinal (entrada de caixa sem receita/lucro); campos próprios de pagamento efetivo (caixa) e recebível; conversão de reserva reaproveitando sinal sem duplicar caixa; cancelamento exigindo decisão sobre o sinal; exemplo de devolução/estorno auditável. |
| 3. Trocas e rastreabilidade | `#trocas`, `#troca-nova` | RF-06, D-07, D-22. Cenário 1:1 confirmado (CA-51) e cenário múltiplo **GPU + fonte por GPU + fonte + R$ 550,00**; rastreabilidade do lote de origem até a revenda; distinção explícita entre volta recebida (`+R$`), volta paga (`-R$`) com data efetiva obrigatória na liquidação e volta pendente (`R$ 0,00` no caixa + saldo a receber/a pagar). **Rateio e reconhecimento de lucro em trocas múltiplas permanecem explicitamente marcados como D-07 pendente, sem cálculo nem regra assumida.** |
| 4. Importação assistida XLSX/CSV | `#importar` | RF-10, D-11, D-17, D-18, D-23. 5 etapas: seleção obrigatória de origem compatível (vendas históricas, estoque inicial CSV ou patrimônio histórico opcional), mapeamento semântico (linhas de TOTAL variáveis 18/38), prévia editável restrita às origens marcadas, cenário histórico com mês conhecido e data exata/recebimento ausentes (sem caixa fictício), zero explícito distinto de ausência, resolução obrigatória de valores ausentes/divergência para venda histórica (com operação em andamento em revisão ou vínculo explícito à aquisição aberta, preservando estoque inicial com custo desconhecido — CA-26/31), contagem e alvo separados para vínculos sem nova venda na confirmação, retentativa e reversão, bloqueio sem origem e reimportação idêntica na mesma sessão (CA-27/28). |
| 5. Dashboard e inteligência comercial | `#dashboard` (4 abas) | RF-11, Seção 5/5.1, D-19, D-22, D-23. Lucro do mês, histórico mensal, melhor mês fechado, faturamento, margem ponderada, ROI, giro, rankings (volume, velocidade, lucro total/unitário, margem, ROI, sell-through, menor desempenho), melhores/piores aquisições, recuperação de capital e evolução patrimonial. Filtros coerentes de período, origem e categoria (com sinalização explícita quando não há dados comparáveis), preservação do recorte no acesso ao detalhe e separação clara entre lucro/caixa, parcial/fechado, legado/atual, lote aberto/fechado e projeção/realizado. |
| 6. Navegação, temas e acessibilidade | Global (PC, notebook e celular) | D-21, RNF-07, RNF-15. Navegação lateral no desktop/notebook (`>= 1024px`) e inferior no celular (`< 1024px`) com botão central **Nova**; temas sistema/claro/escuro; português e BRL com algarismos tabulares; estados vazio/carregando/erro com recuperação; skip link, rótulos, foco visível, ciclo `Tab`/`Shift+Tab` contido nos modais com `Escape` e restauração de foco, preservação do primeiro clique após edição em formulários, alvos de toque confortáveis, status além da cor e ausência de estouro horizontal. |

## Escolhas reversíveis de apresentação adotadas

1. **Quebra de formulários em etapas (wizard):** Nova aquisição, Nova venda/reserva, Nova troca e Importação usam etapas curtas com revisão final obrigatória antes de confirmar, evitando formulários extensos em tela única (Seção 5.1).
2. **Navegação inferior em 5 itens no celular:** `Painel`, `Estoque`, `Nova` (ação cobalto em destaque), `Negócios` e `Mais` (drawer com Aquisições, Trocas, Importar, Decisões, Tema e Estados de teste), mantendo todas as jornadas a 1–2 toques sem compressão em 320 px.
3. **Tabelas responsivas viram cartões abaixo de 768 px:** evita rolagem horizontal da página em celulares estreitos (`320x568` e `390x844`) preservando leitura tabular no notebook (`1024px`) e desktop (`1280px`).
4. **Sinalização honesta de recursos futuros:** ações fora do escopo do protótipo (ex.: upload real `MIG-01`, fotos privadas `EST-04`, garantias `GAR-01`, exportação CSV `BI-04`) exibem aviso explícito indicando a etapa do backlog correspondente.

## Decisões em aberto e perguntas específicas para Cássio

> `EST-01` depende do aceite de `UX-01` e da definição de `D-04`. Nenhuma regra abaixo foi assumida como definitiva neste protótipo.

1. **D-04 · Alocação de custos de lote (bloqueante para EST-01):** o fluxo de Nova aquisição em 3 etapas com opções *Proporcional por maior resto em centavos*, *Manual* e *Deixar alocação pendente* atende sua rotina? Você aprova o método de maior resto em centavos exatos e o bloqueio do lucro individual enquanto o lote estiver pendente?
2. **D-05 · Despesas diretas e manutenção:** frete/retirada de aquisição e manutenção pré-venda devem compor o custo atribuído da unidade/lote, enquanto descontos/taxas de venda abatem a receita líquida e reparos pós-venda entram como despesa vinculada à venda no período do evento?
3. **D-06 · Complemento de venda e reserva:** você confirma a **entrega/saída confirmada** como marco de conclusão da venda (competência) e a exigência de escolha explícita (devolução vs retenção fundamentada) ao cancelar ou expirar uma reserva com sinal?
4. **D-07 · Trocas múltiplas (GPU + fonte por GPU + fonte + R$ 550):** quando entram duas ou mais peças em uma troca, você aprova ratear custo de origem e volta proporcionalmente aos valores acordados confirmados (em centavos exatos) e apurar o lucro proporcional no mês da revenda de cada unidade? Como prefere tratar volta ainda pendente de pagamento ou maior que o custo original?
5. **D-14 · Devoluções, estornos e descarte:** você aprova lançar o efeito gerencial no mês do evento compensatório (preservando a venda original), qual base de custo usar ao reintegrar o item ao estoque após avaliação e como registrar perdas de descarte?
6. **D-11 / D-18 / D-17 / D-23 · Importação e patrimônio:** o fluxo de prévia editável com separação entre zero explícito (`R$ 0,00`), ausência (vazio) e ausência de caixa fictício está claro? Você deseja manter a importação opcional de **Patrimônio histórico** com bens pessoais ocultos por padrão e posição empresarial líquida deduzindo contas a pagar e sinais devolvíveis?
7. **D-19 / D-22 · Dashboard, rankings e recuperação:** o critério de mês fechado (após conciliação expressa) e a sugestão inicial de **3 unidades elegíveis** como amostra mínima padrão nos rankings atendem sua leitura? Na recuperação de capital, faz sentido exibir sempre os dois referenciais (sobre valor já pago e sobre custo contratado) e excluir sinais devolvíveis da data definitiva de recuperação?
8. **D-01 / D-21 · Identidade e ergonomia:** a organização do menu lateral no PC/notebook e da barra inferior com botão central **Nova** no celular (pensando no Galaxy S25 Ultra e no seu notebook) está confortável para o uso diário? Deseja manter o nome *Hardware Manager* ou definir outro nome?
