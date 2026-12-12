# Montagem do Painel (BI-04)

A tela está pronta em `src/components/dashboard/` e não foi montada no App. Ela consome somente
`Bi04DashboardService` (`bi-04-contract.v1`) e o relatório devolvido; não recalcula valores.

## Assinatura

```ts
import { DashboardSection, type DashboardViewState } from './components/dashboard'

interface DashboardSectionProps {
  userId: string
  companyId: string
  companyName?: string | null
  timezone?: string | null                 // dia de negócio do recorte inicial
  service: Bi04DashboardService | null     // null: só os cadastros
  onSessionExpired: () => void             // chamado uma vez
  onNavigate: (link: Bi04DrillDownLink) => void
  categoryOptions?: readonly string[]      // sugestões do campo Categoria
  initialView?: DashboardViewState         // { scopeKey: `${userId}:${companyId}`, query }
  onViewChange?: (view: DashboardViewState) => void
  onDownload?: (file: { filename; mimeType; content }) => void   // padrão: download do navegador
}
```

## No App

Substituir o bloco atual de `activeSection === 'inicio'`:

```tsx
<DashboardSection
  userId={user.id}
  companyId={company.companyId}
  companyName={company.companyName}
  timezone={company.timezone}
  service={dashboardService}
  onSessionExpired={handleSessionExpired}
  onNavigate={handleDashboardLink}
  initialView={dashboardView?.scopeKey === scope ? dashboardView : undefined}
  onViewChange={setDashboardView}
/>
```

- `dashboardService` e `setDashboardView` precisam ter identidade estável (`useMemo`/`useState`): uma nova
  instância do serviço refaz a consulta.
- Descartar `dashboardView` no logout e na troca de usuário ou empresa, como as demais visões.
- A tela já se reinicia por `userId:companyId` e ignora resposta atrasada ou de outra empresa.

## Destinos dos links

Cada link traz `targetSection`, `targetView`, `supportedParams` e `omittedFilters`. A tela escreve ao
lado do botão o que o destino não recebe, então o shell precisa **aplicar** `supportedParams`; o que
ele não conseguir aplicar deve passar a constar como omitido (decisão de integração).

| `targetSection` | `targetView` | Parâmetros |
| --- | --- | --- |
| `aquisicoes` | `new_acquisition` | nenhum |
| `vendas` | `new_sale`, `receivables` | nenhum |
| `reservas` | `new_reservation`, `reservations` | nenhum |
| `estoque` | `physical_stock` | `status`, `category`, `condition` |
| `alertas` | `actionable_alerts`, `critical_alerts` | `status`, `band`, `category` |
| `financeiro` | `cash`, `payables` | `cashDateFrom`, `cashDateTo`, `acquisitionId` |
| `inteligencia` | `monthly` | `source`, `startMonth`, `endMonth`, `focusMonth`, filtros operacionais |
| `inteligencia` | `rankings` | `source`, `startDate`, `endDate`, `groupBy`, `metric`, `minSample`, filtros |
| `inteligencia` | `acquisitions` | `metric`, `acquisitionId` |
| `importacao` | `opening_state` | (consolidado MIG-03) |

Hoje o App não tem entrada para várias dessas visões (por exemplo, a aba de Desempenho com um lote
escolhido ou o Financeiro já em obrigações). Isso é trabalho da integração.

## Exportação (CA-42)

`buildBi04ExportDocument` sai do mesmo relatório exibido, sem nova consulta. Cada linha leva o eixo
temporal e o estado do valor; fonte sem resposta é `unavailable`, nunca zero.

- Contagens, destaques de giro e lotes em andamento ficam em `summary`; `ranking_bi02` e
  `ranking_bi03` continuam só com posições de ranking.
- O arquivo traz todos os lotes em andamento do relatório (a tela mostra os primeiros).
- Percentuais e prazos saem com duas casas; a tela arredonda. Centavos saem exatos em `rawValue`.
- Não entram: avisos e notas explicativas, decisões em aberto, textos de "o que falta comprovar",
  data e situação do corte no aviso de mês atravessado, links e ações.
- Na fonte operacional com mês atravessado, o arquivo mantém as linhas do consolidado que já
  existiam; a tela mostra só o aviso.

## O que falta fora deste escopo

- **Adaptador Supabase de `Bi04DashboardService`**: não está nesta branch (vem de
  `feat/bi-04-leitores`). Sem ele não há montagem.
- **Data de posição**: exibida, sem seletor (as fontes devolvem a posição atual).
- **Comparação entre períodos**: o contrato não a fornece.
- **Aquisição**: o filtro vindo do recorte aparece e pode ser removido; não há seletor no Painel.
