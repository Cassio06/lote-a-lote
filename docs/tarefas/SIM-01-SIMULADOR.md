# SIM-01 · Simulador de crescimento

Executor: Claude Sonnet. Revisão, publicação e CI: Claude Opus.

## Objetivo

Comparar cenários de crescimento e ver o efeito de passar de MEI para microempresa (Simples Nacional), de forma simples. É estimativa gerencial, não cálculo fiscal oficial. Sem banco de dados, sem migration, sem RPC nova.

## Regras

1. Local: tela **Análises**, uma aba ou seção "Simulador" no padrão de navegação que a tela já usa. Sem item novo de menu.
2. Até **3 cenários lado a lado** (no celular, um abaixo do outro). Cada cenário tem nome editável e os campos:
   - faturamento mensal (R$); crescimento mensal (% opcional, padrão 0);
   - margem bruta (%) sobre o faturamento;
   - despesas fixas mensais (R$);
   - regime: **MEI** ou **Microempresa (Simples)**;
   - MEI: DAS mensal (R$); Simples: alíquota efetiva estimada (%) sobre o faturamento e honorários do contador mensais (R$);
   - reserva de imposto (% do faturamento, só informativa: não é despesa);
   - retirada pessoal mensal (R$).
3. Resultado por cenário, mensal (mês 1) e em 12 meses: faturamento, lucro bruto, impostos (DAS × 12 ou alíquota × faturamento), honorários, despesas, **resultado antes da retirada**, retirada, **disponível para reinvestir**, e quanto vai para a reserva (mostrado à parte, com a frase "A reserva separa dinheiro do caixa; não é gasto.").
4. Aviso de limite: se o regime for MEI, mostrar o faturamento de 12 meses contra um **limite anual editável** (campo único do simulador, sem valor fixo legal no código; texto do campo: "Limite anual do MEI usado na simulação"). Acima do limite: "Neste cenário o faturamento passa do limite do MEI."
5. Valores iniciais (todos editáveis, com o rótulo "valores de exemplo"): cenário 1 "Hoje (MEI)" com faturamento R$ 10.000, margem 20%, despesas R$ 0, DAS R$ 90, reserva 4%, retirada R$ 800; cenário 2 "Microempresa" igual, mas Simples com alíquota 4% e contador R$ 300. Limite de exemplo R$ 110.000. Se a tela de Análises já tiver no cliente o faturamento e a margem dos últimos meses, ofereça um botão "Usar meus últimos 3 meses" que preenche faturamento e margem do cenário 1 com a média; se não houver dado, o botão não aparece. Não busque nada novo no servidor para isso.
6. Cálculo em centavos inteiros (`bigint` ou inteiros seguros) em função pura testável, separada da tela; arredondamento meia unidade para cima; percentuais em pontos-base. Crescimento mensal composto ao longo dos 12 meses.
7. Os cenários ficam salvos no `localStorage` do navegador (chave própria versionada), com botão "Restaurar exemplo".
8. Rodapé fixo: "Estimativa gerencial. Impostos e enquadramento reais dependem do contador."
9. Visual D-26 (tema escuro do app), funciona a partir de 320 px, textos em pt-BR simples. Use as skills de frontend do repositório (`.claude/skills/`) que se aplicarem.

## Pronto quando

- Unitários da função pura: MEI e Simples, crescimento composto, 12 meses, arredondamento, reserva fora do resultado, aviso de limite, valores grandes sem perda.
- Unitários da tela: 3 cenários no máximo, edição, restaurar exemplo, persistência, botão "Usar meus últimos 3 meses" só com dados.
- Verificação visual no navegador local em 320, 768 e 1280 px sem estouro horizontal (use Brave headless em `%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe`, com perfil temporário; arquivos temporários em `dist/` são apagados pelo build, então use outra pasta temporária).
- `npm run lint`, typecheck, `npm test` e `npm run build` verdes. CHANGELOG atualizado.
