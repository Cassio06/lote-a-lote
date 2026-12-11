# Hardware Manager — Pesquisa de direção visual e acabamento

**Tipo:** pesquisa e proposta para aprovação. Não altera código, dependências, contratos nem regras financeiras.
**Autor:** Claude Code (Frontend Lead), como UI/UX e Product Designer.
**Data:** 11/12/2026
**Bases consultadas:** `DOCUMENTO_MESTRE.md` v0.3.3 e `docs/DECISOES.md` no SHA `13511ff6c915cca3b6f86265de7b7307eec85493` (`origin/docs/equipe-frontend`). Interface do app no SHA `bd436606b648acb2ba25c33dc79ab6526779834e`.
**Situação:** aguarda aprovação expressa de Cássio. Nenhuma implementação começa antes disso.

Todos os valores, nomes de produtos e lotes deste relatório são **hipotéticos**. Os exemplos numéricos reaproveitam os casos fictícios do documento mestre (seção 4.4 e CA-09) para manter a coerência.

---

## 0. Resumo executivo

**Diagnóstico.** A interface atual é clara e acessível. Ela tem link para pular ao conteúdo, `aria-current`, alvos de 44 px, foco visível, números tabulares, tema do aparelho, tabela no desktop e cartões no celular. O que falta é acabamento e linguagem própria. Na leitura do código, a aparência fica genérica por estes motivos:

- superfícies arredondadas dentro de superfícies arredondadas, sem hierarquia de elevação;
- botões montados como strings repetidas;
- página Início com sete botões de mesmo peso e um texto interno de status (IDs de tarefas);
- cabeçalho sem busca nem alertas;
- barra inferior com seis destinos e rótulos de 10 px;
- borda dos campos com contraste de 1,38:1;
- nenhum token para prejuízo, projeção ou dado legado.

**Três direções avaliadas** (seção 5):

| | A · Grafite Sereno | B · Razão | C · Bancada |
|---|---|---|---|
| Ideia | Minimalista e premium. Quase monocromática, com um único acento cobalto | Financeira e analítica. A tela funciona como um livro-razão: competência e caixa lado a lado, procedência visível | Moderna e tecnológica. Escuro primeiro, paleta de comandos, IDs em mono, telas divididas |
| Melhor em | Calma e foco no dia a dia | Evitar leituras financeiras erradas, tabelas e conferência | Velocidade de quem usa o teclado |
| Risco | Esconder informação para parecer limpo | Ficar denso se não houver disciplina | Parecer ferramenta de desenvolvedor e funcionar pior no celular e no tema claro |

**Recomendação: B · Razão**, com dois refinamentos das outras direções:

1. De A, a contenção: superfícies planas, raio de no máximo 8 px em blocos, sombra só em sobreposições e um único acento.
2. De C, a busca e a paleta de comandos (Ctrl+K) e os SKUs em fonte mono. Isso entra numa fase posterior e é opcional.

A direção B é a única em que a própria gramática visual protege as distinções que o documento mestre trata como risco: lucro ≠ caixa, projeção ≠ realizado, ausente ≠ zero, sinal ≠ venda e legado ≠ operação. Ela preserva a D-21 (grafite, cobalto, verde e âmbar) e as jornadas atuais. Também é a que melhor se adapta ao S25 Ultra, porque a régua de período e os selos de procedência viram linhas compactas.

**Decisões que dependem de Cássio** (lista completa na seção 12):

- escolher a direção;
- incluir uma cor de **prejuízo** (vermelho-telha), além das quatro da D-21;
- definir a barra inferior com 5 destinos e “＋ Nova” no centro;
- manter a fonte do sistema ou adotar uma fonte própria;
- definir a política para novas dependências (gráficos, primitivas acessíveis, ícones);
- informar as resoluções reais do PC e do notebook.

---

## 1. Método, evidências e limites

### 1.1 Como cada afirmação deve ser lida

| Marca | Significado |
|---|---|
| **[L]** | Lido nesta pesquisa: o texto da página oficial ou pública carregou e foi lido |
| **[P]** | Parcial: a página carregou em parte (truncada, com login depois de certo ponto ou com conteúdo renderizado por JS ausente) |
| **[I]** | Indisponível: bloqueio (403/202 vazio), página só com o casco JS ou exigência de login. Nada foi aproveitado dela |
| **[C]** | Inspeção do código-fonte do app no SHA `bd43660` |
| **[M]** | Cálculo meu e reproduzível (contraste WCAG calculado com a fórmula de luminância relativa) |

**Sobre observação visual.** A ferramenta de leitura web desta sessão devolve **texto, alt e legendas, não pixels**. Por isso **nenhuma referência externa aparece aqui como “observada visualmente”**. As descrições de telas de terceiros vêm do texto oficial ou de alt/legenda, e isso está indicado em cada caso. Trechos de resultados de busca não foram usados como prova. Quando aparecem (por exemplo, a estimativa de viewport do S25 Ultra), estão marcados como pendentes de confirmação.

**Sobre o app atual.** O app **não foi executado**. O checkout não tem `node_modules`, e a tarefa proíbe instalar. Portanto não há screenshots nem medições em navegador. O diagnóstico da seção 2 vem da leitura do código **[C]** e do cálculo dos tokens **[M]**. A validação visual fica para a fase 0 do plano (seção 11).

**Segurança.** Não houve autenticação, formulários, downloads nem execução de scripts externos. O conteúdo dos sites foi tratado como dado não confiável. Nenhuma instrução encontrada em páginas foi seguida. Nenhum dado do projeto saiu da máquina.

### 1.2 Skills usadas

- `hardware-manager-design-system`, para preservar a D-21 e os tokens `--hm-*`;
- `dashboard-design`, para competência, cobertura, amostra e procedência;
- critérios de `responsive-design` e `web-design-guidelines` aplicados na matriz e no design system.

As skills que exigem navegador (`visual-quality-review`, `playwright-cli`) ficam para depois da aprovação, porque dependem do app em execução.

---

## 2. Diagnóstico do visual atual (bd43660)

### 2.1 O que já funciona e deve ser preservado

| Ponto | Evidência |
|---|---|
| Link para pular ao conteúdo, landmarks e `aria-current` na navegação | `src/App.tsx:1147`, `:1183-1190`, `:1574-1585` **[C]** |
| Alvos de toque com `min-h-11` (44 px) nas ações e `min-h-12` na barra inferior | `src/App.tsx:1176`, `:1588`; `financeStyles.ts` (`BUTTON_BASE`) **[C]** |
| Foco visível de 3 px com offset | `src/index.css` (`:focus-visible`) **[C]** |
| Tema Sistema/Claro/Escuro com tokens CSS | `src/index.css`, `src/theme/*` **[C]** |
| Números tabulares em 79 pontos | `grep tabular-nums src` **[C]** |
| Tabela a partir de `md` e cartões abaixo disso, no estoque | `InventorySection.tsx:1219` **[C]** |
| Escopo explícito dos totais (“Escopo dos totais: conjunto filtrado (2 filtros ativos)”) e data/fuso do cálculo da idade | `InventorySection.tsx:596-606` **[C]** |
| Contraste de texto dos tokens atuais: texto 18,1:1, secundário 7,7:1, apagado 5,7:1 (claro); 15,8 / 9,3 / 6,4:1 (escuro) | **[M]** |
| Navegação cruzada com retorno contextual (“Voltar às vendas”, “Voltar ao item no estoque”) | `App.tsx:1407-1505` **[C]** |

Essas qualidades sustentam a avaliação de Cássio de que a interface é compreensível. O acabamento deve ser **evolutivo**, sem trocar padrões que funcionam.

### 2.2 O que pode melhorar

| # | Achado | Evidência | Efeito | Proposta |
|---|---|---|---|---|
| V1 | Superfície `rounded-2xl` contendo blocos `rounded-xl` com outra cor de fundo (“card dentro de card”) | 79× `rounded-2xl`, 167× `rounded-xl` **[C]**; ex.: `InventorySection.tsx:573` + `:609` | Muitos contornos e pouca hierarquia. É a aparência genérica de painel de modelo | Seções planas separadas por fio e espaço. Raio de 6–8 px. Um nível de contorno por bloco |
| V2 | Início com sete botões do mesmo peso, seletor de tema na página inicial e parágrafo com IDs de tarefa (“EST-01 a EST-03, FIN-01, NEG-01 e NEG-02”) | `App.tsx:1295-1385` **[C]** | Sem prioridade de ação. Jargão interno exposto. O seletor de tema ocupa espaço nobre | Painel com indicadores decisórios (quando o BI existir). Até lá, um “Hoje” com pendências reais e atalhos. Tema só em Configurações |
| V3 | O cabeçalho repete a descrição da navegação e mostra o chip “Tema: Escuro” | `App.tsx:1236-1248` **[C]** | Espaço gasto com informação de baixo valor | Cabeçalho com título, contexto (período/filtros), busca e alertas quando funcionais |
| V4 | Barra inferior com 6 destinos e rótulos de `text-[10px]` | `App.tsx:1578-1595`; `navigation.ts` **[C]** | Rótulos pequenos demais a 320 px. A orientação Android recomenda “Three to five destinations” [L] | 5 posições: 4 destinos + “＋ Nova” (seção 5.B) |
| V5 | A borda de campo `--hm-border` tem 1,38:1 sobre branco | `financeStyles.ts` (`FIELD`) **[C]**; **[M]** | Fica abaixo de 3:1 para limites de componentes (WCAG 1.4.11 [L]) quando a borda é a única pista | Token `--hm-border-input` com ≥3:1 |
| V6 | Não há token de **perda/prejuízo** nem de projeção ou legado. Só `gain` e `attention` | `src/index.css` **[C]** | Prejuízo usa âmbar, como atenção, ou nenhuma cor. Projeção e legado não têm linguagem própria | Tokens `loss`, `projection`, `legacy` e regras de uso (seção 7) |
| V7 | Classes de botão repetidas em linha (7 strings idênticas só no Início) e estilos financeiros num arquivo à parte | `App.tsx:1299-1347`; `finance/financeStyles.ts` **[C]** | Variações inevitáveis entre módulos e manutenção cara | Primitivas `Button`, `Field`, `Badge` e `Money` compartilhadas (seção 7.6) |
| V8 | Tamanhos arbitrários `text-[10px]`, `text-[11px]` (12×) e `text-[13px]` | `grep` **[C]** | Escala tipográfica implícita | Escala nomeada de 12 a 30 px (seção 7.3) |
| V9 | O container `max-w-[1440px] mx-auto` envolve também a barra lateral | `App.tsx:1151` **[C]** | Em monitores acima de 1440 px, a barra lateral se descola da borda e “flutua” | A barra lateral fica presa à borda. Só o conteúdo tem largura máxima |
| V10 | Marca: ícone de chip genérico num quadrado azul `rounded-xl` | `App.tsx:1158-1162`; `Icons.tsx:5` **[C]** | Identidade pouco memorável | Monograma próprio (depende de D-01) |
| V11 | Títulos de seção abrem com descrição de 2–3 linhas (“Consulte unidades físicas reais…”) | `InventorySection.tsx:576-580` **[C]** | Empurra a tabela para baixo no notebook | Descrição recolhível ou só no estado vazio |
| V12 | No escuro, `--hm-action` como texto sobre superfície dá 3,34:1 | **[M]** | Hoje não é usado como texto (0 ocorrências de `text-[var(--hm-action)]` **[C]**), mas falta um token seguro para links | Token `--hm-link` (≥7:1 nos dois temas) |

---

## 3. Referências pesquisadas

Tabela consolidada. A lista completa, com status, está na seção 13.

| Referência | URL | Status | O que extraí (texto) | Como adaptar ao HM |
|---|---|---|---|---|
| Shopify, padrão *index table* | https://shopify.dev/docs/api/app-home/patterns/compositions/index-table | [L] | Seleção em massa substitui busca/ordenação na mesma faixa (“2 of 3 selected”). Ações destrutivas pedem confirmação em modal. Ordenação num popover “Sort by / Order by” | Faixa de ferramentas única na tabela de estoque. Em seleção, a mesma faixa vira barra de ação (reservar, reajustar preço) |
| Shopify, *Table* (web components) | https://shopify.dev/docs/api/app-home/polaris-web-components/layout-and-structure/table | [L] | Formatos de cabeçalho `numeric`/`currency` “Right-aligned”. “rendering as lists on small screens” com `listSlot` (primary, secondary, kicker…) | Regra de alinhamento à direita para dinheiro. Mapear cada coluna para um papel no cartão mobile (primário, secundário, rótulo) |
| Polaris (React) index/data table | https://polaris-react.shopify.com/components/tables/index-table | [I] redireciona para `shopify.dev/docs/api/polaris` | — | Substituído pelas duas fontes acima |
| IBM Carbon, Data table | https://carbondesignsystem.com/components/data-table/usage/ | [L] | Alturas de linha xs 24, sm 32, md 40 (padrão), lg 48, xl 64. Até 5 ações na toolbar. Em modo lote, as ações por linha ficam desativadas. Ordenação em 3 estados. Hover de linha sempre ativo. Paginação no rodapé | Densidade “confortável” de 48 px (toque) e “compacta” de 40 px no desktop. Ordenação em 3 estados. Paginação no rodapé |
| SAP Fiori, Analytical List Page | https://experience.sap.com/fiori-design-web/analytical-list-page/ | [I] 403 após redirecionamento | — | Equivalente acessível: Carbon e Supabase (tabelas + gráficos) |
| Vercel Geist, cores | https://vercel.com/geist/colors | [L] | 10 escalas de 100 a 1000 com papéis fixos (100 fundo, 400 borda, 900 texto secundário, 1000 texto primário). “Gray for text, icons, fills, borders, and dividers by default” | Escala neutra com papéis numerados. Cor só quando significa algo |
| Vercel Geist, tipografia | https://vercel.com/geist/typography | [L] | Classes por papel (heading, label, copy, button). `label-14` é o mais comum. Variante tabular para números. `copy-13` para telas densas | Escala nomeada por papel, não por tamanho |
| Vercel `design.md` | https://vercel.com/design.md | [P] | “Match each column header's alignment to every cell in that column”. “never use tiny gray copy to make density fit”. Proíbe gradientes decorativos e vidro. **Escopo declarado: artefatos e relatórios, não a interface do produto Vercel** | Regras de tabela e anti-padrões. Não usado como modelo de produto |
| Stripe, *Designing accessible color systems* | https://stripe.com/blog/accessible-color-systems | [L] | Contraste 4,5 (texto pequeno) e 3,0 (grande). Escala perceptualmente uniforme. Distância fixa de passos garante contraste. Badges sobem fundo e texto juntos | Paletas da seção 5 calculadas por papel, com contraste medido [M] |
| Stripe Docs, Dashboard basics | https://docs.stripe.com/dashboard/basics | [L] | Widgets configuráveis em “Sua visão geral”. Seção “Atalhos” com fixados e recentes. Tecla “?” abre a lista de atalhos | “Recentes” no painel. “?” para atalhos (refinamento de C) |
| Linear, redesign (parte II) | https://linear.app/now/how-we-redesigned-the-linear-ui | [L] | Tema definido por “base color, accent color, and contrast”. LCH para diferenciar elevações. Texto neutro “darker in light mode and lighter in dark mode” | Gerar superfícies por elevação a partir de poucos parâmetros. Contraste alto como opção futura |
| Linear, *A calmer interface* (12/03/2026) | https://linear.app/blog/behind-the-latest-design-refresh | [L] | “Don't compete for attention you haven't earned”: barra lateral “a few notches dimmer”. “Structure should be felt not seen”. Ícones menores, sem fundos coloridos | Barra lateral um degrau abaixo do conteúdo. Menos separadores |
| Linear, changelog *UI refresh* | https://linear.app/changelog/2026-03-12-ui-refresh | [L] | Cabeçalhos e controles de visão consistentes entre módulos | Um único padrão de cabeçalho de página em todos os módulos |
| Supabase Design System, padrões | https://supabase.com/design-system/docs/ui-patterns/introduction | [L] | Padrões de Charts, Empty States, Forms, Navigation e Tables | Base de referência para estados e tabelas |
| Supabase, Charts | https://supabase.com/design-system/docs/ui-patterns/charts | [P] | Recharts. Oito cores de série. “Status colors are reserved… always ship with an icon or label”, nunca como série | Cores de série separadas das semânticas (ganho/perda/atenção) |
| Supabase, Empty states | https://supabase.com/design-system/docs/ui-patterns/empty-states | [L] | “Initial state” vs “Zero results”. Linguagem ativa (“Create a…”) | Dois estados vazios distintos em cada lista |
| Supabase, Tables | https://supabase.com/design-system/docs/ui-patterns/tables | [L] | Table (estática), Data Table (ordenar/filtrar/paginar) e Data Grid (edição). Dinheiro `text-right`, IDs `font-mono` | Distinguir tabela de leitura de tabela operacional. SKU em mono |
| Supabase, Forms | https://supabase.com/design-system/docs/ui-patterns/forms | [P] | Seções de formulário em cartões. Upload “Drag and drop or select files” | Importação com área de soltar e seleção múltipla |
| Supabase, Navigation | https://supabase.com/design-system/docs/ui-patterns/navigation | [L] | Skip link visível ao Tab. Ordem do título: “Entity \| Section \| …” | `document.title` com “Item · Estoque · Hardware Manager” |
| Zoho Inventory, detalhe do item | https://www.zoho.com/inventory/help/items/item-details.html | [L] | Overview, Transactions (filtro por tipo e status), History. Estoque físico vs contábil com “Stock on Hand / Committed / Available for Sale” | Detalhe do item em seções ancoradas. Físico vs disponível já existe no HM e deve ganhar destaque |
| Zoho Inventory, dashboard | https://www.zoho.com/inventory/help/reports/dashboard.html | [L] | Widgets “Top Selling Items” (top 5 por período), “Pending Actions” agrupadas por fluxo, “Recent Activities” | Bloco “Pendências” agrupado por fluxo (reservas vencidas, custos pendentes, recebíveis) |
| Zoho Inventory, ações em itens | https://www.zoho.com/inventory/help/items/item-managing.html | [L] | Filtro “Low Stock”. “Adjust Stock” com motivo. Inativar em vez de apagar com histórico | Descarte/ajuste sempre com motivo (já é regra RF-02) |
| Zoho Inventory, importação | https://www.zoho.com/inventory/help/import-export/import.html | [L] (a URL `…/settings/import-export.html` deu 404) | “Step 1 - Configure”, “Step 2 - Map Fields” (mapeamento automático e opção de salvar), “Step 3 - Preview” com prontos, ignorados e não mapeados | Base do assistente de importação. O HM acrescenta staging, pendências e linha de origem (RF-10) |
| Shopify Help, importar produtos CSV | https://help.shopify.com/en/manual/products/import-export/import-products | [L] | Sem mapeamento (cabeçalho exato). Importação “can't be canceled once they begin”. Sem histórico | **Contraexemplo:** o HM precisa de mapeamento, prévia editável, histórico e desfazer seguro |
| Sortly, visão geral | https://help.sortly.com/sortly-product-overview | [L] | Dashboard com “Inventory Summary”, “Items that need restocking”, “Recent Items”, “Recent Activity”. Busca avançada por campos. Tags | “Atividade recente” no painel. Busca por SKU e modelo em destaque |
| Sortly, solução | https://www.sortly.com/solutions/inventory-management-software | [L] | Marketing: pastas, fotos, alertas, app móvel offline | Fotos do item como miniatura opcional (D-16). Offline **não** se aplica ao MVP |
| Odoo 18, Inventory | https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory.html | [P] | Menus “Moves history”, “Stock valuation”, “Forecasted report” (só nomes) | Separar histórico de movimentações e valoração (custo) em visões próprias |
| Mercury, demo | https://mercury.com/lp/demo | [L] | Página de entrada. Alt “Mercury dashboard UI”. Alt de formulário de transferência com “amount, account, sending date, and a toggle to repeat” | Pouca evidência visual. Usado só como referência de formulário financeiro curto |
| Mercury, demo interativa | https://demo.mercury.com/dashboard | [I] só o título | — | Não há demonstração aberta equivalente. Supademo [L] é resumo gerado e **não é usado** |
| Ramp, site | https://ramp.com/ | [L] | Marketing: alt “Bill-creation workflow with amount threshold, department approvals…” | Fluxo de aprovação visível como etapas |
| Ramp, estilo (Refero Styles) | https://styles.refero.design/style/b38702a0-75ab-474c-9106-00b624535825 | [L] fonte terceira | Sistema “editorial” em preto e branco com acento único #e4f222. Fonte “lausanne” 400. Raios 6–16 px | Inspiração para o **acento único** de A. Não copiar o amarelo nem a fonte |
| shadcn/ui (Vite, Tailwind v4, theming, chart, sidebar, data table, blocks) | ver seção 7.11 | [L] | Ver seção 7.11 | Avaliado como opção |
| Mobbin, Linear UI (sites) | https://mobbin.com/explore/sites/styles/linear-ui | [P] login após parte | Só seções de **site de marketing** (Hero, Stats, CTA). Não há telas do app | Pouco útil para o produto |
| Mobbin, telas web “Home” | https://mobbin.com/explore/web/screens/home | [P] | Títulos legíveis: “Companies List” (Attio) https://mobbin.com/explore/screens/b2361cb1-96cd-4806-88a4-6ebc8bfb8f64; “Analytics Dashboard” (Amplitude) https://mobbin.com/explore/screens/21116a93-645c-4d13-922e-13f1748b995b; “Home Dashboard” (PandaDoc) https://mobbin.com/explore/screens/50d32b63-ebfb-4e11-b81f-24e2039cbc92 | **Só os títulos** foram legíveis, sem imagem. Não sustentam afirmações visuais |
| Page Flows | https://pageflows.com/ | [P] home lida; telas exigem assinatura | Categorias `/web/screens/dashboard/`, `/web/elements/charts-visualization/` | Indisponível para estudo do fluxo |
| Figma Community, templates de dashboard | https://www.figma.com/templates/dashboard-designs/ | [P] | Títulos: “Dashboards UI kit”, “Admin dashboard template”, “Daily expenses monitoring dashboard” | A página de cada arquivo (ex.: https://www.figma.com/community/file/1135477961222225742/dashboards-ui-kit/) retornou [I] 403. Nada copiado |
| Awwwards, dashboards | https://www.awwwards.com/websites/dashboard/ | [L] listagem | Nomes: “Algorithmic Trading Dashboard”, “LUNO Admin Dashboard Template”… | Miniaturas em base64 sem pixels úteis. Galeria pouco relevante para operação diária |
| 21st.dev | https://21st.dev/community/components | [P] | Contagens por categoria (“Tables313”, “Sidebars95”, “Charts & Data Viz246”, “Stats & KPIs153”) | Fonte de componentes da comunidade. **Não** recomendada para copiar ao app |
| Dribbble (busca) | https://dribbble.com/search/inventory-dashboard | [I] HTTP 202 vazio | — | Equivalente acessível: Figma templates [P] e Awwwards [L] |
| Behance (busca) | https://www.behance.net/search/projects/inventory%20management%20dashboard | [I] 403 | — | Idem |
| Refero (home) | https://refero.design/ | [I] só o título | — | Usado o Refero Styles acima |
| Android, Navigation bar | https://developer.android.com/develop/ui/compose/components/navigation-bar | [L] | “Three to five destinations of equal importance”, para “Compact window sizes” | Barra inferior com 5 posições |
| Material 3, Navigation bar | https://m3.material.io/components/navigation-bar/guidelines | [I] só o título (JS) | — | Substituído pela página Android acima |
| WCAG 2.2, 2.5.8, 1.4.11, 2.4.13 | ver seção 13 | [L] | Alvo mínimo 24×24 CSS px (AA). Contraste não textual 3:1 (AA). Foco: perímetro de 2 px e 3:1 (AAA) | Alvos de 44 px mantidos. Foco ≥3:1 nos dois temas |

**Leitura crítica das galerias.** Mobbin, Page Flows, Dribbble, Behance, Refero e Figma Community ou bloquearam a leitura automatizada ou mostraram só títulos. **Não sustentam nenhuma afirmação visual neste relatório.** As decisões se apoiam em documentação oficial com regras explícitas: Shopify, Carbon, Geist, Supabase, Stripe, Linear, Zoho, Sortly e WCAG. Para estudar as galerias com imagens, Cássio pode abri-las autenticado no próprio navegador e trazer capturas para a revisão, sem copiar telas.

---

## 4. Padrões comparados e o que adaptar

Cada item segue o mesmo formato: o que as referências fazem, o que o HM adapta e por quê.

### 4.1 Dashboard financeiro

- **Referências.** Zoho agrupa “Pending Actions” por fluxo e limita rankings a top 5 por período ([L](https://www.zoho.com/inventory/help/reports/dashboard.html)). O Stripe permite escolher widgets e mostra atalhos recentes ([L](https://docs.stripe.com/dashboard/basics)). O Sortly resume totais e atividade recente ([L](https://help.sortly.com/sortly-product-overview)).
- **Adaptar.**
  1. Primeiro, decisão (lucro do mês por competência e caixa real, **lado a lado e rotulados**).
  2. Depois, evolução (12 meses com mês parcial marcado).
  3. Depois, rankings curtos (top 5) com amostra.
  4. Por fim, pendências agrupadas por fluxo.

  Widgets **não** serão configuráveis no MVP, porque cada variação exige reconciliação e teste (RNF-14).
- **Por quê.** O risco nº 1 do projeto é confundir lucro com caixa (seção 14 do DM). Colocá-los lado a lado, com legenda, resolve isso melhor do que um cartão “Lucro” isolado.

### 4.2 Estoque (lista)

- **Referências.** Shopify: busca, filtros, ordenação e ações em massa numa só faixa, que vira barra de seleção ([L](https://shopify.dev/docs/api/app-home/patterns/compositions/index-table)). Carbon: alturas de linha, ordenação em 3 estados, até 5 ações na toolbar ([L](https://carbondesignsystem.com/components/data-table/usage/)). Supabase: dinheiro à direita e ID em mono ([L](https://supabase.com/design-system/docs/ui-patterns/tables)).
- **Adaptar.**
  - Faixa de ferramentas única: busca, filtros em chips removíveis, ordenação e densidade.
  - Contadores “Físico / Disponível” sempre visíveis (já existem).
  - Coluna de idade com **faixa textual** (Saudável, Atenção, Parado, Crítico) e cor.
  - Ações em massa só quando houver contrato para elas. Hoje não há; **não criar botões sem ação** (DM 5.1).
- **Por quê.** O estoque é a tela de maior uso no PC. Densidade e varredura valem mais que cartões.

### 4.3 Cadastro de produto e aquisição (formulário complexo)

- **Referências.** Zoho usa assistentes em etapas para importação ([L](https://www.zoho.com/inventory/help/import-export/import.html)). O Supabase agrupa formulários em seções ([P](https://supabase.com/design-system/docs/ui-patterns/forms)).
- **Adaptar.** O assistente de aquisição atual (`AcquisitionCreateWizard`) continua igual na estrutura. Ganha:
  - um resumo fixo à direita no desktop (total contratado, frete, soma alocada, diferença em centavos);
  - um rodapé fixo no celular com “Diferença: R$ 0,00 ✓”.
- **Por quê.** A soma exata em centavos (CA-01/02) é a validação crítica. Ela precisa estar sempre à vista, não só no fim.

### 4.4 Histórico de movimentação

- **Referências.** O Zoho separa “Transactions” (filtráveis por tipo/status) de “History” (auditoria) ([L](https://www.zoho.com/inventory/help/items/item-details.html)). O Odoo separa histórico de movimentos e valoração ([P](https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory.html)).
- **Adaptar.**
  - Linha do tempo única por item e por lote, com **glifos por natureza**: ◆ entrada, ◇ reserva, ● venda, ⇄ troca, $ caixa, ✎ ajuste/auditoria, ↺ devolução.
  - Filtro “Operacional / Financeiro / Auditoria”.
  - Cada evento financeiro mostra a **data efetiva** e a **competência** quando diferem.
- **Por quê.** É onde aparece “mês da venda ≠ data do recebimento”.

### 4.5 Compras, vendas e trocas

- **Referências.** O alt oficial do Ramp descreve fluxo com limites e aprovações em etapas ([L](https://ramp.com/)). Os formulários de transferência do Mercury são curtos (alt [L](https://mercury.com/lp/demo)).
- **Adaptar.**
  - Revisão final em **“Extrato da operação”**: o que entra e o que sai de estoque, de caixa e de recebíveis, antes de confirmar.
  - Na troca, três colunas (Entregues | Recebidos | Dinheiro) e uma barra de conferência que fecha em centavos.
- **Por quê.** As confirmações financeiras exigem revisão explícita (DM 5.1), e a troca precisa ser atômica e legível.

### 4.6 Gráficos e rankings

- **Referências.** O Supabase reserva as cores de status e exige ícone ou rótulo ([P](https://supabase.com/design-system/docs/ui-patterns/charts)). O shadcn Chart usa Recharts v3 com `accessibilityLayer` ([L](https://ui.shadcn.com/docs/components/chart)).
- **Adaptar.**
  - Barras mensais de lucro com linha de base zero (prejuízo abaixo).
  - Mês parcial **hachurado** e rotulado “parcial”.
  - Meses sem dados como **lacuna** (“sem registros”), nunca barra zero.
  - Projeção tracejada.
  - Legado em cinza pontilhado.
  - Cada gráfico tem **“Ver como tabela”**.
  - Rankings são **tabelas**, não gráficos (o RF-11 permite não usar gráfico quando a tabela lê melhor).
- **Por quê.** O RF-11.4 exige estado “não disponível” e diferença entre lacuna e zero.

### 4.7 Tabelas com filtros

- **Referências.** Shopify Table em formato lista no celular, com `listSlot` primary/secondary/kicker ([L](https://shopify.dev/docs/api/app-home/polaris-web-components/layout-and-structure/table)). Geist: alinhamento do cabeçalho igual ao das células e numerais tabulares ([L](https://vercel.com/geist/typography), [P](https://vercel.com/design.md)).
- **Adaptar.**
  - Cada coluna declara um papel no cartão mobile.
  - Filtros ativos aparecem como chips com “×” e contagem.
  - O efeito do filtro é sempre visível (“Escopo dos totais”, já existente).
  - Filtros preservados ao voltar do detalhe (já existe na prática por `inventoryQuery`).

### 4.8 Navegação lateral

- **Referências.** Linear: barra lateral “dimmer” que o conteúdo sobrepõe ([L](https://linear.app/blog/behind-the-latest-design-refresh)). shadcn Sidebar: recolher para ícones e atalho Ctrl+B ([L](https://ui.shadcn.com/docs/components/sidebar)).
- **Adaptar.**
  - Grupos do DM 5.1 (Visão geral, Operações, Estoque, Financeiro, Inteligência, Configurações).
  - Itens ainda inexistentes **não aparecem**.
  - Recolher para ícones no notebook pequeno é opcional.

### 4.9 Formulários complexos

- **Adaptar.**
  - Rótulo acima do campo.
  - Ajuda curta abaixo.
  - Erro textual com ícone, ligado por `aria-describedby`.
  - Preservação do rascunho (já existe com os `pending*Storage`).
  - Campos monetários com prefixo “R$”, alinhamento à direita, teclado numérico (`inputmode="decimal"`) e pré-visualização formatada.

### 4.10 Importação de planilhas

- **Referências.** Zoho: Configure → Map → Preview com contagens ([L](https://www.zoho.com/inventory/help/import-export/import.html)). Shopify como contraexemplo ([L](https://help.shopify.com/en/manual/products/import-export/import-products)).
- **Adaptar.** Assistente em 7 etapas, alinhado ao RF-10.3 (layout na seção 9.8). A prévia mostra a **linha de origem** (arquivo/aba/linha). Os selos são “custo 0 a confirmar”, “quantidade vazia” e “nome numérico”. As decisões por linha são Venda histórica, Estoque inicial, Em andamento, Pendência e Ignorar.

### 4.11 Mobile

- **Referências.** Android: 3 a 5 destinos ([L](https://developer.android.com/develop/ui/compose/components/navigation-bar)). WCAG 2.5.8: mínimo de 24 px ([L](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)).
- **Adaptar.**
  - 5 posições, com “＋ Nova” no centro (D-21 pede acesso direto à nova operação).
  - Rótulos de 12 px.
  - Ações primárias num rodapé fixo nas telas de formulário.
  - Nenhuma rolagem horizontal nos formulários (CA-20).
  - Tabelas viram listas de cartões com 3 linhas.

### 4.12 Tema claro e escuro

- **Referências.** Linear: contraste como parâmetro e elevação por luminosidade ([L](https://linear.app/now/how-we-redesigned-the-linear-ui)). Stripe: escalas com contraste garantido por passo ([L](https://stripe.com/blog/accessible-color-systems)).
- **Adaptar.**
  - No escuro, a elevação vem da luminosidade (superfície mais clara = mais alta), sem sombra.
  - No claro, a elevação vem de fio + sombra só em sobreposições.
  - Os tons “soft” de estado são opacos (hex sólidos) para contraste previsível. Hoje usam `rgba` no escuro.

---

## 5. Três direções visuais

Todas respeitam a D-21 (grafite no escuro, cobalto em ações, verde em ganhos, âmbar em atenção) e acrescentam **perda** como proposta. Os contrastes foram calculados **[M]** sobre a superfície (`surface`) e, quando indicado, sobre o fundo (`bg`) ou o tom suave.

Para comparar, todas as direções usam as **mesmas telas e os mesmos dados hipotéticos**:

- **Painel**, com novembro/2026 parcial;
- **Detalhe da aquisição “PC exemplo 07”**: aberto, custo de R$ 3.500, troca da seção 4.4 do DM, GPU B vendida e fonte B em estoque.

### 5.A · Grafite Sereno (minimalista e premium)

**Conceito.** “Uma cor, muito espaço, nenhum ruído.” É quase monocromática, com neutros levemente quentes. O cobalto só aparece em ação primária, foco e seleção. Números grandes e poucos, e listas em vez de cartões. A ideia vem do princípio “Don't compete for attention you haven't earned” ([Linear](https://linear.app/blog/behind-the-latest-design-refresh)) e do uso de cor só quando significa algo ([Geist](https://vercel.com/geist/colors)). O acento único foi inspirado na disciplina monocromática descrita no estilo Ramp ([Refero Styles](https://styles.refero.design/style/b38702a0-75ab-474c-9106-00b624535825)), sem copiar o amarelo nem a fonte.

**Paleta**

| Papel | Claro | Contraste | Escuro | Contraste |
|---|---|---|---|---|
| bg | `#F7F7F5` | — | `#121314` | — |
| surface | `#FFFFFF` | — | `#18191B` | — |
| surface-subtle | `#F0F0ED` | — | `#1F2023` | — |
| border (divisor) | `#E2E2DD` | 1,30 (decorativo) | `#2C2E32` | 1,29 (decorativo) |
| border-input | `#8F9089` | 3,22 | `#686C73` | 3,34 |
| text | `#17181A` | 17,8 | `#EDEDEB` | 15,0 |
| text-secondary | `#45484D` | 9,2 | `#B4B6BA` | 8,7 |
| text-muted | `#686B71` | 5,3 (4,7 em subtle) | `#8F9297` | 5,6 |
| action (fundo do botão; texto branco) | `#2347C8` | 7,5 | `#3A5FE6` | 5,3 |
| link | `#2347C8` | 7,5 | `#93ACFF` | 8,0 |
| gain | `#16703F` | 6,1 | `#4CC38A` | 7,9 |
| loss *(proposta)* | `#B42318` | 6,6 | `#F2726B` | 6,2 |
| attention | `#875800` | 6,1 | `#E8B44C` | 9,3 |
| séries de gráfico | `#2347C8`, `#5A5D63`, `#8F9089` | 7,5 / 6,6 / 3,2 | `#7D96F0`, `#C9CBCF`, `#8F9297` | 6,3 / 10,8 / 5,6 |

**Tipografia.** Fonte do sistema (Segoe UI Variable no Windows, Roboto no Android), sem dependência nova. Títulos em 600, nunca 700+. Número-herói de 32–36 px. Escala da seção 7.3.

**Componentes.**
- Raio de 6 px (campos) e 8 px (blocos).
- Sem sombra, exceto em modal e popover.
- Botões primários sólidos. Secundários só com contorno. Terciários como texto.
- Selos de estado em texto com ponto colorido (● Disponível), sem pílula preenchida.

**Navegação.**
- Desktop: barra lateral de 224 px com fundo um degrau abaixo do conteúdo.
- Mobile: 5 posições com ícone de contorno fino. O “＋” é um círculo grafite, não cobalto.

**Gráficos.** Linha fina de 1,5 px em cobalto para o valor atual e cinza para a comparação. Rótulos diretos no fim da linha, sem legenda separada. Grade quase invisível.

**Prós.** É o visual mais “premium” e calmo. Tem pouco risco de poluição. É fácil de manter.

**Limitações.**
- A disciplina monocromática deixa pouca margem para mostrar **muitos estados financeiros** ao mesmo tempo (projeção, legado, parcial, prejuízo).
- Os estados acabam virando texto pequeno e cinza, que é o anti-padrão do “tiny gray copy” ([design.md](https://vercel.com/design.md)).
- O espaço amplo reduz as linhas visíveis no notebook.

#### A · Painel, desktop (1440 px)

```text
┌──────────────┬────────────────────────────────────────────────────────────────────────────────┐
│ ◼ HM         │ Painel                                   nov/2026 ▾      ⌕ Buscar      ⚑ 3   ＋ Nova │
│              ├────────────────────────────────────────────────────────────────────────────────┤
│ Painel       │                                                                                │
│ Estoque      │   Lucro realizado · novembro (parcial)                                         │
│ Aquisições   │   R$ 855,56                                                                    │
│ Negociações  │   Melhor mês fechado: agosto · R$ 1.240,00        ╶─╮__╭──╮_╭─  12 meses       │
│ Financeiro   │                                                                                │
│ Análises     │   Caixa real          A receber         Estoque a custo        Giro mediano     │
│              │   R$ 8.930,00         R$ 0,00           R$ 166,67              —  (amostra 1)    │
│              │                                                                                │
│              │   Pendências                                                     Ver todas →   │
│              │   Custo pendente de alocação · Lote “Kit exemplo 02”                            │
│              │   Reserva vencida · R-08 · sinal a tratar                                       │
│ ─────────    │   Parado 31+ dias · 2 itens · R$ 410,00 a custo                                 │
│ Ajustes      │                                                                                │
└──────────────┴────────────────────────────────────────────────────────────────────────────────┘
```

#### A · Painel, mobile (S25 Ultra, cerca de 412 px)

```text
┌──────────────────────────────────────────┐
│ Painel                     nov ▾    ⚑ 3  │
├──────────────────────────────────────────┤
│ Lucro realizado · nov (parcial)          │
│ R$ 855,56                                │
│ Melhor mês fechado: ago · R$ 1.240       │
│ ╶─╮__╭──╮_╭─                             │
│                                          │
│ Caixa real              R$ 8.930,00      │
│ A receber               R$ 0,00          │
│ Estoque a custo         R$ 166,67        │
│ Giro mediano            — (amostra 1)    │
│                                          │
│ Pendências                       3 →     │
│ Custo pendente · Kit exemplo 02          │
│ Reserva vencida · R-08                   │
├──────────────────────────────────────────┤
│ Painel  Estoque   (＋)   Negócios   Mais  │
└──────────────────────────────────────────┘
```

#### A · Detalhe da aquisição, desktop

```text
┌──────────────┬────────────────────────────────────────────────────────────────────────────────┐
│ (barra lat.) │ ← Aquisições                                                                    │
│              │ PC exemplo 07                                              Registrar ▾  ⋯      │
│              │ PC completo · comprado em 03/11/2026 · Aberto · 38 dias                         │
│              │                                                                                │
│              │ Recuperado      64%  R$ 2.250,00 de R$ 3.500,00                                 │
│              │ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━──────────────────── │
│              │ Lucro realizado R$ 855,56   ·   Estoque remanescente R$ 166,67 a custo          │
│              │                                                                                │
│              │ Itens                                                                          │
│              │ GPU B (de troca)        Vendida    custo 1.333,33   venda 1.700,00   ● nov      │
│              │ Fonte B (de troca)      Disponível custo   166,67   anúncio 260,00   12 d       │
│              │ Gabinete                Disponível custo   …                                    │
│              │                                                                                │
│              │ Histórico                                                                      │
│              │ 03/11 Entrada do lote · 12/11 Troca T-03 (+R$ 550 volta) · 28/11 Venda V-21      │
└──────────────┴────────────────────────────────────────────────────────────────────────────────┘
```

#### A · Detalhe da aquisição, mobile (412 px)

```text
┌──────────────────────────────────────────┐
│ ← Aquisições                         ⋯   │
│ PC exemplo 07                            │
│ PC completo · 03/11/2026 · Aberto · 38 d │
│ Recuperado 64%                           │
│ ━━━━━━━━━━━━━━━━━━━━━━━━━━━──────────── │
│ R$ 2.250,00 de R$ 3.500,00               │
│ Lucro realizado          R$ 855,56       │
│ Estoque a custo          R$ 166,67       │
│ ── Itens (3) ─────────────────────────── │
│ GPU B · Vendida · nov                    │
│ custo 1.333,33 → venda 1.700,00          │
│ Fonte B · Disponível · 12 d              │
│ custo 166,67 · anúncio 260,00            │
├──────────────────────────────────────────┤
│ [ Registrar ▾ ]                          │
└──────────────────────────────────────────┘
```

---

### 5.B · Razão (financeira e analítica)

**Conceito.** “Cada número diz de onde vem e a que tempo pertence.” A interface funciona como um **livro-razão moderno**:

- uma **régua de contexto** fixa no topo com competência, caixa e origem dos dados;
- **colunas gêmeas** “Resultado (competência)” e “Caixa (datas efetivas)”;
- **selos de procedência** (App, Legado, Conciliado, Projeção) e **estados de valor** explícitos (ausente, zero confirmado, pendente, parcial, prejuízo).

O motivo original da marca é o **fio de linhagem**: uma linha vertical que liga lote, peças, trocas e revendas. Ela aparece no detalhe da aquisição e na troca. Torna visível a rastreabilidade, que é o diferencial do produto.

A direção usa as regras de tabela do Carbon e do Shopify ([Carbon](https://carbondesignsystem.com/components/data-table/usage/), [Shopify](https://shopify.dev/docs/api/app-home/polaris-web-components/layout-and-structure/table)), a separação de cores de série e de status do Supabase ([Charts](https://supabase.com/design-system/docs/ui-patterns/charts)) e o cálculo de contraste por papel do Stripe ([blog](https://stripe.com/blog/accessible-color-systems)).

**Paleta.** Família D-21, com hex próprios e ajustados.

| Papel | Claro | Contraste | Escuro | Contraste |
|---|---|---|---|---|
| bg | `#F2F4F7` | — | `#0F1216` | — |
| surface | `#FFFFFF` | — | `#161A20` | — |
| surface-subtle | `#ECEFF3` | — | `#1C2129` | — |
| surface-elevated (popover/modal) | `#FFFFFF` + sombra | — | `#222833` | — |
| border (divisor) | `#D4DAE2` | 1,41 (decorativo) | `#2A313C` | 1,33 (decorativo) |
| border-input | `#8792A2` | 3,15 | `#636E7E` | 3,38 |
| text | `#101721` | 18,0 | `#E8EDF3` | 14,8 |
| text-secondary | `#3D4858` | 9,3 | `#AEB8C5` | 8,7 |
| text-muted | `#586476` | 6,0 (5,2 em subtle) | `#8D98A6` | 6,0 |
| action (texto branco) | `#1F4FD1` | 6,8 | `#3563E9` | 5,1 |
| action-soft / texto | `#E8EEFB` / `#1F4FD1` | 5,8 | `#1C2240` / `#93ACFF` | 7,1 |
| link | `#1F4FD1` | 6,8 | `#8FB0FF` | 8,2 |
| focus ring | `#1F4FD1` | 6,2 sobre bg | `#8FB0FF` | 8,8 sobre bg |
| gain / soft | `#0F7A43` / `#E5F3EA` | 5,4 / 4,7 | `#45C486` / `#16251D` | 7,9 / 7,2 |
| loss / soft *(proposta)* | `#BF3328` / `#FBE8E6` | 5,7 / 4,8 | `#F17A70` / `#2C1A19` | 6,5 / 6,1 |
| attention / soft | `#8F5F00` / `#FBF0D8` | 5,5 / 4,9 | `#F0B43C` / `#2A2214` | 9,4 / 8,5 |
| séries (1–5) | `#1F4FD1` `#0E7C86` `#6E56CF` `#B4387A` `#5B6778` | 6,8 / 5,0 / 5,4 / 5,5 / 5,7 | `#6C8EF5` `#3FB8C2` `#9B87F5` `#E070A8` `#8D98A6` | 5,7 / 7,4 / 6,0 / 5,9 / 6,0 |

As séries não usam verde, vermelho nem âmbar, que ficam reservados a estados ([Supabase](https://supabase.com/design-system/docs/ui-patterns/charts)).

**Tipografia.**
- Base: fonte do sistema, como hoje. Opção a aprovar: IBM Plex Sans + Plex Mono, licença OFL 1.1 ([IBM/plex](https://github.com/IBM/plex) [L]).
- Números sempre tabulares. Valores monetários em 600.
- Rótulos de coluna em 12 px, 600, sem caixa alta forçada.
- SKU e IDs em mono, 13 px.

**Componentes.**
- Raio de 6 px (campos e botões) e 8 px (blocos). Sem card dentro de card.
- Seções com fio superior e título de 14 px.
- Tabelas com densidade padrão de 44–48 px e compacta de 40 px no desktop ([Carbon](https://carbondesignsystem.com/components/data-table/usage/)).
- **Linha de totais** fixa no rodapé das tabelas financeiras.
- **Selo de procedência** e **selo de estado do valor** padronizados (seção 7.7).

**Navegação.**
- Desktop: barra lateral de 240 px em grupos do DM 5.1. Abaixo do cabeçalho, a régua de contexto:

  ```text
  Competência  nov/2026 (parcial) ▾  │  Caixa: datas efetivas  │  Origem: Operações do app ▾  │  2 filtros ×
  ```

- Mobile: 5 posições (Painel, Estoque, ＋ Nova, Negócios, Mais). A régua vira uma linha compacta que se toca para expandir.

**Gráficos.**
- Barras mensais de lucro com base zero e prejuízo abaixo da linha.
- Mês parcial hachurado com rótulo. Lacuna “sem registros”.
- Projeção em contorno tracejado.
- Curva de recuperação em **degraus** (o caixa entra em eventos) com linha horizontal do desembolso e marcador “recuperado em dd/mm”.
- Toda visualização tem uma tabela equivalente.

**Prós.**
- Torna visíveis as distinções críticas sem depender de tooltip.
- É ideal para o trabalho de mesa e as tabelas.
- Tem uma identidade original (régua, selos, fio de linhagem) sem copiar ninguém.
- É compatível com os tokens atuais, então a migração é incremental.

**Limitações.**
- Corre risco de densidade excessiva se a régua e os selos aparecerem onde não acrescentam nada. Regra: só onde o dado tem mais de uma natureza possível.
- Exige mais componentes de estado (Money/ValueState), o que significa mais testes.

#### B · Painel, desktop (1440 px)

```text
┌────────────────┬────────────────────────────────────────────────────────────────────────────────┐
│ ◼ Hardware     │ Painel                                              ⌕ Buscar SKU, modelo…   ⚑ 3  ＋ Nova ▾ │
│   Manager      ├────────────────────────────────────────────────────────────────────────────────┤
│                │ Competência nov/2026 (parcial) ▾ │ Caixa: datas efetivas │ Origem: App ▾ │ ⓘ Definições │
│ VISÃO GERAL    ├────────────────────────────────────────────────────────────────────────────────┤
│ ▸ Painel       │ RESULTADO · COMPETÊNCIA           │ CAIXA · DATAS EFETIVAS                       │
│   Alertas   3  │ Receita líquida      R$ 1.700,00  │ Entradas no mês          R$ 2.250,00          │
│ OPERAÇÕES      │ Custo reconhecido  − R$   844,44  │ Saídas no mês          − R$ 3.500,00          │
│   Aquisições   │ Lucro realizado      R$   855,56  │ Caixa real (saldo)       R$ 8.930,00          │
│   Reservas     │ Margem               50,3 %       │ A receber                R$     0,00          │
│   Vendas       │ Melhor mês fechado   ago R$ 1.240 │ ◇ Sinal incluso (V-21)  R$   500,00           │
│   Trocas       │ [App]  1 de 1 venda com custo     │ Previsões  ← área separada, rotulada “Projeção” │
│ ESTOQUE        ├───────────────────────────────────┴──────────────────────────────────────────────┤
│   Estoque      │ LUCRO POR MÊS (competência)                                  Ver como tabela ⌄  │
│ FINANCEIRO     │  1,2k ┤      ▇                                                                   │
│   Financeiro   │       ┤  ▆   ▇   ▅       ▇                       ▒  ← nov parcial (hachurado)      │
│ INTELIGÊNCIA   │     0 ┼──▆───▇───▅───┄───▇───▃───────────────────▒──                            │
│   Análises     │       ┤                  ▂ prejuízo (out)        · · sem registros (set)          │
│   Desempenho   │        jan fev mar abr mai jun jul ago set out nov                                │
│ ─────────      ├───────────────────────────────────┬──────────────────────────────────────────────┤
│   Configurações│ MAIS VENDIDOS · nov · unidades    │ PENDÊNCIAS                                    │
│                │ 1 GPU          1 un  n=1 ⚠ amostra│ ◆ Custo pendente · Kit exemplo 02    Alocar → │
│                │ Mínimo de 3 p/ médias (D-19)      │ ◇ Reserva vencida · R-08 · sinal      Tratar →│
│                │ Excluídos: 1 troca, 0 devoluções  │ ⏱ Crítico 46+ d · 1 item · R$ 210     Ver →   │
│ você@…   Sair  │                       Ver ranking →│ $ Obrigação a pagar · vence 15/12    Abrir →  │
└────────────────┴───────────────────────────────────┴──────────────────────────────────────────────┘
```

#### B · Painel, mobile (S25 Ultra, cerca de 412 px)

```text
┌──────────────────────────────────────────┐
│ Painel                       ⌕   ⚑ 3     │
│ nov/2026 parcial · App · Caixa efetivo ▾ │  ← régua compacta (toque expande)
├──────────────────────────────────────────┤
│ RESULTADO (competência)                  │
│ Lucro realizado           R$ 855,56      │
│ Receita líquida         R$ 1.700,00      │
│ Margem                       50,3 %      │
│ Melhor mês fechado   ago · R$ 1.240      │
│ ──────────────────────────────────────── │
│ CAIXA (datas efetivas)                   │
│ Caixa real              R$ 8.930,00      │
│ A receber                   R$ 0,00      │
│ Sinais ◇ (não é receita)  R$ 500,00      │
│ ──────────────────────────────────────── │
│ Lucro por mês      ▆ ▇ ▅ ┄ ▇ ▃ ▒  Tabela │
│ ──────────────────────────────────────── │
│ Pendências (4)                           │
│ ◆ Custo pendente · Kit 02          ›     │
│ ◇ Reserva vencida · R-08           ›     │
├──────────────────────────────────────────┤
│ Painel  Estoque  ( ＋ )  Negócios  Mais  │
└──────────────────────────────────────────┘
```

#### B · Detalhe da aquisição, desktop

```text
┌────────────────┬────────────────────────────────────────────────────────────────────────────────┐
│ (barra lat.)   │ Aquisições › PC exemplo 07                         Registrar ▾  Exportar CSV  ⋯ │
│                │ PC completo · comprado 03/11/2026 · ● Aberto · 38 dias · [App]                  │
│                ├────────────────────────────────────────────────────────────────────────────────┤
│                │ CUSTO               │ RECUPERAÇÃO (caixa)       │ RESULTADO (competência)        │
│                │ Contratado 3.500,00 │ Recuperado    2.250,00    │ Lucro realizado    855,56      │
│                │ Desembolso 3.500,00 │ 64,3 % do desembolso      │  · nov  855,56                 │
│                │ A pagar        0,00 │ Falta         1.250,00    │ Projeção ⋯ 260,00 (anúncio)    │
│                │                     │ Recuperação: — (aberta)   │ [Projeção] premissa: anúncio   │
│                ├────────────────────────────────────────────────────────────────────────────────┤
│                │ RECUPERAÇÃO ACUMULADA                                         Ver como tabela ⌄ │
│                │ 3.500 ┤- - - - - - - - - - - - - - - - - - - - - - desembolso                    │
│                │ 2.250 ┤                     ┌─ V-21 (+500 sinal +1.200)                           │
│                │   550 ┤        ┌────────────┘ troca T-03 (+550 volta)                             │
│                │     0 ┼────────┘                                                                │
│                │        03/11    12/11                28/11                                      │
│                ├────────────────────────────────────────────────────────────────────────────────┤
│                │ ITENS E DESCENDENTES                     custo atrib.  efetivo   dias  situação   │
│                │ ┃ GPU A                                   1.200,00     —        —     ⇄ Trocada  │
│                │ ┃ └⇄ GPU B  (T-03)  [SKU HM-0142]         1.333,33   1.700,00   16   ● Vendida  │
│                │ ┃ Fonte A                                   300,00     —        —     ⇄ Trocada  │
│                │ ┃ └⇄ Fonte B (T-03) [SKU HM-0143]           166,67     —        26   ○ Disponível│
│                │ ┃ Gabinete           [SKU HM-0101]      Custo pendente ◆  —     38   ○ Disponível│
│                │ Total alocado 1.500,00 de 3.500,00 · pendente 2.000,00 ◆                         │
│                ├────────────────────────────────────────────────────────────────────────────────┤
│                │ HISTÓRICO   [Operacional] [Financeiro] [Auditoria]                               │
│                │ 28/11 ● Venda V-21 · GPU B · comp. nov · sinal R-05 500 + 1.200 28/11            │
│                │ 12/11 ⇄ Troca T-03 · volta $ R$ 550 recebida 12/11 · rateio proporcional          │
│                │ 03/11 ◆ Entrada do lote · desembolso 03/11 R$ 3.500                               │
└────────────────┴────────────────────────────────────────────────────────────────────────────────┘
```

O fio vertical (┃) é o **fio de linhagem**. Os valores acima seguem o exemplo da seção 4.4 do DM e são ilustrativos. A distribuição GPU A 1.200 / Fonte A 300 é hipotética. Os números reais virão dos contratos de backend, e a interface não calcula indicadores (skill `dashboard-design`). No exemplo, o sinal de 20/11 da reserva R-05 aparece na recuperação na data da conversão (28/11). O tratamento de sinais ainda devolvíveis na recuperação depende da D-22 e vem do contrato.

#### B · Detalhe da aquisição, mobile (412 px)

```text
┌──────────────────────────────────────────┐
│ ‹ Aquisições                    ⋯        │
│ PC exemplo 07                            │
│ PC completo · 03/11 · ● Aberto · 38 d    │
├──────────────────────────────────────────┤
│ Recuperado (caixa)   R$ 2.250 · 64,3 %   │
│ ███████████████████████░░░░░░░░░░░░░     │
│ Falta R$ 1.250 de R$ 3.500 desembolsado  │
│ Lucro realizado (comp.)     R$ 855,56    │
│ Projeção [tracejado]        R$ 260,00    │
├──────────────────────────────────────────┤
│ Itens (5)                    Filtrar ▾   │
│ ┃ GPU B ⇄T-03         ● Vendida · nov    │
│ ┃   custo 1.333,33 → 1.700,00            │
│ ┃ Fonte B ⇄T-03       ○ Disponível 26 d  │
│ ┃   custo 166,67                         │
│ ┃ Gabinete            ◆ Custo pendente   │
├──────────────────────────────────────────┤
│ Histórico (3) ›                          │
├──────────────────────────────────────────┤
│ [ Registrar ▾ ]            [ Exportar ]  │
└──────────────────────────────────────────┘
```

---

### 5.C · Bancada (moderna e tecnológica)

**Conceito.** “A bancada de testes do revendedor.” Escuro primeiro, com superfícies de grafite profundo e IDs e SKUs em **mono**. Os estados aparecem como “LEDs” (pontos luminosos com rótulo). A **paleta de comandos** (Ctrl+K) fica em primeiro plano, com atalhos de teclado e telas divididas lista|detalhe no desktop. Inspira-se no tema por base/acento/contraste do Linear ([L](https://linear.app/now/how-we-redesigned-the-linear-ui)), nos atalhos “?” do Stripe ([L](https://docs.stripe.com/dashboard/basics)) e na tipografia Geist Sans/Mono ([L](https://github.com/vercel/geist-font), OFL 1.1).

**Paleta**

| Papel | Claro | Contraste | Escuro (padrão) | Contraste |
|---|---|---|---|---|
| bg | `#FAFAFB` | — | `#0B0D10` | — |
| surface | `#FFFFFF` | — | `#111418` | — |
| surface-subtle | `#F2F3F5` | — | `#171B21` | — |
| surface-elevated | `#FFFFFF` + sombra | — | `#1D222A` | — |
| border-input | `#8A919C` | 3,18 | `#5F6977` | 3,32 |
| text / secundário / apagado | `#0E1116` / `#434A55` / `#626A76` | 18,9 / 8,9 / 5,5 | `#E6EAF0` / `#A3ADBB` / `#7F8A99` | 15,3 / 8,1 / 5,3 |
| action (texto branco) | `#2F4FE0` | 6,3 | `#3D5CF5` | 5,2 |
| link | `#2F4FE0` | 6,3 | `#94A9FF` | 8,3 |
| gain | `#0E7C4A` | 5,3 | `#3DD68C` | 9,9 |
| loss *(proposta)* | `#C42B2B` | 5,6 | `#FF7A72` | 7,3 |
| attention | `#8A5800` | 6,0 | `#FFB224` | 10,2 |
| séries | `#2F4FE0` `#0A8A9A` `#7A5AF0` `#C0367F` `#626A76` | 6,3 / 4,1 / 4,6 / 5,2 / 5,5 | `#5B7CFF` `#22C3D6` `#A78BFA` `#F472B6` `#7F8A99` | 5,1 / 8,7 / 6,8 / 7,0 / 5,3 |

**Tipografia.** Geist Sans (interface) e Geist Mono (SKU, IDs, valores em tabelas densas). Adiciona uma dependência de fonte (`npm i geist` [L]) ou arquivos auto-hospedados. 13 px como texto de tabela no desktop e 14 px no celular.

**Componentes.**
- Raio de 4–6 px.
- Bordas finas em vez de preenchimento.
- Chips de filtro compactos.
- Lista e detalhe divididos (master-detail) a partir de 1280 px.
- Barra de status inferior no desktop com sincronização, data de negócio e fuso.

**Navegação.**
- Desktop: trilho de ícones de 56 px + painel contextual + Ctrl+K.
- Mobile: barra inferior de 5 posições e busca como ação principal no topo.

**Gráficos.** Áreas finas com preenchimento de 8 % de opacidade, sparklines em todos os indicadores, degraus para recuperação e eixos em mono.

**Prós.** É o mais rápido para quem usa o teclado. Tem identidade “hardware” forte. Fica bonito no escuro.

**Limitações.**
- Visual próximo ao de ferramentas de desenvolvedor, com risco de parecer “genérico de IA/devtool”.
- Sparklines em tudo tendem a virar decoração (o DM 5.1 pede que gráficos não sejam enfeites).
- Master-detail não funciona no S25 e cria uma segunda arquitetura de navegação.
- O tema claro fica secundário, o que contraria o padrão “acompanha o aparelho” da D-21.
- Exige uma fonte nova.

#### C · Painel, desktop (1440 px)

```text
┌───┬───────────────┬──────────────────────────────────────────────────────────────────────────────┐
│ ◼ │ PAINEL        │  ⌘K  Buscar ou executar…                                          ⚑ 3   ＋    │
│ ⌂ │ Hoje          ├──────────────────────────────────────────────────────────────────────────────┤
│ ▤ │ Pendências  4 │ ┌ LUCRO REAL. nov* ─┐┌ CAIXA REAL ──────┐┌ ESTOQUE A CUSTO ─┐┌ GIRO MED. ──────┐ │
│ ⇄ │ Recentes      │ │ R$ 855,56         ││ R$ 8.930,00      ││ R$ 166,67        ││ — n=1           │ │
│ $ │               │ │ ╶╮_╭─╮_╭─ 12m     ││ ▁▂▂▅▅▅ 30d       ││ ▅▅▄▃▂▂ 30d       ││ amostra baixa   │ │
│ ◔ │ FILTROS       │ └───────────────────┘└──────────────────┘└──────────────────┘└─────────────────┘ │
│ ⚙ │ nov/2026 *    │ ┌ ATIVIDADE ─────────────────────────────┐┌ PENDÊNCIAS ──────────────────────────┐ │
│   │ Origem: app   │ │ 28/11 14:02  V-21   GPU B   +1.700,00  ││ ● CUSTO   KIT-02  alocar         [A] │ │
│   │               │ │ 12/11 09:40  T-03   troca   +  550,00  ││ ● RESERVA R-08    vencida        [R] │ │
│   │               │ │ 03/11 18:15  L-07   lote   −3.500,00   ││ ● CRÍTICO HM-0101 46+ d          [E] │ │
│   │               │ └────────────────────────────────────────┘└──────────────────────────────────────┘ │
├───┴───────────────┴──────────────────────────────────────────────────────────────────────────────┤
│ ● sincronizado 14:05 · data de negócio 11/12/2026 · America/Sao_Paulo · ? atalhos                    │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

#### C · Painel, mobile (412 px)

```text
┌──────────────────────────────────────────┐
│ ⌕ Buscar ou executar…               ⚑ 3  │
├──────────────────────────────────────────┤
│ ┌ LUCRO nov* ───────┐┌ CAIXA ──────────┐ │
│ │ 855,56            ││ 8.930,00        │ │
│ │ ╶╮_╭─╮_           ││ ▁▂▂▅▅▅          │ │
│ └───────────────────┘└─────────────────┘ │
│ ┌ ESTOQUE CUSTO ────┐┌ GIRO MED. ──────┐ │
│ │ 166,67            ││ — n=1           │ │
│ └───────────────────┘└─────────────────┘ │
│ PENDÊNCIAS                               │
│ ● CUSTO   KIT-02        alocar      ›    │
│ ● RESERVA R-08          vencida     ›    │
│ ATIVIDADE                                │
│ 28/11 V-21 GPU B          +1.700,00      │
├──────────────────────────────────────────┤
│ ⌂ Painel  ▤ Estoque  (＋)  ⇄ Negóc.  ⋯   │
└──────────────────────────────────────────┘
```

#### C · Detalhe da aquisição, desktop (master-detail)

```text
┌───┬──────────────────────────────┬─────────────────────────────────────────────────────────────────┐
│ ◼ │ AQUISIÇÕES  ⌕ filtrar   ⇅    │ L-07 · PC exemplo 07                      R registrar  E exportar │
│ ⌂ │ ▸ L-07 PC exemplo 07  64% ●  │ PC · 03/11/2026 · ABERTO · 38d                                   │
│ ▤ │   L-06 Kit exemplo 02  — ◆   │ ┌ RECUP. ──────┐┌ LUCRO REAL. ─┐┌ RESTANTE ────┐                  │
│ ⇄ │   L-05 GPU avulsa   100% ✓   │ │ 2.250 · 64%  ││ 855,56       ││ 166,67 custo │                  │
│ $ │   L-04 Lote RAM      88% ●   │ └──────────────┘└──────────────┘└──────────────┘                  │
│ ◔ │                              │ HM-0142 GPU B    1.333,33 → 1.700,00  ● VENDIDA                   │
│ ⚙ │                              │ HM-0143 FONTE B    166,67             ○ DISPON. 26d               │
│   │                              │ HM-0101 GABINETE   ◆ CUSTO PENDENTE   ○ DISPON. 38d               │
│   │                              │ ── timeline ─ 03/11 ◆ ─── 12/11 ⇄ ─────── 28/11 ● ───             │
└───┴──────────────────────────────┴─────────────────────────────────────────────────────────────────┘
```

#### C · Detalhe da aquisição, mobile (412 px)

```text
┌──────────────────────────────────────────┐
│ ‹  L-07 · PC exemplo 07           ⋯      │
│ PC · 03/11/2026 · ABERTO · 38d           │
│ ┌ RECUP. ──────────┐┌ LUCRO ──────────┐  │
│ │ 2.250 · 64%      ││ 855,56          │  │
│ └──────────────────┘└─────────────────┘  │
│ HM-0142 GPU B           ● VENDIDA        │
│   1.333,33 → 1.700,00                    │
│ HM-0143 FONTE B         ○ DISPON. 26d    │
│ HM-0101 GABINETE        ◆ CUSTO PEND.    │
│ ── 03/11 ◆ ── 12/11 ⇄ ── 28/11 ● ──      │
├──────────────────────────────────────────┤
│ [ Registrar ]                            │
└──────────────────────────────────────────┘
```

### 5.D · Degradação em 390 px e 320 px (as três direções)

| Elemento | 412 (S25 Ultra) | 390 | 320 |
|---|---|---|---|
| Barra inferior | 5 posições, ícone + rótulo de 12 px | Igual | 5 posições de 64 px. Rótulos de 12 px **mantidos**. “Negócios” e “Estoque” cabem com folga de cerca de 8 px; quebra proibida, truncamento com `title` |
| Régua de contexto (B) | Linha compacta de 2 segmentos | Igual | Só a competência (“nov parcial ▾”). O resto no painel expandido |
| Linhas valor-rótulo (A e B) | Rótulo à esquerda, valor à direita | Igual | Rótulo e valor em **duas linhas** quando o valor passa de 12 caracteres (ex.: “R$ 12.345,67”) |
| Grade de tiles (C) | 2 colunas | 2 colunas | **1 coluna**. Sparklines ocultas (só número) |
| Cartões de lista | 3 linhas (título, valores, estado) | Igual | Estado sobe para a linha do título como selo curto |
| Formulários | Rodapé fixo com ação primária | Igual | Rodapé fixo. Ação secundária vai para “⋯” |
| Gráficos | 7 a 12 barras | 7 | Últimos 6 meses + “Ver tabela” |

Viewport do S25 Ultra: fontes de terceiros vistas **apenas em resultado de busca** indicam cerca de **412 × 891 CSS px com DPR 3,5** na resolução máxima. Isso **não foi verificado**. O valor muda conforme a resolução escolhida no aparelho (FHD+/QHD+) e a interface do navegador. Na fase 0, confirme no próprio aparelho com `window.innerWidth`/`innerHeight` no Chrome.

---

## 6. Comparação e recomendação

### 6.1 Avaliação (1 = fraco, 5 = forte)

| Critério (peso) | A · Grafite Sereno | B · Razão | C · Bancada |
|---|---|---|---|
| Proteger leituras financeiras: lucro×caixa, projeção, ausente×zero (×3) | 2 | **5** | 3 |
| Produtividade diária no PC/notebook, tabelas (×2) | 3 | **5** | 4 |
| S25 Ultra e toque (×2) | 4 | **4** | 2 |
| Beleza e profissionalismo percebidos (×2) | **5** | 4 | 4 |
| Originalidade, fuga do genérico (×1) | 3 | **4** | 2 |
| Compatibilidade com D-21 e tokens atuais, custo de migração (×2) | 4 | **5** | 2 |
| Acessibilidade nos dois temas (×2) | 4 | **5** | 3 |
| Dependências novas (×1) | **5** (nenhuma) | 4 (opcional: gráficos) | 2 (fonte + gráficos) |
| **Total ponderado (máx. 75)** | **54** | **69** | **43** |

### 6.2 Julgamento

**Vencedora: B · Razão.**

1. O Hardware Manager não é um app de “olhar números bonitos”. Ele serve para **não errar** ao decidir comprar, precificar e recuperar capital. A direção B transforma as regras do DM (competência × caixa, procedência, cobertura, amostra) em **elementos visuais permanentes**, em vez de notas de rodapé.
2. Ela é a evolução natural do que Cássio já aprovou na D-21 e do que já funciona, como o “Escopo dos totais” e a idade com data e fuso. O risco de regressão é o menor das três.
3. A originalidade vem de função, não de efeito: régua de contexto, selos de procedência e fio de linhagem.

**Refinamentos que vale combinar:**

- **De A:** superfícies planas, um acento, raio pequeno, sombra só em sobreposições, número-herói apenas no lucro do mês e barra lateral um degrau abaixo do conteúdo. Isso impede que B vire uma planilha pesada.
- **De C (fase posterior, opcional):**
  - busca global e paleta de comandos (Ctrl+K) quando houver busca entre módulos;
  - SKU e IDs em mono;
  - tecla “?” para atalhos;
  - linha de status de sincronização.

  **Não** levar de C: master-detail, sparklines em tudo nem escuro como padrão.

Nenhum desses refinamentos muda regra de negócio, contrato ou jornada.

---

## 7. Design system proposto (React + TypeScript + Tailwind v4)

O app usa `tailwindcss ^4.3.5` via `@tailwindcss/vite`, `react ^19.3.1`, TypeScript `~5.9.3`, Vite `^8.4.2` e Vitest `^5.1.2`, **sem** bibliotecas de UI, ícones ou gráficos (`package.json` em bd43660 **[C]**). A proposta mantém essa leveza e trata novas dependências como decisões.

### 7.1 Arquitetura dos tokens

Três camadas, sem quebrar os nomes atuais:

1. **Primitivos** (escala): `--hm-gray-50…950`, `--hm-cobalt-…`, `--hm-green-…`, `--hm-amber-…`, `--hm-red-…`. São definidos uma vez.
2. **Semânticos** (o que os componentes usam): os `--hm-*` atuais **continuam valendo**. Entram os novos `--hm-border-input`, `--hm-link`, `--hm-loss*`, `--hm-projection*`, `--hm-legacy*`, `--hm-chart-1…5`, `--hm-overlay` e `--hm-shadow-*`.
3. **Ponte Tailwind** com `@theme inline`, documentada oficialmente para variáveis que referenciam outras variáveis ([Tailwind](https://tailwindcss.com/docs/theme) [L]). Isso permite escrever `bg-surface text-muted border-input` em vez de `bg-[var(--hm-surface)]`.

Esboço (proposta; não aplicar antes do aceite):

```css
/* src/index.css — proposta para a direção B; os nomes atuais são preservados */
:root {
  --hm-bg: #f2f4f7;  --hm-surface: #ffffff;  --hm-surface-subtle: #eceff3;  --hm-surface-elevated: #ffffff;
  --hm-border: #d4dae2;  --hm-border-strong: #b4bfcc;  --hm-border-input: #8792a2;
  --hm-text: #101721;  --hm-text-secondary: #3d4858;  --hm-text-muted: #586476;
  --hm-action: #1f4fd1;  --hm-action-hover: #1a41ad;  --hm-action-text: #ffffff;
  --hm-action-soft: #e8eefb;  --hm-action-soft-border: #b9c9f3;  --hm-action-soft-text: #1f4fd1;
  --hm-link: #1f4fd1;  --hm-focus-ring: #1f4fd1;
  --hm-gain: #0f7a43;  --hm-gain-soft: #e5f3ea;  --hm-gain-border: #9fd3b4;
  --hm-loss: #bf3328;  --hm-loss-soft: #fbe8e6;  --hm-loss-border: #efb3ad;
  --hm-attention: #8f5f00;  --hm-attention-soft: #fbf0d8;  --hm-attention-border: #e9c97f;
  --hm-projection: #3d4858;  /* traço/hachura neutros + selo “Projeção” */
  --hm-legacy: #586476;      /* pontilhado + selo “Legado” */
  --hm-chart-1: #1f4fd1; --hm-chart-2: #0e7c86; --hm-chart-3: #6e56cf; --hm-chart-4: #b4387a; --hm-chart-5: #5b6778;
  --hm-overlay: rgb(16 23 33 / 0.48);
  --hm-shadow-overlay: 0 8px 24px rgb(16 23 33 / 0.14), 0 1px 2px rgb(16 23 33 / 0.08);
  --hm-radius-sm: 4px; --hm-radius-md: 6px; --hm-radius-lg: 8px; --hm-radius-xl: 12px;
}
:root[data-theme="dark"] {
  --hm-bg: #0f1216;  --hm-surface: #161a20;  --hm-surface-subtle: #1c2129;  --hm-surface-elevated: #222833;
  --hm-border: #2a313c;  --hm-border-strong: #3a4350;  --hm-border-input: #636e7e;
  --hm-text: #e8edf3;  --hm-text-secondary: #aeb8c5;  --hm-text-muted: #8d98a6;
  --hm-action: #3563e9;  --hm-action-hover: #2b55d6;  --hm-action-text: #ffffff;
  --hm-action-soft: #1c2240;  --hm-action-soft-border: #34407a;  --hm-action-soft-text: #93acff;
  --hm-link: #8fb0ff;  --hm-focus-ring: #8fb0ff;
  --hm-gain: #45c486;  --hm-gain-soft: #16251d;  --hm-gain-border: #2b5a40;
  --hm-loss: #f17a70;  --hm-loss-soft: #2c1a19;  --hm-loss-border: #6a3330;
  --hm-attention: #f0b43c;  --hm-attention-soft: #2a2214;  --hm-attention-border: #6a5220;
  --hm-projection: #aeb8c5;  --hm-legacy: #8d98a6;
  --hm-chart-1: #6c8ef5; --hm-chart-2: #3fb8c2; --hm-chart-3: #9b87f5; --hm-chart-4: #e070a8; --hm-chart-5: #8d98a6;
  --hm-overlay: rgb(0 0 0 / 0.6);
  --hm-shadow-overlay: 0 0 0 1px #2a313c, 0 12px 32px rgb(0 0 0 / 0.5);
}
@theme inline {
  --color-bg: var(--hm-bg);  --color-surface: var(--hm-surface);  --color-subtle: var(--hm-surface-subtle);
  --color-elevated: var(--hm-surface-elevated);  --color-line: var(--hm-border);  --color-input: var(--hm-border-input);
  --color-fg: var(--hm-text);  --color-fg-2: var(--hm-text-secondary);  --color-muted: var(--hm-text-muted);
  --color-action: var(--hm-action);  --color-link: var(--hm-link);
  --color-gain: var(--hm-gain);  --color-loss: var(--hm-loss);  --color-attention: var(--hm-attention);
  --radius-sm: var(--hm-radius-sm); --radius-md: var(--hm-radius-md); --radius-lg: var(--hm-radius-lg); --radius-xl: var(--hm-radius-xl);
}
```

Os valores de `*-border` dos tons suaves e de `action-hover` são **propostas** e ainda não foram medidos. Eles entram na verificação automática de contraste da fase 1.

### 7.2 Cores, contraste e regras de uso

- Texto ≥4,5:1. Texto grande, ícones e limites de componentes ≥3:1 ([WCAG 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) [L]). As tabelas da seção 5 mostram o cálculo **[M]**.
- **Cor nunca sozinha** (DM 5): todo estado leva **texto** e, quando couber, **glifo**. Exemplos: ● Vendida, ○ Disponível, ◇ Reservada, ⚒ Manutenção, ✕ Descartado, ◆ Custo pendente, ▲ Ganho, ▼ Prejuízo.
- **Verde só para resultado positivo realizado.** Não use verde para “disponível” nem para “sucesso genérico” (sucesso de gravação usa neutro + ✓). Assim, o verde continua significando dinheiro ganho.
- **Âmbar = atenção/pendência. Vermelho-telha = prejuízo ou erro bloqueante.** Hoje os dois compartilham o âmbar.
- Tons suaves sólidos, sem `rgba`, para que o contraste seja previsível.
- Projeção e legado são **neutros com padrão** (tracejado ou pontilhado) e selo, para não competirem com estados.

### 7.3 Tipografia

| Papel | Tamanho / linha | Peso | Uso |
|---|---|---|---|
| `display` | 30/36 | 600 | Só o número-herói do lucro do mês (desktop) |
| `title-lg` | 24/32 | 600 | Título de página (desktop) |
| `title` | 20/28 | 600 | Título de página (mobile) e de modal |
| `heading` | 16/24 | 600 | Título de seção |
| `body` | 14/20 | 400 | Texto padrão, células de tabela |
| `body-strong` | 14/20 | 600 | Valores monetários, rótulos de linha |
| `label` | 13/18 | 500 | Rótulos de campos, chips, navegação |
| `caption` | 12/16 | 500 | Cabeçalhos de coluna, metadados, barra inferior |
| `mono` | 13/18 | 500 | SKU, IDs (HM-0142, V-21) |

- Mínimo absoluto de 12 px (substitui os `text-[10px]`/`[11px]`) e de 16 px em campos no celular, para o navegador não dar zoom.
- `font-variant-numeric: tabular-nums` global em tabelas, valores e datas. Em linhas com totais, use números alinhados.
- Fonte: **manter a do sistema** como padrão. A troca (Plex ou Inter, ambas OFL [L](https://github.com/IBM/plex), [L](https://rsms.me/inter/)) é decisão de Cássio. Se aprovada, auto-hospedar o arquivo woff2 sem CDN externo (privacidade) e com `font-display: swap`.
- Prosa com no máximo cerca de 68 caracteres por linha (referência: [design.md](https://vercel.com/design.md) [P]).

### 7.4 Ícones

- **Manter o conjunto próprio** (`src/components/Icons.tsx`, 25 ícones **[C]**), padronizado em grade de 20 px, traço de 1,75 px, pontas arredondadas e `aria-hidden` quando há rótulo.
- Ícones novos: entrada (◆), troca (⇄), recebimento ($), devolução (↺), alerta (⚑), importação (⤓), procedência (selo), projeção (⋯) e cadeado de auditoria.
- Alternativa avaliada: `lucide-react` (licença ISC [L](https://lucide.dev/license), *tree-shakable* [L](https://lucide.dev/guide/packages/lucide-react)). Só vale se o conjunto passar de cerca de 40 ícones. Decisão de baixo impacto.

### 7.5 Espaçamento, bordas, raios e sombras

- **Grade de 4 px.** Ritmo vertical: 4 (inline), 8 (dentro do controle), 12 (entre campos), 16 (dentro de seção), 24 (entre seções), 32 (entre blocos de página no desktop).
- **Bordas:** `line` (decorativa, divisores) e `input` (≥3:1, campos e controles). Uma borda por bloco.
- **Raios:** 4 (chips/selos), 6 (botões e campos), 8 (seções e cartões), 12 (modal e folha inferior). Nada de 16 px+ em blocos.
- **Sombras:** só em sobreposições (menu, popover, modal, folha inferior) e em cabeçalho/rodapé fixos **apenas quando há rolagem**. No escuro, a elevação vem da luminosidade da superfície.

### 7.6 Componentes

| Componente | Especificação | Estados |
|---|---|---|
| `Button` | Variantes `primary` (sólido cobalto), `secondary` (contorno `input`), `ghost` (texto), `danger` (contorno perda, só em ações destrutivas confirmadas). Tamanhos `md` (44 px, padrão e toque) e `sm` (36 px, só no desktop em ações de linha). Ícone opcional à esquerda | hover, `:focus-visible`, `disabled` com `aria-disabled` e motivo, `loading` (rótulo mantido + indicador, sem trocar a largura) |
| `Field` (input, select, textarea) | Rótulo acima. Ajuda abaixo. Erro com ícone e texto via `aria-describedby`. Borda `input`. Altura de 44 px. Dinheiro com prefixo “R$”, `inputmode="decimal"`, alinhado à direita | normal, foco, inválido (`aria-invalid`, borda perda e mensagem), desativado, somente leitura (sem borda, fundo subtle) |
| `MoneyField` | Aceita “1.234,56”, mostra pré-visualização formatada e **distingue vazio de zero**: vazio = “Não informado”. Zero exige marcar “Zero confirmado” quando a regra pedir (custo legado) | igual a Field + aviso de zero |
| `Table` | Cabeçalho `caption` com alinhamento igual às células. Dinheiro e números à direita. Linha de 44–48 px (confortável) ou 40 px (compacta, desktop). Ordenação em 3 estados com `aria-sort`. Linha de totais fixa no rodapé. Paginação no rodapé ([Carbon](https://carbondesignsystem.com/components/data-table/usage/)). Abaixo de `md`, vira lista de cartões com mapeamento declarado (primário, secundário, metadado, estado) ([Shopify](https://shopify.dev/docs/api/app-home/polaris-web-components/layout-and-structure/table)) | carregando (esqueleto de linhas com altura fixa), vazio inicial, sem resultados, erro com “Tentar de novo”, seleção (só se houver ação real) |
| `Section` (substitui card genérico) | Título `heading` + ações à direita + conteúdo. Fio superior ou fundo `surface`. **Não aninhar** | recolhível opcional (`<details>` estilizado) |
| `StatBlock` (indicador) | Rótulo, valor, **estado do valor** (7.7), procedência, comparação opcional (“vs ago fechado”) e **link para os registros** que o compõem (RF-11.1) | normal, indisponível, parcial, negativo, projeção |
| `Badge`/`StatusPill` | Glifo + texto. Raio de 4. Fundo suave + texto da cor do estado (contraste da seção 5) | — |
| `ProvenanceTag` | `App`, `Legado`, `Conciliado`, `Projeção`, `Importação #id` | com tooltip/expansão: arquivo, aba, linha |
| `Dialog` | `<dialog>` nativo com `showModal()` (foco preso e Esc nativos) ou primitiva acessível, se aprovada (7.11). Título, descrição do **efeito financeiro**, ações com o verbo (“Confirmar troca”) | confirmação, perigo, carregando, erro dentro do modal sem fechar |
| `Sheet` (folha inferior mobile) | Ações contextuais e filtros no celular | — |
| `Toast`/`Feedback` | `role="status"` para sucesso, `role="alert"` para erro. Sucesso some em 5 s, erro fica até ser dispensado. Sempre com o identificador do registro (“Venda V-21 registrada”) | — |
| `Stepper` | Etapas numeradas com estado (feita, atual, pendente, com erro) para aquisição, importação e troca | — |
| `Timeline` | Glifos por natureza (4.4). Data efetiva e competência quando diferem. Filtro Operacional/Financeiro/Auditoria | — |
| `LineageThread` | Fio vertical lote → item → troca → descendente, com expandir e recolher | ciclo/erro de vínculo exibido como alerta |
| `ContextRuler` (régua) | Competência, regime (caixa efetivo), origem dos dados, filtros ativos como chips removíveis e “ⓘ Definições” | compacta no mobile |

### 7.7 Estados de valor (ponto central da direção B)

| Estado | Exibição | Nunca |
|---|---|---|
| Valor conhecido | `R$ 1.234,56` | — |
| **Zero confirmado** | `R$ 0,00` (+ “confirmado” quando a origem é legado ou custo) | — |
| **Ausente/desconhecido** | “Não informado” em `muted` + glifo ? | Mostrar `R$ 0,00` |
| **Custo pendente** (alocação) | ◆ “Custo pendente” em âmbar + ação “Alocar” | Calcular lucro do item |
| **Indisponível** (denominador 0, amostra insuficiente, coorte indefinida) | “— Indisponível” + motivo curto (“custo incompleto”, “amostra 1 < 3”) | `0 %` |
| **Parcial** | Valor + selo “Parcial · 7 de 9 com custo” ou “mês em andamento” | Comparar com fechado sem rótulo |
| **Prejuízo** | `−R$ 120,00` em `loss` + ▼ + “Prejuízo” | Esconder o sinal ou usar parênteses sem rótulo |
| **Projeção** | Valor em estilo tracejado + selo “Projeção” + premissa | Somar a realizado |
| **Legado** | Selo “Legado · mês” e granularidade mensal | Entrar em giro ou idade |

Esses estados **só são exibidos**. Quem os decide é o contrato de dados. A interface não recalcula indicadores (skill `dashboard-design`).

### 7.8 Gráficos

- **Tipos permitidos:**
  - barras verticais (série mensal, com base zero);
  - degraus (recuperação acumulada);
  - barras horizontais (comparação por categoria, no máximo 8);
  - linha (tendência de 12 meses).
- **Evitar:** pizza e rosca (no máximo 3 fatias e sempre com tabela), 3D, gradientes, gráficos sem eixo e sparklines decorativas.
- **Codificação:** realizado sólido, parcial hachurado, projeção tracejada, legado pontilhado cinza, lacuna como “sem registros” e prejuízo abaixo da base.
- **Acessibilidade:** título e resumo em texto (“Lucro por mês, jan a nov/2026; maior: ago R$ 1.240; nov parcial”), botão “Ver como tabela” e navegação por teclado entre pontos quando a biblioteca suportar (`accessibilityLayer` no Recharts, segundo o [shadcn Chart](https://ui.shadcn.com/docs/components/chart) [L]).
- **Clique leva aos registros** com o mesmo filtro (RF-11.1, CA-42).

### 7.9 Foco e teclado

- Manter o anel de 3 px com offset de 2 px. O token `focus-ring` tem ≥3:1 contra o fundo nos dois temas (B: 6,2 e 8,8 **[M]**). Isso atende 1.4.11 e se aproxima do 2.4.13 AAA ([L](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html)).
- Ordem de tabulação igual à ordem visual. Dentro de modal, o foco vai ao título e volta ao gatilho ao fechar.
- Atalhos opcionais (refinamento de C): `/` busca, `N` nova operação, `?` lista de atalhos. Nunca sequestrar teclas dentro de campos.
- `document.title` contextual (“GPU B · Estoque · Hardware Manager”), seguindo a ordem do [Supabase Navigation](https://supabase.com/design-system/docs/ui-patterns/navigation) [L].

### 7.10 Responsividade, carregamento, vazios, erros e validação

- **Breakpoints:** `<sm` celular (320–639), `md` 768 (tabelas viram tabela), `lg` 1024 (barra lateral), `xl` 1280 (painel de 2 colunas). Sem rolagem horizontal em formulários. Tabelas largas rolam só dentro do contêiner, com a primeira coluna fixa.
- **Carregamento:**
  - esqueleto com altura final (sem salto de layout);
  - para operações financeiras, um estado “Registrando…” que bloqueia o reenvio (os controladores `pending*` já fazem isso);
  - nunca indicador infinito sem texto.
- **Vazios** ([Supabase](https://supabase.com/design-system/docs/ui-patterns/empty-states) [L]):
  - *Inicial*: frase + ação real (“Nenhuma aquisição ainda. Registrar aquisição”);
  - *Sem resultados*: “Nenhum item com estes filtros” + “Limpar filtros”;
  - *Dados insuficientes* (BI): “Indisponível: menos de 3 vendas no período”.
- **Erros:**
  - em linha no campo;
  - um resumo no topo do formulário com links para os campos;
  - erros recuperáveis preservam o que foi digitado (DM 5.1);
  - conflito de concorrência (RNF-11) com mensagem própria: “Este item foi vendido em outro aparelho às 14:02. Atualizar”.
- **Validação:** na saída do campo e no envio, nunca a cada tecla em dinheiro. Totais que precisam fechar mostram a diferença em tempo real (“Diferença R$ 0,01 · ajuste a última parcela”).
- **Movimento:** 120–200 ms, só em opacidade e transformação. Respeitar `prefers-reduced-motion`. Sem animação em números financeiros.

### 7.11 shadcn/ui, primitivas e gráficos: opções, custo e benefício

Hoje o `package.json` tem só `@supabase/supabase-js`, `react` e `react-dom` em produção **[C]**.

| Opção | O que é (fonte) | Benefício | Custo e risco | Recomendação |
|---|---|---|---|---|
| **shadcn/ui completo** | A CLI **copia** o código dos componentes para o projeto (`shadcn add button` “will add the Button component to your project” [L](https://ui.shadcn.com/docs/installation/vite)). Suporta “Tailwind v4 and React 19” [L](https://ui.shadcn.com/docs/tailwind-v4). Variáveis `--background`, `--primary`… em OKLCH [L](https://ui.shadcn.com/docs/theming). Dependências citadas: `@radix-ui/*`, `cmdk`, `lucide-react`, `recharts`, `tailwind-merge`, `clsx`, `tw-animate-css` [L](https://ui.shadcn.com/docs/tailwind-v4) | Dialog, Popover, DropdownMenu, Select, Sheet, Command e Sidebar acessíveis e prontos | Exige o alias `@/*`. Introduz um segundo vocabulário de tokens. Acrescenta de 5 a 7 dependências. “The CLI will overwrite your existing components” [L]. Visual de fábrica muito reconhecível, ou seja, o risco “genérico” que Cássio quer evitar | **Não adotar como base** |
| **Primitivas Radix seletivas** (ou cópia de 3 a 5 componentes shadcn mapeados para `--hm-*`) | Mesmas primitivas, só onde a acessibilidade é difícil | Foco preso, posicionamento e teclado corretos em Popover, DropdownMenu, Combobox e Command | 1 a 3 dependências. Exige mapear tokens | **Adotar sob demanda** quando o primeiro componente complexo aparecer (filtros com combobox, paleta de comandos). Decisão de dependência (Codex + Cássio) |
| **Nativo** (`<dialog>`, `<details>`, `popover` HTML) | Sem dependências | Leve, acessível no essencial | Posicionamento de popover e combobox ficam por conta própria | **Padrão** para modal, recolhíveis e confirmações |
| **Recharts v3** | Base do shadcn Chart (“uses Recharts v3”, `accessibilityLayer` [L](https://ui.shadcn.com/docs/components/chart)). Release estável mais recente visível: **v3.11.3**, com correção ligada a React 19 nas notas da v3.11.0 [P](https://github.com/recharts/recharts/releases). Instalação `recharts react-is`, e `react-is` precisa casar com a versão do React [L](https://github.com/recharts/recharts). MIT | Barras, linhas, degraus, eixos, tooltip, SVG | +2 dependências. Peso não verificado (npm retornou 403). Exige carregamento sob demanda das telas de BI para não pesar o celular | **Opção preferida** quando BI-01 começar, atrás de um adaptador `HmChart` que impõe as regras de 7.8 |
| SVG próprio | Sem dependências | Sparkline e barra simples a custo baixo | Eixos, tooltips e acessibilidade por conta própria | Usar para a barra de recuperação e as micro-barras do painel mobile |
| Outras (visx, ECharts, Tremor, Nivo) | **Não pesquisadas** nesta rodada | — | — | Avaliar só se Recharts falhar em algum requisito |
| TanStack Table | Base do data table do shadcn (“built using TanStack Table” [L](https://ui.shadcn.com/docs/components/data-table)) | Ordenação, filtro e paginação no cliente | +1 dependência. O app pagina **no servidor** (`InventorySection`) | **Não necessário agora** |

---

## 8. Matriz de cobertura de telas

Fontes: tabela da seção 5 do DM, RF-01 a RF-11, D-07/D-14/D-17/D-22 e P1 condicionais. A coluna “Hoje” indica a situação no SHA bd43660 **[C]**.

| # | Tela | Requisitos | Hoje | Padrão de layout (direção B) | Prioridade visual |
|---|---|---|---|---|---|
| 1 | Login e recuperação | DM 5, RNF-01 | `AuthScreen.tsx` | Cartão único de 400 px centrado, marca, estado de sessão. Sem ilustração | Média |
| 2 | **Painel (Dashboard)** | RF-11.1, 4.5, CA-46 | Início provisório (atalhos e tema) | 5.B + seção 9.1 | **Alta** |
| 3 | **Inteligência comercial** | RF-11.2/11.4, CA-37…45 | Não existe | 9.6 | **Alta** |
| 4 | **Desempenho de aquisições** | RF-11.3, CA-41 | Não existe | 9.6 | **Alta** |
| 5 | Aquisições (lista) | RF-01 | `AcquisitionsSection.tsx` | Tabela: título, tipo, data, situação, custo, % recuperado (barra fina), dias. Filtro por situação | Alta |
| 6 | Nova aquisição | RF-01, CA-01/02, D-04 | `AcquisitionCreateWizard.tsx` | Stepper + resumo fixo de alocação (4.3) | Alta |
| 7 | **Detalhe da aquisição** | DM 5.1 (exemplo), 4.3, D-22 | `AcquisitionDetailView.tsx` | 5.B + seção 9.3 | **Alta** |
| 8 | **Estoque** | RF-02, RF-09 | `InventorySection.tsx` | 9.2 | **Alta** |
| 9 | Detalhe de item | RF-02/03, D-05 | `InventoryItemDetailView.tsx`, `TechnicalRecordPanel.tsx` | Cabeçalho + navegação por âncoras (Resumo, Técnico, Custos, Preços, Movimentações). Timeline | Alta |
| 10 | Reservas (lista, nova, detalhe) | RF-04, NEG-01 | `ReservationsSection.tsx` e filhos | 9.4 (distinção sinal/reserva/venda) | Alta |
| 11 | **Vendas** (lista, nova, conversão, detalhe, recebimento) | RF-05, D-06, CA-05/06/15/22 | `SalesSection.tsx` e filhos | 9.4 | **Alta** |
| 12 | **Trocas** | RF-06, D-07, CA-09/10/51 | Não está na bd43660 (há branch `neg-03`, não inspecionada) | 9.5 | **Alta** |
| 13 | Devolução/estorno | RF-05, D-14, CA-16 | Não existe | Fluxo dentro do detalhe da venda: Stepper (motivo, itens, caixa, reavaliação) + “Extrato da operação” | Média (aguarda D-14) |
| 14 | Financeiro | RF-08 | `FinanceOverviewView.tsx`, `ObligationDetailView.tsx` | 9.7 | Alta |
| 15 | Importar dados | RF-10, D-11/D-18, CA-24…35 | Não existe | 9.8 | Alta |
| 16 | Histórico de importações e pendências | RF-10.3 (9) | Não existe | Tabela de lotes + detalhe com relatório, pendências e desfazer seguro | Média |
| 17 | Corte de migração e saldos iniciais | RF-10.4 | Não existe | Assistente de 3 passos com “fotografia” conciliada e confirmação dupla | Média (aguarda D-11) |
| 18 | *Histórico patrimonial* **(condicional/opcional)** | RF-10.5, D-17 | Não existe | Tabela por período. Colunas Empresarial / Pessoal / Agregado. Projetados em seção separada. Pessoal oculto por padrão | Baixa (aguarda D-17) |
| 19 | Garantias | RF-07, D-12 | Não existe | Lista por vencimento + detalhe com eventos. Vencimento próximo com âmbar e texto | Baixa |
| 20 | Alertas | RF-09, D-08 | Não existe | Lista por faixa (Atenção, Parado, Crítico), filtros e ações (lido, adiar, resolver) com histórico | Média |
| 21 | Configurações | DM 5 | Só “Aparência” | Seções: Empresa, Moeda/Fuso, Limites de estoque por categoria, Aparência, Sessão | Média |
| 22 | Exportação (CSV) | RF-08, RF-11.5 | Não existe como tela | Ação “Exportar” nas listas e relatórios, com resumo do recorte exportado | Média |
| 23 | *Caixas e distribuição* **(P1, condicional)** | RF-08 P1, D-10, CA-23 | — | Visão por caixa + transferências internas rotuladas “não é receita” | Futuro |
| 24 | *Clientes* **(P1)** | DM 1.5 | — | Lista mínima com histórico de negociações | Futuro |
| 25 | *Simulador de compra* **(P1)** | RF-11.5 | — | Sempre marcado “Projeção” | Futuro |
| 26 | *Notificações externas* **(P1)** | RF-09, D-15 | — | Preferências + teste de entrega real | Futuro |

---

## 9. Layouts detalhados (direção B)

O Painel e o Detalhe da aquisição já foram desenhados na seção 5.B. Aqui entram as regras que faltam e as demais telas prioritárias.

### 9.1 Painel: regras

- **Ordem:** régua → resultado/caixa (colunas gêmeas) → lucro por mês → rankings curtos e pendências → atalhos.
- **Os atalhos de “＋ Nova ▾” aparecem só para fluxos existentes.** Hoje são aquisição, reserva, venda e despesa geral. Troca e manutenção entram quando os fluxos forem entregues (DM 5.1: sem botões sem ação).
- **Melhor mês:** compara só meses **fechados**, com rótulo “parcial” para o mês corrente. Empates aparecem como “ago e out · empate” (CA-37). O critério de mês fechado depende de **D-19**.
- **Cada número é um link** para os registros, com o mesmo filtro (CA-42/46).
- **Seletor de origem** (App / Legado / Consolidado conciliado): só aparece quando houver dados legados. Até lá, mostra só o selo [App].

### 9.2 Estoque

**Desktop (1440)**

```text
│ Estoque                                                                    Exportar   ＋ Nova aquisição │
│ ⌕ Buscar por modelo, marca, categoria ou SKU      Situação ▾  Condição ▾  Idade ▾  Origem ▾  Valor ▾  ⋮ │
│ Filtros: [Disponível ×] [GPU ×]  Limpar                                                                │
│ Físico 18 · Disponível 14 · Reservado 2 · Manutenção 2 │ Capital a custo R$ 9.840 · Anunciado R$ 13.200 │
│ Escopo dos totais: conjunto filtrado (2 filtros) · Idade em 11/12/2026 (America/Sao_Paulo)              │
├──────────┬──────────────────────────────┬────────────┬───────────┬───────────┬───────────┬──────────────┤
│ SKU      │ Item                         │ Situação   │ Idade ⇅   │ Custo     │ Anúncio   │ Mínimo       │
├──────────┼──────────────────────────────┼────────────┼───────────┼───────────┼───────────┼──────────────┤
│ HM-0143  │ Fonte B 650W · seminovo      │ ○ Disponív.│ 26 d Atenç│   166,67  │   260,00  │   220,00     │
│          │ ⇄ PC exemplo 07 (T-03)       │            │ 15/11     │           │           │              │
│ HM-0101  │ Gabinete · usado             │ ○ Disponív.│ 38 d Parad│ ◆ Pendente│   180,00  │ Não inform.  │
│ HM-0120  │ GPU · com defeito            │ ⚒ Manuten. │ 47 d Crít.│   410,00  │ Não inform│ Não inform.  │
├──────────┴──────────────────────────────┴────────────┴───────────┴───────────┴───────────┴──────────────┤
│ Exibindo 1–25 de 18 · Página 1 de 1                                                      ‹  1  ›       │
```

- A idade mostra número e **faixa textual**. A cor acompanha, mas não é a única pista.
- A origem aparece na segunda linha da célula, com link para o lote ou troca.
- “Não informado” ≠ R$ 0,00. “◆ Pendente” leva à alocação.

**Mobile (412)**

```text
┌──────────────────────────────────────────┐
│ Estoque                          ⌕   ⋯   │
│ [Disponível ×] [GPU ×]   Filtros (2) ▾   │
│ Físico 18 · Disponível 14 · Reserv. 2    │
│ A custo R$ 9.840 (filtrado)              │
├──────────────────────────────────────────┤
│ Fonte B 650W · seminovo       HM-0143    │
│ ○ Disponível · 26 d Atenção              │
│ custo 166,67 · anúncio 260,00        ›   │
├──────────────────────────────────────────┤
│ Gabinete · usado              HM-0101    │
│ ○ Disponível · 38 d Parado               │
│ ◆ Custo pendente · anúncio 180,00    ›   │
├──────────────────────────────────────────┤
│ Painel  Estoque  ( ＋ )  Negócios  Mais  │
└──────────────────────────────────────────┘
```

### 9.3 Detalhe da aquisição: regras

- **Três colunas fixas**, na ordem: **Custo** (contratado, desembolso efetivo, a pagar), **Recuperação de caixa** (valor, % do desembolso, falta, data de recuperação ou “aberta”) e **Resultado** (lucro realizado acumulado e por mês, projeção separada). A ordem nunca muda, para criar memória.
- **Lote aberto vs encerrado:**
  - selo “● Aberto” enquanto houver estoque ou pendência;
  - “Encerrado operacionalmente · pagamentos pendentes”, quando aplicável (DM 4.3);
  - “✓ Encerrado”, quando estiver tudo liquidado.
- **Recuperação de capital (D-22):**
  - a volta da troca aparece como degrau na data do recebimento;
  - se a cobertura cair depois, o marcador mostra “recuperado em 28/11 · perdeu cobertura em dd/mm”;
  - o critério definitivo para compra parcelada e contraprestação em itens está **pendente (D-22)**. Até lá, exibir “Referência: desembolso efetivo” com ⓘ.
- **Desembolso zero:** “% indisponível: desembolso inicial zero” (DM 4.3).
- **Alocação pendente:** a faixa âmbar no topo da tabela de itens mostra “1 item com custo pendente · Lucro individual indisponível” com a ação “Alocar custo”.

### 9.4 Reservas e vendas: sinal ≠ reserva ≠ venda; mês da venda ≠ caixa

**Linguagem fixa:**

| Situação | Selo | Texto de apoio obrigatório |
|---|---|---|
| Sinal recebido | ◇ $ “Sinal” | “Entrada de caixa vinculada à reserva. Não é receita nem lucro.” |
| Reserva ativa | ◇ “Reservado até 20/12” | Item fora de “disponível”, dentro de “físico” |
| Reserva vencida | ◇ ⚠ “Vencida” (âmbar) | “Itens seguem reservados até a liberação explícita.” (NEG-01) |
| Venda concluída | ● “Venda · competência nov/2026” | “Receita reconhecida uma vez. Recebimentos nas datas efetivas.” |
| Saldo a receber | $ “A receber R$ 1.000,00” | Vencimento e forma |

**Detalhe da venda, desktop**

```text
│ Vendas › V-21                                                       Registrar recebimento   ⋯           │
│ ● Concluída · competência nov/2026 · entregue 28/11/2026 · Cliente: (opcional)                          │
├───────────────────────────────────────┬─────────────────────────────────────────────────────────────────┤
│ RESULTADO (competência nov/2026)      │ CAIXA (datas efetivas)                                          │
│ Receita bruta           1.700,00      │ 20/11  ◇ Sinal da reserva R-05 (vinculado)         500,00       │
│ Descontos/taxas        −    0,00      │ 28/11  $ Complemento (Pix)                        1.200,00       │
│ Receita líquida         1.700,00      │ Recebido                                          1.700,00       │
│ Custo das unidades     − 844,44       │ A receber                                             0,00       │
│ Lucro realizado ▲         855,56      │                                                                 │
├───────────────────────────────────────┴─────────────────────────────────────────────────────────────────┤
│ UNIDADES   SKU      Item        custo atrib.   preço   lucro      origem                                │
│            HM-0142  GPU B         844,44*    1.700,00  855,56    ⇄ T-03 › PC exemplo 07                 │
│ * custo atribuído pelo rateio da troca + volta, conforme o exemplo 4.4 do DM                            │
```

Os números da seção 9.4 são ilustrativos. Neste exemplo, o custo de 844,44 corresponde a 1.333,33 − 488,89 (rateio da volta), o que reproduz o lucro de R$ 855,56 do caso 4.4/CA-09. A forma exata de exibir custo atribuído e volta abatida **vem do contrato** e deve ser validada com Codex e Antigravity antes da tela de trocas.

**Nova venda, mobile (412):** etapas Itens → Condições → Pagamentos → Revisão. Rodapé fixo com o total e “Continuar”. A revisão mostra o “Extrato da operação”:

```text
┌──────────────────────────────────────────┐
│ Nova venda · Revisão              3/4 ✓  │
├──────────────────────────────────────────┤
│ ESTOQUE                                  │
│  − GPU B (HM-0142)   sai de “reservado”  │
│ RESULTADO · competência dez/2026         │
│  Receita líquida             1.700,00    │
│ CAIXA · datas efetivas                   │
│  Sinal já recebido 20/11       500,00 ◇  │
│  Recebimento hoje            1.200,00    │
│  A receber                       0,00    │
│ ⓘ O sinal é vinculado, não duplicado.    │
├──────────────────────────────────────────┤
│ Total R$ 1.700,00    [ Confirmar venda ] │
└──────────────────────────────────────────┘
```

### 9.5 Trocas (RF-06, D-07)

**Desktop**

```text
│ Nova troca                                    Etapa 3 de 4 · Conferência                                │
├──────────────────────────────┬──────────────────────────────┬───────────────────────────────────────────┤
│ ENTREGUES (saem do estoque)  │ RECEBIDOS (entram no estoque)│ DINHEIRO                                  │
│ GPU A   HM-0102  acord. ...  │ GPU B    valor atrib. 1.600  │ Volta recebida        550,00  (data 12/11)│
│ Fonte A HM-0103  acord. ...  │ Fonte B  valor atrib.   200  │ Volta paga              0,00              │
│ Origem: PC exemplo 07        │ + Adicionar item recebido    │ Taxas                   0,00              │
├──────────────────────────────┴──────────────────────────────┴───────────────────────────────────────────┤
│ CONFERÊNCIA DOS VALORES ACORDADOS                                                                       │
│ Recebidos 1.800,00 + dinheiro a receber 550,00 = 2.350,00   ⟷   Entregues 2.350,00 + dinheiro a pagar 0 │
│ ✓ Fecha                                                                                                 │
├─────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ RATEIO DO CUSTO ORIGINAL (1.500,00) E DA VOLTA (550,00)      ( ● Proporcional — padrão )  ( ○ Ajustar ) │
│ Item       peso (valor atrib.)   custo atribuído    volta atribuída                                     │
│ GPU B      1.600,00 (88,9 %)        1.333,33           488,89                                           │
│ Fonte B      200,00 (11,1 %)          166,67            61,11                                           │
│ Total                               1.500,00 ✓         550,00 ✓     fecha em centavos                   │
│ ⓘ Lucro de cada peça no mês da revenda. A volta entra uma vez no caixa, em 12/11.                       │
├─────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Limite desta entrega: itens entregues de um mesmo lote de origem.                [Voltar] [Revisar →]   │
```

- **Ajuste manual (D-07):** com “Ajustar” selecionado, os campos de custo e volta ficam editáveis. Há uma linha de **diferença** em tempo real, e a confirmação só é liberada com “Diferença 0,00 ✓”.
- **Correção depois de confirmar:** fica **fora desta proposta visual** (D-07 em aberto). O detalhe da troca confirmada mostra “Correções: política pendente de decisão”, **sem botão**. Quando a proposta de “ajuste auditável enquanto os recebidos estiverem em estoque” for aprovada, entra um fluxo próprio.
- **Atomicidade (CA-10).** O feedback depende do que se sabe sobre o resultado:
  - **Rollback confirmado pelo servidor** (erro de validação ou transação recusada): só neste caso aparece a mensagem “Nada foi registrado. O estoque original foi preservado.”, e o rascunho é mantido.
  - **Resultado incerto** (falha de rede, tempo esgotado ou recarga durante o envio): a interface **não afirma** que nada foi gravado. Ela mostra “Verificando se a troca foi registrada…”, consulta o servidor pela chave da operação e bloqueia o reenvio até a resposta. Depois mostra “Troca registrada” (com link) ou “Não registrada; você pode confirmar de novo”. É o mesmo padrão dos fluxos atuais de comandos pendentes e reconciliação após recarga (`pending*CommandStorage` e `pending*Controller`), que evita repetição (CA-12).
- A **volta pendente ou maior que o custo**, **despesas** e **lotes distintos** estão pendentes na D-07. A interface mostra a limitação, não inventa regra.

**Mobile (412):** quatro etapas em sequência (Entregues → Recebidos → Dinheiro → Conferência). A conferência usa uma tabela de duas colunas que quebra em cartões por item, e o rodapé fixo mostra “Fecha ✓ / Diferença”.

### 9.6 Inteligência comercial e desempenho de aquisições

**Inteligência comercial, desktop**

```text
│ Análises comerciais                                                                       Exportar CSV  │
│ Período jan–nov/2026 ▾ │ Origem: (● Operações do app) (○ Histórico legado) (○ Consolidado conciliado)   │
│ Agrupar por: Categoria ▾ │ Condição ▾ │ Amostra mínima: 3 ▾ (D-19)  │ Cobertura: 9 meses · corte —      │
├─────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Métrica: [Mais vendidos] [Giro] [Sell-through] [Lucro total] [Lucro/unid.] [Margem] [ROI] [Menor desemp.]│
├────┬──────────────────────┬───────────┬──────────┬────────────┬───────────┬─────────────────────────────┤
│ #  │ Grupo                │ Valor     │ Amostra  │ Receita    │ Custo     │ Observação                  │
├────┼──────────────────────┼───────────┼──────────┼────────────┼───────────┼─────────────────────────────┤
│ 1  │ GPU                  │ 41,2 %    │ n = 6    │ 7.900,00   │ 4.645,00  │                             │
│ 2  │ Fonte                │ 38,0 %    │ n = 3    │   710,00   │   440,00  │                             │
│ —  │ Placa-mãe            │ — Indisp. │ n = 1    │   350,00   │ Não inf.  │ ⚠ amostra < 3 · custo inc.  │
├────┴──────────────────────┴───────────┴──────────┴────────────┴───────────┴─────────────────────────────┤
│ Elegíveis 10 · Excluídos 3 (1 reserva, 1 troca em “saídas em troca”, 1 sem custo) · desempate: receita │
│ Fórmula: Margem = Σ lucro / Σ receita líquida (ponderada)  ⓘ                                             │
```

- Os rankings são **tabelas**. O gráfico de evolução mensal fica numa aba própria, “Evolução”.
- Os excluídos e os motivos aparecem sempre, e o rodapé mostra a **fórmula** (RF-11.2).
- Na origem “Consolidado conciliado”, um aviso de cobertura (“inclui só períodos sem sobreposição”). No “Legado”, giro e idade ficam **indisponíveis** com o motivo.

**Desempenho de aquisições:** duas abas que **nunca se misturam**:

- **Encerrados (definitivo):** lucro, ROI, dias até recuperar e dias até encerrar;
- **Em andamento:** recuperado %, capital remanescente e projeção tracejada.

Ordenação selecionável por lucro, ROI ou prazo (CA-41), sempre com o capital investido visível.

**Mobile (412):** a métrica vira um seletor horizontal rolável de chips. Cada linha do ranking vira um cartão de 3 linhas (grupo e posição, valor e amostra, observação). A régua de origem fica compacta no topo.

### 9.7 Financeiro

As três áreas atuais **continuam iguais na estrutura** (já separam real, esperado e previsões). Mudanças visuais:

- Abas “Caixa real” / “A receber e a pagar” / “Projeção”, com o selo “Projeção” obrigatório na terceira.
- Tabela de lançamentos com colunas Data efetiva | Descrição | Referência (link) | Entrada | Saída | Saldo, e totais fixos.
- “Esperado” e “realizado” como selos distintos: ○ Esperado, ● Realizado.

### 9.8 Importar dados (RF-10)

**Desktop: etapa 5 (prévia)**

```text
│ Importar dados   ① Arquivos ② Abas/tipo ③ Mapeamento ④ Período ⑤ Prévia ⑥ Resumo ⑦ Confirmação        │
│ Nenhum dado efetivo muda até a confirmação. Área de preparação · lote de importação #14                │
├────┬───────────────────────────┬────────────────┬───────┬───────┬────────┬───────────────┬──────────────┤
│ ☐  │ Origem (arquivo·aba·linha)│ Produto (orig.)│ Custo │ Qtd   │ Preço  │ Avisos        │ Decisão      │
├────┼───────────────────────────┼────────────────┼───────┼───────┼────────┼───────────────┼──────────────┤
│ ☑  │ vendas_mar.xlsx·Lucro·8   │ “RTX exemplo”  │ 900,00│ 1     │1.150,00│               │ Venda hist. ▾│
│ ☐  │ vendas_mar.xlsx·Lucro·9   │ 3060           │  0,00 │ 1     │  700,00│ ⚠ custo 0 ·   │ Pendência ▾  │
│    │                           │ (nome numérico)│       │       │        │ ⚠ nome numér. │              │
│ ☐  │ vendas_dez.xlsx·Lucro·12  │ “PC exemplo”   │ Não inf.│ vazio│ 1.900,00│ ⚠ qtd vazia · │ Em andamento▾│
│    │                           │                │       │       │        │ vincular lote │              │
│ —  │ vendas_mar.xlsx·Lucro·18  │ TOTAL          │       │       │        │ linha de total│ Ignorada     │
├────┴───────────────────────────┴────────────────┴───────┴───────┴────────┴───────────────┴──────────────┤
│ 63 válidas · 9 pendentes · 6 ignoradas · 2 possíveis duplicatas      [Exportar erros] [Continuar →]    │
```

- **Valores originais preservados** e exibidos. A normalização aparece como segunda linha (“3060 → texto”).
- **Vazio ≠ zero** na própria célula.
- O **resumo (⑥)** mostra os efeitos pretendidos por destino (histórico legado, estoque inicial) e **não** mostra caixa criado. A importação “não cria caixa fictício” (RF-10.4).

**Mobile (412):** permite consultar e decidir pendências linha a linha. A seleção de vários arquivos funciona no Android. A prévia em tabela larga é **recomendada no PC**, com aviso honesto no celular (“Para revisar 70+ linhas, prefira o computador”), sem bloquear.

---

## 10. Conflitos e pontos que precisam de decisão

| ID | Tema | Conflito ou lacuna | Proposta | Quem decide |
|---|---|---|---|---|
| UI-01 | Direção visual | A D-21 aprovou o “estilo do esboço”. Esta pesquisa propõe evoluir para B | Aprovar B com os refinamentos A/C | Cássio |
| UI-02 | Cor de prejuízo | A D-21 lista grafite, cobalto, verde e âmbar. Prejuízo e erro hoje não têm cor própria | Acrescentar vermelho-telha (`#BF3328` / `#F17A70`) só para prejuízo e erro bloqueante | Cássio |
| UI-03 | Tipografia | A skill do design system fixa a “tipografia de sistema” | Manter a do sistema na fase 1. Opção: IBM Plex Sans/Mono auto-hospedada | Cássio |
| UI-04 | Barra inferior | Hoje são 6 destinos. A D-21 pede acesso direto à nova operação | Painel · Estoque · ＋ Nova · Negócios (Reservas/Vendas/Trocas) · Mais. Alternativa: Aquisições no lugar de Painel | Cássio |
| UI-05 | “Início” → “Painel” | O Início atual é provisório e mostra IDs de tarefas | Trocar o texto interno por pendências reais já (sem BI). “Painel” completo quando houver contrato de métricas | Cássio (nome) e Codex (contrato BI) |
| UI-06 | Dependências | DM 7: “não instalar dependências duplicadas… sem justificativa” | Recharts na fase BI. Radix seletivo sob demanda. Sem shadcn completo. Ícones próprios | Codex + Cássio |
| UI-07 | D-07 | A correção de troca confirmada está em aberto | A interface não oferece correção até a decisão. Mostra a limitação | Cássio (regra) |
| UI-08 | D-22 | Indicador definitivo para compra parcelada e contraprestação em itens | Exibir a referência usada (“desembolso efetivo”) com ⓘ até a decisão | Cássio |
| UI-09 | D-19 | Critério de mês fechado e amostra mínima | Seletor de amostra com padrão 3 (proposta já registrada) e rótulos “parcial/fechado” | Cássio |
| UI-10 | D-14 | Estornos | Layout de reversão preparado, sem implementação até a decisão | Cássio |
| UI-11 | D-17 | Exibir dados pessoais | Tela condicional, com pessoal oculto por padrão | Cássio |
| UI-12 | Exibição de custo pós-troca | Como mostrar “custo atribuído” e “volta abatida” na venda de peça de troca | Validar com o contrato NEG-03 antes de desenhar a versão final | Codex + Antigravity |
| UI-13 | Marca | A D-01 deixa o nome provisório | Monograma simples “HM” sobre a grade; trocar o ícone de chip genérico | Cássio |
| UI-14 | Dispositivos | Resoluções do PC e do notebook desconhecidas. Viewport do S25 só estimado | Cássio informa a resolução e a escala do Windows. Medir o S25 no aparelho | Cássio |

---

## 11. Plano de implementação gradual (somente depois do aceite)

Princípios:

- uma fase por vez, com checkpoint;
- nenhuma mudança de contrato, serviço ou regra;
- os rótulos e papéis ARIA usados pelos testes atuais são preservados, ou alterados junto com o teste na mesma fase e com justificativa.

| Fase | Escopo | Depende de | Regressão obrigatória |
|---|---|---|---|
| **F0 · Linha de base** | Instalar dependências **existentes** (`npm ci`), subir o app em ambiente local e semear dados **sintéticos**. Capturar telas atuais (todas as seções, estados vazio, carregando e erro, claro e escuro) nos viewports da tabela abaixo. Medir o S25 | Aprovação + UI-14 (dispositivos) | `npm run typecheck`, `lint`, `test`. E2E `scripts/verify-*-app-supabase-e2e.mjs` com o Supabase local |
| **F1 · Tokens** | Novos tokens semânticos (input, link, loss, projection, legacy, chart, overlay, radius). Tons suaves sólidos. Ponte `@theme inline`. **Sem mudar layout** | F0, UI-02 | `src/theme/theme.test.ts`. Script de contraste (papéis × temas). Comparação de capturas (só cor) |
| **F2 · Primitivas** | `Button`, `Field`/`MoneyField`, `Badge`, `ProvenanceTag`, `Money`/`ValueState`, `Section`, `Table` (com lista mobile), `EmptyState`, `Skeleton`, `Feedback`, `Dialog` nativo. Testes de unidade e acessibilidade de cada uma | F1 | Novos testes de componente (RTL): foco, `aria-*`, estados de valor (ausente ≠ zero) |
| **F3 · Shell** | Barra lateral em grupos, presa à borda (V9). Cabeçalho sem chip de tema (V3). Régua de contexto (onde houver dados). Barra inferior de 5 posições (UI-04). Início sem IDs internos (UI-05) | F2, UI-04/05 | `App.test.tsx`. Navegação por teclado. Retornos contextuais (“Voltar às vendas”). 320/390/412 sem rolagem horizontal |
| **F4 · Telas existentes, uma por checkpoint** | Ordem: **Estoque → Detalhe do item → Aquisições/Detalhe → Reservas → Vendas → Financeiro**. Trocar strings de classe pelas primitivas. Aplicar V1, V8 e V11 | F3 | Testes da seção correspondente (`InventorySection.test.tsx`, `AcquisitionsSection.test.tsx`, `ReservationsSection.test.tsx`, `SalesSection.test.tsx`, `FinanceSection.test.tsx`) + o E2E da seção. Recarga com operação pendente (reconciliação) intacta |
| **F5 · Telas novas no novo sistema** | Trocas (NEG-03), Painel/BI, Importação, Alertas, conforme os contratos entregues | Contratos do Codex/Antigravity, decisões D-07/D-19/D-22 | Testes de reconciliação tela × origem × exportação com fixtures sintéticas (skill `dashboard-design`) |
| **F6 · Refinamentos opcionais** | Paleta de comandos e busca global. Atalhos. Fonte própria (se UI-03). Sincronização visível | F4 | Teclado e leitor de tela |

### 11.1 Comparação antes e depois

| Dispositivo | Como | Viewport e condições |
|---|---|---|
| **PC** | Navegador real + capturas automatizadas (skill `playwright-cli`) | Resolução e escala do Windows informadas por Cássio. Se não informadas, padrão de trabalho 1920×1080 a 100 % (**hipótese**) |
| **Notebook** | Navegador real + capturas | Resolução e escala reais (por exemplo, 1366×768 ou 1536×864 a 125 %; **hipótese**). É o cenário mais apertado para tabelas |
| **S25 Ultra** | Chrome no aparelho, toque real, tema do sistema claro e escuro. Medir `innerWidth` | ~412 CSS px (a confirmar) + emulação de 390 e 320 |

**Protocolo por tela:**

- mesmas rotas, mesmos dados sintéticos e mesmo horário de negócio, nos dois temas;
- capturas antes/depois lado a lado, guardadas **fora do repositório** ou em pasta aprovada, sem dados reais.

**Lista de verificação:**

1. Hierarquia (o que se lê primeiro).
2. Linhas visíveis sem rolar (estoque no notebook).
3. Contraste.
4. Ordem de foco.
5. Alvos de 44 px.
6. Ausência de rolagem horizontal.
7. Zoom de 200 %.
8. Estados vazio, carregando e erro.
9. Distinções financeiras visíveis (lucro × caixa, sinal × venda, ausente × zero).

**Teste de tarefa com Cássio**, cronometrado de modo informal antes e depois: registrar aquisição com 3 peças, achar um item parado, registrar venda com sinal, conferir o lucro do mês.

**Critério de aceite visual:** nenhuma jornada mais lenta ou com mais passos. Todos os testes existentes passam. Nenhum valor financeiro muda (a comparação numérica das capturas deve ser idêntica).

---

## 12. Decisões que Cássio precisa aprovar antes da implementação

1. **UI-01 · Direção:** B · Razão, com os refinamentos de A (contenção) e de C (Ctrl+K e mono, depois). Sim ou não, ou outra direção.
2. **UI-02 · Cor de prejuízo** (vermelho-telha), além de grafite, cobalto, verde e âmbar.
3. **UI-04 · Barra inferior:** Painel · Estoque · ＋ Nova · Negócios · Mais. Ou trocar Painel por Aquisições.
4. **UI-03 · Fonte:** manter a do sistema (recomendado na fase 1) ou adotar IBM Plex.
5. **UI-06 · Política de dependências:** Recharts só quando o BI começar. Primitivas Radix sob demanda. Sem shadcn completo. Ícones próprios. (Codex também revisa.)
6. **UI-05 · Início → Painel**, com a remoção do texto interno de status já na fase de shell.
7. **UI-13 · Marca:** substituir o ícone genérico por um monograma (ou aguardar a D-01).
8. **UI-14 · Dispositivos:** informar a resolução e a escala do PC e do notebook, e autorizar a medição do S25 na F0.
9. **Ordem do plano** (seção 11) e **onde guardar as capturas** de comparação, sem dados reais.

As decisões de regra (D-07, D-14, D-17, D-19, D-22) **não** bloqueiam as fases F0–F4. Elas só bloqueiam as telas novas correspondentes na F5.

---

## 13. Fontes

**Status:** [L] lido · [P] parcial · [I] indisponível. Nenhuma imagem foi vista em pixels.

**Documentação oficial e sistemas de design**
- [L] Shopify, index table: https://shopify.dev/docs/api/app-home/patterns/compositions/index-table
- [L] Shopify, Table (web components): https://shopify.dev/docs/api/app-home/polaris-web-components/layout-and-structure/table
- [I] Polaris React, index table (redireciona): https://polaris-react.shopify.com/components/tables/index-table
- [I] Polaris React, data table (redireciona): https://polaris-react.shopify.com/components/tables/data-table
- [L] Carbon, Data table: https://carbondesignsystem.com/components/data-table/usage/
- [I] SAP Fiori, Analytical List Page (403): https://experience.sap.com/fiori-design-web/analytical-list-page/
- [L] Vercel Geist, cores: https://vercel.com/geist/colors
- [L] Vercel Geist, tipografia: https://vercel.com/geist/typography
- [P] Vercel design.md: https://vercel.com/design.md
- [L] Geist Font (OFL 1.1): https://github.com/vercel/geist-font
- [L] Stripe, Designing accessible color systems: https://stripe.com/blog/accessible-color-systems
- [L] Stripe Docs, Dashboard basics: https://docs.stripe.com/dashboard/basics
- [L] Linear, How we redesigned the Linear UI (part II): https://linear.app/now/how-we-redesigned-the-linear-ui
- [L] Linear, A calmer interface: https://linear.app/blog/behind-the-latest-design-refresh
- [L] Linear, changelog UI refresh: https://linear.app/changelog/2026-03-12-ui-refresh
- [L] Supabase, UI patterns: https://supabase.com/design-system/docs/ui-patterns/introduction
- [P] Supabase, Charts: https://supabase.com/design-system/docs/ui-patterns/charts
- [L] Supabase, Empty states: https://supabase.com/design-system/docs/ui-patterns/empty-states
- [P] Supabase, Forms: https://supabase.com/design-system/docs/ui-patterns/forms
- [L] Supabase, Tables: https://supabase.com/design-system/docs/ui-patterns/tables
- [L] Supabase, Navigation: https://supabase.com/design-system/docs/ui-patterns/navigation

**Estoque, ERP e finanças**
- [L] Zoho Inventory, item details: https://www.zoho.com/inventory/help/items/item-details.html
- [L] Zoho Inventory, dashboard: https://www.zoho.com/inventory/help/reports/dashboard.html
- [L] Zoho Inventory, more actions on items: https://www.zoho.com/inventory/help/items/item-managing.html
- [L] Zoho Inventory, importing data: https://www.zoho.com/inventory/help/import-export/import.html
- [I] Zoho Inventory, import-export (404): https://www.zoho.com/inventory/help/settings/import-export.html
- [L] Sortly, product overview: https://help.sortly.com/sortly-product-overview
- [L] Sortly, inventory management software: https://www.sortly.com/solutions/inventory-management-software
- [L] Shopify Help, importing products: https://help.shopify.com/en/manual/products/import-export/import-products
- [P] Odoo 18, Inventory: https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory.html
- [L] Mercury, demo landing: https://mercury.com/lp/demo
- [I] Mercury, demo interativa (só título): https://demo.mercury.com/dashboard
- [L, não usado] Supademo, Mercury (resumo gerado): https://supademo.com/product-demo/mercury
- [L] Ramp: https://ramp.com/
- [L] Refero Styles, Ramp (análise de terceiros): https://styles.refero.design/style/b38702a0-75ab-474c-9106-00b624535825

**Galerias de inspiração**
- [P] Mobbin, Linear UI (sites): https://mobbin.com/explore/sites/styles/linear-ui
- [P] Mobbin, Web Home screens: https://mobbin.com/explore/web/screens/home (títulos de Attio, Amplitude e PandaDoc, sem imagem)
- [I] Dribbble, busca (202 vazio): https://dribbble.com/search/inventory-dashboard
- [I] Behance, busca (403): https://www.behance.net/search/projects/inventory%20management%20dashboard
- [I] Refero, home (só título): https://refero.design/
- [P] 21st.dev, componentes: https://21st.dev/community/components
- [P] Figma, templates de dashboard: https://www.figma.com/templates/dashboard-designs/
- [I] Figma Community, Dashboards UI kit (403): https://www.figma.com/community/file/1135477961222225742/dashboards-ui-kit/
- [L] Awwwards, dashboards (só a listagem): https://www.awwwards.com/websites/dashboard/
- [P] Page Flows (home; telas exigem assinatura): https://pageflows.com/

**Componentes, gráficos, fontes e ícones**
- [L] shadcn/ui, Vite: https://ui.shadcn.com/docs/installation/vite
- [L] shadcn/ui, Tailwind v4: https://ui.shadcn.com/docs/tailwind-v4
- [L] shadcn/ui, Theming: https://ui.shadcn.com/docs/theming
- [P] shadcn/ui, Chart: https://ui.shadcn.com/docs/components/chart
- [L] shadcn/ui, Sidebar: https://ui.shadcn.com/docs/components/sidebar
- [L] shadcn/ui, Data table: https://ui.shadcn.com/docs/components/data-table
- [L] shadcn/ui, Blocks: https://ui.shadcn.com/blocks
- [L] Recharts (GitHub): https://github.com/recharts/recharts
- [P] Recharts, releases: https://github.com/recharts/recharts/releases
- [I] npm, recharts (403): https://www.npmjs.com/package/recharts
- [L] Tailwind CSS v4, theme: https://tailwindcss.com/docs/theme
- [P] Inter: https://rsms.me/inter/
- [L] IBM Plex: https://github.com/IBM/plex
- [L] Lucide, licença: https://lucide.dev/license
- [L] Lucide React: https://lucide.dev/guide/packages/lucide-react

**Acessibilidade e mobile**
- [L] WCAG 2.2, 2.5.8 Target Size (Minimum): https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html
- [L] WCAG 2.2, 1.4.11 Non-text Contrast: https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html
- [L] WCAG 2.2, 2.4.13 Focus Appearance: https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance.html
- [L] Android, Navigation bar: https://developer.android.com/develop/ui/compose/components/navigation-bar
- [I] Material 3, Navigation bar (só JS): https://m3.material.io/components/navigation-bar/guidelines
- Viewport do S25 Ultra: **não lido**. Só um trecho de resultado de busca apontando para https://yesviz.com/devices/samsung-s25-ultra/ (cerca de 412×891, DPR 3,5). A medir no aparelho.

**Projeto**
- `DOCUMENTO_MESTRE.md` e `docs/DECISOES.md` em `13511ff6c915cca3b6f86265de7b7307eec85493`.
- Código do app em `bd436606b648acb2ba25c33dc79ab6526779834e`: `src/App.tsx`, `src/index.css`, `src/app/navigation.ts`, `src/components/finance/financeStyles.ts`, `src/components/inventory/InventorySection.tsx`, `src/components/Icons.tsx`, `package.json`.
