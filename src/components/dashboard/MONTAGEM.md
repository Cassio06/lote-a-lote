# Montagem do Painel (BI-04)

O Início monta `DashboardSection` com o serviço Supabase compartilhado. A tela lê
`Bi04DashboardService` (`bi-04-contract.v1`) e usa o mesmo relatório para os valores exibidos e exportados.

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
  additionalNavigation?: ReactNode       // atalhos para os demais módulos
  onDownload?: (file: { filename; mimeType; content }) => void   // padrão: download do navegador
}
```

## No App

O bloco de `activeSection === 'inicio'` recebe o serviço de leitura:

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
- O App descarta `dashboardView` no logout e na troca de usuário ou empresa.
- A tela reinicia por `userId:companyId`, cancela a composição ao sair do recorte e descarta resposta atrasada ou de outra empresa.

## Destinos dos links

Cada link traz `targetSection`, `targetView`, `supportedParams` e `omittedFilters`. O App interpreta
os links em `src/app/dashboardNavigation.ts` e restaura o recorte do Painel na volta.

| `targetSection` | `targetView` | Parâmetros |
| --- | --- | --- |
| `aquisicoes` | `new_acquisition` | nenhum |
| `vendas` | `new_sale`, `receivables`, `sale_charges` | saldo a receber, atraso ou encargo pendente, conforme o atalho |
| `reservas` | `new_reservation`, `reservations` | nenhum |
| `estoque` | `physical_stock` | `status`, `condition` |
| `alertas` | `actionable_alerts`, `critical_alerts` | `status`, `band`, `category` |
| `financeiro` | `cash`, `payables` | janela de caixa ou obrigações com saldo |
| `inteligencia` | `monthly` | `source`, `startMonth`, `endMonth`, `focusMonth`, filtros operacionais |
| `inteligencia` | `rankings` | `source`, `startDate`, `endDate`, `groupBy`, `metric`, `minSample`, filtros |
| `inteligencia` | `acquisitions` | `metric`, `acquisitionId` |
| `importacao` | `opening_state` | (consolidado MIG-03) |

Ao abrir o Estoque com uma categoria selecionada ou o Financeiro com uma aquisição selecionada,
o destino informa que esse filtro ficou fora.

## Exportação (CA-42)

`buildBi04ExportDocument` sai do mesmo relatório exibido, sem nova consulta. Cada linha leva o eixo
temporal e o estado do valor; fonte sem resposta é `unavailable`, nunca zero.

- Contagens, destaques de giro e lotes em andamento ficam em `summary`; `ranking_bi02` e
  `ranking_bi03` continuam só com posições de ranking.
- O arquivo traz todos os lotes em andamento do relatório (a tela mostra os primeiros).
- Percentuais e prazos saem com duas casas; a tela arredonda. Centavos saem exatos em `rawValue`.
- Não entram: avisos e notas explicativas, decisões em aberto, textos de "o que falta comprovar",
  data e situação do corte no aviso de mês atravessado, links e ações.
- As linhas do consolidado saem quando a fonte escolhida é a conciliada.

## Limites da versão inicial

- **Data de posição**: exibida, sem seletor (as fontes devolvem a posição atual).
- **Comparação**: duas competências do recorte carregado. Os pontos entram no arquivo por mês e o delta é calculado na tela quando ambos os meses estão fechados e comparáveis.
- **Aquisição**: o filtro vindo do recorte aparece e pode ser removido; não há seletor no Painel.
