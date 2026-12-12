-- MIG-02 custo ausente: correções da revisão independente.
--
-- P1: na revisão da abertura (MIG-03), receita igual com custo desconhecido em qualquer lado (ou nos dois)
--     não pode virar "Valores iguais"/vínculo limpo, porque o leitor mensal só aceita custos conhecidos e
--     iguais. O par passa a divergir e cai em pending_value_decision antes de vincular.
-- P2: "Não sei quanto custou" numa linha com custo total informado na planilha exige ciência explícita
--     (reaproveita subtotalDivergenceConfirmed), com código próprio. Total zero ou ausente não exige.
-- P3: na reimportação da mesma origem, custo nulo dos dois lados é "igual" (is not distinct from).
--
-- A migration 20261213040000 já foi publicada e não é editada: as funções vigentes são trocadas por
-- pg_get_functiondef, com guarda que falha se o trecho esperado não aparecer exatamente uma vez.
-- Nada de decisão já gravada é alterado: só a leitura calculada em novas revisões muda.

do $$
declare
  v_fn regprocedure;
  v_ddl text;
  v_patch jsonb;
  v_old text;
  v_new text;
  v_count integer;
  v_patches jsonb := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'fn', 'internal.build_opening_history_context(uuid,date)',
      'edits', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          $s$or coalesce(reviews.cost <> sales.cost, false),$s$,
          $s$or reviews.cost is null or sales.cost is null or reviews.cost <> sales.cost,$s$
        ),
        pg_catalog.jsonb_build_array(
          $s$'comparison', case when reviews.cost is not distinct from sales.cost then 'equal' else 'different' end$s$,
          $s$'comparison', case when reviews.cost is not null and sales.cost is not null and reviews.cost = sales.cost then 'equal' else 'different' end$s$
        )
      )
    ),
    pg_catalog.jsonb_build_object(
      'fn', 'internal.evaluate_migration_batch_review(uuid,jsonb,jsonb,jsonb,integer)',
      'edits', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_array(
          $s$end) = v_exact_sale.unit_cost_cents then 'equal'$s$,
          $s$end) is not distinct from v_exact_sale.unit_cost_cents then 'equal'$s$
        ),
        pg_catalog.jsonb_build_array(
          $s$if ((v_cost_div is not null and v_cost_div <> 0) or (v_rev_div is not null and v_rev_div <> 0))$s$,
          $s$if v_has_absent_cost and coalesce(v_inf_cost, 0) > 0
          and not coalesce((v_rev ->> 'subtotalDivergenceConfirmed')::boolean, false)
        then
          v_errors := v_errors || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('rowId', v_row_id, 'rowKind', 'sales', 'field', 'subtotals', 'code', 'absent_cost_ignores_informed_total', 'severity', 'error', 'message', 'A planilha informa um custo total para esta venda, mas ela será confirmada sem custo e esse total será ignorado. Confirme que está ciente.')
          );
        end if;

        if ((v_cost_div is not null and v_cost_div <> 0) or (v_rev_div is not null and v_rev_div <> 0))$s$
        )
      )
    )
  );
begin
  for v_patch in select value from pg_catalog.jsonb_array_elements(v_patches) loop
    v_fn := (v_patch ->> 'fn')::regprocedure;
    v_ddl := pg_catalog.pg_get_functiondef(v_fn);
    for v_old, v_new in
      select e ->> 0, e ->> 1 from pg_catalog.jsonb_array_elements(v_patch -> 'edits') e
    loop
      v_count := (pg_catalog.length(v_ddl) - pg_catalog.length(pg_catalog.replace(v_ddl, v_old, '')))
        / pg_catalog.length(v_old);
      if v_count <> 1 then
        raise exception 'Trecho esperado apareceu % vez(es) em %, esperado 1: %', v_count, v_fn, v_old;
      end if;
      v_ddl := pg_catalog.replace(v_ddl, v_old, v_new);
    end loop;
    execute v_ddl;
  end loop;
end $$;
