# BI-03 · Assinatura de montagem

Interface em `src/components/analytics/acquisition-performance/`. Consome só `Bi03AnalyticsService` (`bi-03-contract.v1`). Não altera App, `AnalyticsScreen`, backend, migrations nem estilos globais.

```tsx
import { Bi03AcquisitionPerformancePanel } from './acquisition-performance'

<Bi03AcquisitionPerformancePanel
  companyId={companyId}               // empresa autenticada
  userId={userId}                     // usuário autenticado
  service={performanceService}        // Bi03AnalyticsService, ou null
  onSessionExpired={handleSessionExpired}
  onOpenAcquisition={openAcquisition} // opcional: sem ele, o botão não aparece
  initialView={restoredView}          // opcional
  onViewChange={setPerformanceView}   // opcional; guarde para restaurar na volta
/>
```

## Regras

- **Escopo.** A tela é reiniciada a cada par `userId:companyId`. `initialView` só é aceita se `scopeKey` for o do par atual. Resposta de consulta, serviço ou escopo antigo é descartada, e um relatório com outra `companyId` é recusado.
- **Sessão.** `session_expired` chama `onSessionExpired` uma vez. Em `session_expired` e `forbidden`, os dados saem da tela.
- **Recorte.** A tela envia `acquiredFrom`, `acquiredTo` e `acquisitionTypes`. A data de referência vem do relatório.
- **`onViewChange`.** Entregue uma função estável (`useCallback`) para não repetir avisos.
- **Dados.** Posições, empates, exclusões, completude e valores vêm do relatório. A tela não soma nem subtrai dinheiro. Motivo sem rótulo aparece com o próprio código.
- **Campos mais novos.** `realized.incompleteReason`, `coverageHistoryStatus` e `dataQuality.readGaps` são lidos quando o domínio os declara; as pendências de compromisso têm rótulo na tela. Assim o módulo compila sobre `8fd495d` e sobre `b32e963`.

## Limitações do contrato atual

- O relatório não traz título nem SKU das unidades, nem data ou cliente das vendas e trocas: a ficha mostra identificadores abreviados (o completo fica no `title`).
- Pendências, papéis de caixa e situações do ciclo de vida não têm rótulo no contrato; os textos são da tela.
- O ranking de prazo ordena só pela cobertura do contratado.

`performanceFixtures.ts` (serviço em memória e dados sintéticos) é usado pelos testes e não sai pelo índice.
