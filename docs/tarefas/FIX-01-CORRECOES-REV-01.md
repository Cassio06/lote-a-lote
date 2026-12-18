# FIX-01 · Correções da revisão REV-01 (INI-01 e LOT-01)

Só frontend. Cada achado exige um teste que falhe antes e passe depois.

1. Em Aquisições, refazer a leitura BI-03 após criar uma compra e concluir a alocação. Expor refresh no useLotRecovery e evitar leituras a cada render.
2. No Início, mostrar “Custo indisponível agora” com “Tentar de novo” quando só o custo falhar. Se todas as fontes de estoque falharem e o Painel responder, mostrar erro com nova tentativa.
3. No cartão Caixa, reaproveitar a ressalva do Financeiro quando a abertura não estiver conferida, sem apresentar a soma dos movimentos como saldo. Reaproveitar a confirmação do BI-04 sem consultar a prova de caixa à parte.
4. Se DRE-01 estiver na main ao terminar, avisar junto a Taxas e Fretes quando as duas origens tiverem valor no mesmo mês: “Taxa ou frete lançado na venda e também como despesa? Confira para não contar duas vezes.” Preservar o cálculo.
5. Mostrar a recuperação de qualquer tipo de compra quando a leitura BI-03 tiver uma entrada da aquisição. Sem entrada, mostrar “Recuperação ainda não apurada.”. Usar “Compra paga” para os tipos diferentes de lote e cobrir kit e PC nos testes.

## Validação e entrega

Branch e worktree próprios, dados sintéticos, commit inicial só com este contrato e commit final sem push. Sem migration. Dinheiro em centavos (bigint). Tema escuro D-26, sem rolagem horizontal em 320 px e com alvos de pelo menos 44 px. Textos simples em pt-BR, nas telas existentes.

Rodar lint, npx tsc -b --noEmit, npx vitest run com VITEST_MAX_WORKERS=4 (isolar ExchangesSection, OpeningConfirmation, OpeningStep e App.mig03) e build. Relatar arquivos, resultados, limitações e SHA em até dez linhas.
