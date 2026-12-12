# ALT-01 · Contrato de montagem da interface de alertas

Interface em `src/components/alerts/`. Consome só `StockAlertsService` (`alt-01-contract.v1`). Não altera App, navegação, backend, estilos globais, `main` nem deploy. O integrador liga os itens abaixo.

## Exportações (`src/components/alerts`)

| Item | Papel |
| --- | --- |
| `StockAlertsSection` | Tela completa: abas Avisos, Capital parado e Limites por categoria. |
| `useStockAlertsAppOpenEvaluation` | Verificação `app_open` uma vez por serviço, usuário e empresa, fora da tela. Devolve o estado e as contagens para o contador da navegação. |
| `resetStockAlertsAppOpenEvaluations(service)` | Limpa o registro ao encerrar a sessão. |
| `alertsFixtures.ts` (não exportado no índice) | Serviço em memória e dados sintéticos, só para testes e pré-visualização. |

## Montagem no App

```tsx
const alerts = useStockAlertsAppOpenEvaluation({
  service: stockAlertsService,           // createSupabaseStockAlertsService(sharedSupabaseClient), ou null
  companyId: authenticatedCompanyId,
  userId: authenticatedUserId,
  enabled: sessionReady,
  onSessionExpired: handleSessionExpired,
})
// Contador da navegação: alerts.result?.actionableCount (fila) e alerts.result?.unreadCount.

<StockAlertsSection
  companyId={authenticatedCompanyId}
  userId={authenticatedUserId}
  service={stockAlertsService}
  appOpenEvaluation={alerts}             // a seção espera a verificação e não a repete
  onEvaluated={alerts.applyResult}       // atualizar e mudança de política renovam o contador
  categoryOptions={knownInventoryCategories}
  initialView={restoredView}
  onViewChange={setAlertsView}
  onSessionExpired={handleSessionExpired}
  onOpenInventoryItem={(itemId) => openInventoryItem(itemId)}
  onOpenInventoryCategory={(category) => openInventoryFilteredBy(category)}
/>
```

## Regras

- **Verificação ao abrir o app.** O hook chama `evaluateOnAppOpen({ trigger: 'app_open' })` uma vez por escopo. Sem `appOpenEvaluation`, a seção faz a própria verificação ao montar (`evaluateOnMount="when_missing"`, padrão); `evaluateOnMount="never"` só lista. O botão Atualizar verificação usa `manual_refresh`. Não há verificação com o app fechado e a tela diz isso.
- **Contexto.** `companyId` e `userId` definem o escopo: trocar um deles recomeça a tela e descarta respostas atrasadas. Empresa e permissão vêm da sessão. `session_expired` chama `onSessionExpired` uma vez. O dia de negócio e o fuso vêm do serviço, nunca do computador.
- **Links opcionais.** `onOpenInventoryItem` (abre a unidade para vender ou ajustar preço) e `onOpenInventoryCategory` (estoque filtrado pela categoria). Sem o callback, o botão não aparece. Os callbacks recebem `itemId` e o nome da categoria. Quem liga decide a rota.
- **Restauração.** `onViewChange` informa `{ view, status, band, category, page }`; `initialView` aceita o mesmo formato parcial.
- **Escopo das contagens.** Abas, faixas e o contador do hook são da empresa inteira e não mudam com filtro ou página. O total do recorte aparece em separado ("N avisos neste recorte"). A categoria vai ao serviço (`category`) e também escopa o capital, que diz "escopo: categoria X".
- **Capital.** Custo e valor estimado de venda sempre separados, em `bigint`, formatados por `formatBrlCents`. Cobertura parcial mostra o subtotal conhecido e diz que não é o total. Zero declarado, valor desconhecido e idade indisponível são estados distintos. Sem campos de preço ou custo.
- **Estilos.** Só `alerts.css` (tokens `--hm-alt-*` para as faixas parado e crítico) sobre os tokens `--hm-*`. Contraste validado em `alertsContrast.test.ts`.

## Como o App monta

- **Rota e contador.** Seção `alertas` na barra lateral e atalho no Início (celular). O rodapé mantém seis destinos. O contador usa `actionableCount`; `onCountsChange` o acompanha a cada listagem (ler, adiar, resolver) por `applyCounts`.
- **Categorias e links.** `categoryOptions` vem de `ITEM_CATEGORY_SUGGESTIONS`. Abrir unidade leva ao detalhe no estoque; abrir categoria preenche a busca do estoque com o nome. Os dois oferecem “Voltar aos alertas” e restauram a visão.
- **Sessão.** `resetStockAlertsAppOpenEvaluations(service)` roda no logout, na expiração e na troca de usuário ou empresa.
- **Prova.** `scripts/verify-alt01-app-supabase-e2e.mjs`, no CI.

## Limitações

- A consulta de estoque não filtra por categoria: a busca também casa com SKU, título e marca, então um item de outra categoria que cite o nome aparece na lista.
- A verificação não informa unidades que o servidor adiou por estarem bloqueadas por outra operação (ver revisão do corretivo 08f0073..0c7ae1e). Elas entram na próxima verificação; a tela não tem como sinalizar isso hoje.
