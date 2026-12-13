# Modelagem fundacional do banco e contratos (FND-03)

**Status:** proposta implementada na fundação (`feat/fnd-03`) para revisão técnica.

**Referências:** [DOCUMENTO_MESTRE.md](../DOCUMENTO_MESTRE.md) (v0.3.1), [ARQUITETURA.md](ARQUITETURA.md), [DECISOES.md](DECISOES.md) e [FND-02](../supabase/migrations/20261211000100_fnd02_companies_and_memberships.sql).

Este documento define o modelo relacional fundacional do Hardware Manager, as migrations aditivas da FND-03, a fronteira de autorização e integridade no PostgreSQL 17, o contrato interno de comandos idempotentes, as regras de precisão monetária e temporal (incluindo o contrato de histórico legado) e o mapeamento das decisões financeiras que permanecem abertas para aprovação de Cássio.

---

## 1. Mapa conceitual para físico

A FND-03 preserva integralmente a fundação de identidade da FND-02 e adiciona apenas o núcleo mínimo de aquisições, unidades físicas, histórico de eventos e infraestrutura interna de comandos idempotentes.

| Conceito no Documento Mestre (Seção 6) | Objeto físico no PostgreSQL | Etapa | Papel e responsabilidade |
|---|---|---|---|
| `organizations` | `public.companies` | FND-02 (preservado) | Fronteira raiz de empresa (`id`, `name`, `timezone` padrão `America/Sao_Paulo`). |
| `memberships` | `public.company_memberships` | FND-02 (preservado) | Vínculo único `(company_id, user_id)` com `role = 'owner'` e `status in ('active', 'revoked')`. |
| `acquisitions` | `public.acquisitions` | **FND-03** | Raiz analítica de um lote adquirido (PC completo, kit, lote ou peça avulsa), com data de competência separada do instante de registro e valor contratado opcional em centavos de BRL. |
| `inventory_items` | `public.inventory_items` | **FND-03** | Unidade física individual com identidade própria (`id`), SKU único por empresa (`sku`, unicidade insensível a maiúsculas/minúsculas), vínculo composto com a aquisição de origem e controle de versão otimista. |
| `item_movements` / histórico físico | `public.inventory_item_events` | **FND-03** | Trilha imutável (*append-only*) de eventos físicos e de ciclo de vida de cada unidade, preservando identidade, origem, autor/fonte e separação entre data de negócio e instante do registro. |
| Idempotência e comandos críticos | `internal.command_executions` e funções `internal.*` | **FND-03** | Registro interno (fora da API pública) da identidade de cada comando escopado por `(company_id, command_type, idempotency_key)`, hash SHA-256 do conteúdo normalizado e resposta gravada na mesma transação dos efeitos. |
| `deals`, `deal_lines`, `item_origin_allocations`, `item_cost_entries`, `reservations`, `settlements`, `cash_entries`, `expenses`, `warranties` | *(planejado)* | Fases 2 e 3 | Fluxos operacionais e financeiros que dependem das decisões D-04, D-05, D-06, D-07, D-14 e D-22. |
| `import_batches`, `import_rows`, `legacy_sales_records`, `legacy_period_expenses`, `asset_snapshots` | *(planejado)* | Tarefas `MIG-*` | Preparação, reconciliação e histórico legado separado do fluxo operacional. |

---

## 2. Entidades da FND-03 e responsabilidade por campo

### 2.1 `public.companies` e `public.company_memberships` (FND-02, preservadas)

- A migration `20261211000100_fnd02_companies_and_memberships.sql` não é alterada.
- `public.company_memberships` já garante `UNIQUE (company_id, user_id)`, o que permite que as tabelas da FND-03 referenciem `(company_id, created_by)` e `(company_id, actor_user_id)` com integridade referencial composta por empresa (`ON DELETE RESTRICT`). Assim, mesmo uma gravação administrativa equivocada não consegue atribuir um usuário da Empresa B como autor em um registro da Empresa A, e uma revogação posterior (`status = 'revoked'`) preserva o histórico intacto.

### 2.2 `public.acquisitions`

Representa a raiz analítica de uma entrada de aquisição (`pc`, `kit`, `lot` ou `single_item`).

- **Chave composta de isolamento:** `UNIQUE (company_id, id)` permite FKs compostas de `inventory_items` e `inventory_item_events`.
- **Proteção contra exclusão em cascata:** `company_id` usa `ON DELETE RESTRICT`; tabelas filhas referenciam `(company_id, id)` com `ON DELETE RESTRICT`, bloqueando a exclusão de qualquer aquisição que já possua unidades ou eventos.
- **Separação temporal:**
  - `competence_date` (`date not null`): data de negócio / competência da aquisição no fuso da empresa (`companies.timezone`).
  - `recorded_at` (`timestamptz not null default now()`): instante técnico imutável em que o registro foi persistido.
- **Valor contratado:**
  - `currency_code` (`char(3) not null default 'BRL'`, `CHECK (currency_code = 'BRL')`).
  - `contracted_amount_cents` (`bigint null`, `CHECK (contracted_amount_cents IS NULL OR contracted_amount_cents >= 0)`): valor contratado exato em centavos de BRL. `NULL` representa valor ainda desconhecido/não informado; `0` representa zero explicitamente declarado.
- **Identidade de origem e autoria:** `source_system` (`'app' | 'migration' | 'system'`), `recorded_by_source` (`'user' | 'system' | 'migration'`) e `created_by` (`uuid`, obrigatório quando `recorded_by_source = 'user'`, com FK composta para `company_memberships (company_id, user_id)`).
- **Imutabilidade estrutural:** trigger `BEFORE UPDATE` impede alteração posterior de `company_id` ou `recorded_at`.

### 2.3 `public.inventory_items`

Representa uma **unidade física individual**, mesmo quando várias peças possuem o mesmo modelo.

- **Identidade e SKU:**
  - `id` (`uuid primary key`) independente de marca, modelo ou número de série (`serial_number` é opcional).
  - `sku` (`text not null`, sem espaços nas extremidades, 1 a 64 caracteres).
  - Unicidade por empresa garantida por `UNIQUE (company_id, sku)` e índice único insensível a caixa `UNIQUE (company_id, lower(sku))`. Duas empresas distintas podem utilizar o mesmo SKU; a mesma empresa não pode duplicá-lo (nem mudando maiúsculas/minúsculas).
- **Origem:**
  - `origin_acquisition_id` (`uuid null`) com FK composta `(company_id, origin_acquisition_id) REFERENCES public.acquisitions (company_id, id) ON DELETE RESTRICT`.
  - É `NULL` apenas para cenários futuros sem lote único de entrada direta (como abertura de estoque sem aquisição vinculada ou unidades nascidas de trocas financiadas por múltiplos lotes, que usarão `item_origin_allocations`).
- **Separação entre dados físicos, referência comercial e custo:**
  - Dados físicos: `category`, `title`, `brand`, `model`, `serial_number`, `condition`, `operational_status`, `entry_date` (`date null`, separado de `recorded_at`).
  - `allocated_cost_cents` (`bigint null`, `>= 0`): parcela de custo atribuída em centavos; `NULL` indica alocação pendente/desconhecida e `0` indica zero declarado — não impõe fórmula de rateio antes de D-04.
  - `listed_price_cents` (`bigint null`, `>= 0`): preço anunciado atual de referência — nunca é confundido com receita nem custo.
- **Concorrência otimista:** `version` (`integer not null default 1`) preparado para verificação de versão em comandos futuros.
- **Proteção contra exclusão em cascata:** `UNIQUE (company_id, id)` referenciado por `inventory_item_events` com `ON DELETE RESTRICT`.

### 2.4 `public.inventory_item_events`

Representa o **histórico imutável (*append-only*) de eventos físicos e de ciclo de vida** de uma unidade.

- **Integridade referencial composta:**
  - `(company_id, item_id) REFERENCES public.inventory_items (company_id, id) ON DELETE RESTRICT`
  - `(company_id, acquisition_id) REFERENCES public.acquisitions (company_id, id) ON DELETE RESTRICT`
  - `(company_id, actor_user_id) REFERENCES public.company_memberships (company_id, user_id) ON DELETE RESTRICT`
  - `(company_id, command_execution_id) REFERENCES internal.command_executions (company_id, id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED`
- **Preservação de identidade, origem, autor e tempo:**
  - `event_type` distingue aquisição, inspeção, mudança de estado, manutenção, reserva, saída física, troca, devolução, descarte e nota de ajuste.
  - `business_date` (`date not null`) é armazenado separadamente de `recorded_at` (`timestamptz not null default now()`).
  - `actor_source` (`'user' | 'system' | 'migration'`) e `actor_user_id` identificam quem ou qual fonte registrou o evento.
- **Imutabilidade física:** trigger `BEFORE UPDATE OR DELETE` bloqueia qualquer alteração ou exclusão de eventos já gravados. Correções futuras devem criar eventos compensatórios referenciando o evento anterior (alinhado ao princípio de não sobrescrever histórico e à D-14).
- **Separação de responsabilidades:** `inventory_item_events` registra fatos físicos e de ciclo de vida; **não** é razão financeira, **não** armazena entradas de caixa e **não** substitui obrigações ou lançamentos de custo.

---

## 3. Evolução revisável: aquisição, negociações e trocas multi-lote

### 3.1 Ligação entre aquisição e futuras negociações com fonte única de valor contratado

Para evitar duas fontes independentes e divergentes para o valor contratado (Documento Mestre Seção 6 e Arquitetura):

```mermaid
flowchart LR
  C["public.companies"] --> A["public.acquisitions (raiz analítica do lote)"]
  C --> D["public.deals (futuro · Fase 3)"]
  D --> DL["public.deal_lines (valores comerciais contratados)"]
  A -. "1:0..1 futuro via (company_id, origin_deal_id)" .-> D
  A --> I["public.inventory_items (unidades físicas)"]
  I --> E["public.inventory_item_events (eventos físicos append-only)"]
```

**Proposta revisável (fonte única por modo, sem duplicação):**

1. **Na fundação (FND-03 / Fase 2 antes de `deals`):** `public.acquisitions` mantém `contracted_amount_cents` diretamente para aquisições simples e lotes em abertura.
2. **Ao introduzir `deals` e `deal_lines` na Fase 3 (vendas, trocas e compras compostas/com troca):**
   - `acquisitions` recebe coluna opcional `origin_deal_id uuid` com FK composta `(company_id, origin_deal_id) REFERENCES public.deals (company_id, id) ON DELETE RESTRICT` e `UNIQUE (company_id, origin_deal_id)`.
   - **Regra de fonte única de valor contratado:**
     - Quando `origin_deal_id IS NOT NULL`, a fonte autoritativa do valor comercial contratado são as `deal_lines` (e eventuais ajustes explícitos) do `deal` de origem; `acquisitions.contracted_amount_cents` **não** é mantido como segunda coluna editável divergente (fica `NULL` sob `CHECK ((origin_deal_id IS NULL) OR (contracted_amount_cents IS NULL))` ou é migrado para uma *view* analítica que lê `deal_lines` quando há `origin_deal_id`).
     - Quando `origin_deal_id IS NULL` (abertura ou lote legado sem negociação detalhada), `acquisitions.contracted_amount_cents` permanece como única fonte.
   - **Alternativa avaliada:** criar sempre um `deal` de tipo `'purchase'` para 100% das aquisições e remover a coluna de valor de `acquisitions`, expondo o valor contratado apenas via consulta sobre `deal_lines`. Essa alternativa unifica ainda mais o modelo na Fase 3, ao custo de acoplar a Fase 2 (`EST/AQS`) à tabela `deals`. A opção híbrida acima permite entregar a Fase 2 de forma limpa e migrar sem perda nem duplicação na Fase 3.

### 3.2 Futuras trocas com várias unidades e vários lotes de origem

Para suportar trocas N:M (várias peças entregues, várias peças recebidas e eventual volta em dinheiro) **sem pares fixos 1:1** e **sem duplicação de resultados**:

```mermaid
flowchart TD
  A1["Aquisição Lote 1"] --> U1["Unidade Entregue A"]
  A2["Aquisição Lote 2"] --> U2["Unidade Entregue B"]
  U1 --> DL_OUT1["deal_lines (direction = 'out')"]
  U2 --> DL_OUT2["deal_lines (direction = 'out')"]
  DL_OUT1 --> DEAL["deals (type = 'trade', volta opcional em settlements/cash_entries)"]
  DL_OUT2 --> DEAL
  DEAL --> DL_IN1["deal_lines (direction = 'in')"]
  DEAL --> DL_IN2["deal_lines (direction = 'in')"]
  DL_IN1 --> N1["Nova Unidade Recebida X"]
  DL_IN2 --> N2["Nova Unidade Recebida Y"]
  N1 --> ALLOC["item_origin_allocations (futuro · fração/centavos por lote de origem)"]
  N2 --> ALLOC
  A1 -. "rastreabilidade consolidada" .-> ALLOC
  A2 -. "rastreabilidade consolidada" .-> ALLOC
```

- **Sem pares fixos 1:1:** `deals` agrupa todas as entradas (`direction = 'in'`) e saídas (`direction = 'out'`) da mesma negociação em `deal_lines`. Nenhuma unidade recebida exige uma FK direta para uma única unidade entregue.
- **Linhagem multi-lote sem dupla contagem:** `item_origin_allocations` (a ser criada após fechamento de D-07) relaciona `(company_id, item_id, acquisition_id, source_deal_id)` com peso/fração exata (ex.: basis points ou razão exata de centavos) sujeita ao invariante de soma = 100% por unidade alocada e proibição de ciclos de descendência. Assim, uma mesma unidade nunca atribui 100% do seu valor a dois lotes diferentes.
- **Separação estrita de camadas:**
  1. **Origem / linhagem** (`origin_acquisition_id` + futuro `item_origin_allocations`): responde "de qual(is) aquisição(ões) veio o capital deste item".
  2. **Eventos físicos** (`inventory_item_events`): registra `traded_out` nos itens entregues e `traded_in` nos itens recebidos, sem duplicar estoque.
  3. **Valores monetários** (futuros `deal_lines`, `item_cost_entries`, `settlements`, `cash_entries`): separa valor acordado da troca (não entra no caixa), volta monetária (entra no caixa apenas na liquidação efetiva) e custo atribuído aos novos itens.

---

## 4. Autorização no banco (RLS, grants mínimos e schema `internal`)

| Schema / Objeto | Exposto na API PostgREST? | `anon` | `authenticated` | `service_role` / administrativo |
|---|---|---|---|---|
| `public.companies` | Sim (FND-02) | Sem acesso (`REVOKE ALL`) | Apenas `SELECT` na própria empresa com vínculo `active` | Acesso administrativo (respeita FKs e triggers) |
| `public.company_memberships` | Sim (FND-02) | Sem acesso | Apenas `SELECT` do próprio vínculo `active` | Acesso administrativo |
| `public.acquisitions` | Sim (**FND-03**) | Sem acesso | Apenas `SELECT` da empresa com vínculo `active`; **sem escrita direta** | Acesso administrativo (respeita FKs compostas e `RESTRICT`) |
| `public.inventory_items` | Sim (**FND-03**) | Sem acesso | Apenas `SELECT` da empresa com vínculo `active`; **sem escrita direta** | Acesso administrativo (respeita FKs compostas, SKU único e `RESTRICT`) |
| `public.inventory_item_events` | Sim (**FND-03**) | Sem acesso | Apenas `SELECT` da empresa com vínculo `active`; **sem escrita direta** | Apenas `INSERT` administrativo (trigger bloqueia `UPDATE`/`DELETE`) |
| `internal.*` (`command_executions` e funções internas) | **Não** (`api.schemas = ["public", "graphql_public"]`) | Sem acesso (`REVOKE ALL` no schema, tabela e funções) | Sem acesso (`REVOKE ALL` no schema, tabela e funções) | Uso interno pelo banco/serviço privilegiado |

- Todas as tabelas de `public` possuem `ENABLE ROW LEVEL SECURITY` e `FORCE ROW LEVEL SECURITY`.
- Todas as funções da FND-03 vivem no schema `internal`, com `SET search_path = pg_catalog`, nomes totalmente qualificados e `REVOKE ALL FROM PUBLIC, anon, authenticated`.
- **Visitante (`anon`)**, **usuário autenticado sem vínculo** e **membro revogado (`status = 'revoked'`)** não obtêm acesso a nenhum dado operacional.
- **Escrita direta do cliente (`INSERT`, `UPDATE`, `DELETE`)** falha explicitamente por ausência de `GRANT` e ausência de *policies* de escrita até que os comandos de negócio autorizados sejam introduzidos nas tarefas operacionais.

---

## 5. Contrato interno de comandos, idempotência e concorrência

Implementado na migration `20261211000300_fnd03_internal_command_idempotency.sql`, inteiramente no schema `internal` (sem expor RPCs públicos de estoque, vendas ou pagamentos):

1. **Escopo da chave:** `UNIQUE (company_id, command_type, idempotency_key)` em `internal.command_executions`.
2. **Normalização e comparação de conteúdo:**
   - `internal.compute_command_request_hash(jsonb)` gera o SHA-256 hexadecimal (usando `pg_catalog.sha256`, sem extensões adicionais) sobre o texto canônico do `jsonb` (chaves ordenadas deterministicamente e sem espaços irrelevantes).
   - A identidade do solicitante (`actor_source`, `actor_user_id`) também é verificada junto ao `request_hash`, impedindo que outro ator reutilize a chave de outra tentativa.
3. **Execução atômica e serialização concorrente (`internal.begin_idempotent_command` + `internal.complete_idempotent_command`):**
   - Valida autorização explícita: quando `actor_source = 'user'`, exige vínculo `active` em `public.company_memberships` para `(company_id, actor_user_id)` (falha com `SQLSTATE '42501'` se ausente ou revogado).
   - Adquire bloqueio transacional consultivo `pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(company_id || ':' || command_type || ':' || idempotency_key, 0))`, serializando tentativas simultâneas para a mesma chave na mesma empresa/comando sem travar outras empresas ou outras chaves.
   - Se já houver execução confirmada:
     - Mesmo `request_hash` e mesmo ator → retorna `status = 'replayed'`, `execution_id` e `response_payload` originais sem repetir efeitos.
     - Conteúdo ou ator divergente → falha com `SQLSTATE 'P0409'` (`idempotency_conflict`) e não grava efeitos.
   - Se não houver execução anterior:
     - Os efeitos de domínio (ex.: `INSERT INTO public.inventory_item_events` com `command_execution_id`) e o registro final em `internal.command_executions` ocorrem **na mesma transação PostgreSQL**.
     - Em caso de falha em qualquer etapa, o `ROLLBACK` desfaz efeitos e chave juntos; uma tentativa posterior válida pode reutilizar a chave sem deixar resíduos.
   - `internal.command_executions` é protegido por trigger *append-only* (`UPDATE` e `DELETE` proibidos).
4. **Primitiva interna executável de validação (`internal.record_inventory_item_event`):**
   - Função estritamente interna (`internal`, fora do PostgREST) que demonstra o padrão completo na mesma transação: `begin_idempotent_command` → `SELECT ... FOR UPDATE` na unidade alvo (ordem determinística por `(company_id, item_id)`) → inserção do evento em `public.inventory_item_events` → `complete_idempotent_command`.
   - Permite exercitar no banco real tanto reprocessamento idempotente, rejeição de payload divergente, rollback atômico quanto **duas confirmações concorrentes simultâneas**.

---

## 6. Precisão monetária, fronteira de serialização e contrato de histórico legado

### 6.1 Precisão monetária (centavos de BRL) e fronteira de serialização

- **Armazenamento no PostgreSQL:** `bigint` representando centavos inteiros de BRL (`100` = `R$ 1,00`; `350000` = `R$ 3.500,00`). Nunca usar `real`, `double precision` ou ponto flutuante binário para valores monetários. Para futuros percentuais/taxas, adotar `numeric` exato ou *basis points* inteiros.
- **Distinção semântica obrigatória:**
  - `NULL` = valor **ausente / desconhecido** (ex.: custo ainda não alocado, dado legado incompleto). Nunca converter `NULL` em `0` no banco, na API ou nos cálculos.
  - `0` = **zero declarado** (sobrevive intacto ao armazenamento, à leitura e à serialização JSON).
- **Fronteira de serialização (`Postgres` ↔ `PostgREST / pg` ↔ `TypeScript`):**
  - Drivers PostgreSQL (`pg`) retornam `bigint` como `string` decimal (ex.: `"350000"`, `"0"`), enquanto o PostgREST serializa números inteiros em JSON (`350000`, `0`) ou `null`.
  - O contrato em [src/domain/contracts.ts](../src/domain/contracts.ts) define `MoneyCents` e os parsers `parseMoneyCents` / `parseOptionalMoneyCents`, que aceitam apenas inteiros seguros (`Number.isSafeInteger`, até ±R$ 90 trilhões em centavos) ou strings inteiras exatas (`^-?\d+$`), rejeitando qualquer decimal fracionário, `NaN`, `Infinity` ou texto vazio tratado como zero.

### 6.2 Granularidade temporal e contrato do histórico legado (preparado para `MIG-*`)

As tabelas de preparação (`import_batches`, `import_rows`) e de histórico legado (`legacy_sales_records`, `legacy_period_expenses`, `asset_snapshots`) ficam fora das migrations da FND-03 e serão criadas nas tarefas `MIG-*`. O contrato de dados já fica fechado e tipado em [src/domain/contracts.ts](../src/domain/contracts.ts):

| Estado (`date_precision`) | `business_date` | `competence_year` | `competence_month` | Uso e invariante |
|---|---|---|---|---|
| `'exact_date'` | `YYYY-MM-DD` (obrigatório) | Obrigatório (igual ao ano de `business_date`) | `1..12` (igual ao mês de `business_date`) | Operações com data exata conhecida. Elegível para giro/idade quando entrada e saída forem exatas. |
| `'month_only'` | **`NULL` obrigatório** | Obrigatório | `1..12` (obrigatório) | Planilhas mensais legadas (ex.: `Março/2026`). **Nunca preencher dia `01` fictício.** Entra em série mensal legada, mas fica excluído de giro em dias e de comparações parciais diárias. |
| `'unknown'` | **`NULL` obrigatório** | **`NULL` obrigatório** | **`NULL` obrigatório** | Linhas incompletas ou estoque inicial sem data de entrada conhecida. Sinalizado como indisponível até complemento manual. |

- **Proveniência obrigatória por linha importada:** `file_name`, `content_sha256`, `sheet_name`, `row_number`, `mapping_version`, `imported_by`, `imported_at` e `validation_status`.
- **Separação estrutural:** histórico legado confirmado não se mistura automaticamente às tabelas operacionais (`acquisitions`, `inventory_items`, `inventory_item_events`), não gera caixa fictício e não cria unidades físicas artificiais sem confirmação explícita na etapa `MIG-*`.

---

## 7. Decisões em aberto que afetam a modelagem (não antecipadas em FND-03)

As regras já confirmadas por Cássio em [DECISOES.md](DECISOES.md) estão preservadas: lucro no mês da venda, gasto de compra no mês da aquisição, separação entre competência e data de pagamento efetivo, troca 1:1 com lucro na revenda e volta abatendo recuperação na data efetiva.

As decisões abaixo permanecem **abertas** e **não foram fixadas** nas migrations da FND-03:

| Decisão | O que permanece em aberto | Alternativas de modelagem afetadas | Como a FND-03 acomoda sem travar |
|---|---|---|---|
| **D-04 · Alocação de custo** | Regra final para frete de compra, testes/reparos pré-venda e validação de alocação manual vs maior resto proporcional. | (A) Somar custos diretos na base distribuível do lote antes do rateio; (B) manter `item_cost_entries` por unidade com vínculo opcional ao lote e cálculo consolidado em consulta. | `acquisitions.contracted_amount_cents` e `inventory_items.allocated_cost_cents` aceitam `NULL` (pendente) ou `>= 0` (incluindo `0` declarado), sem trigger impondo soma obrigatória nem fórmula fixa de rateio. |
| **D-05 · Despesas diretas, taxas e pós-venda** | Apropriação de reparo pós-venda, capitalização de manutenção pré-venda e deduções de desconto/taxa/frete de venda. | (A) Eventos de despesa vinculados a item/lote/venda com flag de classificação (`capitalized` vs `period_expense`); (B) tabela dedicada `item_cost_entries` alimentada por política configurada após aceite. | `inventory_item_events` registra apenas eventos físicos/operacionais, sem embutir valores financeiros nem fórmulas de margem. |
| **D-07 · Trocas com várias unidades e vários lotes** | Rateio de custo e volta entre M unidades recebidas, tratamento de volta > custo, volta pendente e divisão quando saídas vêm de lotes diferentes. | (A) Rateio proporcional aos valores atribuídos confirmados com maior resto em centavos e tabela `item_origin_allocations`; (B) restrição inicial a 1 lote de origem na primeira entrega de trocas, evoluindo para N lotes com confirmação explícita. | `inventory_items.origin_acquisition_id` é opcional e não existe FK rígida 1:1 entre itens trocados, deixando caminho livre para `deals`, `deal_lines` e `item_origin_allocations`. |
| **D-14 · Devolução, estorno e descarte** | Competência de ajustes pós-venda, base de custo na reintegração de unidade devolvida e tratamento de perda parcial/integral no descarte. | (A) Eventos compensatórios no mês do evento confirmado referenciando a venda original; (B) reabertura de novo ciclo na unidade mantendo histórico do ciclo anterior. | `inventory_item_events` é estritamente *append-only* (`UPDATE`/`DELETE` bloqueados) e `inventory_items` já prevê os estados `returned_for_inspection` e `discarded` sem embutir reversão financeira automática. |
| **D-22 · Recuperação do investimento** | Critério definitivo do denominador em compras parceladas (capital contratado vs principal efetivamente pago) e em compras com contraprestação não monetária (troca). | (A) Expor ambos os referenciais (desembolsado e contratado) e usar capital contratado na data definitiva; (B) incluir valor acordado de itens entregues como base de capital em compras com troca. | A FND-03 separa `competence_date` (negócio) de `recorded_at` (sistema) e guarda `contracted_amount_cents` separado das futuras tabelas de obrigações (`settlements`) e caixa efetivo (`cash_entries`). |

---

## 8. Extensão operacional da EST-01 (aquisições, unidades físicas e alocação D-04)

Implementada nas migrations estritamente aditivas `20261211000400_est01_acquisitions_and_cost_allocation.sql`, `20261211000500_est01_review_hardening.sql` e `20261211000600_est01_reconciliation_tombstone.sql`, preservando integralmente as migrations da FND-02 e da FND-03 e mantendo fora de escopo `D-05` (custos diretos na base), `FIN-01`, `EST-02`, `EST-03` e `NEG`.

### 8.1 Colunas, triggers e objetos internos aditivos

- **`public.acquisitions`:** adiciona `cost_allocation_method` (`'manual' | 'proportional' | null`) e `cost_allocated_at` (`timestamptz | null`), com *check constraint* de coerência (`cost_allocated_at` só pode ser preenchido junto com `cost_allocation_method` e `contracted_amount_cents IS NOT NULL`).
- **Proteção do histórico de custos confirmados:**
  - `trg_acquisitions_protect_confirmed_cost` (`BEFORE UPDATE` em `public.acquisitions`) rejeita alteração de `cost_allocated_at`, `cost_allocation_method` ou `contracted_amount_cents` após a confirmação inicial (`SQLSTATE '42501'`).
  - `trg_inventory_items_protect_confirmed_cost` (`BEFORE UPDATE` em `public.inventory_items`) rejeita sobrescrita silenciosa de `allocated_cost_cents` após confirmado (`SQLSTATE '42501'`).
- **Objetos privados no schema `internal`:**
  - `internal.company_sku_counters` (com `RLS`, `FORCE RLS` e `REVOKE ALL FROM PUBLIC, anon, authenticated`) e `internal.next_inventory_sku(company_id, category)` garantem SKUs únicos por empresa mesmo para componentes idênticos e sob concorrência.
  - `internal.parse_jsonb_safe_bigint` valida inteiros exatos sem frações nem notação científica dentro do intervalo seguro (`0..9007199254740991`).
  - `internal.allocate_cost_proportional(total_cents, weights[])` executa o método do maior resto em `numeric` exato com desempate determinístico pela ordem das unidades (ex.: `100` centavos em `[1, 1, 1]` → `[34, 33, 33]`).

### 8.2 RPCs públicos restritos e matriz de privilégios

As tabelas `public.acquisitions`, `public.inventory_items` e `public.inventory_item_events` permanecem **somente leitura (`SELECT`)** para `authenticated` e inacessíveis para `anon`. Toda escrita operacional da EST-01 passa exclusivamente por duas RPCs `SECURITY DEFINER` com `SET search_path = pg_catalog`, derivando o ator exclusivamente de `auth.uid()` e exigindo vínculo `active` na empresa alvo:

| Função (`public`) | Finalidade única | `PUBLIC` / `anon` | `authenticated` | Garantias transacionais |
|---|---|---|---|---|
| `public.create_acquisition_with_items(...)` | Cadastrar aquisição (`pc`, `kit`, `lot`, `single_item`), unidades físicas, eventos `'acquired'` e alocação inicial (`manual`, `proportional`, `pending` ou `unknown_cost`) | **Revogado** (`REVOKE ALL`) | `EXECUTE` (valida `auth.uid()` + vínculo `active`) | Mesma transação com `internal.begin_idempotent_command` / `complete_idempotent_command`, validação de soma/pesos/faixa no servidor e rollback completo se qualquer unidade falhar. |
| `public.complete_acquisition_cost_allocation(...)` | Concluir a **primeira** alocação pendente (`manual` ou `proportional`) de uma aquisição com `contracted_amount_cents IS NOT NULL` e todas as unidades ainda nulas | **Revogado** (`REVOKE ALL`) | `EXECUTE` (valida `auth.uid()` + vínculo `active`) | Lock determinístico da aquisição e das unidades (`ORDER BY id FOR UPDATE`), gravação atômica de custos + eventos imutáveis `'adjustment_note'` com `command_execution_id` e bloqueio (`42501`) contra segunda alocação. |
| `public.get_idempotent_command_result(...)` | Reconciliar somente leitura o estado de um comando idempotente (`completed`, `in_progress`, `abandoned`, `not_found`) via `pg_try_advisory_xact_lock` na mesma chave | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY DEFINER`; valida `auth.uid()`, vínculo `active` e `actor_user_id = auth.uid()`) | Restrita à própria empresa e ao próprio ator autenticado; ausência de recibo (`not_found` ou `in_progress`) mantém o resultado incerto e nunca libera edição sozinha. |
| `public.abandon_idempotent_command(...)` | Encerrar definitivamente no servidor uma chave de comando incerta (`tombstone` `status = 'abandoned'`) com coordenação pela mesma chave (`pg_advisory_xact_lock`) | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY DEFINER`; valida `auth.uid()`, vínculo `active` e autoria) | Aguarda tentativa em curso; se já confirmou, devolve o recibo sem abandonar; se não gravou, registra `abandoned` imutável impedindo que chegadas atrasadas gravem depois (`SQLSTATE P0410`). |
| `public.list_company_acquisitions_summary(...)` | Listar páginas de aquisições (`limit <= 500`, `offset >= 0`) com contagem e soma agregada completas de unidades no banco | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY INVOKER`; aplica RLS nativamente) | Evita truncamento em 1.000 linhas do PostgREST e evita URLs com lista de IDs, preservando isolamento por empresa. |

---

## 9. Extensão operacional da EST-02 (consulta de estoque e alteração auditável de preço anunciado)

Implementada nas migrations estritamente aditivas `20261211000700_est02_inventory_query_and_price_change.sql` e `20261211000800_est02_review_hardening.sql` (sinalização de idade indisponível `future_exit_date` quando a data de saída excede a data de negócio — CA-14), preservando integralmente as migrations de FND-02, FND-03 e EST-01 (`20261211000100` a `20261211000600`) sem alterar tabelas, colunas, constraints ou triggers existentes.

### 9.1 Índices aditivos (RNF-08)

- `idx_inventory_items_company_condition` em `public.inventory_items (company_id, condition)`.
- `idx_inventory_items_company_listed_price` parcial em `public.inventory_items (company_id, listed_price_cents) WHERE listed_price_cents IS NOT NULL`.

### 9.2 RPCs públicos restritos e matriz de privilégios

As tabelas `public.acquisitions`, `public.inventory_items` e `public.inventory_item_events` permanecem somente leitura (`SELECT`) para `authenticated` e inacessíveis para `anon`. A escrita do preço anunciado passa exclusivamente pela RPC autorizada:

| Função (`public`) | Finalidade única | `PUBLIC` / `anon` | `authenticated` | Garantias transacionais e de isolamento |
|---|---|---|---|---|
| `public.query_company_inventory(...)` | Consultar estoque filtrado (busca literal por modelo, marca, categoria, título e SKU; origem, condição, situação, idade no fuso da empresa e faixa/zero/ausência de preço), paginado (`limit <= 100`, sem teto de 1.000 linhas do PostgREST), com ordenação estável e totais físico/disponível separados no escopo filtrado e da empresa | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY INVOKER`; exige `auth.uid()` e vínculo `active`, preservando RLS nas tabelas) | Somente leitura; calcula idade no fuso de negócio da empresa sem inventar datas; diferencia preço ausente de zero declarado e custo pendente/desconhecido. |
| `public.change_inventory_item_listed_price(...)` | Atualizar `listed_price_cents` em centavos inteiros e registrar evento imutável `adjustment_note` (`details.action = 'listed_price_change'`) com valor anterior, valor novo, ator (`auth.uid()`) e data de negócio | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY DEFINER`; exige `auth.uid()` e vínculo `active`) | Mesma transação com `internal.begin_idempotent_command` / `complete_idempotent_command`, lock `FOR UPDATE` na unidade, controle otimista de concorrência (`p_expected_version`, `SQLSTATE P0411`), bloqueio de unidades em saída (`sold`, `traded`, `discarded`) e preservação integral de custo atribuído, status físico, caixa e resultado realizado. |
| `public.get_idempotent_command_result(...)` e `public.abandon_idempotent_command(...)` | Estendem a lista de `command_type` aceitos para incluir `'change_inventory_item_listed_price'`, mantendo intactas assinaturas, retornos e contratos da EST-01 | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY DEFINER`; valida `auth.uid()`, vínculo `active` e autoria) | Coordenação pela mesma chave (`pg_try_advisory_xact_lock` / `pg_advisory_xact_lock`) e tombstone imutável `'abandoned'` (`SQLSTATE P0410`). |

---

## 10. Extensão operacional da EST-03 (inspeção, avarias, testes, manutenção e custos diretos pré-venda D-05)

Implementada nas migrations estritamente aditivas `20261211000900_est03_inspection_maintenance_and_direct_costs.sql` e `20261211001000_est03_review_hardening.sql` (rejeição estrita de categoria, gravidade, descrição ou ação obrigatória ausente/nula em avarias antes de gravar evento ou incrementar versão, e validação do limite seguro acumulado de `9007199254740991` centavos tanto em `record_inventory_item_technical_event` quanto em `complete_acquisition_cost_allocation` e em triggers internos de defesa em profundidade), preservando `allocated_cost_cents` como custo atribuído da compra e mantendo lançamentos de caixa (`FIN-01`), fretes, custos compartilhados, pós-venda, fotos privadas (`EST-04`) e negociações (`NEG`) fora de escopo.

### 10.1 Tabela aditiva `public.item_cost_entries` (append-only)

- Armazena gastos diretos confirmados com testes (`'pre_sale_testing'`) ou reparos/manutenção pré-venda (`'pre_sale_maintenance'`) em centavos inteiros de BRL (`amount_cents >= 0`, distinguindo ausência de registro de zero declarado `0`).
- **Fonte autoritativa única por evento:** `UNIQUE (company_id, source_event_id)` com FKs compostas (`ON DELETE RESTRICT`) para `inventory_items (company_id, id)`, `inventory_item_events (company_id, id)`, `company_memberships (company_id, user_id)` e `internal.command_executions (company_id, id)`.
- **Imutabilidade e RLS:** trigger `trg_item_cost_entries_append_only` bloqueia `UPDATE` e `DELETE`; `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated` e `GRANT SELECT TO authenticated` restrito ao vínculo `active` via `(select auth.uid())`.

### 10.2 RPCs e matriz de privilégios atualizada

| Função (`public`) | Finalidade única | `PUBLIC` / `anon` | `authenticated` | Garantias transacionais e de isolamento |
|---|---|---|---|---|
| `public.record_inventory_item_technical_event(...)` | Registrar inspeção, abertura física, testes, avaria, resolução/reclassificação de avaria vinculada ao evento original, início/conclusão de manutenção e eventual custo direto pré-venda (`item_cost_entries`) | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY DEFINER`; exige `auth.uid()` e vínculo `active`) | Mesma transação com `internal.begin_idempotent_command` / `complete_idempotent_command`, lock `FOR UPDATE` na unidade, controle otimista (`p_expected_version`, `SQLSTATE P0411`), bloqueio em `reserved`/`sold`/`traded`/`discarded`, validação de transições explícitas, preservação de `allocated_cost_cents` e rollback atômico. |
| `public.query_company_inventory(...)` | Mantém a mesma assinatura da EST-02 e agrega `direct_cost_cents`, `direct_cost_entry_count` e `total_cost_cents` a partir de `public.item_cost_entries` (`total_cost_cents` permanece `NULL` quando `allocated_cost_cents IS NULL`) | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY INVOKER`; aplica RLS nativamente) | Somente leitura; diferencia custo de aquisição, custos diretos pré-venda e custo total sem inventar base pendente ou desconhecida. |
| `public.get_idempotent_command_result(...)` e `public.abandon_idempotent_command(...)` | Passam a aceitar `'record_inventory_item_technical_event'` preservando contratos e retornos da EST-01/EST-02 | **Revogado** (`REVOKE ALL`) | `EXECUTE` (`SECURITY DEFINER`; valida `auth.uid()`, vínculo `active` e autoria) | Coordenação por chave e tombstone imutável `'abandoned'` (`SQLSTATE P0410`). |

## 11. Financeiro de compras e caixa efetivo (FIN-01)

As migrations `20261211001100_fin01_payables_expenses_and_cash.sql` e `20261211001200_fin01_review_hardening.sql` introduzem os registros financeiros e a busca paginada de custos diretos elegíveis.

- `acquisitions` preserva o valor contratado e declara frete adicional, incluído ou ausente. A base distribuível inclui o frete adicional uma vez. Obrigações anteriores à FIN-01 exigem registro explícito.
- `financial_obligations` contém valor devido em centavos, saldo e origem. `financial_settlements` e `cash_entries` preservam a trilha efetiva com vínculo único por liquidação. Atualização de saldo, liquidação e caixa ocorrem na mesma transação. Vínculos compostos por empresa preservam autoria e origem. Liquidação de custo direto reutiliza o lançamento da EST-03.
- Tabelas financeiras usam RLS e FORCE RLS, com leitura vinculada à empresa e gravações por RPC autorizada. `create_financial_obligation` e `record_financial_settlement` validam a sessão, escopo, idempotência e limites. `query_unlinked_direct_costs` é de leitura, com SECURITY INVOKER, vínculo ativo, ordenação estável e busca literal. Execução concedida a `authenticated`.
- `query_company_financial_overview` separa vencimentos e obrigações de movimentos efetivos. Totais agregados usam inteiros serializados como texto e chegam ao domínio TypeScript como `bigint`. Sem saldo inicial conciliado, o painel mostra o líquido dos movimentos registrados.
