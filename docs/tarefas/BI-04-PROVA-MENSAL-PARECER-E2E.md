# BI-04 · Parecer independente da prova mensal e E2E no Chromium

Base revisada: `551bba8` (`feat/bi04-prova-mensal-sql`). Revisão por leitura das migrações `20261212120000`,
`20261212130000` e `20261212140000` (e da `110000` que elas usam) e do opt-in no `App.tsx`. Nenhuma
migração, serviço ou componente foi alterado; a única mudança é o script
`scripts/verify-mig03-confirm-app-supabase-e2e.mjs` e este parecer.

## 1. Conclusão

Sem bloqueio. O desenho fecha: o opt-in muda o hash só quando presente, a selagem recalcula a base
na própria transação, a RPC de leitura compara prova selada e estado vivo em um snapshot, e as
permissões ficam restritas ao dono ativo. Há dois pontos de endurecimento, ambos baixos (seção 3).

## 2. O que foi conferido

- **Opt-in e hash (120000).** O pedido sem `includeMonthlyHistoryProof` segue o caminho antigo. Com a
  chave, só `true` é aceito (`22023` caso contrário). `canonicalize_opening_content` remove a chave, então
  `contentHash` e o hash do pedido de idempotência não mudam. O hash do contexto com a extensão é o
  SHA256 de `{baseReviewContextHash, monthlyHistoryProof}`; sem a chave devolve exatamente o hash base.
- **Replay.** O replay v3 continua antes de tudo. O replay v4 devolve o recibo gravado em
  `begin_idempotent_command` e nunca relê fontes nem sela de novo. `expectedReviewVersion` entra no hash
  do pedido e muda com a flag, então a mesma chave não confunde revisão com e sem a base. O E2E prova
  uma única prova por abertura após a perda da resposta e o F5.
- **P0412.** Dois pontos: o guarda de `review_version` (com `currentReviewVersion` no `detail`) e a selagem
  (`concurrent_conflict`, sem `detail`). A selagem roda depois dos filhos da abertura e a exceção desfaz a
  transação inteira, inclusive a execução idempotente. O cliente trata `detail` ausente
  (`supabaseMigrationOpeningReviewService.ts:770`). Revisão com digest antigo cai no primeiro ponto.
- **Permissões.** Tabela com RLS forçada, `select` só para `authenticated` com política de dono ativo,
  sem `insert/update/delete` para clientes e gatilhos append-only e de selagem. Funções internas sem
  execução para clientes. A RPC pública exige `assert_opening_owner` e está revogada para
  `public/anon/service_role`. O E2E confirma recusa para o dono de outra empresa e para anônimo.
- **Integridade do `sourceMonthsDigest`.** O digest é o SHA256 do contexto sem `status` e sem o próprio
  digest, e inclui `companyId` e `referenceDate`. A leitura recalcula digest e selo
  (`bi04-monthly-seal.v1` + revisão + digest + vínculos) e compara com a linha; divergência vira
  `attested_rows_digest_mismatch`. Fórmulas da selagem e da leitura coincidem.
- **Snapshot único.** `query_opening_monthly_history_evidence`, `compute_bi04_review_monthly_inputs`,
  `compute_bi04_monthly_source_evidence` e `compute_bi04_overlap_months` são `stable`, então enxergam o
  snapshot do `select` que chama a RPC. A leitura da prova selada, a fonte viva e os vínculos vivos
  compartilham esse snapshot.
- **App.** Um único ponto liga o opt-in (`App.tsx`, `createSupabaseMigrationOpeningService(..., {
  includeMonthlyHistoryProof: true })`), e o override de teste continua com precedência.

## 3. Pontos de endurecimento (baixos, sem bloquear)

1. **Selagem em dois snapshots.** Em `seal_bi04_monthly_history_evidence`, a fonte (`v_source`) e os
   vínculos (`v_overlaps`) são calculados em comandos distintos de uma função volátil. Uma venda
   operacional confirmada entre os dois comandos (a trava da abertura não cobre vendas) faria os vínculos
   refletirem um estado mais novo que o digest. O efeito é conservador: a leitura acusaria `changed`. Para
   fechar, calcular os dois dentro de uma única função `stable`, como a leitura já faz.
2. **Coerência da linha selada na leitura.** A leitura confere digest, selo e revisão, mas não confere
   que `source_context.companyId` e `referenceDate` batem com a empresa e a abertura. O digest cobre esses
   campos, então só uma escrita fora do caminho normal (superusuário que contorne o append-only) poderia
   plantar contexto alheio consistente. Acrescentar as duas comparações custa pouco.

Observação de produto: a prova só existe quando a revisão foi `available`. Com `empty` ou `unavailable`
a abertura confirma sem prova (`opening_without_monthly_proof`), como a interface avisa. A RPC de leitura
ainda não tem consumidor no App.

## 4. Prova no Chromium

`scripts/verify-mig03-confirm-app-supabase-e2e.mjs` (já rodado pelo CI) agora semeia, para a Empresa A, uma
linha legada sintética de mês completo anterior ao corte (com a execução de comando e o lote reais, sem
desligar restrição). A Empresa B segue sem histórico. O script confere:

- a conferência mostra "Base mensal até o corte" com competência inicial e meses, sem valor financeiro, e
  a Empresa B mostra o texto vazio, sem competência nem meses;
- o pedido de revisão e o de confirmação levam `includeMonthlyHistoryProof: true` (lido no Network);
- o digest devolvido na revisão é o gravado na evidência, e os 12 caracteres exibidos coincidem;
- a evidência fica amarrada a `review_version`, cobre todos os meses e é única por abertura após o F5;
- a RPC devolve `unchanged` antes e `changed` depois de uma inclusão retroativa em A, o selo gravado não
  muda, uma linha-isca na Empresa B não mexe em A, B segue sem prova e o dono de B e o anônimo são recusados;
- caixa, perda de resposta, F5, marcador opaco, 320 px e 1280 px continuam como antes.

`E2E_REFERENCE_DATE` (opcional) permite cortar no último dia do mês, quando a janela tem dois meses.
Execução local em Windows com Chromium do Playwright (`CHROME_BIN`), stack Supabase própria e descartável:
corte padrão (hoje menos 10 dias, 1 mês) e `E2E_REFERENCE_DATE=2026-11-30` (2 meses) passaram, sem erros de
console.
