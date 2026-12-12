# MIG-03 · Contrato aditivo de abertura e conciliação

Base técnica `c17427e013163c5535042f735625ffa670d5f475` (`origin/feat/neg-04`, NEG-04 aprovada), branch de trabalho `feat/mig-03`. Referências: `origin/docs/equipe-frontend:docs/tarefas/MIG-03-PREPARACAO.md` (sem merge), RF-10 §3.10.4 em [DOCUMENTO_MESTRE.md](../../DOCUMENTO_MESTRE.md), CA-29, CA-31 e CA-43, D-11/D-18 em [DECISOES.md](../DECISOES.md) e o contrato [MIG-02](MIG-02-CONTRATO.md).

O contrato `mig-03-contract.v3` está em `src/migration/` (`openingTypes.ts`, `openingDomain.ts` e `index.ts`). `MigrationOpeningReviewService` expõe somente a prévia e a consulta de estado ao frontend. `createSupabaseMigrationOpeningReviewService` implementa as duas consultas sobre a migration `20261211002200_mig03_opening_review.sql` (§4.2). A ligação no App e a gravação ficam para incrementos próprios. A gravação segue vinculada às decisões da seção 5 e, para a versão inicial, aos padrões registrados em [MIG-03-EFETIVACAO](MIG-03-EFETIVACAO.md) §1 (revisão de Cássio pendente). O esquema de persistência (`20261211002400`) e o plano do comando `confirm_migration_opening` estão nesse documento.

---

## 1. Fronteiras que o contrato preserva

| Universo | Dono | Como a abertura o trata |
| --- | --- | --- |
| Histórico legado mensal | MIG-02 (`legacy_*`) | Só leitura. A abertura não altera, não apaga e não recria linhas. `month_only` continua sem dia, sem caixa e sem giro. |
| Operação detalhada | NEG | Só leitura (`OperationalSaleSummary`). A abertura nunca cria venda operacional. |
| Caixa e obrigações | FIN | Os saldos são fotografias próprias, **não** `CashEntry` nem obrigação. Nenhuma linha histórica vira movimento, parcela ou recebimento. |
| Patrimônio | MIG-04 | Fora. A abertura não calcula posição líquida e não soma valor de estoque ao caixa (`countsStockValueTwice: false`). |

`OPENING_NON_EFFECTS` declara, como literais `false`, o que a abertura nunca produz: recriar vendas, recebimentos ou despesas anteriores, gerar caixa ou parcelas a partir de linhas mensais, presumir **recebível recebido ou dívida liquidada**, criar reserva ou sinal, deduzir data exata, alimentar giro ou idade, contar o estoque duas vezes, alterar o legado ou o lucro operacional.

## 2. Operações (`MigrationOpeningService`, somente tipos)

| Operação | Entrada | Saída e garantias |
| --- | --- | --- |
| `reviewOpening` | `ReviewOpeningInput`: `companyId`, `cutoff`, `auditFiles`, `stockUnits[]`, `unselectedCandidateUnitsCount`, `balances[]`, `overlapDecisions[]`, `straddlingMonthDecisions[]` | Somente leitura. `ReviewOpeningResult` com `canConfirm`, avaliação por unidade, erros por campo e do lote, `effectSummary`, `consolidatedPreview`, `pendingItems`, `pendingPolicies`, `contentHash`, `reviewContextHash` e `reviewVersion`. |
| `confirmOpening` | Mesmo snapshot + `idempotencyKey`, `expectedReviewVersion`, `userConfirmedEffect: true` | Atômico e idempotente por `(companyId, 'confirm_opening', idempotencyKey)`. `ConfirmOpeningResult` traz o recibo com os IDs efetivamente criados ou vinculados. |
| `checkOpeningCommandResult` / `abandonOpeningCommand` | `(companyId, 'confirm_opening', idempotencyKey)` | **Consulta de resultado** pela mesma chave: `completed` com recibo, `in_progress`, `abandoned` ou `not_found`. Segue o padrão MIG-02. |
| `getOpeningState` | `companyId` | `OpeningStateSnapshot`: corte vigente, resumo de efeitos, pendências e prévia consolidada. Base das telas de pendência. |

Erros (`OpeningErrorCode`): determinísticos são `session_expired`, `forbidden`, `not_found`, `validation`, `review_version_mismatch`, `concurrent_conflict_detected`, `pending_decision_scope`, `opening_already_confirmed`, `idempotency_conflict` e `command_abandoned`. Incertos são `network` e `unknown` (`isUncertainOpeningOutcome`): consultar a **mesma** chave, nunca gerar outra.

### Revisão explícita

Mesmo desenho da MIG-02. `reviewVersion = ${contentHash}.${reviewContextHash}` (formato de `parseMigrationReviewVersion`). Três hashes com papéis separados:

- **`contentHash`** (o que o usuário decidiu): SHA-256 canônico (`canonicalJsonStringify`, ordem de chaves e de listas irrelevante) sobre empresa, corte, `auditFiles`, unidades completas (origem, proveniência, `original`, custo, data, vínculo e reconhecimentos), saldos, decisões de sobreposição e de mês atravessado.
- **`reviewContextHash`** (o que o servidor leu e que muda o resultado ou o efeito exibido): `computeOpeningReviewContextHash` vincula a versão a **valores, critérios, proveniência e versões**, e não apenas a chaves e flags:
  - dia de negócio, fuso e abertura existente;
  - `OPENING_CONTRACT_VERSION`, `OPENING_DETECTION_CRITERIA_VERSION` e os tetos de detecção;
  - a cobertura declarada de cada consulta e, por unidade, sugestões (id + base) e contagem exata ou limite inferior;
  - o estado completo de cada unidade sugerida ou alvo de vínculo (versão, custo, data de entrada, condição, situação, série e origem de abertura);
  - resumos exatos do histórico por recorte, com valores em centavos e impressões digitais das fontes legada e operacional. O servidor calcula os resumos e fornece apenas registros candidatos e amostras limitadas. Os totais monetários entram no hash como inteiros decimais;
  - pares candidatos com base, flag de divergência e as comparações exibidas, cobertura por linha legada e meses atravessados.

  Mudar o valor de um candidato já divergente, adicionar uma venda sem candidato, trocar a versão de mapeamento ou a cobertura altera o hash. Todas as listas entram em ordem canônica, independente da ordem de leitura.
- **`requestHash`** (idempotência): conteúdo + `expectedReviewVersion` + `userConfirmedEffect`. Não contém o estado do servidor, como na MIG-02.

### Ordem do comando (`evaluateOpeningIdempotentCommand`)

1. **Autorização** (sessão + `owner`), antes de qualquer leitura.
2. Pré-requisitos estruturais e `requestHash`.
3. **Replay antes de reler o estado vivo.** `completed` com mesmo `requestHash` e mesmo ator devolve o recibo original (`replayed: true`). O `reviewContextHash` **não** é recomputado nem presumido novo: a própria confirmação alterou o estado lido (abertura existente, unidades criadas). Conteúdo ou ator diferente dá `idempotency_conflict`; `abandoned` dá `command_abandoned`; `in_progress` dá `in_progress`.
4. **Somente com chave inédita:** recomputar `buildReviewOpeningResult` **dentro da transação, sob trava, com o mesmo contexto que será gravado**, e comparar. `contentHash` diferente dá `review_version_mismatch`. `reviewContextHash` diferente dá `concurrent_conflict_detected` (sem gravar). `canConfirm: false` dá `review_blocked`. Só então `execute_new`, e a gravação ocorre na mesma transação, sem reler o estado entre a validação e o commit.

## 3. Fronteira de autorização

- **Todas as operações:** sessão autenticada **e** vínculo ativo `owner` em `public.company_memberships` da empresa informada (único papel hoje, `role in ('owner')`). `evaluateOpeningAuthorization` devolve `session_expired` sem sessão e `forbidden` sem esse vínculo. O servidor decide antes de qualquer leitura de dados da empresa.
- **Nunca aceito do cliente** (`OPENING_SERVER_ONLY_KEYS`, recusado em qualquer nível com `forbidden_server_field`): `actorUserId`, `confirmedByUserId`, `confirmedAt`, `membershipRole`, `serverBusinessDate`, `serverTimezone`, `existingStockUnits`, `existingLegacyRecords`, `operationalSales`, `existingOpening`. `importedByUserId` e `importedAt` existem na proveniência MIG-02 e são sempre sobrescritos pelo servidor.
- **Server-only (`OpeningServerValidationContext`):** responsável (`auth.uid()`), instante, fuso e dia de negócio da empresa, unidades candidatas e vinculáveis, agregados e impressões digitais do histórico, candidatos de sobreposição e abertura existente. A consulta de prévia usa uma leitura coerente por empresa. Uma futura gravação recalcula esse contexto na transação, sob trava. Contexto histórico incompleto recebe cobertura `not_reviewed`.
- **Responsável da abertura** é o `actorUserId` gravado em `OpeningCutoffRecord.confirmedByUserId`, nunca texto do cliente.
- **Isolamento entre empresas:** todo vínculo, origem e candidato é checado contra `companyId`. Item de outra empresa dá `link_target_not_in_company`, origem de outra empresa dá `company_scope_mismatch`, e registros e vendas de outra empresa são ignorados na detecção.

## 4. Modelo por tema

**Corte (`OpeningCutoffInput`).** `referenceDate` (`YYYY-MM-DD`) é informada pelo usuário, nunca extraída de nome de arquivo, e validada contra `serverBusinessDate` (inválida, futura ou sem data do servidor bloqueia). Escopo é a empresa, fonte é `sourceKind` + `sourceDescription` (+ `auditFiles` quando vem de arquivo) e o responsável vem do servidor.

**Estoque físico (CA-31).**
- Identidade por **unidade**, não por linha: `OpeningUnitOrigin` = origem de linha MIG-02 + `unitOrdinal`. Chave `companyId::sha256::s{sheet}::r{row}::u{n}`; `unitKey = rowId#n`. `fileName` e `mappingVersion` ficam só na auditoria. Linha de quantidade N gera N unidades, sem série nem data inventadas.
- Origem por unidade (`OpeningUnitOrigin`): `spreadsheet_row` (hash, aba, linha) ou `manual_entry` (`entryId`, sem arquivo, hash, aba ou linha). Fonte em arquivo exige origem de planilha **e** que a proveniência de cada unidade corresponda a uma entrada de `auditFiles` (hash, aba, arquivo e versão de mapeamento): `unit_provenance_not_in_audit_files`. `manual_conference` não aceita `auditFiles`, origem de planilha nem proveniência (`unit_source_mismatch`). O contrato nunca inventa fonte de planilha para conferência manual.
- Seleção parcial: `selected`, `disposition` (`create_physical_unit`, `link_existing_unit`, `keep_in_review`, `ignore`) e `unselectedCandidateUnitsCount`. Só `create` e `link` têm efeito.
- Quantidade ausente (`null`) nunca vira 0 ou 1 (`quantity_unknown`).
- Custo `OpeningUnitCost`: `declared` (sempre positivo), `confirmed_zero` (confirmação por unidade) ou `unknown`. Zero silencioso é `cost_zero_requires_confirmation`. Custo desconhecido não entra na soma (`knownCostAggregateCents`) e a `costCoverage` mostra `complete`, `partial` ou `none`.
- Data de entrada é `LegacyBusinessDate`. `month_only` e `unknown` ficam fora de idade e giro (`ageEligibleUnits` conta só `exact_date`) e nada é deduzido. Entrada posterior à referência é recusada.
- Situação: `available`, `pending_inspection` (em avaliação) e `reserved` ficam separadas em `byStatus`. `reserved` é tipada, mas bloqueia (decisão aberta). Saídas e manutenção não entram.
- **Vínculo de sugestão:** `lookupStockSuggestions` sugere unidades físicas da mesma empresa, por índice de série exata e de título normalizado + condição. Sugerir nunca vincula. `create_physical_unit` exige `acknowledgedSuggestionItemIds` cobrindo todas as sugestões (só com cobertura completa, §4.1). **Número de série exato já registrado em estoque físico nunca cria outra unidade**, nem com a sugestão reconhecida (`serial_already_registered`): use vínculo ou mantenha em revisão. `link_existing_unit` exige `linkTargetItemId` físico, da empresa, ainda não ligado a outra origem e usado uma vez no lote.
- **Vínculo não aplica nem soma valores da planilha.** O vínculo só registra a origem de abertura. O resumo separa dois eixos: `effectSummary.stock` descreve só o **estoque novo** (unidades a criar: custo, situação, data, idade) e `effectSummary.linkedStock` descreve o estado **atual** das unidades já contabilizadas (custo atual conhecido ou desconhecido e sua soma, situação, data de entrada, cobertura) com `differences` campo a campo (custo, condição, situação e data) entre planilha e item. `sheetValuesApplied` e `countedAsNewStock` são `false` por tipo. Exemplo coberto por teste: item existente com custo desconhecido e planilha com custo declarado e data conhecida mantém `costKnownUnits = 0`, `ageEligibleUnits = 0` e exibe as diferenças.
- Reenvio: origem que já criou ou vinculou unidade vira `already_existing_same_origin` (aviso, zero duplicação).

**Saldos por natureza.** Três naturezas obrigatórias e independentes: `cash`, `receivable`, `payable`. Cada uma é `declared` (positivo, centavos exatos), `confirmed_zero` ou `unknown` (bloqueia), com `conferredByUser: true`. Detalhamento opcional só em `receivable`/`payable`: a soma em `bigint` precisa ser exatamente o total (`breakdown_total_mismatch`, com diferença exposta) e o vencimento é `LegacyBusinessDate`, nunca deduzido. O contrato não calcula posição líquida.

**Sobreposição de fontes (CA-43).** A revisão sugere pares venda legada × venda operacional da mesma empresa e do mesmo mês, por receita igual ou rótulo semelhante. A decisão é por par (`link_same_fact`, `distinct_occurrences`, `keep_unreconciled`), exige reconhecer todos os pares exibidos da mesma linha legada e o vínculo é estritamente 1:1. Estados: `linked`, `pending_value_decision` (vinculado com valores divergentes), `distinct`, `unreconciled`. **As duas fontes permanecem consultáveis.** A prévia consolidada (`buildOpeningConsolidatedPreview`) conta a venda detalhada uma vez e só inclui o legado sem par **verificado** (cobertura completa, §4.1) ou com todos os pares `distinct`. Não conciliado, divergente, mês atravessado e posterior ao corte ficam fora e são contados à parte.

**Mês sobreposto ao corte (CA-29).** Com corte inclusivo (proposta provisória), registro legado `month_only` no mês da referência é atravessado quando a data não é o último dia do mês. O contrato fixa `sideOfCutoffDeduced: false` e `includedInConsolidatedView: false`. A decisão é `keep_pending` ou `explicit_reconciliation` (confirmação + justificativa). Isso registra a atestação, sem dividir valores nem datas. Registros posteriores ao corte geram `legacy_record_after_cutoff` (aviso).

**Pendências (`OpeningPendingItem`).** `kind`, `status` (`open`, `blocked_by_decision`, `resolved`), `blocksConfirmation`, `subjectId` e `decisionId`. Bloqueiam a confirmação: unidade reservada e natureza de saldo ausente. Não bloqueiam e ficam visíveis: custo ou data de entrada desconhecidos, unidade em revisão, mês atravessado, sobreposição sem decisão ou com valores divergentes, registro posterior ao corte e `cutoff_real_values_unapproved`.

### 4.1 Cobertura limitada da busca de candidatos e fronteira de consulta

A migration `20261211002100_mig03_opening_stock_lookup.sql` entrega a busca interna de estoque usada pela consulta de revisão (§4.2). Ela usa índices por empresa, série e título com condição, prioriza série exata, deduplica pelo ID físico e exclui unidades que já saíram de estoque. O serviço deve expor até 20 sugestões e interpretar a 21ª como evidência de cobertura parcial, com contagem de pelo menos 21. O helper é somente leitura, com execução revogada para `anon` e `authenticated`.

Reaproveita o desenho `candidateCoverage` da MIG-02 (`complete` ou `partial_bounded`) e acrescenta `not_reviewed`.

- **Fronteira server-side (`OPENING_LOOKUP_BOUNDARY`).** O servidor não varre a base a cada linha. Estoque: índice por empresa + série exata e por empresa + título e condição normalizados, só estoque físico. Sobreposição: índice por empresa + ano-mês de competência. Cada consulta lê no máximo `cap + 1` resultados para detectar truncamento. O contrato puro reproduz essa fronteira com índices (`buildStockSuggestionIndex`, vendas por mês) sobre as listas fornecidas, sem varredura por linha.
- **Tetos.** `maxSuggestionsPerUnit = 20` e `maxOverlapPairsPerLegacyRecord = 20`, ambos limitados a `maxAcknowledgedCandidatesPerPair = 50`. Portanto o reconhecimento exigido nunca ultrapassa o teto de chaves. Se há mais resultados, exibe-se o recorte (série exata primeiro) com cobertura `partial_bounded`. No estoque, `totalCount` sai como 21 com `countKind: 'lower_bound'`. Nos pares, a contagem por linha legada é própria e exata. `maxOverlapLegacyReviews = 500` limita as linhas legadas com candidatos listadas por revisão, com as anteriores ao corte primeiro. O excedente conta em `legacyNotReviewedCount` (ou nos contadores de mês atravessado e pós-corte) e a fonte `legacy` sai `partial_bounded`.
- **Cobertura declarada pelo servidor** (`OpeningServerValidationContext.lookupCoverage`, server-only): `stock`, `legacy` e `operational`. Ausente significa `not_reviewed`. A cobertura efetiva de cada unidade ou linha legada é a pior entre a fonte e o corte por teto.
- **O que a cobertura incompleta impede.** Estoque: `create_physical_unit` com cobertura diferente de `complete` é recusado (`suggestion_coverage_incomplete`, estado `candidate_coverage_incomplete`), ainda que todas as exibidas sejam reconhecidas. Alternativas explícitas: `keep_in_review` ou vínculo a unidade conhecida. Sobreposição: `distinct_occurrences` é recusado (`overlap_coverage_incomplete`). Alternativas: `keep_unreconciled` ou vínculo com reconhecimento das exibidas.
- **Ausência de par não é prova.** A prévia distingue, por linha legada, `no_candidates_verified` (só com cobertura `complete`), `has_candidates`, `candidates_truncated` e `not_reviewed` (inclui competência desconhecida). Só o primeiro entra no consolidado como legado sem sobreposição. `not_reviewed` fica fora (`excludedNotReviewedLegacyCount`) e um item de pendência `overlap_coverage_incomplete` torna a lacuna visível. `overlapReviewCoverage` expõe a cobertura efetiva da prévia.
- **Divergência de valores** continua sinalizada em qualquer cobertura: o par vinculado fica `pending_value_decision`, fora do consolidado, conforme `MIG03-OVERLAP-VALUE-PRECEDENCE`.

### 4.2 Consulta de revisão no servidor

| RPC (`authenticated`) | Uso | Retorno |
| --- | --- | --- |
| `review_migration_opening(p_company_id, p_review)` | `reviewOpening` | `contentHash`, `reviewContextHash` e o contexto derivado do servidor |
| `get_migration_opening_state(p_company_id)` | `getOpeningState` | `opening: null` enquanto não existe gravação |

- **Ordem.** Sessão, vínculo `owner` ativo, forma e limites do pedido, leitura. Quem não é owner recebe `forbidden` mesmo com pedido inválido. Campo inesperado, ausente ou de tipo errado é recusado com o caminho. Regras de negócio viram erros por campo.
- **Somente leitura por construção.** As funções são `stable`: o PostgreSQL recusa escrita e todas as consultas usam a mesma fotografia. Não há tabela nova.
- **Divisão do trabalho.** O SQL deriva o contexto e calcula os dois hashes. As regras por campo, os efeitos e o consolidado rodam só em `openingDomain.ts`, sobre esse contexto. O serviço recalcula os hashes e não entrega a prévia se algum divergir. **A prévia não autoriza gravação:** `canConfirm` é calculado no cliente. O comando futuro precisa validar as mesmas regras no servidor.
- **Estoque.** Uma busca indexada por chave distinta de título, condição e série, só para unidades a criar ou vincular. Alvos de vínculo são lidos por `company_id` e id, com versão e situação. Alvo de outra empresa é indistinguível de inexistente.
- **Histórico.** Uma passada por revisão, por conjunto, nunca por unidade. Volta o agregado exato, as impressões digitais e só as linhas com candidatos.
- **Receita operacional** é o valor cobrado na entrega. Devoluções e descontos posteriores (NEG-04) **não** são descontados do consolidado. `historyDigest.operationalSalesWithAdjustmentsCount` informa quantas vendas têm ajuste, para a interface avisar, e os ajustes entram na impressão digital.
- **Origem de abertura.** `openingUnitOriginKey` e `existingOpening` são sempre nulos, porque ainda não existe onde gravá-los. `already_existing_same_origin` só passa a ocorrer com a gravação.

## 5. Decisões de negócio ainda abertas

A coluna de comportamento abaixo é o comportamento do contrato puro. Para a persistência, a versão inicial adota padrões provisórios que coincidem com ele ([MIG-03-EFETIVACAO](MIG-03-EFETIVACAO.md) §1) e **não resolvem** as decisões: a tabela segue como estava, e `MIG03-CUTOFF-REAL` continua aberta e fora desses padrões. Nenhuma é eleita pelo código. `OPENING_PENDING_DECISIONS` traz pergunta e comportamento provisório. `OPENING_PENDING_POLICIES_SNAPSHOT` nunca contém valor resolvido (coberto por teste).

| ID | Origem | Pergunta | Comportamento enquanto aberta |
| --- | --- | --- | --- |
| `MIG03-CUTOFF-REAL` | D-11/D-18 | Data de corte e valores reais de caixa, a receber e a pagar | Qualquer data não futura é aceita só como entrada sintética. Aprovação antes do ensaio privado (MIG-05). |
| `MIG03-CUTOFF-INCLUSIVITY` | Produto | A fotografia é do fim ou do início do dia de referência? | Proposta provisória: fim do dia (inclusivo). |
| `MIG03-STRADDLING-METHOD` | Produto | Como conciliar o mês atravessado e se ele entra no consolidado | Só a atestação explícita. Mês fora do consolidado. |
| `MIG03-RESERVED-UNITS` | Produto | Unidade reservada no corte, sem recriar caixa ou sinal | `reserved` bloqueia a confirmação. |
| `MIG03-PARTIAL-OPENING` | Produto | Abertura só com parte das naturezas de saldo | As três naturezas são obrigatórias. |
| `MIG03-CASH-BOXES` | D-10/D-15 | Caixa único ou separado por caixa | Um saldo de caixa por empresa. |
| `MIG03-OBLIGATION-DETAIL` | Produto | A receber e a pagar por documento ou só agregado | Total agregado obrigatório, detalhe opcional e exato. |
| `MIG03-OVERLAP-VALUE-PRECEDENCE` | D-11/D-18 | Qual fonte prevalece quando o par vinculado diverge | Nenhuma. Par fora do consolidado. |
| `MIG03-OVERLAP-CARDINALITY` | D-11/D-18 | Vínculo 1:N ou N:1 | Somente 1:1. |
| `MIG03-REOPENING` | Produto | Corrigir ou refazer abertura confirmada | Uma abertura por empresa (`opening_already_confirmed`). |
| `MIG03-NEGATIVE-CASH` | Produto | Caixa de abertura negativo | Rejeitado. |

### Efeito das decisões na gravação

Nenhuma bloqueia a prévia. Estas precisam de resposta antes do comando `confirm_opening`:

| Decisão | O que muda na gravação |
| --- | --- |
| `MIG03-REOPENING` | Unicidade da abertura por empresa e necessidade de evento compensatório. |
| `MIG03-PARTIAL-OPENING` | Obrigatoriedade das três naturezas e possibilidade de completar depois. |
| `MIG03-CASH-BOXES` | Chave da tabela de saldos: empresa e natureza, ou também caixa. |
| `MIG03-OBLIGATION-DETAIL` | Tabela de detalhe por documento ou só o total. |
| `MIG03-RESERVED-UNITS` | Se unidade reservada entra e com qual situação. |
| `MIG03-NEGATIVE-CASH` | Restrição `check` do saldo de caixa. |
| `MIG03-OVERLAP-CARDINALITY` | Unicidade dos vínculos entre legado e venda. |

`MIG03-CUTOFF-INCLUSIVITY`, `MIG03-STRADDLING-METHOD` e `MIG03-OVERLAP-VALUE-PRECEDENCE` mudam só a leitura consolidada. `MIG03-CUTOFF-REAL` é necessária antes do ensaio privado. Falta também definir se o consolidado desconta os ajustes pós-venda (§4.2).

Continuam abertas as decisões herdadas de D-11/D-18 (consolidação geral com o operacional, vínculo de operação em andamento, reversão de lote, despesas operacionais) e a política de bulk de zeros, descritas em [MIG-02](MIG-02-CONTRATO.md) §5. O contrato MIG-03 não as resolve.

## 6. Invariantes para o próximo incremento (backend)

1. **Atomicidade e idempotência.** Uma transação grava corte, unidades, vínculos, saldos e decisões. Tabela de comandos existente (`internal.command_executions`) com `command_type = 'confirm_opening'`. Replay `completed` com mesmo `requestHash` e ator devolve o recibo original **antes** de reler o estado vivo. No primeiro commit, `reviewContextHash` e `contentHash` são recomputados **na mesma transação** que grava, com o mesmo contexto lido sob trava, e divergência recusa sem gravar. As consultas de candidatos usam os índices e tetos de `OPENING_LOOKUP_BOUNDARY` e declaram a cobertura de cada uma.
2. **Uma abertura por empresa** (`unique(company_id)` enquanto `MIG03-REOPENING` estiver aberta), com concorrência resolvida por trava, de modo que duas confirmações simultâneas gravem uma só.
3. **Unicidade por unidade.** `unique(company_id, opening_unit_origin_key)` evita recriar unidade em reenvio ou corrida. Vínculo com `unique(company_id, item_id)` impede ligar a mesma unidade a duas origens.
4. **Isolamento.** `company_id` em toda tabela nova, RLS por vínculo `owner` ativo, FKs compostas `(company_id, id)` para impedir referência cruzada, RPCs `security definer` com `search_path` fixo e resolução server-only de ator, fuso e dia de negócio.
5. **Saldos** em tabela própria (`opening_balances`, uma linha por empresa e natureza, `amount_cents bigint`, `check >= 0`), jamais em `cash_entries` nem em obrigações. O saldo só é lido como ponto de partida.
6. **Unidades criadas** com `entry_date` nulo quando desconhecida, `allocated_cost_cents` nulo quando desconhecido e evento de origem de abertura. Sem aquisição fictícia. O vínculo não altera custo, status nem data da unidade existente.
7. **Proveniência obrigatória:** arquivo, hash, aba, linha, ordem da unidade, versão do mapeamento, responsável e instante do servidor. Nenhum dado de planilha em logs.
8. **Rollback e perda de resposta.** Falha parcial não deixa unidade nem saldo órfão. Resposta perdida é recuperada por `checkOpeningCommandResult` com a mesma chave. Recibo imutável.
9. **Sem efeito colateral nos outros universos.** Teste de integração prova que a abertura não altera `legacy_*`, vendas, `cash_entries`, obrigações nem indicadores de idade e giro.
10. **Consolidação.** A leitura consolidada deve reproduzir `buildOpeningConsolidatedPreview`: fato uma vez, não conciliado fora, ambas as fontes consultáveis.

## 7. Provas sintéticas deste checkpoint

`openingContract.test.ts` cobre autorização, campos reservados ao servidor, corte, proveniência, estoque, saldos, sobreposição, cobertura e replay com dados sintéticos. Na v3, os testes comparam os efeitos do contexto resumido com os das listas sintéticas, verificam a invalidação por versão ou impressão digital e impedem que um resumo sem evidências de sobreposição conte como revisado.

`supabaseMigrationOpeningReviewService.test.ts` cobre resposta fora do contrato, divergência de hash e tradução de erros.

`tests/integration/supabase-mig03-opening-review.test.ts` roda o serviço contra as RPCs reais e compara o resultado com a avaliação pura sobre as listas completas. Cobre autorização, isolamento, alvos, limites, truncamento, mudança de versão e um lote de 5.000 unidades dentro dos 8 s da API, sem alterar nenhuma tabela. `supabase-mig03-opening-review-http.test.ts` repete o caminho com Auth e PostgREST.

Checkpoint de efetivação (`feat/mig-03-efetivacao`): o esquema de persistência está provado em `supabase-mig03-opening-persistence-schema.test.ts` (21 provas) e o comando de gravação tem plano preciso em [MIG-03-EFETIVACAO](MIG-03-EFETIVACAO.md) §3 a §5, sem implementação.

Pendente para os próximos incrementos: comando de gravação, validação em servidor com paridade, concorrência real, rollback e uso no celular.

## 8. Ownership e ordem

- **Antigravity** (`src/migration/**`, migrations/RPCs aditivas, serviço Supabase e ligação no shell): implementa o servidor conforme §6 depois do parecer do Codex.
- **Claude** (`src/components/migration/**`): prévia de importação de estoque, saldos, sobreposição, mês atravessado e resumo dos efeitos, consumindo só `src/migration/index.ts` com `MigrationOpeningService` injetado. Não inicia antes do parecer sobre este contrato.
- **Codex:** revisa corte, proveniência e totais e registra as respostas das decisões da §5 antes da implementação.
- **Ordem:** parecer do Codex sobre o SHA deste checkpoint, depois backend e interface em paralelo, integração em branch de trabalho, E2E e parecer final. Cássio decide a integração à versão estável.
